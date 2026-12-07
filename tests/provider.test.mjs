import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import {RUNS} from '../src/paths.mjs';
import {modelHealth,modelBudgetHealth,modelProcessTimeoutMs,readRepairProcess,safeBridgeError} from '../src/provider.mjs';

function fakeChild() {
  const child=new EventEmitter();
  child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.stdin=new EventEmitter();
  child.stdin.end=value=>{child.input=value;};
  child.kill=()=>{child.killed=true;return true;};
  return child;
}

async function ownBudgetDirectory(t) {
  await fs.mkdir(RUNS,{recursive:true});
  const runsRoot=await fs.realpath(RUNS);
  const directory=await fs.mkdtemp(path.join(runsRoot,'.provider-budget-test-'));
  t.after(async()=>{
    const target=await fs.realpath(directory);
    assert.equal(path.dirname(target),runsRoot);
    assert.ok(path.basename(target).startsWith('.provider-budget-test-'));
    assert.equal(target,directory);
    await fs.rm(target,{recursive:true});
  });
  return directory;
}

const configuredEnvironment={WENXIU_MODEL_COST_MODE:'provided',WENXIU_MODEL_BASE_URL:'http://192.168.50.20:3001/v1',WENXIU_MODEL_API_KEY:'offline-only-placeholder',WENXIU_MODEL_NAME:'Qwen-test',WENXIU_MODEL_ATTEMPT_LIMIT:'30'};

test('parent process allows the validated model timeout plus thirty seconds',()=>{
  assert.equal(modelProcessTimeoutMs({}),150000);
  for(const seconds of ['0.5','120','240','300']) assert.equal(modelProcessTimeoutMs({WENXIU_MODEL_TIMEOUT_SECONDS:seconds}),(Number(seconds)+30)*1000);
  for(const value of ['','0','-1','300.01','301','NaN','Infinity','0x10','120oops']) assert.throws(()=>modelProcessTimeoutMs({WENXIU_MODEL_TIMEOUT_SECONDS:value}),{code:'MODEL_TIMEOUT_INVALID'});
  const diagnostic='Invalid model generation settings: max_tokens must be 1..8192, timeout_seconds must be 0..300, and disable_thinking must be true or false.';
  assert.match(safeBridgeError(JSON.stringify({error:diagnostic}),2),/模型参数超出支持范围/);
});

test('health exposes usage and disables exhausted budgets without connection information',async(t)=>{
  const directory=await ownBudgetDirectory(t);
  await fs.writeFile(path.join(directory,'5.txt'),'historical reservation');
  const options={env:configuredEnvironment,budgetDirectory:directory,checkJiuwen:async()=>true};
  const health=await modelHealth(options);
  assert.deepEqual(health.budget,{available:true,used:5,limit:30,remaining:25,exhausted:false});
  assert.equal(health.canGenerateRepair,true);
  const exhausted=await modelHealth({...options,env:{...configuredEnvironment,WENXIU_MODEL_ATTEMPT_LIMIT:'5'}});
  assert.equal(exhausted.modelConfigured,true);
  assert.equal(exhausted.canGenerateRepair,false);
  assert.deepEqual(exhausted.budget,{available:true,used:5,limit:5,remaining:0,exhausted:true});
  for(const value of [configuredEnvironment.WENXIU_MODEL_BASE_URL,configuredEnvironment.WENXIU_MODEL_API_KEY,configuredEnvironment.WENXIU_MODEL_NAME,directory,'historical reservation']) assert.ok(!JSON.stringify(health).includes(value));
});

test('budget configuration and storage errors fail closed with static public diagnostics',async(t)=>{
  const directory=await ownBudgetDirectory(t);
  const invalid=await modelBudgetHealth({env:{WENXIU_MODEL_ATTEMPT_LIMIT:'101'},directory});
  assert.deepEqual(invalid,{available:false,used:null,limit:null,remaining:0,exhausted:false,error:'MODEL_ATTEMPT_LIMIT_INVALID'});
  const blocked=path.join(directory,'blocked');
  await fs.writeFile(blocked,'private contents must not be read');
  const health=await modelHealth({env:configuredEnvironment,budgetDirectory:blocked,checkJiuwen:async()=>true});
  assert.deepEqual(health.budget,{available:false,used:null,limit:30,remaining:0,exhausted:false,error:'MODEL_BUDGET_UNAVAILABLE'});
  assert.equal(health.canGenerateRepair,false);
  assert.ok(!JSON.stringify(health).includes(blocked));
});

test('health still requires valid configuration and installed SDK when budget is available',async(t)=>{
  const directory=await ownBudgetDirectory(t);
  const noConfig=await modelHealth({env:{},budgetDirectory:directory,checkJiuwen:async()=>true});
  assert.equal(noConfig.canGenerateRepair,false);
  assert.equal(noConfig.budget.remaining,5);
  const noSdk=await modelHealth({env:configuredEnvironment,budgetDirectory:directory,checkJiuwen:async()=>{throw new Error('private probe error');}});
  assert.equal(noSdk.jiuwenAvailable,false);
  assert.equal(noSdk.canGenerateRepair,false);
  assert.ok(!JSON.stringify(noSdk).includes('private probe error'));
});

test('Bridge stdout preserves complete Chinese source when UTF-8 is byte-split',async()=>{
  const child=fakeChild();
  const input={task:'修复办公分类'};
  const result={file:'app.js',content:'const title = "办公分类 🔎";',explanation:'翻页时保留筛选条件。'};
  const pending=readRepairProcess(child,input);
  for(const byte of Buffer.from(JSON.stringify(result))) child.stdout.emit('data',Buffer.from([byte]));
  child.emit('close',0);
  assert.deepEqual(await pending,result);
  assert.deepEqual(JSON.parse(child.input),input);
});

test('bundle bridge accepts only approved changed files and provides a safe retry diagnostic',async()=>{
  const input={editablePaths:['app.js','request-state.js']};
  const valid={files:[{path:'request-state.js',content:'const version = 2;'}],explanation:'更新请求代次'};
  for(const result of [valid,{...valid,files:[...valid.files,{path:'index.html',content:'<p>坏</p>'}]}]) {
    const child=fakeChild();
    const pending=readRepairProcess(child,input);
    child.stdout.emit('data',Buffer.from(JSON.stringify(result)));
    child.emit('close',0);
    if(result===valid) assert.deepEqual(await pending,valid);
    else await assert.rejects(pending,{code:'CANDIDATE_FORMAT_ERROR'});
  }
  const child=fakeChild();
  const pending=readRepairProcess(child,input);
  child.stderr.emit('data',Buffer.from(JSON.stringify({error:'Bundle proposal is invalid; no patch was accepted.'})));
  child.emit('close',2);
  await assert.rejects(pending,{code:'CANDIDATE_FORMAT_ERROR'});
});

test('bundle diagnostics expose only fixed reasons and remain retryable',async()=>{
  const child=fakeChild();
  const pending=readRepairProcess(child,{editablePaths:['app.js','request-state.js']});
  const prefix='Bundle proposal is invalid; no patch was accepted.';
  child.stderr.emit('data',Buffer.from(JSON.stringify({error:prefix+' [SOURCE_MATCH]'})));
  child.emit('close',2);
  await assert.rejects(pending,error=>error.code==='CANDIDATE_FORMAT_ERROR'&&error.message.includes('唯一匹配'));
  const unknown=JSON.stringify({error:prefix+' [SOURCE_MATCH] arbitrary provider content'});
  assert.equal(safeBridgeError(unknown,2),safeBridgeError('',2));
});

test('Only known bridge diagnostics produce specific fixed messages',()=>{
  for(const message of ['Edit old and new must both be text or line arrays.','Edit lines must be strings without embedded line endings.','Line-array edits require uniform source line endings.']) {
    assert.notEqual(safeBridgeError(JSON.stringify({error:message}),2),safeBridgeError('',2));
    assert.equal(safeBridgeError(JSON.stringify({error:message+' unexpected provider details'}),2),safeBridgeError('',2));
  }
  assert.match(safeBridgeError(JSON.stringify({error:'Model produced no code change; repair remains unverified.'}),2),/没有修改代码/);
  assert.match(safeBridgeError(JSON.stringify({error:'Expected openjiuwen==0.1.19.post2; found 0.1.0. Reinstall agent/requirements.txt.'}),2),/版本与桥接器要求不一致/);
  assert.match(safeBridgeError(JSON.stringify({error:'Missing environment configuration: WENXIU_MODEL_API_KEY, WENXIU_MODEL_NAME'}),2),/缺少必需的环境变量/);
});

test('sampling configuration diagnostics map only the exact trusted message',()=>{
  const diagnostic='Invalid model sampling settings: temperature must be 0..2 and top_p must be greater than 0 and at most 1.';
  const expected='模型采样参数无效：temperature 必须为 0 至 2，top_p 必须大于 0 且不超过 1。';
  assert.equal(safeBridgeError(JSON.stringify({error:diagnostic}),2),expected);
  assert.equal(safeBridgeError(JSON.stringify({error:diagnostic+' private-provider-detail'}),2),safeBridgeError('',2));
  assert.equal(safeBridgeError(JSON.stringify({error:diagnostic,detail:'private-provider-detail'}),2),safeBridgeError('',2));
});

test('output format configuration and candidate errors use fixed, exact diagnostics',()=>{
  const entries=[
    ['Invalid model output format: expected edits or javascript.','模型输出格式配置无效，只允许 edits 或 javascript。'],
    ['JavaScript output must be plain source or one complete javascript code fence.','模型输出需为纯 JavaScript 源码或一个完整 JavaScript 代码围栏，补丁未被接受。'],
  ];
  for(const [diagnostic,expected] of entries) {
    assert.equal(safeBridgeError(JSON.stringify({error:diagnostic}),2),expected);
    assert.equal(safeBridgeError(JSON.stringify({error:diagnostic+' private-provider-detail'}),2),safeBridgeError('',2));
    assert.equal(safeBridgeError(JSON.stringify({error:diagnostic,detail:'private-provider-detail'}),2),safeBridgeError('',2));
  }
});

test('Unknown, extended, malformed and oversized stderr cannot echo credentials',()=>{
  const secret='sk-test-must-never-be-echoed';
  const fallback=safeBridgeError('',2);
  const raw=[
    JSON.stringify({error:secret}),
    JSON.stringify({error:'Model produced no code change; repair remains unverified.',details:secret}),
    JSON.stringify({error:`Model produced no code change; repair remains unverified. ${secret}`}),
    `warning ${secret}\n${JSON.stringify({error:'Model produced no code change; repair remains unverified.'})}`,
    JSON.stringify({error:secret.repeat(1000)}),
    JSON.stringify([{error:secret}]),
  ];
  for(const value of raw) {
    const message=safeBridgeError(value,2);
    assert.equal(message,fallback);
    assert.ok(!message.includes(secret));
  }
  const known=JSON.stringify({error:'Model produced no code change; repair remains unverified.'});
  assert.equal(safeBridgeError(known,1),fallback);
  assert.equal(safeBridgeError(known,2,{truncated:true}),fallback);
});

test('Nonzero bridge exit uses safe diagnostic, while stderr overflow stays generic',async()=>{
  const child=fakeChild();
  const pending=readRepairProcess(child,{});
  child.stderr.emit('data',Buffer.from(JSON.stringify({error:'Model request timed out; no patch was accepted.'})));
  child.emit('close',2);
  await assert.rejects(pending,/模型请求超时/);
  const noisy=fakeChild();
  const noisyPending=readRepairProcess(noisy,{});
  noisy.stderr.emit('data',Buffer.alloc(9000,120));
  noisy.stderr.emit('data',Buffer.from(JSON.stringify({error:'Model request timed out; no patch was accepted.'})));
  noisy.emit('close',2);
  await assert.rejects(noisyPending,error=>error.message===safeBridgeError('',2));
});

test('Invalid model JSON and process errors never expose their raw contents',async()=>{
  const secret='sk-test-must-never-be-echoed';
  const malformed=fakeChild();
  const pending=readRepairProcess(malformed,{});
  malformed.stdout.emit('data',Buffer.from(secret));malformed.emit('close',0);
  await assert.rejects(pending,error=>error.message.includes('补丁格式无效')&&!error.message.includes(secret));
  const broken=fakeChild();
  const brokenPending=readRepairProcess(broken,{});
  broken.emit('error',new Error(secret));
  await assert.rejects(brokenPending,error=>error.message.includes('无法启动')&&!error.message.includes(secret));
  assert.equal(broken.killed,true);
});

test('Oversized stdout kills the process and stdin failures are handled',async()=>{
  const huge=fakeChild();const hugePending=readRepairProcess(huge,{});
  huge.stdout.emit('data',Buffer.alloc(512001,120));
  await assert.rejects(hugePending,/超过大小限制/);
  assert.equal(huge.killed,true);
  const early=fakeChild();const earlyPending=readRepairProcess(early,{});
  early.stdin.emit('error',new Error('EPIPE'));
  await assert.rejects(earlyPending,/无法向修复进程发送/);
  assert.equal(early.killed,true);
});
