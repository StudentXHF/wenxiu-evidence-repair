import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assessInventoryBaseline, assessCaseBaseline } from './baseline.mjs';

// Actual browser observation from run 20261022082316428-c8f43a, with local
// screenshot paths removed. This fixture predates typed assertion output.
const recorded = JSON.parse(await readFile(new URL('./baseline-observed.fixture.json', import.meta.url), 'utf8'));
const sample = () => structuredClone(recorded);
const primary = (result) => result.checks.find((check) => check.name === '办公分类：翻页后保留筛选条件');

test('actual archived 8-pass / 4-target-failure baseline is recognized', () => {
  const result = assessInventoryBaseline(sample());
  assert.equal(result.reproduced, true);
  assert.equal(result.targetFailures, 4);
  assert.equal(result.controlsPassed, 8);
});

test('typed assertion evidence is recognized and matches the archived observation', () => {
  const input = sample();
  for (const check of input.checks) {
    check.kind = check.passed ? 'pass' : 'assertion';
    if (!check.passed) {
      const match = /^商品记录不匹配：期望 (.*)，实际 (.*)$/.exec(check.detail);
      check.code = 'PRODUCT_RECORD_MISMATCH';
      check.evidence = { expectedIds: JSON.parse(match[1]), actualIds: JSON.parse(match[2]) };
    }
  }
  assert.equal(assessInventoryBaseline(input).reproduced, true);
  primary(input).evidence.actualIds = ['forged-record'];
  assert.equal(assessInventoryBaseline(input).reproduced, false);
});

test('all checks failing due to browser failure cannot trigger repair', () => {
  const input = sample();
  for (const check of input.checks) Object.assign(check, { passed: false, detail: 'Target page, context or browser has been closed' });
  const result = assessInventoryBaseline(input);
  assert.equal(result.reproduced, false);
  assert.equal(result.code, 'CONTROL_FAILURE');
});

test('target timeout with every control passing cannot trigger repair', () => {
  const input = sample();
  primary(input).detail = 'locator.click: Timeout 8000ms exceeded';
  const result = assessInventoryBaseline(input);
  assert.equal(result.reproduced, false);
  assert.equal(result.code, 'UNEXPECTED_FAILURE');
});

test('execution classification overrides text resembling an expected mismatch', () => {
  const input = sample();
  Object.assign(primary(input), { kind: 'execution', code: 'VERIFICATION_EXECUTION_ERROR' });
  assert.equal(assessInventoryBaseline(input).code, 'EXECUTION_FAILURE');
});

test('failed non-defect control blocks otherwise exact target evidence', () => {
  const input = sample();
  Object.assign(input.checks[0], { passed: false, kind: 'assertion', code: 'ASSERTION_FAILED', detail: '首页数据异常' });
  assert.equal(assessInventoryBaseline(input).code, 'CONTROL_FAILURE');
});

test('all passing or partially reproduced target scenarios cannot trigger repair', () => {
  const allPassed = sample();
  allPassed.passed = true;
  allPassed.checks.forEach((check) => { check.passed = true; });
  assert.equal(assessInventoryBaseline(allPassed).code, 'TARGET_NOT_REPRODUCED');
  const partial = sample();
  partial.checks.find((check) => check.name === '家居分类：第二页及尾页边界').passed = true;
  assert.equal(assessInventoryBaseline(partial).code, 'TARGET_NOT_REPRODUCED');
});

test('unknown record mismatch or generic assertion is not this known defect', () => {
  const unknown = sample();
  primary(unknown).detail = primary(unknown).detail.replace('SP-1006', 'SP-9999');
  assert.equal(assessInventoryBaseline(unknown).code, 'UNEXPECTED_FAILURE');
  const assertion = sample();
  Object.assign(primary(assertion), { kind: 'assertion', code: 'ASSERTION_FAILED' });
  assert.equal(assessInventoryBaseline(assertion).code, 'UNEXPECTED_FAILURE');
});

test('missing, duplicate, unknown or malformed checks fail closed', () => {
  const variants = [
    (input) => input.checks.pop(),
    (input) => { input.checks[1] = structuredClone(input.checks[0]); },
    (input) => { input.checks[0].name = 'unknown check'; },
    (input) => { input.checks[0].passed = 'true'; },
    (input) => { primary(input).kind = 'unknown'; },
  ];
  for (const mutate of variants) {
    const input = sample(); mutate(input);
    assert.equal(assessInventoryBaseline(input).reproduced, false);
  }
  for (const input of [null, {}, { passed: false, checks: [] }]) {
    assert.equal(assessInventoryBaseline(input).reproduced, false);
  }
});

test('aggregate status inconsistency and appended timeout traces fail closed', () => {
  const inconsistent = sample(); inconsistent.passed = true;
  assert.equal(assessInventoryBaseline(inconsistent).code, 'INCONSISTENT_RESULT');
  const timeout = sample(); primary(timeout).detail += '\nTimeout exceeded';
  assert.equal(assessInventoryBaseline(timeout).code, 'UNEXPECTED_FAILURE');
});

function singleDefect(name, expectedIds, actualIds) {
  const result = sample();
  result.checks = result.checks.map((check) => ({ name: check.name, passed: true, kind: 'pass', detail: '与独立冻结数据集一致' }));
  Object.assign(result.checks.find((check) => check.name === name), {
    passed: false, kind: 'assertion', code: 'PRODUCT_RECORD_MISMATCH',
    detail: `商品记录不匹配：期望 ${JSON.stringify(expectedIds)}，实际 ${JSON.stringify(actualIds)}`,
    evidence: { expectedIds, actualIds },
  });
  return result;
}

test('reset-state defect requires its exact mismatch and eleven healthy controls', () => {
  const input = singleDefect('重置筛选：恢复全部商品第一页',
    ['SP-1001', 'SP-1002', 'SP-1003', 'SP-1004', 'SP-1005'],
    ['SP-1002', 'SP-1004', 'SP-1006', 'SP-1008', 'SP-1010']);
  const result = assessCaseBaseline(input, 'inventory-reset-state');
  assert.equal(result.reproduced, true);
  assert.equal(result.targetFailures, 1);
  assert.equal(result.controlsPassed, 11);
  assert.equal(assessInventoryBaseline(input).reproduced, false);
  input.checks[0].passed = false;
  input.checks[0].kind = 'execution';
  assert.equal(assessCaseBaseline(input, 'inventory-reset-state').code, 'EXECUTION_FAILURE');
});

test('category-switch defect is distinct from pagination and reset defects', () => {
  const input = singleDefect('分类切换：从第二页回到新分类第一页',
    ['SP-1001', 'SP-1005', 'SP-1009', 'SP-1013', 'SP-1017'],
    ['SP-1021', 'SP-1024', 'SP-1026']);
  assert.equal(assessCaseBaseline(input, 'inventory-category-switch').reproduced, true);
  assert.equal(assessCaseBaseline(input, 'inventory-reset-state').reproduced, false);
  assert.equal(assessInventoryBaseline(input).reproduced, false);
  input.checks.find((check) => !check.passed).screenshotError = 'Browser closed';
  assert.equal(assessCaseBaseline(input, 'inventory-category-switch').code, 'EXECUTION_FAILURE');
});

test('unknown or inherited case identifiers fail closed', () => {
  assert.equal(assessCaseBaseline(sample(), 'not-a-case').code, 'UNKNOWN_CASE');
  assert.equal(assessCaseBaseline(sample(), '__proto__').code, 'UNKNOWN_CASE');
});
