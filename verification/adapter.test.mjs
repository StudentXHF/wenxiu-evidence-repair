import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { buildMcpVerificationCode } from './verify.mjs';

test('generated MCP verification runs without Node or URL globals and preserves caller tab', async () => {
  const code = await buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123', phase: 'adapter-test' });
  const run = new vm.Script(`(${code})`).runInNewContext({});
  let created = 0;
  let foreground = 0;
  let navigatedCaller = false;
  let fixtureNavigations = 0;
  let fixtureCloses = 0;
  let callerFocused = 0;
  const fixturePage = {
    bringToFront: async () => { foreground += 1; },
    setDefaultTimeout: () => {},
    goto: async () => { fixtureNavigations += 1; throw new Error('Deliberate unavailable fixture'); },
    locator: () => { throw new Error('Deliberate unavailable fixture'); },
    isClosed: () => fixtureCloses > 0,
    close: async () => { fixtureCloses += 1; },
  };
  const existingPage = {
    goto: async () => { navigatedCaller = true; },
    context: () => ({ newPage: async () => { created += 1; return fixturePage; } }),
    isClosed: () => false,
    bringToFront: async () => { callerFocused += 1; },
    close: async () => { throw new Error('Caller page must never be closed'); },
  };
  const result = await run(existingPage);
  assert.equal(created, 1);
  assert.ok(foreground >= 1);
  assert.equal(navigatedCaller, false);
  assert.equal(fixtureNavigations, 12);
  assert.equal(fixtureCloses, 1);
  assert.equal(callerFocused, 1);
  assert.equal(result.passed, false);
  assert.equal(result.checks.length, 12);
  assert.ok(result.checks.every((check) => !check.passed));
  assert.ok(result.checks.every((check) => check.detail.includes('Deliberate unavailable fixture')));
  assert.ok(result.checks.every((check) => check.kind === 'execution'));
  assert.ok(result.checks.every((check) => Array.isArray(check.observedRequests) && check.observedRequests.length === 0));
  assert.equal(result.schemaVersion, 2);
  assert.equal(result.oracleSource, 'frozen');
});

test('adapter rejects external navigation', async () => {
  await assert.rejects(buildMcpVerificationCode({ baseURL: 'https://example.com' }), /localhost/);
});

test('created page closes on setup error without closing caller, context, or browser', async () => {
  const code = await buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123' });
  const run = new vm.Script(`(${code})`).runInNewContext({});
  for (const callerClosed of [false, true]) {
    let createdCloses = 0, callerFocus = 0;
    const fixturePage = {
      bringToFront: async () => { throw new Error('Deliberate page setup failure'); },
      isClosed: () => false,
      close: async () => { createdCloses += 1; },
    };
    const forbiddenClose = async () => { throw new Error('Only the owned fixture page may be closed'); };
    const caller = {
      context: () => ({ newPage: async () => fixturePage, close: forbiddenClose, browser: () => ({ close: forbiddenClose }) }),
      isClosed: () => callerClosed,
      bringToFront: async () => { callerFocus += 1; },
      close: forbiddenClose,
    };
    await assert.rejects(run(caller), /Deliberate page setup failure/);
    assert.equal(createdCloses, 1);
    assert.equal(callerFocus, callerClosed ? 0 : 1);
  }
});

test('host-supplied hidden oracle replaces the frozen data and is versioned', async () => {
  const data = JSON.parse(await readFile(new URL('./oracle.json', import.meta.url), 'utf8'));
  data[0].id = 'hidden-first-id';
  data[0].name = '可信隐藏商品';
  data[0].price = 123.45;
  const code = await buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123', oracleData: data });
  assert.ok(code.includes('hidden-first-id'));
  assert.ok(code.includes('可信隐藏商品'));
  const run = new vm.Script(`(${code})`).runInNewContext({});
  const fixturePage = {
    bringToFront: async () => {}, setDefaultTimeout: () => {},
    goto: async () => { throw new Error('No browser is launched by this test'); },
    isClosed: () => false, close: async () => {},
  };
  const result = await run({ context: () => ({ newPage: async () => fixturePage }), isClosed: () => false, bringToFront: async () => {} });
  assert.equal(result.oracleSource, 'provided');
  assert.equal(result.oracleSha256, createHash('sha256').update(JSON.stringify(data)).digest('hex'));
});

test('malformed or insufficient hidden oracle is rejected before browser code is produced', async () => {
  const data = JSON.parse(await readFile(new URL('./oracle.json', import.meta.url), 'utf8'));
  await assert.rejects(buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123', oracleData: [] }), /至少包含/);
  data[1].id = data[0].id;
  await assert.rejects(buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123', oracleData: data }), /重复 ID/);
});

function mockInventoryPage(data, { status = 200 } = {}) {
  const labels = { all: '全部', office: '办公', digital: '数码', home: '家居', archived: '已停产' };
  let selected = 'all', category = 'all', requestedCategory = 'all', pageNumber = 1, responseWaiter;
  const matching = () => requestedCategory === 'all' ? data : data.filter((item) => item.category === requestedCategory);
  const reset = async () => { selected = category = requestedCategory = 'all'; pageNumber = 1; };
  return {
    bringToFront: async () => {}, setDefaultTimeout: () => {}, goto: reset, reload: reset,
    isClosed: () => false, close: async () => {},
    waitForResponse: (predicate) => new Promise((resolve, reject) => { responseWaiter = { predicate, resolve, reject }; }),
    locator: (selector) => ({
      waitFor: async () => {},
      selectOption: async (value) => { selected = value; },
      isVisible: async () => selector === '#empty-state' ? matching().length === 0 : selector !== '#error-message',
      isEnabled: async () => true,
      isDisabled: async () => selector === '#previous-page' ? pageNumber === 1 : pageNumber >= Math.max(1, Math.ceil(matching().length / 5)),
      inputValue: async () => selected,
      innerText: async () => selector === '#result-summary' ? `${labels[category]}分类 · 共 ${matching().length} 件商品` : `第 ${pageNumber} 页 / 共 ${Math.max(1, Math.ceil(matching().length / 5))} 页`,
      evaluateAll: async () => matching().slice((pageNumber - 1) * 5, pageNumber * 5).map((item) => ({
        id: item.id, cells: [item.name, item.id, labels[item.category], String(item.stock), `¥ ${item.price.toFixed(2)}`, '有库存'],
      })),
      click: async () => {
        if (selector === '#apply-filter') { category = selected; pageNumber = 1; }
        else if (selector === '#reset-filter') { selected = category = 'all'; pageNumber = 1; }
        else if (selector === '#next-page') pageNumber += 1;
        else if (selector === '#previous-page') pageNumber -= 1;
        // Simulate the observed defect at the transport boundary. The adapter
        // must capture what happened, without adding the expected category.
        requestedCategory = pageNumber === 1 ? category : 'all';
        const query = `page=${pageNumber}&pageSize=5${requestedCategory === 'all' ? '' : `&category=${requestedCategory}`}`;
        const response = {
          url: () => `http://127.0.0.1:32123/api/products?${query}`,
          request: () => ({ method: () => 'GET', headers: () => { throw new Error('Headers must not be inspected'); } }),
          status: () => status, ok: () => status >= 200 && status < 300,
          headers: () => { throw new Error('Headers must not be inspected'); },
        };
        const waiter = responseWaiter; responseWaiter = null;
        if (!waiter || !waiter.predicate(response)) throw new Error('Unexpected mock response');
        waiter.resolve(response);
      },
    }),
  };
}

test('per-check traces capture real relative request paths for failed and control checks', async () => {
  const data = JSON.parse(await readFile(new URL('./oracle.json', import.meta.url), 'utf8'));
  const code = await buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123' });
  const run = new vm.Script(`(${code})`).runInNewContext({});
  const page = mockInventoryPage(data);
  const result = await run({ context: () => ({ newPage: async () => page }), isClosed: () => false, bringToFront: async () => {} });
  const control = result.checks.find((check) => check.name === '办公分类：第一页及精确总数');
  const failure = result.checks.find((check) => check.name === '办公分类：翻页后保留筛选条件');
  assert.equal(control.passed, true);
  assert.equal(failure.kind, 'assertion');
  assert.deepEqual(JSON.parse(JSON.stringify(control.observedRequests)), [{ requestPath: '/api/products?page=1&pageSize=5&category=office', status: 200 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(failure.observedRequests)), [
    { requestPath: '/api/products?page=1&pageSize=5&category=office', status: 200 },
    { requestPath: '/api/products?page=2&pageSize=5', status: 200 },
  ]);
  assert.equal(result.checks[0].observedRequests.length, 0, 'initial navigation is not an observed user action');
  for (const check of result.checks) for (const observed of check.observedRequests) {
    assert.deepEqual(Object.keys(observed).sort(), ['requestPath', 'status']);
    assert.ok(observed.requestPath.startsWith('/api/products?'));
    assert.ok(!observed.requestPath.includes('http'));
  }
});

test('HTTP failures retain their response path and status without leaking across checks', async () => {
  const data = JSON.parse(await readFile(new URL('./oracle.json', import.meta.url), 'utf8'));
  const code = await buildMcpVerificationCode({ baseURL: 'http://127.0.0.1:32123' });
  const run = new vm.Script(`(${code})`).runInNewContext({});
  const page = mockInventoryPage(data, { status: 503 });
  const result = await run({ context: () => ({ newPage: async () => page }), isClosed: () => false, bringToFront: async () => {} });
  assert.equal(result.checks[0].passed, true);
  assert.equal(result.checks[0].observedRequests.length, 0);
  for (const check of result.checks.slice(1)) {
    assert.equal(check.kind, 'execution');
    assert.equal(check.observedRequests.length, 1);
    assert.equal(check.observedRequests[0].status, 503);
  }
});
