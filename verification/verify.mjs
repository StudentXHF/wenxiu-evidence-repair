import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

// This oracle lives outside the repair workspace. Never derive expectations from
// /api/products or the candidate's data.json, JavaScript, or DOM totals.
const oracleBytes = await readFile(new URL('./oracle.json', import.meta.url));
const oracle = Object.freeze(JSON.parse(oracleBytes).map((item) => Object.freeze(item)));
export const oracleSha256 = createHash('sha256').update(oracleBytes).digest('hex');

function trustedOracleData(value) {
  if (!Array.isArray(value)) throw new TypeError('oracleData 必须是可信宿主提供的商品数组。');
  const ids = new Set();
  const counts = { office: 0, digital: 0, home: 0 };
  const normalized = value.map((item) => {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)
      || typeof item.name !== 'string' || !item.name || !Object.hasOwn(counts, item.category)
      || !Number.isInteger(item.stock) || item.stock < 0 || !Number.isFinite(item.price) || item.price < 0) {
      throw new TypeError('oracleData 商品字段不合法或存在重复 ID。');
    }
    ids.add(item.id); counts[item.category] += 1;
    return { id: item.id, name: item.name, category: item.category, stock: item.stock, price: item.price };
  });
  if (counts.office < 11 || counts.digital < 6 || counts.home < 6) {
    throw new TypeError('oracleData 需至少包含 11 件办公、6 件数码及 6 件家居商品以执行全部分页检查。');
  }
  return normalized;
}

async function verificationOptions({ baseURL, artifactDir, phase = 'verification', oracleData }) {
  const base = new URL(baseURL);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error('Verification is restricted to a localhost HTTP fixture.');
  }
  if (base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('The fixture URL must be a plain localhost origin.');
  }
  const safePhase = String(phase).replace(/[^a-zA-Z0-9_-]/g, '_');
  const screenshotPaths = {};
  if (artifactDir) {
    await mkdir(artifactDir, { recursive: true });
    for (const name of ['office-page-2', 'reset-all', 'category-switch', ...Array.from({ length: 12 }, (_, index) => `failure-${String(index + 1).padStart(2, '0')}`)]) {
      screenshotPaths[name] = path.resolve(artifactDir, `${safePhase}-${name}.png`);
    }
  }
  const supplied = oracleData !== undefined;
  const preparedOracle = supplied ? trustedOracleData(oracleData) : oracle;
  const oracleDigest = supplied ? createHash('sha256').update(JSON.stringify(preparedOracle)).digest('hex') : oracleSha256;
  return { base: { origin: base.origin, href: base.href }, oracle: preparedOracle, screenshotPaths, oracleSource: supplied ? 'provided' : 'frozen', oracleDigest };
}

/** Run acceptance checks on a caller-owned Playwright page. Never opens a browser. */
export async function verify({ page, ...options }) {
  if (!page || typeof page.goto !== 'function') throw new TypeError('An existing Playwright page is required.');
  return runBrowserVerification(page, await verificationOptions(options));
}

/** Generate self-contained MCP code; only the supplied Playwright page is needed. */
export async function buildMcpVerificationCode(options) {
  const prepared = await verificationOptions(options);
  return `async (page) => {\n  const fixturePage = await page.context().newPage();\n  try {\n    await fixturePage.bringToFront();\n    return await (${runBrowserVerification.toString()})(fixturePage, ${JSON.stringify(prepared)});\n  } finally {\n    try {\n      if (!fixturePage.isClosed()) await fixturePage.close();\n    } finally {\n      try {\n        if (!page.isClosed()) await page.bringToFront();\n      } catch {}\n    }\n  }\n}`;
}

// Keep this function self-contained. MCP evaluates it in a restricted VM with
// page and JavaScript built-ins, without Node imports or the URL global.
async function runBrowserVerification(page, { base, oracle, screenshotPaths, oracleSource, oracleDigest }) {
  const labels = { all: '全部', office: '办公', digital: '数码', home: '家居', archived: '已停产' };
  const pageSize = 5;
  const checks = [];
  const screenshots = [];
  const requestTrace = [];
  page.setDefaultTimeout(8_000);
  await page.bringToFront();

  async function settled() {
    await page.locator('#inventory-app[data-loading="false"]').waitFor({ state: 'attached' });
  }
  async function clickControl(selector) {
    const control = page.locator(selector);
    if (!await control.isVisible() || !await control.isEnabled()) {
      throw new Error(`操作控件不可用：${selector}`);
    }
    try {
      await control.click({ timeout: 2500 });
    } catch (error) {
      // Background Chrome can suspend the animation frames used by the normal
      // stability check. Only bypass that check for a visible, enabled control.
      if (!String(error.message).includes('Timeout') || !await control.isVisible() || !await control.isEnabled()) throw error;
      await page.bringToFront();
      await control.click({ force: true, timeout: 2500 });
    }
  }
  async function actionAndSettle(action) {
    const [response] = await Promise.all([
      page.waitForResponse((item) => {
        return item.url().split('?')[0] === `${base.origin}/api/products` && item.request().method() === 'GET';
      }),
      action(),
    ]);
    requestTrace.push({ requestPath: response.url().slice(base.origin.length), status: response.status() });
    if (!response.ok()) throw new Error(`商品接口响应 ${response.status()}`);
    await settled();
  }
  async function applyCategory(category) {
    await page.locator('#category').selectOption(category);
    await actionAndSettle(() => clickControl('#apply-filter'));
  }
  async function screenshot(name) {
    const output = screenshotPaths[name];
    if (!output) return;
    await page.screenshot({ path: output, fullPage: true, animations: 'disabled' });
    screenshots.push({ name, path: output });
  }
  async function check(name, callback) {
    const checkNumber = checks.length + 1;
    const traceStart = requestTrace.length;
    try {
      // Independent navigation resets the application state before each case.
      // A prior broken reset/category switch must not contaminate later checks.
      await page.goto(base.href, { waitUntil: 'networkidle' });
      await settled();
      await callback();
      checks.push({ name, passed: true, kind: 'pass', detail: '与独立冻结数据集一致', observedRequests: requestTrace.slice(traceStart) });
    } catch (error) {
      let screenshotError;
      try {
        await screenshot(`failure-${String(checkNumber).padStart(2, '0')}`);
      } catch (captureError) {
        screenshotError = String(captureError.message || captureError).slice(0, 500);
      }
      const assertion = error.failureKind === 'assertion';
      checks.push({
        name, passed: false, kind: assertion ? 'assertion' : 'execution',
        code: assertion ? error.code : 'VERIFICATION_EXECUTION_ERROR',
        detail: String(error.message || error).slice(0, 2400),
        observedRequests: requestTrace.slice(traceStart),
        ...(error.evidence ? { evidence: error.evidence } : {}),
        ...(screenshotError ? { screenshotError } : {}),
      });
    }
  }
  function assert(condition, message, code = 'ASSERTION_FAILED', evidence) {
    if (!condition) {
      const error = new Error(message);
      error.failureKind = 'assertion';
      error.code = code;
      if (evidence) error.evidence = evidence;
      throw error;
    }
  }
  async function expectPage(category, number) {
    const matching = category === 'all' ? oracle : oracle.filter((item) => item.category === category);
    const expected = matching.slice((number - 1) * pageSize, number * pageSize);
    const pages = Math.max(1, Math.ceil(matching.length / pageSize));
    const observed = await page.locator('#product-table tbody tr').evaluateAll((rows) => rows.map((row) => ({
      id: row.getAttribute('data-product-id'),
      cells: Array.from(row.querySelectorAll('td'), (cell) => cell.textContent.trim()),
    })));
    const expectedIds = expected.map((item) => item.id);
    const actualIds = observed.map((item) => item.id);
    assert(JSON.stringify(actualIds) === JSON.stringify(expectedIds), `商品记录不匹配：期望 ${JSON.stringify(expectedIds)}，实际 ${JSON.stringify(actualIds)}`, 'PRODUCT_RECORD_MISMATCH', { expectedIds, actualIds });
    for (let i = 0; i < expected.length; i += 1) {
      const item = expected[i];
      const expectedCells = [item.name, item.id, labels[item.category], String(item.stock), `¥ ${item.price.toFixed(2)}`, '有库存'];
      assert(JSON.stringify(observed[i].cells) === JSON.stringify(expectedCells), `${item.id} 的名称、分类、库存、价格或状态与冻结数据不一致`);
    }
    assert(await page.locator('#category').inputValue() === category, `筛选控件未保留 ${labels[category]}`);
    const expectedSummary = `${labels[category]}分类 · 共 ${matching.length} 件商品`;
    const summary = await page.locator('#result-summary').innerText();
    assert(summary === expectedSummary, `统计不匹配：期望「${expectedSummary}」，实际「${summary}」`);
    const expectedPagination = `第 ${number} 页 / 共 ${pages} 页`;
    const pagination = await page.locator('#page-indicator').innerText();
    assert(pagination === expectedPagination, `分页不匹配：期望「${expectedPagination}」，实际「${pagination}」`);
    assert(await page.locator('#previous-page').isDisabled() === (number === 1), '上一页按钮边界状态不正确');
    assert(await page.locator('#next-page').isDisabled() === (number >= pages), '下一页按钮边界状态不正确');
    assert(await page.locator('#empty-state').isVisible() === (expected.length === 0), '空列表提示状态不正确');
    assert(!await page.locator('#error-message').isVisible(), '页面出现接口错误提示');
  }

  // Each scenario starts with a fresh page load; assertions never abort later
  // scenarios, so the baseline produces complete, independent evidence.
  await check('全部商品：首屏记录与分页边界', async () => {
    await expectPage('all', 1);
  });
  await check('全部商品：第二页记录', async () => {
    await applyCategory('all');
    await actionAndSettle(() => clickControl('#next-page'));
    await expectPage('all', 2);
  });
  await check('办公分类：第一页及精确总数', async () => {
    await applyCategory('office');
    await expectPage('office', 1);
  });
  await check('办公分类：翻页后保留筛选条件', async () => {
    await applyCategory('office');
    await actionAndSettle(() => clickControl('#next-page'));
    await screenshot('office-page-2');
    await expectPage('office', 2);
  });
  await check('办公分类：第三页尾页及下一页边界', async () => {
    await applyCategory('office');
    await actionAndSettle(() => clickControl('#next-page'));
    await actionAndSettle(() => clickControl('#next-page'));
    await expectPage('office', 3);
  });
  await check('办公分类：返回上一页仍保留筛选', async () => {
    await applyCategory('office');
    await actionAndSettle(() => clickControl('#next-page'));
    await actionAndSettle(() => clickControl('#previous-page'));
    await expectPage('office', 1);
  });
  await check('数码分类：第二页及尾页边界', async () => {
    await applyCategory('digital');
    await actionAndSettle(() => clickControl('#next-page'));
    await expectPage('digital', 2);
  });
  await check('家居分类：第二页及尾页边界', async () => {
    await applyCategory('home');
    await actionAndSettle(() => clickControl('#next-page'));
    await expectPage('home', 2);
  });
  await check('分类切换：从第二页回到新分类第一页', async () => {
    await applyCategory('office');
    await actionAndSettle(() => clickControl('#next-page'));
    await applyCategory('digital');
    await screenshot('category-switch');
    await expectPage('digital', 1);
  });
  await check('无匹配分类：空态及禁用分页', async () => {
    await applyCategory('archived');
    await expectPage('archived', 1);
  });
  await check('重置筛选：恢复全部商品第一页', async () => {
    await applyCategory('office');
    await actionAndSettle(() => clickControl('#next-page'));
    await actionAndSettle(() => clickControl('#reset-filter'));
    await screenshot('reset-all');
    await expectPage('all', 1);
  });
  await check('刷新页面：恢复默认分类及数据', async () => {
    await applyCategory('digital');
    await page.reload({ waitUntil: 'networkidle' });
    await settled();
    await expectPage('all', 1);
  });

  return { schemaVersion: 2, oracleSource, oracleSha256: oracleDigest, passed: checks.length > 0 && checks.every((item) => item.passed), checks, screenshots };
}
