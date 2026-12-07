import {invalidBundleMessage,readCandidateBundle} from './candidate-bundle.mjs';

const RETRYABLE_FORMAT_ERRORS = new Set([
  '模型返回了重复 JSON 字段，补丁未被接受。',
  '模型返回了不合法的 JSON 数值，补丁未被接受。',
  '模型没有返回严格 JSON，请重试或调整所选模型。',
  '模型输出缺少规定字段或包含多余字段，补丁未被接受。',
  '模型试图修改允许范围以外的文件，补丁未被接受。',
  '模型返回的代码为空、无效或过长，补丁未被接受。',
  '模型返回的内容不是纯 JavaScript 源文件，补丁未被接受。',
  '模型输出需为纯 JavaScript 源码或一个完整 JavaScript 代码围栏，补丁未被接受。',
  '模型未提供有效的修复说明，补丁未被接受。',
  '模型没有修改代码，本次未产生修复。',
  '模型编辑提案字段不符合约定，补丁未被接受。',
  '模型需提交 1 至 5 处精确编辑，补丁未被接受。',
  '模型编辑缺少原文或替换文本，补丁未被接受。',
  '模型编辑文本格式不正确，补丁未被接受。',
  '模型编辑须同时使用文本或逐行数组，补丁未被接受。',
  '模型编辑数组每项须为不含换行的一行源码，补丁未被接受。',
  '原源码换行格式不统一，逐行编辑未被接受。',
  '模型编辑文本无效或过长，补丁未被接受。',
  '模型没有实际改变匹配源码，本次未产生修复。',
  '模型引用的原文不能唯一匹配源码，补丁未被接受。',
  '模型编辑存在重复或重叠，补丁未被接受。',
  'openJiuwen 答复格式不正确，本次没有接受任何补丁。',
  '模型补丁格式无效，必须返回完整 app.js 和修复说明；原始输出未公开。',
  invalidBundleMessage,
]);

function formatError(message) {
  const error = new Error(message);
  error.code = 'CANDIDATE_FORMAT_ERROR';
  return error;
}

export function candidateDiff(before, after, filename='app.js') {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA -= 1; endB -= 1; }
  return [`--- a/${filename}`, `+++ b/${filename}`, `@@ -${start + 1},${endA - start} +${start + 1},${endB - start} @@`,
    ...a.slice(start, endA).map((line) => `-${line}`), ...b.slice(start, endB).map((line) => `+${line}`)].join('\n');
}

export function observedFixtureRequests(entries) {
  return (Array.isArray(entries) ? entries : [])
    .filter(entry => typeof entry?.requestPath === 'string'
      && (/^\/api\/products(?:\?|$)/.test(entry.requestPath)
        || /^\/api\/tickets(?:\?status=(?:all|open|in-progress|resolved|escalated))?$/.test(entry.requestPath))
      && Number.isInteger(entry.status) && entry.status >= 100 && entry.status <= 599)
    .slice(0,10).map(entry=>({requestPath:entry.requestPath.slice(0,2048),status:entry.status}));
}

/** Explicit allowlist: never copy oracle rows, screenshots, paths or metadata. */
export function publicFeedbackChecks(result) {
  if (result?.oracleSource === 'provided') throw new Error('隐藏验收结果不得进入模型反馈。');
  return (result?.checks || []).map((check) => ({
    name: String(check.name), passed: check.passed === true,
    detail: String(check.detail || '').slice(0, 2400),
    observedRequests: observedFixtureRequests(check.observedRequests),
  }));
}

/** An incomplete, inconsistent or operational failure is never retry feedback. */
export function classifyPublicValidation(result, requiredNames) {
  const fail = (error) => ({ kind: 'execution-failure', error });
  if (!result || result.oracleSource === 'provided' || typeof result.passed !== 'boolean'
    || !Array.isArray(result.checks) || result.checks.length !== requiredNames.length) {
    return fail('公开验收结果不完整或来源不正确，停止自动修复。');
  }
  const names = new Set();
  for (const check of result.checks) {
    if (!check || !requiredNames.includes(check.name) || names.has(check.name) || typeof check.passed !== 'boolean'
      || typeof check.detail !== 'string' || check.screenshotError
      || (check.passed ? check.kind !== 'pass' : check.kind !== 'assertion')) {
      return fail('公开验收出现浏览器执行异常、未知结果或缺失证据，停止自动修复。');
    }
    names.add(check.name);
  }
  if (result.passed !== result.checks.every((check) => check.passed)) return fail('公开验收汇总与逐项结果不一致，停止自动修复。');
  return { kind: result.passed ? 'passed' : 'assertion-failure' };
}

/**
 * Bounded candidate loop. Dependencies perform I/O, but neither hidden data nor
 * reference solutions are accepted here. A successful public result returns
 * immediately; the caller may run hidden acceptance once, outside this loop.
 */
export async function runRepairLoop({
  task, originalSource, originalFiles, indexHtml, baseline, maxAttempts = 3, patchSource = 'openjiuwen-model',
  generateCandidate, saveCandidate, checkSyntax, applyCandidate, verifyPublic,
  onProgress = async () => {}, onAttempt = async () => {}, now = () => new Date(),
}) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) throw new RangeError('每次运行只允许 1 至 3 轮候选。');
  const requiredNames = baseline?.checks?.map((check) => check.name);
  if (!requiredNames?.length || new Set(requiredNames).size !== requiredNames.length) throw new Error('缺少完整且唯一的基线检查。');
  let currentSource = originalSource;
  const bundled=Array.isArray(originalFiles)&&originalFiles.length>1;
  const editablePaths=bundled?originalFiles.map(file=>file.path):null;
  let currentFiles=bundled?originalFiles:null;
  let lastPublicChecks = publicFeedbackChecks(baseline);
  let feedback = { checks: lastPublicChecks };
  const attempts = [];
  let candidate = null, patch = null, validation = null;
  const output = (passed, stopReason, error, errorCode) => ({ passed, stopReason, attempts, candidate, patch, validation, ...(error ? { error } : {}), ...(errorCode ? { errorCode } : {}) });

  for (let number = 1; number <= maxAttempts; number += 1) {
    const startedAt = now().toISOString();
    const attempt = { number, status: 'error', patch: null, syntax: { passed: false, checked: false, error: '未执行：没有有效候选。' }, startedAt };
    const finish = async () => {
      attempt.finishedAt = now().toISOString();
      attempt.durationMs = Math.max(0, Date.parse(attempt.finishedAt) - Date.parse(startedAt));
      attempts.push(attempt);
      await onAttempt(attempt, { attempts, candidate, patch, validation });
    };
    let repair;
    await onProgress({ number, maxAttempts, stage: 'generate' });
    try {
      repair = await generateCandidate({
        task,
        files: [...(bundled?currentFiles:[{ path: 'app.js', content: currentSource }]), ...(typeof indexHtml === 'string' ? [{ path: 'index.html', content: indexHtml }] : [])],
        ...(bundled?{editablePaths}:{}),
        failureEvidence: feedback,
      });
      if(bundled) {
        readCandidateBundle(repair,editablePaths);
        const changes=new Map(repair.files.map(file=>[file.path,file.content]));
        if(currentFiles.some(file=>changes.has(file.path)&&changes.get(file.path)===file.content)) {
          throw formatError('模型没有修改代码，本次未产生修复。');
        }
        repair={explanation:repair.explanation,files:currentFiles.map(file=>({
          path:file.path,content:changes.get(file.path)??file.content,
        }))};
      } else {
        if (!repair || repair.file !== 'app.js' || typeof repair.content !== 'string' || !repair.content.trim()
          || repair.content.length > 100000 || typeof repair.explanation !== 'string' || !repair.explanation.trim()) {
          throw formatError('模型补丁格式无效，必须返回完整 app.js 和修复说明；原始输出未公开。');
        }
        if (repair.content === currentSource) throw formatError('模型没有修改代码，本次未产生修复。');
      }
    } catch (error) {
      const message = String(error.message || error);
      const retryable = error.code === 'CANDIDATE_FORMAT_ERROR' || RETRYABLE_FORMAT_ERRORS.has(message);
      attempt.status = retryable ? 'failed' : 'error'; attempt.error = message;
      await finish();
      if (!retryable) return output(false, error.code === 'MODEL_ATTEMPT_LIMIT_REACHED' ? 'budget-exhausted' : 'generation-error', message, error.code);
      if (number === maxAttempts) return output(false, 'attempt-limit', message);
      feedback = { checks: lastPublicChecks, previousAttempt: { number, stage: 'format', error: message } };
      continue;
    }

    candidate = repair;
    if(bundled) {
      const changed=repair.files.map((file,index)=>({file,original:originalFiles[index]}))
        .filter(({file,original})=>file.content!==original.content);
      patch={diff:changed.map(({file,original})=>candidateDiff(original.content,file.content,file.path)).join('\n'),
        changedFiles:changed.map(({file})=>file.path),explanation:repair.explanation,source:patchSource};
      currentFiles=repair.files;
    } else {
      patch={diff:candidateDiff(originalSource,repair.content),explanation:repair.explanation,source:patchSource};
      currentSource=repair.content;
    }
    validation = null;
    attempt.patch = patch;
    let candidateFile;
    try {
      candidateFile = await saveCandidate({ number, repair, patch });
      await onProgress({ number, maxAttempts, stage: 'syntax' });
      const syntax = await checkSyntax({ number, repair, candidateFile });
      if (!syntax || typeof syntax.passed !== 'boolean' || (!syntax.passed && typeof syntax.error !== 'string')) {
        throw new Error('语法检查没有返回明确结果，停止自动修复。');
      }
      attempt.syntax = { ...syntax, checked: true };
    } catch (error) {
      attempt.error = String(error.message || error); await finish();
      return output(false, 'candidate-check-error', attempt.error, error.code);
    }
    if (!attempt.syntax.passed) {
      attempt.status = 'failed'; attempt.error = attempt.syntax.error;
      await finish();
      if (number === maxAttempts) return output(false, 'attempt-limit', attempt.error);
      feedback = { checks: lastPublicChecks, previousAttempt: { number, stage: 'syntax', error: attempt.syntax.error } };
      continue;
    }

    try {
      await applyCandidate({ number, repair });
      await onProgress({ number, maxAttempts, stage: 'validation' });
      validation = await verifyPublic({ number });
      attempt.validation = validation;
    } catch (error) {
      attempt.error = String(error.message || error); await finish();
      return output(false, 'public-execution-error', attempt.error, error.code);
    }
    const verdict = classifyPublicValidation(validation, requiredNames);
    if (verdict.kind === 'execution-failure') {
      attempt.error = verdict.error; await finish();
      return output(false, 'public-execution-error', verdict.error);
    }
    lastPublicChecks = publicFeedbackChecks(validation);
    attempt.status = verdict.kind === 'passed' ? 'passed' : 'failed';
    if (!validation.passed) attempt.error = '候选未通过公开行为断言。';
    await finish();
    if (validation.passed) return output(true, 'public-passed');
    if (number === maxAttempts) return output(false, 'attempt-limit', `已完成最多 ${maxAttempts} 轮候选，公开验收仍未通过。`);
    feedback = { previousAttempt: { number, stage: 'validation', checks: lastPublicChecks } };
  }
  throw new Error('修复循环异常终止。');
}

/** Hidden acceptance runs once after the loop returns; its result is terminal. */
export async function runRepairWithFinalAcceptance({ loop, verifyHidden }) {
  const result = await runRepairLoop(loop);
  const heldout = result.passed ? await verifyHidden(result.candidate) : null;
  return { loop: result, heldout };
}
