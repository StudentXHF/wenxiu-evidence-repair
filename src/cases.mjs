import path from 'node:path';
import { ROOT } from './paths.mjs';
import { assessCaseBaseline } from '../verification/baseline.mjs';
import { startFixture } from '../fixtures/host.mjs';
import { startTicketFixture } from '../fixtures/tickets/host.mjs';
import { verify, buildMcpVerificationCode } from '../verification/verify.mjs';
import { generateHeldoutDataset } from '../verification/heldout-data.mjs';
import { verifyTickets, buildMcpTicketVerificationCode, generateTicketHeldout, assessTicketBaseline, ticketPublicCheckNames, ticketHiddenCheckNames } from '../verification/tickets.mjs';
import { startTicketBundleFixture } from '../fixtures/tickets-bundle/host.mjs';
import { verifyTicketBundle, buildMcpTicketBundleVerificationCode, assessTicketBundleBaseline, ticketBundlePublicCheckNames, ticketBundleHiddenCheckNames } from '../verification/tickets-bundle.mjs';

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
  Object.freeze({
    id: 'tickets-stale-response',
    title: '工单队列：旧回包覆盖最新筛选',
    description: '先切换到“待处理”，随后立即切换到“已解决”。待处理请求返回更慢时，列表可能被旧结果覆盖。请保证列表、数量和空态始终对应最后一次选择，并保持正常网络请求。',
    supportsNegativeControl: false,
  }),
  Object.freeze({
    id: 'tickets-request-bundle',
    title: '工单队列：跨文件修复请求状态串扰',
    description: '先切换“待处理”再切换“已解决”，迟到的待处理响应可能覆盖列表。快速重复点击同一状态，前一次失败也可能清空后一次成功的结果。请保证列表、空态、错误和加载提示都只由最近一次请求更新，并且失败后可以重试。',
    supportsNegativeControl: false,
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
  if(id==='tickets-request-bundle') {
    const fixtureDir=path.join(ROOT,'fixtures','tickets-bundle');
    const referenceDir=path.join(ROOT,'reference','tickets-bundle');
    return Object.freeze({
      ...item,fixtureDir,referenceDir,sourceFile:path.join(fixtureDir,'app.js'),
      referenceFile:path.join(referenceDir,'app.js'),editablePaths:Object.freeze(['app.js','request-state.js']),
      assessBaseline:assessTicketBundleBaseline,host:startTicketBundleFixture,
      verify:verifyTicketBundle,buildMcpCode:buildMcpTicketBundleVerificationCode,generateHidden:generateTicketHeldout,
      publicChecks:ticketBundlePublicCheckNames,hiddenChecks:ticketBundleHiddenCheckNames,
    });
  }
  if (id === 'tickets-stale-response') {
    const fixtureDir=path.join(ROOT,'fixtures','tickets');
    return Object.freeze({
      ...item, fixtureDir, sourceFile:path.join(fixtureDir,'app.js'),
      referenceFile:path.join(ROOT,'reference','tickets.fixed.js'),
      assessBaseline:assessTicketBaseline, host:startTicketFixture,
      verify:verifyTickets, buildMcpCode:buildMcpTicketVerificationCode, generateHidden:generateTicketHeldout,
      publicChecks:ticketPublicCheckNames, hiddenChecks:ticketHiddenCheckNames,
    });
  }
  return Object.freeze({
    ...item,
    fixtureDir: path.join(ROOT, 'fixtures', 'inventory'),
    sourceFile: sourceFiles[id],
    referenceFile: path.join(ROOT, 'reference', 'app.fixed.js'),
    assessBaseline: (result) => assessCaseBaseline(result, id),
    host:startFixture, verify, buildMcpCode:buildMcpVerificationCode, generateHidden:generateHeldoutDataset,
  });
}
