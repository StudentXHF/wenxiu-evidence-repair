import path from 'node:path';
import { ROOT } from './paths.mjs';
import { assessCaseBaseline } from '../verification/baseline.mjs';

// Only this public catalogue may be returned to the browser. Reference paths
// and source fixtures are implementation details and never model inputs.
export const cases = Object.freeze([
  Object.freeze({
    id: 'inventory-filter-pagination',
    title: '库存列表：筛选后翻页条件丢失',
    description: '选择“办公”并应用筛选，再点击下一页，结果混入其他分类商品。请修复并保持翻页、重置和其他分类正常。',
  }),
  Object.freeze({
    id: 'inventory-reset-state',
    title: '库存列表：重置筛选后列表未恢复',
    description: '选择“办公”并翻到第二页，然后点击“重置筛选”。分类控件显示“全部”，列表却仍然只有办公商品。请修复重置行为并保持其他筛选和翻页正常。',
  }),
  Object.freeze({
    id: 'inventory-category-switch',
    title: '库存列表：切换分类后仍停留在第二页',
    description: '选择“办公”并翻到第二页，再切换为“数码”并应用筛选，页面没有回到新分类的第一页。请修复分类切换行为并保持翻页和重置正常。',
  }),
]);

const sourceFiles = {
  'inventory-filter-pagination': path.join(ROOT, 'fixtures', 'inventory', 'app.js'),
  'inventory-reset-state': path.join(ROOT, 'fixtures', 'variants', 'inventory-reset-state.js'),
  'inventory-category-switch': path.join(ROOT, 'fixtures', 'variants', 'inventory-category-switch.js'),
};

/** Internal case configuration; copy sourceFile into the isolated app.js. */
export function getCase(id) {
  const item = cases.find((candidate) => candidate.id === id);
  if (!item) return null;
  return Object.freeze({
    ...item,
    fixtureDir: path.join(ROOT, 'fixtures', 'inventory'),
    sourceFile: sourceFiles[id],
    referenceFile: path.join(ROOT, 'reference', 'app.fixed.js'),
    assessBaseline: (result) => assessCaseBaseline(result, id),
  });
}
