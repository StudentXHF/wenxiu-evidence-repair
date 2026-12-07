import path from 'node:path';
import fs from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {ROOT} from './paths.mjs';
import {modelAttemptLimit,readModelBudget,reserveModelAttempt} from './model-budget.mjs';
import {invalidBundleMessage,readCandidateBundle} from './candidate-bundle.mjs';
export const python=process.env.WENXIU_PYTHON || path.join(ROOT,'.venv',...(process.platform==='win32'?['Scripts','python.exe']:['bin','python']));
export function bundleModelOutputFormat(env=process.env) {
  const format=String(env.WENXIU_BUNDLE_OUTPUT_FORMAT??'edits').trim();
  return format==='edits'?'bundle-edits':format==='source-blocks'?'bundle-source':null;
}
export function modelProcessTimeoutMs(env=process.env) {
  const raw=env.WENXIU_MODEL_TIMEOUT_SECONDS===undefined?'120':String(env.WENXIU_MODEL_TIMEOUT_SECONDS).trim();
  const seconds=Number(raw);
  if(!/^\+?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)||!Number.isFinite(seconds)||seconds<=0||seconds>300) {
    const error=new Error('模型请求超时配置无效，必须大于 0 且不超过 300 秒。');
    error.code='MODEL_TIMEOUT_INVALID';throw error;
  }
  return (seconds+30)*1000;
}
export function modelConfiguration(env=process.env) {
  const costMode=['free','local','provided'].includes(env.WENXIU_MODEL_COST_MODE)?env.WENXIU_MODEL_COST_MODE:'unset';
  let endpointAllowed=false;
  try {
    const url=new URL(env.WENXIU_MODEL_BASE_URL);
    const clean=!(url.username||url.password||url.search||url.hash);
    const ip=url.hostname.split('.').map(Number);
    const privateIPv4=/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)&&ip.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&(ip[0]===10||(ip[0]===172&&ip[1]>=16&&ip[1]<=31)||(ip[0]===192&&ip[1]===168));
    endpointAllowed=clean&&(costMode==='free'?url.protocol==='https:':costMode==='provided'?['http:','https:'].includes(url.protocol)&&privateIPv4:costMode==='local'&&['http:','https:'].includes(url.protocol)&&['127.0.0.1','localhost','[::1]'].includes(url.hostname));
  } catch {}
  return {costMode,modelConfigured:Boolean(endpointAllowed&&env.WENXIU_MODEL_API_KEY&&env.WENXIU_MODEL_NAME)};
}
const MAX_STDOUT_BYTES=512000;
const MAX_STDERR_BYTES=8192;
const GENERIC_BRIDGE_ERROR='openJiuwen 修复进程失败，请检查模型服务配置及依赖；原始错误内容未公开。';
const knownBridgeErrors=new Map([
  ['Bundle proposal is invalid; no patch was accepted.',invalidBundleMessage],
  ['Invalid bundle output format: expected edits or source-blocks.','多文件输出格式配置无效。'],
  ['JSON contains duplicate object keys.','模型返回了重复 JSON 字段，补丁未被接受。'],
  ['JSON must not contain NaN or Infinity.','模型返回了不合法的 JSON 数值，补丁未被接受。'],
  ['Expected valid JSON; Markdown and trailing text are not accepted.','模型没有返回严格 JSON，请重试或调整所选模型。'],
  ['Model output must contain exactly file, content and explanation.','模型输出缺少规定字段或包含多余字段，补丁未被接受。'],
  ['Model attempted to change a file outside app.js.','模型试图修改允许范围以外的文件，补丁未被接受。'],
  ['Model output source is empty, invalid or too large.','模型返回的代码为空、无效或过长，补丁未被接受。'],
  ['Model output is not a plain JavaScript source file.','模型返回的内容不是纯 JavaScript 源文件，补丁未被接受。'],
  ['Model output requires a concise non-empty explanation.','模型未提供有效的修复说明，补丁未被接受。'],
  ['Model produced no code change; repair remains unverified.','模型没有修改代码，本次未产生修复。'],
  ['Model proposal must contain exactly file, edits and explanation.','模型编辑提案字段不符合约定，补丁未被接受。'],
  ['Model proposal requires between 1 and 5 edits.','模型需提交 1 至 5 处精确编辑，补丁未被接受。'],
  ['Each edit requires exactly old and new.','模型编辑缺少原文或替换文本，补丁未被接受。'],
  ['Edit old must be non-empty text and new must be text.','模型编辑文本格式不正确，补丁未被接受。'],
  ['Edit old and new must both be text or line arrays.','模型编辑须同时使用文本或逐行数组，补丁未被接受。'],
  ['Edit lines must be strings without embedded line endings.','模型编辑数组每项须为不含换行的一行源码，补丁未被接受。'],
  ['Line-array edits require uniform source line endings.','原源码换行格式不统一，逐行编辑未被接受。'],
  ['Edit text is invalid or exceeds the size limit.','模型编辑文本无效或过长，补丁未被接受。'],
  ['An edit must change its matched source text.','模型没有实际改变匹配源码，本次未产生修复。'],
  ['Each edit old must match exactly one location in the original source.','模型引用的原文不能唯一匹配源码，补丁未被接受。'],
  ['Edits must not repeat or overlap original source locations.','模型编辑存在重复或重叠，补丁未被接受。'],
  ['Original source is empty, invalid or too large.','原始源码为空、无效或过长，无法应用编辑提案。'],
  ['Invalid model generation settings: max_tokens must be 1..8192, timeout_seconds must be 0..120, and disable_thinking must be true or false.','模型参数超出支持范围，请检查 Token 上限、超时和思考模式配置。'],
  ['Invalid model generation settings: max_tokens must be 1..8192, timeout_seconds must be 0..300, and disable_thinking must be true or false.','模型参数超出支持范围，请检查 Token 上限、超时和思考模式配置。'],
  ['Invalid model sampling settings: temperature must be 0..2 and top_p must be greater than 0 and at most 1.','模型采样参数无效：temperature 必须为 0 至 2，top_p 必须大于 0 且不超过 1。'],
  ['Invalid model output format: expected edits or javascript.','模型输出格式配置无效，只允许 edits 或 javascript。'],
  ['JavaScript output must be plain source or one complete javascript code fence.','模型输出需为纯 JavaScript 源码或一个完整 JavaScript 代码围栏，补丁未被接受。'],
  ['Model request timed out; no patch was accepted.','模型请求超时，本次没有接受任何补丁。'],
  ['openJiuwen did not return a final answer; no patch was accepted.','openJiuwen 未返回最终答复，本次没有接受任何补丁。'],
  ['openJiuwen answer must be a JSON text string.','openJiuwen 答复格式不正确，本次没有接受任何补丁。'],
  ['openJiuwen is not installed in this interpreter. Run python -m pip install -r agent/requirements.txt.','当前解释器未安装 openJiuwen，请安装 agent/requirements.txt 中的依赖。'],
  ['openJiuwen dependency import failed. Install the complete pinned requirements into the selected interpreter.','openJiuwen 依赖加载失败，请按 agent/requirements.txt 修复依赖。'],
  ['WENXIU_MODEL_BASE_URL must be an HTTP(S) API base URL without embedded credentials, query or fragment.','模型服务地址格式不正确，请配置不含凭据、查询参数或片段的 HTTP(S) API 地址。'],
]);
const bundleReasons=new Map([
  ['RESPONSE_SHAPE','模型没有返回可解析的最终文本。'],
  ['MARKDOWN_WRAPPER','模型使用了 Markdown 代码围栏。'],
  ['INVALID_JSON','模型返回的文本无法解析为严格 JSON。'],
  ['FILE_SCOPE','模型指定了重复文件或超出了允许编辑的文件。'],
  ['SOURCE_MATCH','待替换的原文无法唯一匹配，或修改范围有重叠。'],
  ['SOURCE_BLOCKS','需要带有正确文件名的完整 JavaScript 代码块。'],
  ['EDIT_STRUCTURE','修改项字段、数量或内容与约定不符。'],
]);
const inputErrors=new Set([
  'Input must be a JSON object.','Input requires exactly task, files and failureEvidence.',
  'task must be a non-empty string or object.','files must contain app.js and optionally index.html.',
  'Each input file requires exactly path and content.','Only unique app.js and index.html inputs are allowed.',
  'Input source must be non-empty text.','Input source exceeds the size limit.',
  'Input must include app.js.','Input exceeds 500000 bytes.','Input must be UTF-8 encoded JSON.',
  'Bundle input requires exactly task, files, failureEvidence and editablePaths.',
  'editablePaths must contain exactly app.js and request-state.js.',
  'Bundle files must contain app.js, request-state.js and optionally index.html.',
  'Only unique app.js, request-state.js and index.html inputs are allowed in a bundle.',
  'Bundle input must include app.js and request-state.js.',
]);

// Never forward an arbitrary JSON error: bridge stderr is still untrusted.
// Only exact known messages (or narrowly matched fixed templates) map to our
// own static diagnostics. No provider text, version or exception name is echoed.
export function safeBridgeError(stderr,exitCode,{truncated=false}={}) {
  if(truncated||![2,3].includes(exitCode)||typeof stderr!=='string'||Buffer.byteLength(stderr)>MAX_STDERR_BYTES) return GENERIC_BRIDGE_ERROR;
  try {
    const value=JSON.parse(stderr.trim());
    if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).length!==1||typeof value.error!=='string') return GENERIC_BRIDGE_ERROR;
    const message=value.error;
    if(knownBridgeErrors.has(message)) return knownBridgeErrors.get(message);
    const bundleCode=/^Bundle proposal is invalid; no patch was accepted\. \[([A-Z_]+)\]$/.exec(message)?.[1];
    if(bundleReasons.has(bundleCode)) return invalidBundleMessage+bundleReasons.get(bundleCode);
    if(inputErrors.has(message)) return '修复桥接器拒绝了输入格式，请检查应用与桥接器版本是否一致。';
    if(/^Missing environment configuration: WENXIU_MODEL_(?:API_KEY|BASE_URL|NAME)(?:, WENXIU_MODEL_(?:API_KEY|BASE_URL|NAME))*$/.test(message)) return '模型配置缺少必需的环境变量，请检查 API 密钥、服务地址和模型名称。';
    if(/^Expected openjiuwen==[0-9A-Za-z.+!-]{1,64}; found [0-9A-Za-z.+!-]{1,64}\. Reinstall agent\/requirements\.txt\.$/.test(message)) return 'openJiuwen 版本与桥接器要求不一致，请按 agent/requirements.txt 安装指定版本。';
    return GENERIC_BRIDGE_ERROR;
  } catch {return GENERIC_BRIDGE_ERROR;}
}

export function readRepairProcess(child,input,{timeoutMs=150000}={}) {
  return new Promise((resolve,reject)=>{
    const output=[],diagnostics=[];
    let outputSize=0,diagnosticSize=0,diagnosticsTruncated=false,finished=false;
    const timer=setTimeout(()=>fail('模型生成超时；本次运行停止，未应用补丁。'),timeoutMs);
    function fail(message) {
      if(finished) return;
      finished=true;clearTimeout(timer);
      try {child.kill();} catch {}
      const error=new Error(message);
      if(message.startsWith(invalidBundleMessage)) error.code='CANDIDATE_FORMAT_ERROR';
      reject(error);
    }
    child.stdout.on('data',chunk=>{
      if(finished) return;
      const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      outputSize+=bytes.length;
      if(outputSize>MAX_STDOUT_BYTES) return fail('模型输出超过大小限制，补丁未被接受。');
      output.push(bytes);
    });
    child.stderr.on('data',chunk=>{
      if(finished||diagnosticsTruncated) return;
      const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      diagnosticSize+=bytes.length;
      if(diagnosticSize>MAX_STDERR_BYTES) {diagnosticsTruncated=true;diagnostics.length=0;return;}
      diagnostics.push(bytes);
    });
    child.on('error',()=>fail('无法启动 openJiuwen 修复进程，请检查本地 Python 环境。'));
    child.stdin.on('error',()=>fail('无法向修复进程发送任务，请检查本地 Python 环境。'));
    child.on('close',code=>{
      if(finished) return;
      clearTimeout(timer);
      if(code!==0) {
        let text='';
        try {text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(diagnostics));} catch {diagnosticsTruncated=true;}
        return fail(safeBridgeError(text,code,{truncated:diagnosticsTruncated}));
      }
      try {
        const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(output,outputSize));
        const repair=JSON.parse(text.trim());
        if(Array.isArray(input?.editablePaths)) readCandidateBundle(repair,input.editablePaths);
        else if(!repair||typeof repair!=='object'||Array.isArray(repair)||Object.keys(repair).sort().join(',')!=='content,explanation,file'||repair.file!=='app.js'||typeof repair.content!=='string'||repair.content.length>100000||!repair.content.trim()||typeof repair.explanation!=='string'||!repair.explanation.trim()||repair.explanation.length>8000) throw new Error();
        finished=true;resolve(repair);
      } catch {fail(Array.isArray(input?.editablePaths)?invalidBundleMessage:'模型补丁格式无效，必须返回完整 app.js 和修复说明；原始输出未公开。');}
    });
    try {child.stdin.end(JSON.stringify(input));}
    catch {fail('无法向修复进程发送任务，请检查任务数据。');}
  });
}
async function probeJiuwen() {
  let jiuwenAvailable=false;
  try {await fs.access(python); jiuwenAvailable=await new Promise(resolve=>{
    const p=spawn(python,['-c','import openjiuwen'],{windowsHide:true,stdio:'ignore'});
    p.on('error',()=>resolve(false));p.on('exit',code=>resolve(code===0));
    const timer=setTimeout(()=>{p.kill();resolve(false);},8000);timer.unref();p.on('exit',()=>clearTimeout(timer));
  });} catch {}
  return jiuwenAvailable;
}
export async function modelBudgetHealth({env=process.env,directory}={}) {
  let limit=null;
  try {
    limit=modelAttemptLimit(env);
    const configuredDirectory=directory===undefined?env.WENXIU_MODEL_BUDGET_DIRECTORY:undefined;
    const requireExisting=configuredDirectory!==undefined;
    if(requireExisting&&!path.isAbsolute(configuredDirectory)) throw new Error('Configured model ledger must use an absolute directory');
    return {available:true,...await readModelBudget({directory:configuredDirectory??directory,limit,requireExisting})};
  } catch(error) {
    return {available:false,used:null,limit,remaining:0,exhausted:false,error:error.code==='MODEL_ATTEMPT_LIMIT_INVALID'?'MODEL_ATTEMPT_LIMIT_INVALID':'MODEL_BUDGET_UNAVAILABLE'};
  }
}
export async function modelHealth({env=process.env,budgetDirectory,checkJiuwen=probeJiuwen}={}) {
  const [budget,jiuwenAvailable]=await Promise.all([
    modelBudgetHealth({env,directory:budgetDirectory}),
    Promise.resolve().then(checkJiuwen).then(Boolean,()=>false),
  ]);
  const configuration=modelConfiguration(env);
  return {...configuration,jiuwenAvailable,budget,canGenerateRepair:configuration.modelConfigured&&jiuwenAvailable&&budget.available&&!budget.exhausted};
}
export async function generateRepair(input) {
  if(input.editablePaths&&!bundleModelOutputFormat()) throw new Error('多文件输出格式配置无效。');
  const timeoutMs=modelProcessTimeoutMs();
  const health=await modelHealth();
  if(health.costMode==='unset') throw new Error('模型尚未配置：只接受免费服务、教研室提供的内网服务或本地模型。请设置 WENXIU_MODEL_COST_MODE=free/provided/local。');
  if(!health.modelConfigured) throw new Error('模型尚未配置：请在本机设置 WENXIU_MODEL_API_KEY、WENXIU_MODEL_BASE_URL、WENXIU_MODEL_NAME 后重启服务。');
  if(!health.budget.available) {
    const error=new Error(health.budget.error==='MODEL_ATTEMPT_LIMIT_INVALID'?'模型调用总额度配置无效，必须为 1 至 100 的整数。':'模型调用账本暂不可读，本次未发起请求。');
    error.code=health.budget.error;throw error;
  }
  if(health.budget.exhausted) {
    const error=new Error(`累计 ${health.budget.limit} 次模型调用额度已用尽；请核对已授权的总额度配置。`);
    error.code='MODEL_ATTEMPT_LIMIT_REACHED';throw error;
  }
  if(!health.jiuwenAvailable) throw new Error('openJiuwen 尚未安装到项目虚拟环境。请先运行安装脚本。');
  const directory=process.env.WENXIU_MODEL_BUDGET_DIRECTORY;
  await reserveModelAttempt({directory,limit:health.budget.limit,requireExisting:directory!==undefined});
  let child;
  try {child=spawn(python,[path.join(ROOT,'agent','repair_bridge.py')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONIOENCODING:'utf-8'}});}
  catch {throw new Error('无法启动 openJiuwen 修复进程，请检查本地 Python 与模型环境配置。');}
  return readRepairProcess(child,input,{timeoutMs});
}
