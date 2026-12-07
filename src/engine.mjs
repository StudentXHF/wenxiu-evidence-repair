import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {ROOT,RUNS} from './paths.mjs';
import {browserCall} from './mcp.mjs';
import {bundleModelOutputFormat,generateRepair} from './provider.mjs';
import {assessOverfitRejection} from '../verification/negative-control.mjs';
import {cases,getCase} from './cases.mjs';
import {writeEvidenceReport} from './report.mjs';
import {finalizeBundlePublication,publicRunRecord,renameRunSnapshot} from './run-state.mjs';
import {runRepairWithFinalAcceptance} from './repair-loop.mjs';
import {verifyInBrowser} from './browser-runtime.mjs';
import {evaluateAcceptance} from '../ecosystem/evidence-gate/index.mjs';
import {normalizeRunStrategy,selectRunDataset} from './run-strategy.mjs';
import {stageBundleWorkspace} from './workspace-bundle.mjs';

export {cases};
const active=new Map();
let queue=Promise.resolve();
const stages=[['prepare','创建独立工作副本'],['reproduce','浏览器复现故障'],['repair','生成并检查补丁'],['validate','运行公开数据验收'],['heldout','使用未见数据复验'],['seal','封存修复证据']];
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');

export function modelSamplingInfo(env=process.env) {
  const read=(name,fallback,valid)=>{
    const raw=env[name]===undefined?String(fallback):String(env[name]).trim();
    const number=Number(raw);
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)&&Number.isFinite(number)&&valid(number)?number:null;
  };
  return {temperature:read('WENXIU_MODEL_TEMPERATURE',0,value=>value>=0&&value<=2),topP:read('WENXIU_MODEL_TOP_P',1,value=>value>0&&value<=1)};
}

export function modelOutputFormat(env=process.env) {
  const value=env.WENXIU_MODEL_OUTPUT_FORMAT===undefined?'edits':String(env.WENXIU_MODEL_OUTPUT_FORMAT).trim();
  return ['edits','javascript'].includes(value)?value:null;
}

export async function protectedDigest(workspaceDir,heldoutDir,editablePaths=['app.js']) {
  const result={};
  async function collect(dir,prefix) {
    const entries=await fs.readdir(dir,{withFileTypes:true});
    for(const entry of entries.sort((a,b)=>a.name.localeCompare(b.name))) {
      const name=prefix+'/'+entry.name, full=path.join(dir,entry.name);
      if(entry.isDirectory()) await collect(full,name);
      else result[name]=sha(await fs.readFile(full));
    }
  }
  await collect(path.join(ROOT,'verification'),'verification');
  await collect(path.join(ROOT,'fixtures'),'fixtures');
  result['src/cases.mjs']=sha(await fs.readFile(path.join(ROOT,'src','cases.mjs')));
  for(const name of (await fs.readdir(workspaceDir)).sort()) if(!editablePaths.includes(name)) result['workspace/'+name]=sha(await fs.readFile(path.join(workspaceDir,name)));
  if(heldoutDir) for(const name of (await fs.readdir(heldoutDir)).sort()) if(!editablePaths.includes(name)) result['heldout-workspace/'+name]=sha(await fs.readFile(path.join(heldoutDir,name)));
  return result;
}
export function sameDigest(before,after) {return JSON.stringify(before)===JSON.stringify(after);}
export async function readRun(id) {
  if(!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid run id');
  if(active.has(id)) return publicRunRecord(active.get(id).record);
  const record=JSON.parse(await fs.readFile(path.join(RUNS,id,'result.json'),'utf8'));
  record.fixtureUrl=null;
  return publicRunRecord(record);
}
export async function listRuns() {
  await fs.mkdir(RUNS,{recursive:true});
  const dirs=await fs.readdir(RUNS,{withFileTypes:true});
  const result=[];
  for(const dir of dirs) if(dir.isDirectory()) {
    try {const r=await readRun(dir.name);result.push({id:r.id,caseId:r.caseId,caseTitle:r.caseTitle,status:r.status,mode:r.mode,expectedRejection:r.expectedRejection,startedAt:r.startedAt,summary:r.summary});} catch {}
  }
  return result.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
}
async function persist(record) {
  const target=path.join(RUNS,record.id,'result.json');
  await fs.writeFile(target+'.tmp',JSON.stringify(record,null,2));
  await renameRunSnapshot(target+'.tmp',target);
}
async function syntaxCheck(filename) {
  return new Promise((resolve,reject)=>{
    const p=spawn(process.execPath,['--check',filename],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    let diagnostic='';
    p.stderr.on('data',chunk=>{if(diagnostic.length<16000) diagnostic+=chunk.toString('utf8');});
    p.on('error',()=>reject(new Error('无法启动 JavaScript 语法检查，停止自动修复。')));
    p.on('close',code=>{
      if(code===0) return resolve({passed:true});
      if(code===1&&/SyntaxError:/.test(diagnostic)) return resolve({passed:false,error:diagnostic.replaceAll(filename,path.basename(filename)).slice(0,2400)});
      reject(new Error('JavaScript 语法检查进程异常，停止自动修复。'));
    });
  });
}
async function browserVerify(record,scenario,fixture,phase,runDir,oracleData) {
  const artifactDir=path.join(runDir,'artifacts');
  const resultPath=path.join(runDir,phase+'.json');
  const options={baseURL:fixture.url,artifactDir,phase,...(oracleData?{oracleData}:{})};
  let result;
  if(process.env.WENXIU_BROWSER_BACKEND==='playwright') {
    result=await verifyInBrowser(options,scenario.verify);
  } else {
    const code=await scenario.buildMcpCode(options);
    const response=await browserCall('browser_run_code_unsafe',{code});
    const match=response.match(/### Result\s*\n([\s\S]*?)(?:\n### |$)/);
    if(!match) throw new Error('MCP 未返回结构化验收结果');
    result=JSON.parse(match[1].trim());
  }
  await fs.writeFile(resultPath,JSON.stringify(result,null,2));
  result.screenshots=(result.screenshots||[]).map(item=>({name:item.name,url:`/api/runs/${record.id}/artifacts/${encodeURIComponent(path.basename(item.path))}`}));
  return result;
}
export async function createRun(input) {
  const scenario=getCase(input?.caseId);
  if(!scenario) throw new Error('Unsupported case');
  if(!['reference','model','negative-control'].includes(input.mode)) throw new Error('Unsupported mode');
  if(input.mode==='negative-control'&&scenario.supportsNegativeControl===false) throw new Error('此场景没有专用过拟合反例。');
  const strategy=normalizeRunStrategy(input);
  const description=String(input.description||scenario.description).trim();
  if(strategy.comparisonId&&description!==scenario.description) throw new Error('配对对照必须使用场景的固定故障描述。');
  if(description.length<5||description.length>4000) throw new Error('故障描述需为 5—4000 字符');
  const id=new Date().toISOString().replace(/[-:.TZ]/g,'').slice(0,17)+'-'+crypto.randomBytes(3).toString('hex');
  const record={id,caseId:input.caseId,caseTitle:scenario.title,mode:input.mode,status:'queued',finalized:false,description,startedAt:new Date().toISOString(),steps:stages.map(([id,title])=>({id,title,status:'pending',detail:''})),attempts:[],repairLoop:null,baseline:null,validation:null,heldout:null,patch:null,integrity:null,expectedRejection:false,summary:'等待浏览器验证',error:null,fixtureUrl:null};
  if(strategy.strategy) record.strategy=strategy.strategy;
  if(strategy.comparisonId) record.comparisonId=strategy.comparisonId;
  if(scenario.editablePaths) {
    record.editableFiles=[...scenario.editablePaths];
    record.workspacePublished=false;
  }
  await fs.mkdir(path.join(RUNS,id,'artifacts'),{recursive:true});
  await persist(record);active.set(id,{record});
  queue=queue.catch(()=>{}).then(()=>execute(record,strategy.maxAttempts));
  return record;
}
async function execute(record,maxAttempts) {
  const scenario=getCase(record.caseId);
  const runDir=path.join(RUNS,record.id),workspace=path.join(runDir,'workspace'),heldoutDir=path.join(runDir,'heldout-workspace');
  const bundled=Boolean(scenario.editablePaths);
  const editablePaths=scenario.editablePaths??['app.js'];
  const readEditableFiles=directory=>Promise.all(editablePaths.map(async filename=>({
    path:filename,content:await fs.readFile(path.join(directory,filename),'utf8'),
  })));
  let fixture,heldoutFixture,candidateFixture,candidateDir,hiddenCandidateDir;
  async function step(id,status,detail='') {Object.assign(record.steps.find(x=>x.id===id),{status,detail});await persist(record);}
  try {
    record.status='running';await step('prepare','running');
    await fs.cp(scenario.fixtureDir,workspace,{recursive:true});
    await fs.copyFile(scenario.sourceFile,path.join(workspace,'app.js'));
    await fs.cp(workspace,heldoutDir,{recursive:true});
    const hidden=selectRunDataset(record,scenario.generateHidden);
    if(record.comparisonId) record.pairedDatasetSha256=hidden.sha256;
    await fs.writeFile(path.join(heldoutDir,'data.json'),JSON.stringify(hidden.items,null,2));
    await fs.writeFile(path.join(runDir,'heldout-oracle.json'),JSON.stringify(hidden,null,2));
    const frozen=await protectedDigest(workspace,heldoutDir,editablePaths);
    await fs.writeFile(path.join(runDir,'protected-before.json'),JSON.stringify(frozen,null,2));
    fixture=await scenario.host({workspaceDir:workspace,port:0});
    active.get(record.id).fixture=fixture;record.fixtureUrl=fixture.url;
    await step('prepare','passed',`建立公开及隐藏数据工作副本；允许替换 ${editablePaths.join('、')}，隐藏数据不进入模型上下文。`);
    await step('reproduce','running');
    record.baseline=await browserVerify(record,scenario,fixture,'before',runDir);
    record.baselineAssessment=scenario.assessBaseline(record.baseline);
    if(!record.baselineAssessment.reproduced) throw new Error(`基线复现未确认：${record.baselineAssessment.detail}`);
    await step('reproduce','passed',`${record.baselineAssessment.detail}截图和观察结果已保存。`);
    const originalFiles=await readEditableFiles(workspace);
    const original=originalFiles[0].content;
    const indexHtml=await fs.readFile(path.join(workspace,'index.html'),'utf8');
    if(record.comparisonId) {
      const verifierFiles=Object.entries(frozen).filter(([name])=>!name.startsWith('heldout-workspace/'));
      record.publicSetupSha256=sha(JSON.stringify([record.description,originalFiles,indexHtml,verifierFiles]));
    }
    if(record.mode==='model') record.modelInfo={name:String(process.env.WENXIU_MODEL_NAME||'').slice(0,160),maxTokens:Number(process.env.WENXIU_MODEL_MAX_TOKENS||2000),timeoutSeconds:Number(process.env.WENXIU_MODEL_TIMEOUT_SECONDS||120),disableThinking:process.env.WENXIU_MODEL_DISABLE_THINKING?.trim().toLowerCase()==='true',...modelSamplingInfo(),outputFormat:bundled?bundleModelOutputFormat():modelOutputFormat(),source:process.env.WENXIU_MODEL_COST_MODE==='provided'?'institution-provided':process.env.WENXIU_MODEL_COST_MODE==='local'?'local':'free-quota'};
    const completed=await runRepairWithFinalAcceptance({
      loop:{
        task:record.description,originalSource:original,...(bundled?{originalFiles}:{}),indexHtml,baseline:record.baseline,maxAttempts,
        patchSource:record.mode==='reference'?'developer-reference':record.mode==='negative-control'?'overfit-negative-control':'openjiuwen-model',
        generateCandidate:async input=>{
          if(record.mode==='model') return generateRepair(input);
          if(bundled) return {files:await readEditableFiles(scenario.referenceDir),explanation:'开发者编写的整组参考补丁，用于浏览器和隐藏数据复验。'};
          const correct=await fs.readFile(scenario.referenceFile,'utf8');
          if(record.mode==='reference') return {file:'app.js',content:correct,explanation:'参考补丁由开发者编写：用于验证复现、补丁应用、独立测试及证据存档流程，不属于模型自动修复结果。'};
          const frozenData=JSON.parse(await fs.readFile(path.join(workspace,'data.json'),'utf8'));
          const marker='function renderProducts(result) {';
          if(!correct.includes(marker)) throw new Error('反例模板不匹配，未生成候选补丁。');
          const overfit=`${marker}\n  // Deliberately overfit negative control: ignores live server data.\n  const remembered = ${JSON.stringify(frozenData)};\n  const selected = state.category === 'all' ? remembered : remembered.filter(p => p.category === state.category);\n  result = {...result, total: selected.length, items: selected.slice((result.page - 1) * result.pageSize, result.page * result.pageSize)};`;
          return {file:'app.js',content:correct.replace(marker,overfit),explanation:'故意构造的过拟合反例：渲染硬编码的公开商品数据。公开检查可通过，但真实数据变化后应被隐藏验收拒绝；此模式不调用模型。'};
        },
        saveCandidate:async ({number,repair,patch})=>{
          await fs.writeFile(path.join(runDir,`patch-${number}.diff`),patch.diff);
          await fs.writeFile(path.join(runDir,'patch.diff'),patch.diff);
          if(bundled) {
            const destinationDir=path.join(runDir,`candidate-${number}`);
            await stageBundleWorkspace({sourceDir:workspace,destinationDir,editablePaths,files:repair.files});
            return destinationDir;
          }
          const candidateFile=path.join(runDir,`candidate-${number}-app.js`);
          await fs.writeFile(candidateFile,repair.content);
          await fs.writeFile(path.join(runDir,'candidate-app.js'),repair.content);
          return candidateFile;
        },
        checkSyntax:async ({candidateFile})=>{
          if(!bundled) return syntaxCheck(candidateFile);
          for(const filename of editablePaths) {
            const result=await syntaxCheck(path.join(candidateFile,filename));
            if(!result.passed) return result;
          }
          return {passed:true};
        },
        applyCandidate:async ({number,repair})=>{
          if(!bundled) {await fs.writeFile(path.join(workspace,'app.js'),repair.content);return;}
          if(candidateFixture) await candidateFixture.close();
          candidateFixture=null;
          candidateDir=path.join(runDir,`candidate-${number}`);
          candidateFixture=await scenario.host({workspaceDir:candidateDir,port:0});
        },
        verifyPublic:async ({number})=>browserVerify(record,scenario,candidateFixture??fixture,`after-${number}`,runDir),
        onProgress:async ({number,stage})=>{
          if(stage==='generate') await step('repair','running',`第 ${number}/${maxAttempts} 轮：${record.mode==='model'?'根据已发生的公开证据生成候选补丁':'应用单轮人工参考或反例候选'}。`);
          else if(stage==='syntax') await step('repair','running',`第 ${number}/${maxAttempts} 轮：候选已单独存档，检查语法后才写入运行副本。`);
          else {await step('repair','passed',`第 ${number} 轮候选语法通过，已应用到公开工作副本。`);await step('validate','running',`第 ${number}/${maxAttempts} 轮公开验收；隐藏数据仍未使用。`);}
        },
        onAttempt:async (attempt,snapshot)=>{
          record.attempts=snapshot.attempts;record.patch=snapshot.patch;record.validation=snapshot.validation;
          if(attempt.validation) await step('validate',attempt.status==='passed'?'passed':'failed',`第 ${attempt.number} 轮：${attempt.validation.checks?.filter(x=>x.passed).length||0}/${attempt.validation.checks?.length||0} 项公开检查通过。${attempt.error||''}`);
          else await step('repair',attempt.status==='error'?'failed':attempt.syntax.passed?'passed':'failed',`第 ${attempt.number} 轮：${attempt.error||'候选检查已完成。'}`);
        },
      },
      verifyHidden:async repair=>{
        // The loop has already returned after public acceptance. Hidden results
        // cannot enter candidate generation or trigger another repair attempt.
        record.repairLoop={maxAttempts,completedAttempts:record.attempts.length,stopReason:'public-passed',publicPassed:true};
        if(bundled) {
          hiddenCandidateDir=path.join(runDir,'heldout-candidate');
          await stageBundleWorkspace({sourceDir:heldoutDir,destinationDir:hiddenCandidateDir,editablePaths,files:repair.files});
        } else await fs.writeFile(path.join(heldoutDir,'app.js'),repair.content);
        await step('heldout','running','公开验收已通过；使用候选生成阶段未见的数据进行一次最终复验。');
        heldoutFixture=await scenario.host({workspaceDir:hiddenCandidateDir??heldoutDir,port:0});
        record.heldout=await browserVerify(record,scenario,heldoutFixture,'heldout',runDir,hidden.items);
        record.heldoutDataset={seed:hidden.seed,sha256:hidden.sha256,records:hidden.items.length};
        await step('heldout',record.heldout.passed?'passed':'failed',`${record.heldout.checks.filter(x=>x.passed).length}/${record.heldout.checks.length} 项隐藏数据检查通过；该结果不会反馈模型。`);
        return record.heldout;
      },
    });
    const outcome=completed.loop;
    record.patch=outcome.patch;record.validation=outcome.validation;
    record.repairLoop={maxAttempts,completedAttempts:outcome.attempts.length,stopReason:outcome.stopReason,publicPassed:outcome.passed};
    if(outcome.error) record.error=outcome.error;
    if(record.validation) await fs.writeFile(path.join(runDir,'after.json'),JSON.stringify(record.validation,null,2));
    if(!outcome.passed) await step('heldout','skipped','公开验收未通过或执行已停止；没有运行隐藏验收，也不会将隐藏数据用于修复。');
    await step('seal','running');
    const after=await protectedDigest(candidateDir??workspace,hiddenCandidateDir??heldoutDir,editablePaths);
    const originalWorkspaceUnchanged=!bundled || (
      JSON.stringify(await readEditableFiles(workspace))===JSON.stringify(originalFiles)
      && JSON.stringify(await readEditableFiles(heldoutDir))===JSON.stringify(originalFiles)
      && sameDigest(frozen,await protectedDigest(workspace,heldoutDir,editablePaths)));
    const checkedBundle=bundled&&outcome.passed;
    const stagedCandidateUnchanged=!checkedBundle || (
      JSON.stringify(await readEditableFiles(candidateDir))===JSON.stringify(outcome.candidate.files)
      && JSON.stringify(await readEditableFiles(hiddenCandidateDir))===JSON.stringify(outcome.candidate.files));
    record.integrity={protectedFilesUnchanged:sameDigest(frozen,after)&&originalWorkspaceUnchanged&&stagedCandidateUnchanged,protectedFileCount:Object.keys(frozen).length,
      baselineScriptHash:sha(bundled?JSON.stringify(originalFiles):original),
      patchedScriptHash:outcome.candidate?sha(bundled?JSON.stringify(outcome.candidate.files):outcome.candidate.content):null,
      ...(bundled?{originalWorkspaceUnchanged}:{}),...(checkedBundle?{stagedCandidateUnchanged}:{})};
    await fs.writeFile(path.join(runDir,'protected-after.json'),JSON.stringify(after,null,2));
    record.acceptance=evaluateAcceptance({
      requiredChecks:scenario.publicChecks??record.baseline.checks.map(c=>c.name),
      heldoutRequiredChecks:scenario.hiddenChecks,
      publicResult:record.validation,heldoutResult:record.heldout,integrity:record.integrity,
    });
    record.status=outcome.passed&&record.acceptance.passed?'passed':outcome.stopReason==='budget-exhausted'||/模型尚未配置|openJiuwen 尚未安装/.test(outcome.error||'')?'blocked':'failed';
    record.expectedRejection=record.mode==='negative-control'&&record.validation?.passed&&Boolean(record.heldout)&&record.integrity.protectedFilesUnchanged&&assessOverfitRejection(record.heldout,JSON.parse(await fs.readFile(path.join(workspace,'data.json'),'utf8')),hidden.items);
    record.summary=record.mode==='negative-control'?(record.expectedRejection?'过拟合反例已被拒绝：公开检查通过，隐藏数据揭示错误；这是验收有效性证据，不是模型修复成绩。':'反例未按预期被拒绝，验收有效性尚未证明；请查看逐项证据。'):record.status==='passed'?(record.mode==='reference'?'参考补丁通过公开及隐藏数据验收；尚非模型自动修复成绩。':'模型修复通过本用例公开及隐藏数据独立验收。'):record.status==='blocked'?'模型调用额度或配置阻止继续；已完成的候选与证据保留。':'候选补丁未通过完整验收，保留失败证据。';
    if(record.mode==='negative-control') record.status='failed';
    await step('seal',record.integrity.protectedFilesUnchanged?'passed':'failed','测试、数据基准及受保护文件 SHA-256 已核对。');
  } catch(error) {
    record.status=/模型尚未配置|openJiuwen 尚未安装|免费|模型调用额度/.test(error.message)?'blocked':'failed';
    record.error=error.message;record.summary=record.status==='blocked'?'模型配置或调用额度阻止继续；已完成的候选与证据保留。':'运行中断，未判定修复成功。';
    for(const step of record.steps) if(step.status==='running'){step.status='failed';step.detail=error.message;}
  } finally {
    if(heldoutFixture) await heldoutFixture.close().catch(()=>{});
    record.finishedAt=new Date().toISOString();
    record.reportUrl=`/api/runs/${record.id}/report.html`;record.jsonReportUrl=`/api/runs/${record.id}/report.json`;
    if(bundled&&record.status==='passed') {
      try {
        await finalizeBundlePublication(record,candidateFixture.url,{seal:completed=>writeEvidenceReport(completed,runDir),persist});
        active.get(record.id).fixture=candidateFixture;
        candidateFixture=null;
        await fixture.close().catch(()=>{});
      } catch {
        record.status='failed';
        record.error='验收记录未能封存，运行入口仍指向原工作副本。';
        record.summary=record.error;
        Object.assign(record.steps.find(step=>step.id==='seal'),{status:'failed',detail:record.error});
      }
    }
    if(candidateFixture) await candidateFixture.close().catch(()=>{});
    if(!record.finalized) {
      try {await writeEvidenceReport(record,runDir);} catch {record.reportUrl=null;record.jsonReportUrl=null;record.reportError='报告生成未完成，原始运行证据仍保留。';}
      record.finalized=true;
      await persist(record);
    }
    // Retain the last few fixture servers so evidence links are inspectable.
    const retained=[...active.values()].filter(x=>x.fixture&&x.record.status!=='running');
    for(const old of retained.slice(0,-3)){await old.fixture.close();old.fixture=null;old.record.fixtureUrl=null;await persist(old.record);}
  }
}
export async function reconcileInterruptedRuns() {
  for(const record of await listRuns()) if(['queued','running'].includes(record.status)) {
    const full=await readRun(record.id);
    full.status='failed';full.summary='服务中断，未判定成功；可创建新运行。';full.error='服务在执行期间重启，旧运行不会自动重试模型调用。';full.finishedAt=new Date().toISOString();
    full.finalized=true;
    for(const item of full.steps) if(item.status==='running'){item.status='failed';item.detail=full.error;}
    await persist(full);
  }
}
