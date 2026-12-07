import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {RUNS} from '../src/paths.mjs';
import {writeEvidenceReport} from '../src/report.mjs';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aUAAAAABJRU5ErkJggg==','base64');
async function temporaryRun(t){
  await fs.mkdir(RUNS,{recursive:true});
  const root=await fs.realpath(RUNS);
  const directory=await fs.mkdtemp(path.join(root,'report-test-'));
  await fs.mkdir(path.join(directory,'artifacts'));
  t.after(async()=>{
    const resolved=await fs.realpath(directory);
    const relative=path.relative(root,resolved);
    assert.equal(resolved,directory);
    assert.ok(relative.startsWith('report-test-')&&!relative.includes(path.sep)&&!path.isAbsolute(relative));
    await fs.rm(resolved,{recursive:true,force:true});
  });
  return directory;
}
function record(){
  const phase={passed:true,checks:[{name:'分页检查',passed:true,detail:'与独立数据一致'}],screenshots:[]};
  return {
    id:'report-run',caseId:'inventory-filter-pagination',caseTitle:'筛选后翻页',mode:'reference',status:'passed',
    startedAt:'2026-10-22T08:00:00.000Z',finishedAt:'2026-10-22T08:01:00.000Z',description:'筛选后翻页异常',summary:'参考流程验证',
    steps:[{id:'validate',title:'独立验收',status:'passed',detail:'已完成'}],
    baseline:{passed:false,checks:[{name:'筛选翻页',passed:false,kind:'assertion',code:'RECORD_MISMATCH',detail:'记录不符'}],screenshots:[]},
    validation:structuredClone(phase),heldout:structuredClone(phase),
    patch:{diff:'--- a/app.js\n+++ b/app.js\n- broken\n+ fixed',explanation:'修复条件传递',source:'developer-reference'},
    integrity:{protectedFilesUnchanged:true,protectedFileCount:15,baselineScriptHash:'a'.repeat(64),patchedScriptHash:'b'.repeat(64)},
  };
}
async function readReports(directory){return {html:await fs.readFile(path.join(directory,'report.html'),'utf8'),json:JSON.parse(await fs.readFile(path.join(directory,'report.json'),'utf8'))};}

test('Portable report escapes source and text, embeds actual PNG bytes, and stays script-free',async t=>{
  const directory=await temporaryRun(t);
  await fs.writeFile(path.join(directory,'artifacts','before.png'),png);
  const value=record();
  value.caseTitle='<img src=x onerror="alert(1)">';
  value.description='</dd><script>alert("description")</script>';
  value.patch.diff='</pre><script>alert("diff")</script> & "quote"';
  value.baseline.screenshots=[{name:'"><svg onload=alert(1)>',url:'/api/runs/report-run/artifacts/before.png'}];
  value.validation.screenshots=[{name:'after',file:'artifacts/before.png'}];
  value.heldout.screenshots=[{name:'heldout',filename:'before.png'}];
  assert.deepEqual(await writeEvidenceReport(value,directory),{html:'report.html',json:'report.json'});
  const {html,json}=await readReports(directory);
  assert.ok(html.includes('&lt;script&gt;alert(&quot;diff&quot;)&lt;/script&gt;'));
  assert.ok(!/<script\b/i.test(html));
  assert.ok(!/<svg\b/i.test(html));
  assert.equal((html.match(/src="data:image\/png;base64,/g)||[]).length,3);
  assert.ok(html.includes(png.toString('base64')));
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('@media print'));
  assert.ok(html.includes('不计入模型自动修复成绩'));
  assert.equal(json.modelRepairAccepted,false);
  assert.deepEqual(json.baseline.screenshots[0],{name:'"><svg onload=alert(1)>',available:true,file:'artifacts/before.png'});
});

test('Report projection removes configuration, local paths, local service URLs and credential-like strings',async t=>{
  const directory=await temporaryRun(t);
  const value=record();
  value.fixtureUrl='http://127.0.0.1:45678';
  value.modelConfig={apiKey:'should-not-be-exported'};
  value.workspaceDir=directory;
  value.error=`Failed: "${directory}"; C:\\Users\\somebody\\private.txt; /home/person/private.txt; ${value.fixtureUrl}/private`;
  value.patch.explanation='Bearer never-export-this-token and sk-secret_123456789012345';
  value.validation.checks[0].evidence={expectedIds:['SP-1'],actualIds:['SP-2'],path:'C:\\private.txt',fixtureUrl:value.fixtureUrl,apiKey:'must-not-be-exported'};
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  const exported=JSON.stringify(json);
  for(const forbidden of ['should-not-be-exported','must-not-be-exported','private.txt','127.0.0.1','never-export-this-token','sk-secret_123456789012345']){
    assert.ok(!exported.includes(forbidden),forbidden);
    assert.ok(!html.includes(forbidden),forbidden);
  }
  assert.ok(!Object.hasOwn(json,'fixtureUrl'));
  assert.ok(!Object.hasOwn(json,'modelConfig'));
  assert.deepEqual(json.validation.checks[0].evidence,{expectedIds:['SP-1'],actualIds:['SP-2']});
});

test('out-of-order request evidence preserves the response sequence without exporting arbitrary URLs',async t=>{
  const directory=await temporaryRun(t);
  const value=record();
  value.baseline.checks[0].observedRequests=[
    {requestPath:'/api/tickets?status=resolved',status:200},
    {requestPath:'/api/tickets?status=open',status:200},
    {requestPath:'/api/tickets?status=open&secret=hidden-value',status:200},
    {requestPath:'https://example.invalid/private',status:200},
  ];
  await writeEvidenceReport(value,directory);
  const {json,html}=await readReports(directory);
  assert.deepEqual(json.baseline.checks[0].observedRequests,value.baseline.checks[0].observedRequests.slice(0,2));
  assert.ok(html.indexOf('status=resolved')<html.indexOf('status=open'));
  assert.ok(!html.includes('hidden-value'));
});

test('Traversal, encoded paths, absolute paths, another run, non-PNG and forged PNG are not read',async t=>{
  const directory=await temporaryRun(t);
  const otherPng=Buffer.concat([png,Buffer.from('OUTSIDE_FILE_CANARY')]);
  await fs.writeFile(path.join(directory,'outside.png'),otherPng);
  await fs.writeFile(path.join(directory,'artifacts','forged.png'),'<svg onload="alert(1)"></svg>');
  await fs.writeFile(path.join(directory,'artifacts','.env'),'DO_NOT_READ_ENV');
  const value=record();
  value.baseline.screenshots=[
    {name:'traversal',file:'../outside.png'},
    {name:'nested traversal',file:'artifacts/../outside.png'},
    {name:'encoded traversal',url:'/api/runs/report-run/artifacts/%2e%2e%2foutside.png'},
    {name:'absolute',path:path.join(directory,'outside.png')},
    {name:'different run',url:'/api/runs/another-run/artifacts/outside.png'},
    {name:'environment',file:'.env'},
    {name:'forged PNG',file:'forged.png'},
    {name:'device',file:'CON.png'},
  ];
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  assert.ok(json.baseline.screenshots.every(item=>item.available===false));
  assert.ok(!html.includes('src="data:'));
  assert.ok(!html.includes(otherPng.toString('base64')));
  assert.ok(!JSON.stringify(json).includes(directory));
  assert.ok(!JSON.stringify(json).includes('../'));
  assert.ok(!html.includes('DO_NOT_READ_ENV'));
});

test('Negative-control rejection is labeled separately and never becomes a model repair score',async t=>{
  const directory=await temporaryRun(t);
  const value=record();
  value.mode='negative-control';value.status='failed';value.expectedRejection=true;
  value.source=value.patch.source='overfit-negative-control';
  value.heldout.passed=false;value.heldout.checks[0].passed=false;
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  assert.equal(json.resultLabel,'反例已被验收拒绝');
  assert.equal(json.expectedRejection,true);
  assert.equal(json.modelRepairAccepted,false);
  assert.ok(html.includes('不计入模型修复成绩'));
});

test('Replay metadata and institution model parameters are exported through explicit safe fields only',async t=>{
  const directory=await temporaryRun(t);
  const value=record();
  value.heldoutDataset={seed:'replay_seed_20261022',sha256:'C'.repeat(64),records:31,path:'C:\\private\\heldout.json',items:[{secret:'must-not-export-raw-items'}]};
  value.modelInfo={name:'Qwen3.8-Flash-Next',maxTokens:4096,timeoutSeconds:120,disableThinking:true,temperature:0,topP:0.8,outputFormat:'javascript',source:'institution-provided',apiKey:'must-not-export-key',baseURL:'http://192.0.2.123:9999/private'};
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  assert.deepEqual(json.heldoutDataset,{seed:'replay_seed_20261022',sha256:'c'.repeat(64),records:31});
  assert.deepEqual(json.modelInfo,{name:'Qwen3.8-Flash-Next',maxTokens:4096,timeoutSeconds:120,disableThinking:true,temperature:0,topP:0.8,outputFormat:'javascript',source:'institution-provided'});
  assert.ok(html.includes('Qwen3.8-Flash-Next'));
  assert.ok(html.includes('replay_seed_20261022'));
  assert.ok(html.includes('4096 tokens'));
  assert.ok(html.includes('<dt>Temperature</dt><dd>0</dd>'));
  assert.ok(html.includes('<dt>Top P</dt><dd>0.8</dd>'));
  assert.ok(html.includes('<dt>输出格式</dt><dd>完整源码（javascript）</dd>'));
  for(const forbidden of ['must-not-export-raw-items','must-not-export-key','192.0.2.123']){
    assert.ok(!JSON.stringify(json).includes(forbidden));assert.ok(!html.includes(forbidden));
  }
});

test('Malformed replay and model metadata cannot smuggle addresses, source credentials or raw records',async t=>{
  const directory=await temporaryRun(t);
  const value=record();
  value.heldoutDataset={seed:'../private',hash:'not-a-hash',records:[{apiKey:'raw-record-secret'}]};
  value.modelInfo={name:'Qwen/http://192.0.2.123',maxTokens:'4096',timeoutSeconds:-1,disableThinking:'true',temperature:'0',topP:Infinity,outputFormat:'http://192.0.2.123/key',source:'http://192.0.2.123/key'};
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  assert.deepEqual(json.heldoutDataset,{seed:null,sha256:null,records:null});
  assert.deepEqual(json.modelInfo,{name:'[模型名称未提供]',maxTokens:null,timeoutSeconds:null,disableThinking:null,temperature:null,topP:null,outputFormat:null,source:'unspecified'});
  assert.ok(!JSON.stringify(json).includes('192.0.2.123'));
  assert.ok(!html.includes('raw-record-secret'));
});

test('sampling export rejects non-finite and out-of-range values and does not invent legacy metadata',async t=>{
  const directory=await temporaryRun(t);
  for(const [temperature,topP] of [[NaN,NaN],[Infinity,Infinity],[-0.1,0],[2.1,1.1],[undefined,undefined]]) {
    const value=record();value.modelInfo={name:'Qwen-test',temperature,topP};
    await writeEvidenceReport(value,directory);
    const {json,html}=await readReports(directory);
    assert.equal(json.modelInfo.temperature,null);
    assert.equal(json.modelInfo.topP,null);
    assert.equal(json.modelInfo.outputFormat,null);
    assert.ok(html.includes('<dt>Temperature</dt><dd>未提供</dd>'));
    assert.ok(html.includes('<dt>Top P</dt><dd>未提供</dd>'));
  }
});

test('report output format is an explicit enum and legacy absence remains unavailable',async t=>{
  const directory=await temporaryRun(t);
  for(const outputFormat of ['edits','javascript',undefined,null,'JAVASCRIPT','edits<script>',{}]) {
    const value=record();value.modelInfo={name:'Qwen-test',outputFormat};
    await writeEvidenceReport(value,directory);
    const {json,html}=await readReports(directory);
    assert.equal(json.modelInfo.outputFormat,['edits','javascript'].includes(outputFormat)?outputFormat:null);
    if(outputFormat==='edits') assert.ok(html.includes('<dt>输出格式</dt><dd>精确编辑（edits）</dd>'));
    else if(outputFormat==='javascript') assert.ok(html.includes('<dt>输出格式</dt><dd>完整源码（javascript）</dd>'));
    else assert.ok(html.includes('<dt>输出格式</dt><dd>未提供</dd>'));
  }
});

test('Model acceptance needs both independent phases and intact protected files',async t=>{
  const directory=await temporaryRun(t);
  const value=record();value.mode='model';value.patch.source='openjiuwen-model';
  value.heldout=null;
  await writeEvidenceReport(value,directory);
  assert.equal((await readReports(directory)).json.modelRepairAccepted,false);
  value.heldout={passed:true,checks:[{passed:true,name:'隐藏检查'}],screenshots:[]};
  await writeEvidenceReport(value,directory);
  assert.equal((await readReports(directory)).json.modelRepairAccepted,true);
  value.heldout.checks=[];
  await writeEvidenceReport(value,directory);
  assert.equal((await readReports(directory)).json.modelRepairAccepted,false);
  value.heldout.checks=[{name:'隐藏检查',passed:true}];
  value.integrity.protectedFilesUnchanged=false;
  await writeEvidenceReport(value,directory);
  assert.equal((await readReports(directory)).json.modelRepairAccepted,false);
});

test('Symlinked screenshots are refused even when their name ends with PNG',async t=>{
  const directory=await temporaryRun(t);
  const target=path.join(directory,'outside.png');
  await fs.writeFile(target,png);
  try{await fs.symlink(target,path.join(directory,'artifacts','linked.png'),'file');}
  catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.skip('This Windows account cannot create symlinks.');return;}throw error;}
  const value=record();value.baseline.screenshots=[{name:'symlink',file:'linked.png'}];
  await writeEvidenceReport(value,directory);
  assert.equal((await readReports(directory)).json.baseline.screenshots[0].available,false);
});

test('Runs root and symlinked report destinations cannot be overwritten',async t=>{
  await assert.rejects(writeEvidenceReport(record(),RUNS),/real child directory/);
  const directory=await temporaryRun(t);
  const target=path.join(directory,'untouched.txt');
  await fs.writeFile(target,'DO_NOT_OVERWRITE');
  try{await fs.symlink(target,path.join(directory,'report.html'),'file');}
  catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.skip('This Windows account cannot create symlinks.');return;}throw error;}
  await assert.rejects(writeEvidenceReport(record(),directory),/unsafe/);
  assert.equal(await fs.readFile(target,'utf8'),'DO_NOT_OVERWRITE');
});

test('Round evidence preserves early public and syntax failures when a later candidate passes',async t=>{
  const directory=await temporaryRun(t);
  const value=record();value.mode='model';value.patch.source='openjiuwen-model';
  value.attempts=[
    {number:1,status:'failed',patch:{diff:'- first broken\n+ still broken',explanation:'第一轮仍丢失分类',source:'openjiuwen-model'},syntax:{checked:true,passed:true},validation:{passed:false,checks:[{name:'筛选翻页',passed:false,detail:'第一轮公开断言失败'}],screenshots:[]},startedAt:value.startedAt,finishedAt:value.finishedAt,durationMs:1020},
    {number:2,status:'error',patch:{diff:'- old\n+ syntax problem',explanation:'第二轮语法失败',source:'openjiuwen-model'},syntax:{checked:true,passed:false,error:'语法检查未通过'},error:'本轮停止',durationMs:540},
    {number:3,status:'passed',patch:structuredClone(value.patch),syntax:{checked:true,passed:true},validation:structuredClone(value.validation),durationMs:2000},
  ];
  await writeEvidenceReport(value,directory);
  let result=await readReports(directory);
  assert.deepEqual(result.json.attempts.map(item=>item.status),['failed','error','passed']);
  assert.deepEqual(result.json.attempts.map(item=>item.publicValidationPassed),[false,false,true]);
  assert.equal(result.json.attempts[0].validation.checks[0].passed,false);
  assert.equal(result.json.attempts[1].syntax.passed,false);
  assert.equal(result.json.modelRepairAccepted,true);
  assert.ok(result.html.includes('第 1 轮 · 公开验收未通过'));
  assert.ok(result.html.includes('第 2 轮 · 语法检查未通过'));
  assert.ok(result.html.includes('第 3 轮 · 公开验收通过'));
  assert.ok(result.html.includes('第一轮公开断言失败'));
  value.status='failed';value.heldout.passed=false;value.heldout.checks[0].passed=false;
  await writeEvidenceReport(value,directory);
  result=await readReports(directory);
  assert.equal(result.json.attempts[2].publicValidationPassed,true);
  assert.equal(result.json.modelRepairAccepted,false);
  assert.equal(result.json.resultLabel,'模型候选尚未通过完整验收');
});

test('Attempt projection whitelists fields, redacts diagnostics, escapes HTML and embeds only safe public screenshots',async t=>{
  const directory=await temporaryRun(t);
  await fs.writeFile(path.join(directory,'artifacts','after-1-office-page-2.png'),png);
  const value=record();value.mode='model';value.status='failed';
  value.attempts=[{
    number:1,status:'failed',durationMs:1280,startedAt:value.startedAt,finishedAt:value.finishedAt,
    patch:{diff:'</pre><script>alert("round-diff")</script>',explanation:'<img src=x onerror="round-explanation">',source:'openjiuwen-model',content:'UNEXPORTED_FULL_SOURCE'},
    syntax:{checked:true,passed:true,error:'C:\\private\\round.txt; http://192.168.1.50:8080/private; Bearer never-export-this-token',command:'UNEXPORTED_COMMAND'},
    validation:{passed:false,checks:[{name:'<svg onload="round-check">',passed:false,detail:'公开数据不匹配',evidence:{actualIds:['PUBLIC-1'],apiKey:'UNEXPORTED_EVIDENCE_KEY'}}],screenshots:[{name:'公开截图',url:'/api/runs/report-run/artifacts/after-1-office-page-2.png'},{name:'拒绝路径',file:'../private.png'}]},
    error:'sk-secret_123456789012345',
    apiKey:'UNEXPORTED_ATTEMPT_KEY',providerResponse:'UNEXPORTED_PROVIDER_RESPONSE',feedback:'UNEXPORTED_FEEDBACK',heldout:{items:['UNEXPORTED_HIDDEN_DATA']},
  }];
  await writeEvidenceReport(value,directory);
  const {html,json}=await readReports(directory);
  const attempt=json.attempts[0];
  assert.deepEqual(Object.keys(attempt).sort(),['number','status','patch','syntax','validation','publicValidationPassed','error','startedAt','finishedAt','durationMs'].sort());
  assert.deepEqual(Object.keys(attempt.patch).sort(),['diff','explanation','source']);
  assert.deepEqual(Object.keys(attempt.syntax).sort(),['checked','error','passed']);
  assert.equal(attempt.validation.screenshots[0].available,true);
  assert.equal(attempt.validation.screenshots[1].available,false);
  assert.ok(html.includes(png.toString('base64')));
  assert.ok(html.includes('&lt;script&gt;alert(&quot;round-diff&quot;)&lt;/script&gt;'));
  assert.ok(!/<script\b|<svg\b/i.test(html));
  for(const forbidden of ['UNEXPORTED_','private/round.txt','round.txt','192.168.1.50','never-export-this-token','sk-secret_123456789012345']){
    assert.ok(!JSON.stringify(json).includes(forbidden),forbidden);
    assert.ok(!html.includes(forbidden),forbidden);
  }
  assert.deepEqual(attempt.validation.checks[0].evidence,{actualIds:['PUBLIC-1']});
});

test('Malformed or non-model attempt history cannot imply success or silently hide extra rounds',async t=>{
  const directory=await temporaryRun(t);
  const value=record();value.mode='model';value.status='failed';
  value.attempts=[{number:'<img>',status:'passed',patch:{source:'http://192.168.1.50/key'},syntax:{checked:true,passed:true},validation:{passed:true,checks:[],screenshots:[]},durationMs:-1}];
  await writeEvidenceReport(value,directory);
  let result=await readReports(directory);
  assert.equal(result.json.attempts[0].number,null);
  assert.equal(result.json.attempts[0].patch.source,'unknown');
  assert.equal(result.json.attempts[0].durationMs,null);
  assert.equal(result.json.attempts[0].publicValidationPassed,false);
  assert.equal(result.json.modelRepairAccepted,false);
  value.attempts=Array.from({length:4},(_,index)=>({number:index+1,status:'failed'}));
  await assert.rejects(writeEvidenceReport(value,directory),/three-round limit/);
  value.mode='reference';
  await writeEvidenceReport(value,directory);
  result=await readReports(directory);
  assert.deepEqual(result.json.attempts,[]);
  assert.equal(result.json.modelRepairAccepted,false);
});
