import test from 'node:test';
import assert from 'node:assert/strict';
import { runRepairLoop, runRepairWithFinalAcceptance, classifyPublicValidation, publicFeedbackChecks } from '../src/repair-loop.mjs';

const names = ['目标行为', '非故障控制'];
function publicResult(passed = true, checkNames = names) {
  return {
    oracleSource: 'frozen', passed,
    checks: checkNames.map((name, index) => ({
      name, passed: passed || index === 1, kind: passed || index === 1 ? 'pass' : 'assertion',
      code: passed || index === 1 ? undefined : 'PRODUCT_RECORD_MISMATCH',
      detail: passed || index === 1 ? '公开控制符合期望' : '公开断言不匹配',
      observedRequests: [{ requestPath: `/api/products?page=${index + 1}&pageSize=5`, status: 200 }],
      evidence: { extraFieldNeverForModel: 'NOT_FOR_MODEL' },
    })),
    screenshots: [{ path: 'LOCAL_PATH_NOT_FOR_MODEL' }],
    hiddenOracle: 'HIDDEN_MARKER_NOT_FOR_MODEL', reference: 'REFERENCE_MARKER_NOT_FOR_MODEL',
  };
}
const proposal = (number) => ({ file: 'app.js', content: `const candidate = ${number};`, explanation: `第 ${number} 个候选，待验证` });

const twoSources=[{path:'app.js',content:'const ui = 0;'},
  {path:'request-state.js',content:'const state = 0;'}];

test('bundle repairs preserve a previous file change during feedback and check the resulting complete candidate',async()=>{
  const {loop,calls}=harness({
    generations:[
      {files:[{path:'app.js',content:'const ui = 1;'}],explanation:'修复列表提交'},
      {files:[{path:'request-state.js',content:'const state = 1;'}],explanation:'更新请求序号'},
    ],
    validations:[publicResult(false),publicResult(true)],
  });
  loop.originalFiles=twoSources;
  const result=await runRepairLoop(loop);
  assert.equal(result.passed,true);
  assert.deepEqual(calls.inputs[0].editablePaths,['app.js','request-state.js']);
  assert.equal(calls.inputs[1].files.find(f=>f.path==='app.js').content,'const ui = 1;');
  assert.deepEqual(result.candidate.files,[
    {path:'app.js',content:'const ui = 1;'},{path:'request-state.js',content:'const state = 1;'},
  ]);
  assert.deepEqual(result.patch.changedFiles,['app.js','request-state.js']);
  assert.match(result.patch.diff,/\+\+\+ b\/request-state\.js/);
});

test('one invalid bundle item prevents the entire candidate from being written or applied',async()=>{
  const {loop,calls}=harness({maxAttempts:1,generations:[{files:[
    {path:'app.js',content:'const ui = 1;'}, {path:'../data.json',content:'[]'},
  ],explanation:'无效候选'}]});
  loop.originalFiles=twoSources;
  const result=await runRepairLoop(loop);
  assert.equal(result.passed,false);
  assert.equal(result.stopReason,'attempt-limit');
  assert.equal(calls.saved.length+calls.applied.length,0);
});

function harness({ generations = [proposal(1)], validations = [publicResult(true)], syntax = () => ({ passed: true }), maxAttempts = 3 } = {}) {
  const calls = { inputs: [], saved: [], applied: [], verified: [], attempts: [], progress: [] };
  let clock = 0;
  const loop = {
    task: '修复公开可复现故障', originalSource: 'const original = true;', indexHtml: '<main>只读界面</main>',
    baseline: publicResult(false), maxAttempts,
    now: () => new Date(1000 + clock++ * 10),
    generateCandidate: async (input) => {
      calls.inputs.push(structuredClone(input));
      const next = generations[calls.inputs.length - 1];
      if (next instanceof Error) throw next;
      return next;
    },
    saveCandidate: async ({ number, repair, patch }) => { calls.saved.push({ number, repair, patch }); return `candidate-${number}-app.js`; },
    checkSyntax: async (input) => syntax(input),
    applyCandidate: async ({ number, repair }) => { calls.applied.push({ number, repair }); },
    verifyPublic: async ({ number }) => {
      calls.verified.push(number);
      const next = validations[calls.verified.length - 1];
      if (next instanceof Error) throw next;
      return next;
    },
    onProgress: async (value) => { calls.progress.push(value); },
    onAttempt: async (attempt) => { calls.attempts.push(structuredClone(attempt)); },
  };
  return { loop, calls };
}

test('format then syntax failures retain all baseline public checks while invalid code is never applied', async () => {
  const rejected = new Error('模型没有返回严格 JSON，请重试或调整所选模型。');
  const checkNames = Array.from({ length: 12 }, (_, index) => `公开检查 ${index + 1}`);
  const { loop, calls } = harness({
    generations: [rejected, proposal(2), proposal(3)],
    validations: [publicResult(true, checkNames)],
    syntax: ({ number }) => number === 2 ? { passed: false, error: 'SyntaxError: Unexpected token' } : { passed: true },
  });
  loop.baseline = publicResult(false, checkNames);
  const result = await runRepairLoop(loop);
  assert.equal(result.passed, true);
  assert.equal(calls.inputs.length, 3);
  assert.equal(calls.inputs[1].failureEvidence.previousAttempt.stage, 'format');
  assert.equal(calls.inputs[1].files[0].content, loop.originalSource);
  assert.equal(calls.inputs[2].failureEvidence.previousAttempt.stage, 'syntax');
  assert.equal(calls.inputs[2].files[0].content, proposal(2).content);
  const baselineChecks = publicFeedbackChecks(loop.baseline);
  for (const input of calls.inputs) {
    assert.deepEqual(input.failureEvidence.checks, baselineChecks);
    assert.equal(input.failureEvidence.checks.length, 12);
    assert.equal(input.failureEvidence.checks[11].observedRequests[0].requestPath, '/api/products?page=12&pageSize=5');
  }
  assert.ok(!JSON.stringify(calls.inputs).includes('NOT_FOR_MODEL'));
  assert.ok(!JSON.stringify(calls.inputs).includes('LOCAL_PATH'));
  assert.ok(!JSON.stringify(calls.inputs).includes('HIDDEN_MARKER'));
  assert.ok(!JSON.stringify(calls.inputs).includes('REFERENCE_MARKER'));
  assert.deepEqual(calls.saved.map((item) => item.number), [2, 3]);
  assert.deepEqual(calls.applied.map((item) => item.number), [3]);
  assert.deepEqual(calls.verified, [3]);
  assert.deepEqual(result.attempts.map((attempt) => attempt.status), ['failed', 'failed', 'passed']);
  assert.equal(result.attempts[0].syntax.checked, false);
  assert.equal(result.attempts[1].syntax.checked, true);
  assert.equal(result.candidate.content, proposal(3).content);
  assert.ok(result.attempts.every((attempt) => attempt.finishedAt && attempt.durationMs >= 0));
});

test('JavaScript output contract failures retry while invalid format configuration stops immediately',async()=>{
  const formatError=new Error('模型输出需为纯 JavaScript 源码或一个完整 JavaScript 代码围栏，补丁未被接受。');
  const retry=harness({generations:[formatError,proposal(2)]});
  const retried=await runRepairLoop(retry.loop);
  assert.equal(retried.passed,true);
  assert.equal(retry.calls.inputs.length,2);
  assert.equal(retry.calls.inputs[1].failureEvidence.previousAttempt.stage,'format');
  assert.deepEqual(retry.calls.applied.map(item=>item.number),[2]);

  const configurationError=new Error('模型输出格式配置无效，只允许 edits 或 javascript。');
  const stop=harness({generations:[configurationError,proposal(2)]});
  const stopped=await runRepairLoop(stop.loop);
  assert.equal(stopped.passed,false);
  assert.equal(stopped.stopReason,'generation-error');
  assert.equal(stop.calls.inputs.length,1);
  assert.equal(stop.calls.applied.length,0);
  assert.equal(stop.calls.verified.length,0);
});

for (const stage of ['syntax', 'format']) {
  test(`a ${stage} failure after public assertions retains the latest public checks, without hidden evidence`, async () => {
    const checkNames = Array.from({ length: 12 }, (_, index) => `公开检查 ${index + 1}`);
    const latestPublic = publicResult(false, checkNames);
    latestPublic.checks = latestPublic.checks.map((check, index) => ({
      ...check,
      detail: `第一轮公开验收实际观察 ${index + 1}`,
      observedRequests: [{ requestPath: `/api/products?page=1&pageSize=${index + 1}`, status: 200 }],
    }));
    const formatError = new Error('模型引用的原文不能唯一匹配源码，补丁未被接受。');
    const { loop, calls } = harness({
      generations: [proposal(1), stage === 'format' ? formatError : proposal(2), proposal(3)],
      validations: [latestPublic, publicResult(true, checkNames)],
      syntax: ({ number }) => stage === 'syntax' && number === 2
        ? { passed: false, error: 'SyntaxError: Unexpected token in second candidate' } : { passed: true },
    });
    loop.baseline = publicResult(false, checkNames);
    let hiddenCalls = 0;
    const result = await runRepairWithFinalAcceptance({
      loop,
      verifyHidden: async () => {
        hiddenCalls += 1;
        return { oracleSource: 'provided', passed: false, checks: [{ detail: 'FINAL_HIDDEN_SENTINEL' }] };
      },
    });
    assert.equal(result.loop.passed, true);
    assert.equal(calls.inputs.length, 3);
    assert.deepEqual(Object.keys(calls.inputs[1].failureEvidence), ['previousAttempt']);
    assert.deepEqual(calls.inputs[1].failureEvidence.previousAttempt.checks, publicFeedbackChecks(latestPublic));
    const repairFeedback = calls.inputs[2].failureEvidence;
    assert.equal(repairFeedback.previousAttempt.stage, stage);
    assert.equal(repairFeedback.previousAttempt.number, 2);
    assert.ok(!Object.hasOwn(repairFeedback.previousAttempt, 'checks'));
    assert.deepEqual(repairFeedback.checks, publicFeedbackChecks(latestPublic));
    assert.notDeepEqual(repairFeedback.checks, publicFeedbackChecks(loop.baseline));
    assert.equal(repairFeedback.checks.length, 12);
    assert.deepEqual(repairFeedback.checks[11].observedRequests, [{ requestPath: '/api/products?page=1&pageSize=12', status: 200 }]);
    assert.deepEqual(calls.verified, [1, 3]);
    assert.equal(hiddenCalls, 1);
    for (const marker of ['NOT_FOR_MODEL', 'LOCAL_PATH', 'HIDDEN_MARKER', 'REFERENCE_MARKER', 'FINAL_HIDDEN_SENTINEL']) {
      assert.ok(!JSON.stringify(calls.inputs).includes(marker));
    }
  });
}

test('public assertions drive the next candidate using only the last public feedback', async () => {
  const { loop, calls } = harness({ generations: [proposal(1), proposal(2)], validations: [publicResult(false), publicResult(true)] });
  const result = await runRepairLoop(loop);
  assert.equal(result.passed, true);
  assert.equal(calls.inputs.length, 2);
  assert.equal(calls.inputs[1].files[0].content, proposal(1).content);
  const feedback = calls.inputs[1].failureEvidence;
  assert.deepEqual(Object.keys(feedback), ['previousAttempt']);
  assert.equal(feedback.previousAttempt.number, 1);
  assert.equal(feedback.previousAttempt.stage, 'validation');
  assert.deepEqual(Object.keys(feedback.previousAttempt.checks[0]).sort(), ['detail', 'name', 'observedRequests', 'passed']);
  assert.deepEqual(feedback.previousAttempt.checks[0].observedRequests, [{ requestPath: '/api/products?page=1&pageSize=5', status: 200 }]);
  assert.ok(!JSON.stringify(calls.inputs).includes('NOT_FOR_MODEL'));
  assert.ok(!JSON.stringify(calls.inputs).includes('LOCAL_PATH'));
  assert.ok(!JSON.stringify(calls.inputs).includes('HIDDEN_MARKER'));
  assert.ok(!JSON.stringify(calls.inputs).includes('REFERENCE_MARKER'));
});

test('public pass stops generation and hidden failure runs once without feedback or repair', async () => {
  const { loop, calls } = harness({ generations: [proposal(1), proposal(2)] });
  let hiddenCalls = 0;
  const hidden = { oracleSource: 'provided', passed: false, checks: [{ detail: 'HIDDEN_SENTINEL' }] };
  const result = await runRepairWithFinalAcceptance({
    loop, verifyHidden: async (candidate) => { hiddenCalls += 1; assert.equal(candidate.content, proposal(1).content); return hidden; },
  });
  assert.equal(result.loop.passed, true);
  assert.equal(result.heldout.passed, false);
  assert.equal(hiddenCalls, 1);
  assert.equal(calls.inputs.length, 1);
  assert.ok(!JSON.stringify(calls.inputs).includes('HIDDEN_SENTINEL'));
});

test('hidden exception is terminal and never causes another generation', async () => {
  const { loop, calls } = harness({ generations: [proposal(1), proposal(2)] });
  let hiddenCalls = 0;
  await assert.rejects(runRepairWithFinalAcceptance({ loop, verifyHidden: async () => { hiddenCalls += 1; throw new Error('Hidden browser unavailable'); } }), /Hidden browser unavailable/);
  assert.equal(hiddenCalls, 1);
  assert.equal(calls.inputs.length, 1);
});

test('three public failures exhaust the per-run limit and never inspect hidden data', async () => {
  const { loop, calls } = harness({ generations: [proposal(1), proposal(2), proposal(3), proposal(4)], validations: [publicResult(false), publicResult(false), publicResult(false)] });
  let hiddenCalls = 0;
  const result = await runRepairWithFinalAcceptance({ loop, verifyHidden: async () => { hiddenCalls += 1; return {}; } });
  assert.equal(result.loop.passed, false);
  assert.equal(result.loop.stopReason, 'attempt-limit');
  assert.equal(result.loop.attempts.length, 3);
  assert.equal(calls.inputs.length, 3);
  assert.equal(hiddenCalls, 0);
  assert.equal(result.heldout, null);
});

test('budget exhaustion immediately stops while retaining the last actual candidate', async () => {
  const budget = Object.assign(new Error('首轮调用额度已用尽'), { code: 'MODEL_ATTEMPT_LIMIT_REACHED' });
  const { loop, calls } = harness({ generations: [proposal(1), budget, proposal(3)], validations: [publicResult(false)] });
  const result = await runRepairLoop(loop);
  assert.equal(result.stopReason, 'budget-exhausted');
  assert.equal(result.errorCode, 'MODEL_ATTEMPT_LIMIT_REACHED');
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[1].status, 'error');
  assert.equal(calls.inputs.length, 2);
  assert.equal(result.candidate.content, proposal(1).content);
  assert.equal(result.validation.passed, false);
});

test('unknown generation failures do not spend another attempt', async () => {
  for (const code of [undefined, 'MODEL_BUDGET_UNAVAILABLE', 'MODEL_ATTEMPT_LIMIT_INVALID']) {
    const error = Object.assign(new Error('Provider or ledger unavailable'), { code });
    const { loop, calls } = harness({ generations: [error, proposal(2)] });
    const result = await runRepairLoop(loop);
    assert.equal(result.stopReason, 'generation-error');
    assert.equal(calls.inputs.length, 1);
    assert.equal(calls.applied.length, 0);
  }
});

test('browser exceptions and operational check results immediately stop instead of retrying', async () => {
  const operational = publicResult(false);
  operational.checks[0].kind = 'execution'; operational.checks[0].detail = 'Timeout';
  const screenshotFailure = publicResult(false); screenshotFailure.checks[0].screenshotError = 'Browser closed';
  const incomplete = publicResult(false); incomplete.checks.pop();
  const unknown = publicResult(false); unknown.checks[0].kind = 'mystery';
  const hidden = publicResult(false); hidden.oracleSource = 'provided';
  for (const validation of [new Error('Browser disconnected'), operational, screenshotFailure, incomplete, unknown, hidden]) {
    const { loop, calls } = harness({ generations: [proposal(1), proposal(2)], validations: [validation] });
    const result = await runRepairLoop(loop);
    assert.equal(result.stopReason, 'public-execution-error');
    assert.equal(result.attempts[0].status, 'error');
    assert.equal(calls.inputs.length, 1);
  }
});

test('syntax infrastructure failures stop, and new invalid candidate clears old validation', async () => {
  const { loop, calls } = harness({
    generations: [proposal(1), proposal(2)], validations: [publicResult(false)],
    syntax: ({ number }) => number === 2 ? { passed: false, error: 'SyntaxError: Invalid second proposal' } : { passed: true },
    maxAttempts: 2,
  });
  const result = await runRepairLoop(loop);
  assert.equal(result.candidate.content, proposal(2).content);
  assert.equal(result.validation, null);
  assert.deepEqual(calls.applied.map((item) => item.number), [1]);
  const fatal = harness({ syntax: () => { throw new Error('node process failed'); } });
  const stopped = await runRepairLoop(fatal.loop);
  assert.equal(stopped.stopReason, 'candidate-check-error');
  assert.equal(fatal.calls.inputs.length, 1);
  assert.equal(fatal.calls.applied.length, 0);
});

test('reference and negative modes remain single-round and preserve source labels', async () => {
  for (const source of ['developer-reference', 'overfit-negative-control']) {
    const { loop, calls } = harness({ maxAttempts: 1, generations: [proposal(1), proposal(2)], validations: [publicResult(false)] });
    loop.patchSource = source;
    const result = await runRepairLoop(loop);
    assert.equal(result.attempts.length, 1);
    assert.equal(calls.inputs.length, 1);
    assert.equal(result.patch.source, source);
    assert.match(result.error, /1 轮/);
  }
});

test('hidden results, incomplete summaries, and excessive attempt limits fail closed', async () => {
  assert.throws(() => publicFeedbackChecks({ oracleSource: 'provided', checks: [] }), /隐藏/);
  const inconsistent = publicResult(true); inconsistent.passed = false;
  assert.equal(classifyPublicValidation(inconsistent, names).kind, 'execution-failure');
  const { loop, calls } = harness({ maxAttempts: 4 });
  await assert.rejects(runRepairLoop(loop), /1 至 3/);
  assert.equal(calls.inputs.length, 0);
});
