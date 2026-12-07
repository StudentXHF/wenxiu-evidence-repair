import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {RUNS} from './paths.mjs';
import {observedFixtureRequests} from './repair-loop.mjs';

const PNG_SIGNATURE=Buffer.from([137,80,78,71,13,10,26,10]);
const MAX_IMAGE_BYTES=8*1024*1024;
const MAX_REPORT_IMAGE_BYTES=32*1024*1024;
const titles={
  'inventory-filter-pagination':'库存列表：筛选后翻页条件丢失',
  'inventory-reset-state':'重置筛选：界面恢复但查询状态未清除',
  'inventory-category-switch':'分类切换：沿用旧页码导致结果缺失',
};
const modeLabels={reference:'人工参考补丁',model:'模型生成候选补丁','negative-control':'过拟合反例'};
const sourceLabels={'developer-reference':'开发者编写的参考实现','openjiuwen-model':'openJiuwen 模型生成','overfit-negative-control':'记住公开数据的过拟合反例'};
const statusLabels={queued:'等待执行',running:'执行中',pending:'尚未执行',passed:'通过',failed:'未通过',blocked:'条件未满足',skipped:'已跳过'};
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const inside=(root,target)=>{const relative=path.relative(root,target);return relative!==''&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative);};

function redactText(value,context,limit=300_000){
  if(value===undefined||value===null)return '';
  let text=typeof value==='string'?value:String(value);
  for(const local of context.localValues)if(local)text=text.split(local).join('[本机地址已省略]');
  text=text
    .replace(/file:\/\/[^\s"'<>]+/gi,'[本机路径已省略]')
    .replace(/\b[A-Za-z]:[\\/][^\r\n"'<>|]*/g,'[本机路径已省略]')
    .replace(/\\\\[^\s"'<>]+/g,'[本机路径已省略]')
    .replace(/\/(?:home|Users|tmp|var|mnt|private|workspace|workspaces)\/[^\s"'<>]*/g,'[本机路径已省略]')
    .replace(/https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?[^\s"'<>]*/gi,'[本地服务地址已省略]')
    .replace(/https?:\/\/(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?::\d+)?[^\s"'<>]*/gi,'[内网服务地址已省略]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,'Bearer [凭据已省略]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g,'[凭据已省略]');
  return text.length>limit?text.slice(0,limit)+'\n[内容超长，后续已省略]':text;
}

function publicEvidence(value,context,depth=0){
  if(depth>8)return '[层级过深，已省略]';
  if(value===null||typeof value==='boolean')return value;
  if(typeof value==='number')return Number.isFinite(value)?value:null;
  if(typeof value==='string')return redactText(value,context,8000);
  if(Array.isArray(value))return value.slice(0,100).map(item=>publicEvidence(item,context,depth+1));
  if(value&&typeof value==='object'){
    const output={};
    for(const [key,item] of Object.entries(value).slice(0,100)){
      if(/path|url|api.?key|password|secret|credential|authorization|token|__proto__|constructor/i.test(key))continue;
      output[redactText(key,context,200)]=publicEvidence(item,context,depth+1);
    }
    return output;
  }
  return null;
}

function safeBasename(value){
  if(typeof value!=='string'||value.includes('..')||! /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}\.png$/i.test(value))return null;
  if(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(value))return null;
  return value;
}

function screenshotName(item,runId){
  if(!item||typeof item!=='object')return null;
  for(const field of ['file','filename'])if(typeof item[field]==='string'){
    const value=item[field].startsWith('artifacts/')?item[field].slice(10):item[field];
    return safeBasename(value);
  }
  if(typeof item.url==='string'){
    const prefix=`/api/runs/${runId}/artifacts/`;
    if(!item.url.startsWith(prefix))return null;
    try{return safeBasename(decodeURIComponent(item.url.slice(prefix.length)));}catch{return null;}
  }
  // Absolute paths are intentionally not converted with basename(): doing so
  // would hide an invalid reference. The engine supplies relative artifact URLs.
  if(typeof item.path==='string')return safeBasename(item.path);
  return null;
}

async function embedScreenshot(item,context){
  const result={name:redactText(item?.name||'浏览器截图',context,300),available:false};
  const name=screenshotName(item,context.runId);
  if(!name){result.reason='截图引用不是允许的 PNG 文件名，未读取。';return result;}
  result.file=`artifacts/${name}`;
  if(context.images.has(result.file)){result.available=true;return result;}
  let handle;
  try{
    const artifactDir=path.join(context.runDir,'artifacts');
    const dirInfo=await fs.lstat(artifactDir);
    if(!dirInfo.isDirectory()||dirInfo.isSymbolicLink())throw new Error('unsafe');
    if(await fs.realpath(artifactDir)!==artifactDir)throw new Error('unsafe');
    const target=path.join(artifactDir,name);
    const fileInfo=await fs.lstat(target);
    if(!fileInfo.isFile()||fileInfo.isSymbolicLink())throw new Error('unsafe');
    if(await fs.realpath(target)!==target)throw new Error('unsafe');
    if(fileInfo.size>MAX_IMAGE_BYTES||context.imageBytes+fileInfo.size>MAX_REPORT_IMAGE_BYTES)throw new Error('size');
    handle=await fs.open(target,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
    const openedInfo=await handle.stat();
    if(!openedInfo.isFile()||openedInfo.size>MAX_IMAGE_BYTES||context.imageBytes+openedInfo.size>MAX_REPORT_IMAGE_BYTES)throw new Error('size');
    const bytes=await handle.readFile();
    if(bytes.length<24||!bytes.subarray(0,8).equals(PNG_SIGNATURE)||bytes.toString('ascii',12,16)!=='IHDR')throw new Error('png');
    const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20);
    if(width===0||height===0||width>32768||height>32768)throw new Error('png');
    context.imageBytes+=bytes.length;
    context.images.set(result.file,`data:image/png;base64,${bytes.toString('base64')}`);
    result.available=true;
  }catch{
    result.reason='截图缺失、超出大小限制、格式无效或路径不安全，未嵌入。';
  }finally{await handle?.close();}
  return result;
}

async function projectPhase(value,context){
  if(!value||typeof value!=='object')return null;
  const checks=Array.isArray(value.checks)?value.checks:[];
  const screenshots=Array.isArray(value.screenshots)?value.screenshots:[];
  const projectedScreenshots=[];
  // The shared image-byte budget makes these reads intentionally sequential.
  for(const item of screenshots.slice(0,64))projectedScreenshots.push(await embedScreenshot(item,context));
  return {
    passed:value.passed===true,
    checks:checks.slice(0,500).map(item=>({
      name:redactText(item?.name||'未命名检查',context,500),
      passed:item?.passed===true,
      kind:redactText(item?.kind||'',context,100),
      code:redactText(item?.code||'',context,100),
      detail:redactText(item?.detail||'',context,8000),
      ...(item?.evidence?{evidence:publicEvidence(item.evidence,context)}:{}),
      ...(item?.observedRequests?{observedRequests:observedFixtureRequests(item.observedRequests).map(entry=>({
        ...entry,requestPath:redactText(entry.requestPath,context,2048),
      }))}:{}),
    })),
    screenshots:projectedScreenshots,
  };
}

const completePhase=phase=>phase?.passed===true&&phase.checks.length>0&&phase.checks.every(item=>item.passed===true);
async function projectAttempts(value,context){
  if(!Array.isArray(value))return [];
  if(value.length>3)throw new Error('Candidate history exceeds the allowed three-round limit.');
  const attempts=[];
  for(const item of value){
    const entry=item&&typeof item==='object'&&!Array.isArray(item)?item:{};
    const syntax=entry.syntax&&typeof entry.syntax==='object'&&!Array.isArray(entry.syntax)?{
      passed:typeof entry.syntax.passed==='boolean'?entry.syntax.passed:null,
      checked:typeof entry.syntax.checked==='boolean'?entry.syntax.checked:null,
      error:typeof entry.syntax.error==='string'?redactText(entry.syntax.error,context,8000):null,
    }:null;
    const patch=entry.patch&&typeof entry.patch==='object'&&!Array.isArray(entry.patch)?{
      diff:typeof entry.patch.diff==='string'?redactText(entry.patch.diff,context):'',
      explanation:typeof entry.patch.explanation==='string'?redactText(entry.patch.explanation,context,8000):'',
      source:Object.hasOwn(sourceLabels,entry.patch.source)?entry.patch.source:'unknown',
    }:null;
    const validation=await projectPhase(entry.validation,context);
    const status=['passed','failed','error'].includes(entry.status)?entry.status:'unknown';
    attempts.push({
      number:Number.isSafeInteger(entry.number)&&entry.number>=1&&entry.number<=3?entry.number:null,
      status,patch,syntax,validation,
      publicValidationPassed:status==='passed'&&syntax?.passed===true&&completePhase(validation),
      error:typeof entry.error==='string'?redactText(entry.error,context,8000):null,
      startedAt:typeof entry.startedAt==='string'?redactText(entry.startedAt,context,200):'',
      finishedAt:typeof entry.finishedAt==='string'?redactText(entry.finishedAt,context,200):'',
      durationMs:Number.isFinite(entry.durationMs)&&entry.durationMs>=0&&entry.durationMs<=86_400_000?entry.durationMs:null,
    });
  }
  return attempts;
}

function attemptVerdict(attempt){
  if(attempt.publicValidationPassed)return '公开验收通过';
  if(attempt.syntax?.checked===false)return '未生成有效候选';
  if(attempt.syntax?.passed===false)return '语法检查未通过';
  if(attempt.validation)return '公开验收未通过';
  return attempt.status==='error'?'该轮中断':'尚无完整公开验收结果';
}

function conclusion(record){
  if(record.mode==='negative-control')return record.expectedRejection
    ?{title:'反例已被验收拒绝',tone:'good',note:'公开检查通过、隐藏数据检查拒绝过拟合补丁。这是验收能力的反例验证，不计入模型修复成绩。'}
    :{title:'反例验证尚未达到预期拒绝条件',tone:'warn',note:'未确认完整的预期拒绝条件；本次运行不计入模型修复成绩。'};
  if(record.mode==='reference')return {title:record.completeAcceptance?'人工参考补丁通过本次验收':'人工参考补丁尚未通过完整验收',tone:record.completeAcceptance?'good':'warn',note:'补丁由开发者编写，用于检查复现、应用补丁、独立验收和证据封存流程；不计入模型自动修复成绩。'};
  if(record.mode==='model')return {title:record.modelRepairAccepted?'模型候选通过本次独立验收':'模型候选尚未通过完整验收',tone:record.modelRepairAccepted?'good':'warn',note:'结论只覆盖本次用例及实际执行的公开、隐藏数据检查。'};
  return {title:'运行模式未知',tone:'warn',note:'模式未确认，不计入模型修复成绩。'};
}

function formatTime(value){
  const timestamp=Date.parse(value);
  if(!Number.isFinite(timestamp))return value||'尚未记录';
  return new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'medium',hour12:false}).format(timestamp)+'（北京时间）';
}

function projectHeldoutDataset(value,context){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const seed=typeof value.seed==='string'?redactText(value.seed,context,128):'';
  const hash=value.sha256??value.hash;
  return {
    seed:/^[A-Za-z0-9_-]{1,128}$/.test(seed)?seed:null,
    sha256:typeof hash==='string'&&/^[a-fA-F0-9]{64}$/.test(hash)?hash.toLowerCase():null,
    records:Number.isSafeInteger(value.records)&&value.records>=0?value.records:null,
  };
}

function projectModelInfo(value,context){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const name=typeof value.name==='string'?redactText(value.name,context,200):'';
  return {
    name:/^[A-Za-z0-9][A-Za-z0-9._/:-]{0,199}$/.test(name)&&!/(?:https?|file):/i.test(name)?name:'[模型名称未提供]',
    maxTokens:Number.isSafeInteger(value.maxTokens)&&value.maxTokens>0&&value.maxTokens<=1_000_000?value.maxTokens:null,
    timeoutSeconds:typeof value.timeoutSeconds==='number'&&Number.isFinite(value.timeoutSeconds)&&value.timeoutSeconds>0&&value.timeoutSeconds<=3600?value.timeoutSeconds:null,
    disableThinking:typeof value.disableThinking==='boolean'?value.disableThinking:null,
    temperature:typeof value.temperature==='number'&&Number.isFinite(value.temperature)&&value.temperature>=0&&value.temperature<=2?value.temperature:null,
    topP:typeof value.topP==='number'&&Number.isFinite(value.topP)&&value.topP>0&&value.topP<=1?value.topP:null,
    outputFormat:['edits','javascript','bundle-edits','bundle-source'].includes(value.outputFormat)?value.outputFormat:null,
    source:value.source==='institution-provided'?'institution-provided':'unspecified',
  };
}

function checkTable(phase){
  if(!phase)return '<p class="muted">该阶段尚无检查记录。</p>';
  const count=phase.checks.filter(item=>item.passed).length;
  return `<p class="phase-count">${count} / ${phase.checks.length} 项检查通过</p><table><thead><tr><th>检查项目</th><th>结果</th><th>观察与依据</th></tr></thead><tbody>${phase.checks.map(item=>`<tr><td>${escape(item.name)}</td><td class="${item.passed?'pass':'fail'}">${item.passed?'通过':'未通过'}${item.kind==='execution'?'<br>执行异常':''}</td><td>${escape(item.detail)}${item.code?`<small>${escape(item.code)}</small>`:''}${requestTrace(item.observedRequests)}${item.evidence?`<pre>${escape(JSON.stringify(item.evidence,null,2))}</pre>`:''}</td></tr>`).join('')}</tbody></table>`;
}

function requestTrace(entries){
  if(!entries?.length)return '';
  return '<small>响应先后顺序</small><pre>'+escape(entries.map(entry=>entry.status+' '+entry.requestPath).join('\n'))+'</pre>';
}

function phaseSection(name,phase,images){
  return `<section><h2>${escape(name)}</h2>${checkTable(phase)}${phase?.screenshots.length?`<div class="screenshots">${phase.screenshots.map(item=>`<figure>${item.available&&images.has(item.file)?`<img src="${images.get(item.file)}" alt="${escape(item.name)}">`:`<div class="missing">${escape(item.reason||'截图未提供')}</div>`}<figcaption>${escape(item.name)}${item.file?` · ${escape(item.file)}`:''}</figcaption></figure>`).join('')}</div>`:''}</section>`;
}

function attemptsSection(record,images){
  if(record.mode!=='model')return '';
  if(!record.attempts.length)return '<section><h2>逐轮候选记录</h2><p class="muted">此历史记录没有逐轮明细；未根据最终汇总补写任何轮次。</p></section>';
  return `<section><h2>逐轮候选记录</h2><p class="muted">各轮公开验收结果分别保留，前轮失败不会被后轮结果覆盖。只有公开反馈用于后续轮次；隐藏数据只用于最终候选复验。某轮公开验收通过不等于完整修复通过。</p>${record.attempts.map(attempt=>`<article class="attempt"><h3>第 ${escape(attempt.number??'未编号')} 轮 · ${escape(attemptVerdict(attempt))}</h3><dl><dt>原始轮次状态</dt><dd>${escape({passed:'通过',failed:'未通过',error:'中断',unknown:'状态未知'}[attempt.status])}</dd><dt>语法检查</dt><dd>${attempt.syntax?.checked===false?'未执行':attempt.syntax?.passed===true?'通过':attempt.syntax?.passed===false?'未通过':'尚未记录'}</dd><dt>开始时间</dt><dd>${escape(formatTime(attempt.startedAt))}</dd><dt>结束时间</dt><dd>${escape(formatTime(attempt.finishedAt))}</dd><dt>耗时</dt><dd>${attempt.durationMs===null?'尚未记录':escape((attempt.durationMs/1000).toFixed(2))+' 秒'}</dd></dl>${attempt.patch?`<p><strong>本轮修复说明：</strong>${escape(attempt.patch.explanation)}</p><p class="muted">来源：${escape(sourceLabels[attempt.patch.source]||'来源未确认')}</p><pre>${escape(attempt.patch.diff||'未记录代码差异')}</pre>`:'<p class="muted">本轮没有可展示的候选补丁。</p>'}${attempt.syntax?.error?`<p class="fail">${escape(attempt.syntax.error)}</p>`:''}${attempt.error?`<p class="fail">${escape(attempt.error)}</p>`:''}${phaseSection('本轮公开验收',attempt.validation,images)}</article>`).join('')}</section>`;
}

function renderHtml(record,images){
  const verdict=conclusion(record);
  const integrity=record.integrity;
  const strategyLabel={'single-pass':'单轮修复','feedback-loop':'反馈修复'}[record.strategy];
  const outputLabel={edits:'精确编辑（edits）',javascript:'完整源码（javascript）','bundle-edits':'多文件精确编辑','bundle-source':'按文件提供完整源码'}[record.modelInfo?.outputFormat]||'未提供';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>问修证据报告 · ${escape(record.caseTitle)}</title>
<style>
:root{font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;color:#1b293e;background:#eef2f7;line-height:1.65}*{box-sizing:border-box}body{margin:0;padding:32px 16px}main{max-width:1080px;margin:auto;background:#fff;padding:40px;border-radius:16px;box-shadow:0 10px 40px #22304a10}.eyebrow{color:#52627c;letter-spacing:.14em;font-size:12px}h1{font-size:28px;line-height:1.35;margin:8px 0}h2{font-size:19px;margin:0 0 16px}section{border-top:1px solid #dfe6ee;margin-top:28px;padding-top:24px}.subtitle,.muted,figcaption{color:#64748b}.verdict{padding:18px 22px;margin:24px 0;border:1px solid #b9dfcd;background:#effaf3;border-radius:10px}.verdict.warn{border-color:#e9d8b1;background:#fff9eb}.verdict strong{font-size:20px}.verdict p{margin:8px 0 0}dl{display:grid;grid-template-columns:140px 1fr;gap:8px 16px}dt{color:#52627c}dd{margin:0;overflow-wrap:anywhere}.phase-count{color:#334155}table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;vertical-align:top;padding:10px;border:1px solid #dfe6ee;overflow-wrap:anywhere}th{background:#f1f5f9}th:nth-child(2){width:85px}.pass{color:#067647;font-weight:600}.fail{color:#b42318;font-weight:600}small{display:block;margin-top:6px;color:#64748b}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6fa;border:1px solid #e1e7ef;border-radius:8px;padding:16px;font:12px/1.6 Consolas,"Microsoft YaHei",monospace}.screenshots{display:grid;grid-template-columns:1fr;gap:20px;margin-top:20px}figure{margin:0;break-inside:avoid}img{display:block;width:100%;height:auto;border:1px solid #dfe6ee;border-radius:8px}figcaption{font-size:12px;margin-top:6px}.missing{border:1px dashed #c9d3e0;padding:24px;color:#64748b}footer{font-size:12px;color:#64748b;margin-top:30px}code{overflow-wrap:anywhere}@media(max-width:640px){main{padding:20px}h1{font-size:23px}dl{grid-template-columns:1fr;gap:2px}dd{margin-bottom:10px}th,td{padding:7px;font-size:12px}}@media print{body{background:#fff;padding:0}main{max-width:none;border-radius:0;box-shadow:none;padding:0}section{break-inside:auto}h2{break-after:avoid}tr,figure,.verdict{break-inside:avoid}pre{font-size:10px}.eyebrow{letter-spacing:0}@page{margin:14mm;size:A4}}
.attempt{margin-top:20px;padding:20px;border:1px solid #dfe6ee;border-radius:10px;background:#fbfcfe}.attempt h3{font-size:17px;margin:0 0 14px}.attempt>section{margin-top:18px;padding-top:16px}.attempt>section h2{font-size:15px}@media(max-width:640px){.attempt{padding:14px}}
</style></head><body><main>
<header><div class="eyebrow">WENXIU / 问修 · 可核查的故障修复证据</div><h1>${escape(record.caseTitle)}</h1><p class="subtitle">独立离线报告 · 截图内嵌 · 无脚本 · 可用浏览器打印为 PDF</p></header>
<div class="verdict ${verdict.tone}"><strong>${escape(verdict.title)}</strong><p>${escape(verdict.note)}</p></div>
${strategyLabel?`<p class="muted">修复策略 · ${strategyLabel}</p>`:''}
${typeof record.workspacePublished==='boolean'?`<p class="muted">${record.workspacePublished?'整组补丁已通过验收，运行入口已切换到候选副本。':'运行入口保留原工作副本。'}</p>`:''}
<dl><dt>运行编号</dt><dd>${escape(record.id)}</dd><dt>运行模式</dt><dd>${escape(modeLabels[record.mode]||record.mode)}</dd><dt>补丁来源</dt><dd>${escape(sourceLabels[record.source]||record.source||'尚未生成')}<small>${escape(record.source)}</small></dd><dt>开始时间</dt><dd>${escape(formatTime(record.startedAt))}</dd><dt>结束时间</dt><dd>${escape(formatTime(record.finishedAt))}</dd><dt>原始运行状态</dt><dd>${escape(statusLabels[record.status]||record.status)}</dd><dt>故障描述</dt><dd>${escape(record.description)}</dd><dt>本次摘要</dt><dd>${escape(record.summary)}</dd></dl>
${record.modelInfo?`<section><h2>模型参数摘要</h2><dl><dt>模型名称</dt><dd>${escape(record.modelInfo.name||'未提供')}</dd><dt>资源来源</dt><dd>${record.modelInfo.source==='institution-provided'?'教研室提供':'未指定'}</dd><dt>输出上限</dt><dd>${escape(record.modelInfo.maxTokens??'未提供')} tokens</dd><dt>请求超时</dt><dd>${escape(record.modelInfo.timeoutSeconds??'未提供')} 秒</dd><dt>思考模式</dt><dd>${record.modelInfo.disableThinking===true?'关闭':record.modelInfo.disableThinking===false?'未关闭':'未提供'}</dd><dt>Temperature</dt><dd>${escape(record.modelInfo.temperature??'未提供')}</dd><dt>Top P</dt><dd>${escape(record.modelInfo.topP??'未提供')}</dd><dt>输出格式</dt><dd>${outputLabel}</dd></dl><p class="muted">这是非敏感配置摘要，不代表调用成功；输出上限不是实际 Token 用量。报告不包含接口地址或密钥。</p></section>`:''}
<section><h2>执行阶段</h2><table><thead><tr><th>阶段</th><th>状态</th><th>记录</th></tr></thead><tbody>${record.steps.map(item=>`<tr><td>${escape(item.title)}</td><td>${escape(statusLabels[item.status]||item.status)}</td><td>${escape(item.detail)}</td></tr>`).join('')}</tbody></table></section>
${attemptsSection(record,images)}
${phaseSection('1. 修复前：故障复现',record.baseline,images)}
${phaseSection('2. 修复后：公开数据验收',record.validation,images)}
${phaseSection('3. 修复后：隐藏数据验收',record.heldout,images)}
${record.heldoutDataset?`<section><h2>隐藏数据复现信息</h2><dl><dt>生成种子</dt><dd><code>${escape(record.heldoutDataset.seed??'未提供')}</code></dd><dt>数据 SHA-256</dt><dd><code>${escape(record.heldoutDataset.sha256??'未提供')}</code></dd><dt>记录数量</dt><dd>${escape(record.heldoutDataset.records??'未提供')}</dd></dl><p class="muted">使用同版本数据生成器与此种子重建数据，并比对 SHA-256。该信息用于验收后的复核，不作为候选补丁生成阶段的输入。</p></section>`:''}
<section><h2>受保护文件与代码哈希</h2>${integrity?`<dl><dt>受保护文件</dt><dd>${integrity.protectedFilesUnchanged===true?'SHA-256 比对一致':integrity.protectedFilesUnchanged===false?'发现变更，完整性未通过':'尚未完成比对'}（${escape(integrity.protectedFileCount??'未知')} 个）</dd><dt>原始 app.js</dt><dd><code>${escape(integrity.baselineScriptHash||'尚未记录')}</code></dd><dt>候选 app.js</dt><dd><code>${escape(integrity.patchedScriptHash||'尚未记录')}</code></dd></dl>`:'<p class="muted">尚无完整性核对结果，不判定修复成功。</p>'}<p class="muted">哈希用于证明本次比对中的文件是否变化；它不代替行为正确性测试，也不是外部可信时间戳。</p></section>
<section><h2>补丁说明与差异</h2>${record.patch?`<p>${escape(record.patch.explanation)}</p><pre>${escape(record.patch.diff)}</pre>`:'<p class="muted">本次没有可展示的候选补丁。</p>'}</section>
${record.error?`<section><h2>失败或中断信息</h2><pre>${escape(record.error)}</pre></section>`:''}
<footer>报告仅导出运行证据与非敏感参数摘要，不导出模型连接地址、密钥、本机路径或临时服务地址。人工参考与过拟合反例均不构成模型自动修复成绩。每项结论的范围以本报告列出的实际检查为准。</footer>
</main></body></html>`;
}

async function writeAtomic(runDir,name,content){
  const target=path.join(runDir,name);
  try{const current=await fs.lstat(target);if(!current.isFile()||current.isSymbolicLink())throw new Error('Report output path is unsafe.');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const temporary=path.join(runDir,`.${name}.${randomUUID()}.tmp`);
  try{await fs.writeFile(temporary,content,{encoding:'utf8',flag:'wx',mode:0o600});await fs.rename(temporary,target);}
  finally{await fs.unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});}
}

/** Write portable evidence artifacts; never read source, secrets or model config. */
export async function writeEvidenceReport(record,runDir){
  if(!record||typeof record!=='object')throw new TypeError('A run record is required.');
  const root=await fs.realpath(RUNS);
  const requested=path.resolve(runDir);
  const target=await fs.realpath(requested);
  if(target!==requested||!inside(root,target)||(await fs.lstat(requested)).isSymbolicLink())throw new Error('Report directory must be a real child directory of project runs.');
  const context={runDir:target,runId:String(record.id||''),images:new Map(),imageBytes:0,localValues:[target,target.replaceAll('\\','/'),typeof record.fixtureUrl==='string'?record.fixtureUrl:'']};
  const text=value=>redactText(value,context);
  const integrity=record.integrity&&typeof record.integrity==='object'?{
    protectedFilesUnchanged:typeof record.integrity.protectedFilesUnchanged==='boolean'?record.integrity.protectedFilesUnchanged:null,
    protectedFileCount:Number.isSafeInteger(record.integrity.protectedFileCount)?record.integrity.protectedFileCount:null,
    baselineScriptHash:text(record.integrity.baselineScriptHash),
    patchedScriptHash:text(record.integrity.patchedScriptHash),
    ...(typeof record.integrity.originalWorkspaceUnchanged==='boolean'?{originalWorkspaceUnchanged:record.integrity.originalWorkspaceUnchanged}:{}),
    ...(typeof record.integrity.stagedCandidateUnchanged==='boolean'?{stagedCandidateUnchanged:record.integrity.stagedCandidateUnchanged}:{}),
  }:null;
  const report={
    schemaVersion:1,id:text(record.id),caseId:text(record.caseId),caseTitle:text(record.caseTitle||titles[record.caseId]||record.caseId||'故障修复验证'),
    mode:text(record.mode),status:text(record.status),source:text(record.source||record.patch?.source||''),
    ...(typeof record.workspacePublished==='boolean'?{workspacePublished:record.workspacePublished}:{}),
    ...(['single-pass','feedback-loop'].includes(record.strategy)?{strategy:record.strategy}:{}),
    ...(typeof record.pairedDatasetSha256==='string'&&/^[a-f0-9]{64}$/.test(record.pairedDatasetSha256)?{pairedDatasetSha256:record.pairedDatasetSha256}:{}),
    startedAt:text(record.startedAt),finishedAt:text(record.finishedAt),description:text(record.description),summary:text(record.summary),error:record.error?text(record.error):null,
    expectedRejection:record.mode==='negative-control'&&record.expectedRejection===true,
    steps:(Array.isArray(record.steps)?record.steps:[]).slice(0,100).map(item=>({id:text(item?.id),title:text(item?.title),status:text(item?.status),detail:text(item?.detail)})),
    baseline:await projectPhase(record.baseline,context),
    validation:await projectPhase(record.validation,context),
    heldout:await projectPhase(record.heldout,context),
    attempts:record.mode==='model'?await projectAttempts(record.attempts,context):[],
    heldoutDataset:projectHeldoutDataset(record.heldoutDataset,context),
    modelInfo:projectModelInfo(record.modelInfo,context),
    integrity,
    patch:record.patch&&typeof record.patch==='object'?{diff:text(record.patch.diff),explanation:text(record.patch.explanation),source:text(record.patch.source),
      ...(Array.isArray(record.patch.changedFiles)?{changedFiles:record.patch.changedFiles.filter(name=>typeof name==='string'&&/^[a-z][a-z0-9-]*\.js$/.test(name)).slice(0,2)}:{})}:null,
  };
  report.completeAcceptance=report.status==='passed'&&completePhase(report.validation)&&completePhase(report.heldout)&&report.integrity?.protectedFilesUnchanged===true;
  report.modelRepairAccepted=report.mode==='model'&&report.completeAcceptance;
  report.resultLabel=conclusion(report).title;
  await writeAtomic(target,'report.json',JSON.stringify(report,null,2)+'\n');
  await writeAtomic(target,'report.html',renderHtml(report,context.images));
  return {html:'report.html',json:'report.json'};
}
