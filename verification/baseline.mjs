import { readFile } from 'node:fs/promises';

const oracle = JSON.parse(await readFile(new URL('./oracle.json', import.meta.url), 'utf8'));
const checkNames = Object.freeze([
  '全部商品：首屏记录与分页边界',
  '全部商品：第二页记录',
  '办公分类：第一页及精确总数',
  '办公分类：翻页后保留筛选条件',
  '办公分类：第三页尾页及下一页边界',
  '办公分类：返回上一页仍保留筛选',
  '数码分类：第二页及尾页边界',
  '家居分类：第二页及尾页边界',
  '分类切换：从第二页回到新分类第一页',
  '无匹配分类：空态及禁用分页',
  '重置筛选：恢复全部商品第一页',
  '刷新页面：恢复默认分类及数据',
]);
const definitions = Object.freeze({
  'inventory-filter-pagination': [
    { name: '办公分类：翻页后保留筛选条件', category: 'office', page: 2, actualCategory: 'all', actualPage: 2 },
    { name: '办公分类：第三页尾页及下一页边界', category: 'office', page: 3, actualCategory: 'all', actualPage: 3 },
    { name: '数码分类：第二页及尾页边界', category: 'digital', page: 2, actualCategory: 'all', actualPage: 2 },
    { name: '家居分类：第二页及尾页边界', category: 'home', page: 2, actualCategory: 'all', actualPage: 2 },
  ],
  'inventory-reset-state': [
    { name: '重置筛选：恢复全部商品第一页', category: 'all', page: 1, actualCategory: 'office', actualPage: 1 },
  ],
  'inventory-category-switch': [
    { name: '分类切换：从第二页回到新分类第一页', category: 'digital', page: 1, actualCategory: 'digital', actualPage: 2 },
  ],
});
const requiredNames = new Set(checkNames);
function recordIds(category, page) {
  const matching = category === 'all' ? oracle : oracle.filter((item) => item.category === category);
  return matching.slice((page - 1) * 5, page * 5).map((item) => item.id);
}

function reject(code, detail) {
  return { reproduced: false, code, detail, targetFailures: 0, controlsPassed: 0 };
}

function exactIds(actual, expected) {
  return Array.isArray(actual) && actual.every((id) => typeof id === 'string')
    && JSON.stringify(actual) === JSON.stringify(expected);
}

function mismatchEvidence(check) {
  // Older archived runs had no type/evidence fields. Only accept their exact
  // structured mismatch message; arbitrary failure prose is never evidence.
  const match = /^商品记录不匹配：期望 (\[[^\r\n]*\])，实际 (\[[^\r\n]*\])$/.exec(check.detail);
  if (!match) return null;
  try {
    const parsed = { expectedIds: JSON.parse(match[1]), actualIds: JSON.parse(match[2]) };
    if (check.evidence !== undefined && (
      !check.evidence || !exactIds(check.evidence.expectedIds, parsed.expectedIds)
      || !exactIds(check.evidence.actualIds, parsed.actualIds)
    )) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Fail closed unless the complete, known inventory defect was actually observed. */
export function assessCaseBaseline(result, caseId = 'inventory-filter-pagination') {
  if (!Object.hasOwn(definitions, caseId)) return reject('UNKNOWN_CASE', '未知的缺陷场景，停止修复。');
  const targets = definitions[caseId].map((target) => ({
    ...target,
    expectedIds: recordIds(target.category, target.page),
    actualIds: recordIds(target.actualCategory, target.actualPage),
  }));
  const targetNames = new Set(targets.map((target) => target.name));
  const controls = checkNames.filter((name) => !targetNames.has(name));
  if (!result || typeof result.passed !== 'boolean' || !Array.isArray(result.checks)
    || result.checks.length !== requiredNames.size) {
    return reject('INVALID_RESULT', '验收结果不完整，必须取得全部 12 项独立检查。');
  }
  const byName = new Map();
  for (const check of result.checks) {
    if (!check || typeof check.name !== 'string' || typeof check.passed !== 'boolean'
      || typeof check.detail !== 'string' || !requiredNames.has(check.name) || byName.has(check.name)) {
      return reject('INVALID_CHECKS', '检查名称、状态或明细异常，存在缺项、未知项或重复项。');
    }
    if (check.kind !== undefined && !['pass', 'assertion', 'execution'].includes(check.kind)) {
      return reject('INVALID_CHECKS', `检查类型无法识别：${check.name}`);
    }
    if (check.passed && check.kind !== undefined && check.kind !== 'pass') {
      return reject('INVALID_CHECKS', `检查状态与错误类型冲突：${check.name}`);
    }
    byName.set(check.name, check);
  }
  if (result.passed !== result.checks.every((check) => check.passed)) {
    return reject('INCONSISTENT_RESULT', '验收汇总与逐项检查状态不一致。');
  }
  const executionFailure = result.checks.find((check) => check.screenshotError || (!check.passed && check.kind === 'execution'));
  if (executionFailure) {
    return reject('EXECUTION_FAILURE', `浏览器或验收执行异常，不能作为业务故障复现：${executionFailure.name}`);
  }
  const failedControl = controls.find((name) => byName.get(name).passed !== true);
  if (failedControl) {
    return reject('CONTROL_FAILURE', `非故障控制检查未通过，停止修复：${failedControl}`);
  }
  for (const target of targets) {
    const check = byName.get(target.name);
    if (check.passed) {
      return reject('TARGET_NOT_REPRODUCED', `未观察到预期目标故障：${target.name}`);
    }
    if (check.kind !== undefined && (check.kind !== 'assertion' || check.code !== 'PRODUCT_RECORD_MISMATCH')) {
      return reject('UNEXPECTED_FAILURE', `目标检查未得到预期的商品记录断言失败：${target.name}`);
    }
    if (check.code !== undefined && check.code !== 'PRODUCT_RECORD_MISMATCH') {
      return reject('UNEXPECTED_FAILURE', `目标检查错误代码不匹配：${target.name}`);
    }
    const evidence = mismatchEvidence(check);
    if (!evidence || !exactIds(evidence.expectedIds, target.expectedIds) || !exactIds(evidence.actualIds, target.actualIds)) {
      return reject('UNEXPECTED_FAILURE', `目标失败未匹配当前场景的已知故障证据，可能是超时或其他错误：${target.name}`);
    }
  }
  return {
    reproduced: true,
    code: 'EXPECTED_DEFECT_REPRODUCED',
    detail: `${targets.length} 项目标检查均复现了当前场景的记录错误，${controls.length} 项非故障控制检查全部通过。`,
    targetFailures: targets.length,
    controlsPassed: controls.length,
  };
}

// Compatibility for callers and archived runs from the original single case.
export function assessInventoryBaseline(result) {
  return assessCaseBaseline(result, 'inventory-filter-pagination');
}
