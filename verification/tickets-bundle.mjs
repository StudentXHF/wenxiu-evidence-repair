import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  assessTicketBaseline, buildMcpTicketVerificationCode, ticketHiddenCheckNames,
  ticketPublicCheckNames, verifyTickets,
} from './tickets.mjs';

const frozenOracle = JSON.parse(await readFile(new URL('./tickets-oracle.json', import.meta.url), 'utf8'));
const names = Object.freeze({
  repeat: '重复筛选：前一次请求失败不会清空后一次成功的工单',
  loading: '加载状态：旧请求结束时仍等待最新工单',
  retry: '失败重试：最新请求失败后可再次加载同一队列',
});
const staleErrorCode = 'TICKET_BUNDLE_STALE_ERROR';
export const ticketBundlePublicCheckNames = Object.freeze([...ticketPublicCheckNames, names.repeat]);
export const ticketBundleHiddenCheckNames = Object.freeze([
  ...ticketBundlePublicCheckNames, ...ticketHiddenCheckNames.slice(ticketPublicCheckNames.length), names.loading, names.retry,
]);

async function bundleOptions({ baseURL, artifactDir, phase = 'verification', oracleData }) {
  const oracle = oracleData ?? frozenOracle;
  const hidden = oracleData !== undefined;
  const statuses = { repeat: hidden ? 'in-progress' : 'resolved', loading: 'resolved', retry: 'open' };
  const expected = Object.fromEntries(Object.entries(statuses).map(([scenario, status]) => [
    scenario, oracle.filter((row) => row.status === status).map((row) => row.id),
  ]));
  const screenshotPaths = {};
  if (artifactDir) {
    await mkdir(artifactDir, { recursive: true });
    const prefix = String(phase).replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const scenario of Object.keys(names)) {
      screenshotPaths[scenario] = path.resolve(artifactDir, `${prefix}-failure-ticket-${scenario}.png`);
    }
  }
  return { origin: new URL(baseURL).origin, hidden, statuses, expected, names, staleErrorCode, screenshotPaths };
}

export async function verifyTicketBundle({ page, ...options }) {
  const ticketResult = await verifyTickets({ page, ...options });
  const bundleResult = await runBundleChecks(page, await bundleOptions(options));
  return mergeBundleResult(ticketResult, bundleResult, ticketPublicCheckNames.length);
}

export async function buildMcpTicketBundleVerificationCode(options) {
  const ticketSource = await buildMcpTicketVerificationCode(options);
  const prepared = await bundleOptions(options);
  return `async (page) => {
    const ticketResult = await (${ticketSource})(page);
    const fixturePage = await page.context().newPage();
    try {
      const bundleResult = await (${runBundleChecks.toString()})(fixturePage, ${JSON.stringify(prepared)});
      return (${mergeBundleResult.toString()})(ticketResult, bundleResult, ${ticketPublicCheckNames.length});
    } finally {
      try {
        if (!fixturePage.isClosed()) await fixturePage.close();
      } finally {
        try {
          if (!page.isClosed()) await page.bringToFront();
        } catch {}
      }
    }
  }`;
}

function mergeBundleResult(ticketResult, bundleResult, publicCount) {
  const checks = [
    ...ticketResult.checks.slice(0, publicCount), bundleResult.checks[0],
    ...ticketResult.checks.slice(publicCount), ...bundleResult.checks.slice(1),
  ];
  return {
    ...ticketResult,
    passed: checks.every((check) => check.passed),
    checks,
    screenshots: [...ticketResult.screenshots, ...bundleResult.screenshots],
  };
}

export function assessTicketBundleBaseline(result) {
  const reject = (detail) => ({ reproduced: false, detail });
  if (result?.passed !== false || !Array.isArray(result.checks)
    || result.checks.length !== ticketBundlePublicCheckNames.length
    || result.checks.some((check, index) => check?.name !== ticketBundlePublicCheckNames[index])) {
    return reject('工单双文件基线必须包含完整且有序的公开验收结果。');
  }
  const crossStatus = assessTicketBaseline({ ...result, checks: result.checks.slice(0, ticketPublicCheckNames.length) });
  if (!crossStatus.reproduced) return crossStatus;

  const repeat = result.checks.at(-1);
  const evidence = repeat.evidence;
  const expectedIds = frozenOracle.filter((row) => row.status === 'resolved').map((row) => row.id);
  const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
  if (repeat.passed !== false || repeat.kind !== 'assertion' || repeat.code !== staleErrorCode
    || repeat.screenshotError || typeof repeat.detail !== 'string'
    || evidence?.selectedStatus !== 'resolved' || !same(evidence.expectedIds, expectedIds)
    || !same(evidence.actualIds, []) || evidence.actualSummary !== '暂无可显示的工单' || evidence.errorVisible !== true
    || !same(repeat.observedRequests, [
      { requestPath: '/api/tickets?status=resolved', status: 200 }, { requestPath: '/api/tickets?status=resolved', status: 503 },
    ])) {
    return reject('未取得同一筛选第二次请求先成功、第一次请求随后失败并清空结果的完整证据。');
  }
  return { reproduced: true, detail: '迟到的待处理结果覆盖已解决队列，同一筛选前一次失败也清除了后一次成功的队列。三项控制检查通过。' };
}

// This function also runs in the Playwright MCP VM with no Node imports or URL global.
async function runBundleChecks(page, { origin, hidden, statuses, expected, names, staleErrorCode, screenshotPaths }) {
  const checks = [];
  const screenshots = [];
  const labels = { resolved: '已解决', 'in-progress': '处理中', open: '待处理' };
  page.setDefaultTimeout(6_000);
  await page.bringToFront();
  const app = page.locator('#ticket-app');
  const settled = () => page.locator('#ticket-app[data-loading="false"]').waitFor({ state: 'attached' });
  const apiPath = (status) => '/api/tickets?status=' + status;
  const matches = (request, status) => request.method() === 'GET'
    && (request.url() === origin + apiPath(status) || (status === 'all' && request.url() === origin + '/api/tickets'));
  const choose = (status) => page.locator('button[data-status="' + status + '"]').click();
  const same = (actual, target) => JSON.stringify(actual) === JSON.stringify(target);
  const snapshot = () => app.evaluate((root) => {
    const visible = (selector) => Boolean(root.querySelector(selector)?.getClientRects().length);
    return {
      selection: Array.from(root.querySelectorAll('button[data-status][aria-pressed="true"]'), (button) => button.dataset.status),
      ids: Array.from(root.querySelectorAll('#ticket-table tbody tr[data-ticket-id]'))
        .filter((row) => row.getClientRects().length).map((row) => row.dataset.ticketId),
      summary: root.querySelector('#ticket-summary')?.textContent.trim(),
      loading: visible('#ticket-loading'),
      loadingState: root.dataset.loading,
      error: visible('#ticket-error'),
      empty: visible('#ticket-empty'),
    };
  });

  function assert(condition, message, code, evidence) {
    if (condition) return;
    throw Object.assign(new Error(message), { code, evidence });
  }

  function expectQueue(state, scenario) {
    const status = statuses[scenario];
    const ids = expected[scenario];
    assert(same(state.selection, [status]) && same(state.ids, ids)
      && state.summary === labels[status] + ' · ' + ids.length + ' 张工单'
      && !state.loading && state.loadingState === 'false' && !state.error && !state.empty,
    '最新请求返回后，工单、数量和提示应与所选状态一致。', 'TICKET_BUNDLE_QUEUE_MISMATCH');
  }

  async function respond(status, action, expectedCode, observedRequests) {
    const [response] = await Promise.all([
      page.waitForResponse((value) => matches(value.request(), status)),
      action(),
    ]);
    if (observedRequests) observedRequests.push({ requestPath: apiPath(status), status: response.status() });
    if (response.status() !== expectedCode) throw new Error('工单接口返回意外状态码 ' + response.status());
    const readError = await response.finished();
    if (readError) throw readError;
    await settled();
  }

  function holdRequests(status, count) {
    const held = Array.from({ length: count }, () => {
      let release;
      const wait = new Promise((resolve) => { release = resolve; });
      return { wait, release };
    });
    const url = origin + apiPath(status);
    let next = 0;
    async function routeRequest(route) {
      if (!matches(route.request(), status) || next >= held.length) return route.fallback();
      const code = await held[next++].wait;
      try {
        if (code === 503) await route.fulfill({ status: 503, json: { error: 'Ticket fixture unavailable' } });
        else await route.continue();
      } catch {
        // An application may cancel an older request. Its terminal event is
        // observed separately and must report a cancellation.
      }
    }
    return {
      held,
      install: () => page.route(url, routeRequest),
      async close() {
        for (const request of held) request.release();
        await page.unroute(url, routeRequest);
      },
    };
  }

  async function selectAndObserve(status) {
    const [request] = await Promise.all([page.waitForRequest((item) => matches(item, status)), choose(status)]);
    const finished = page.waitForEvent('requestfinished', { predicate: (value) => value === request });
    const failed = page.waitForEvent('requestfailed', { predicate: (value) => value === request });
    const terminal = Promise.race([finished, failed]);
    terminal.catch(() => {});
    // Return a wrapper so callers can release the request before awaiting it.
    return { terminal };
  }

  async function verifyTerminal(observed, status, expectedCode, observedRequests, allowAbort = true) {
    const request = await observed.terminal;
    const failureText = request.failure()?.errorText;
    if (failureText) {
      if (allowAbort && /ERR_ABORTED|NS_BINDING_ABORTED/.test(failureText)) return;
      throw new Error('工单请求失败：' + failureText);
    }
    const response = await request.response();
    if (response?.status() !== expectedCode) throw new Error('未观察到预期的工单响应 ' + expectedCode);
    observedRequests.push({ requestPath: apiPath(status), status: expectedCode });
  }

  async function observe(callback) {
    const deadline = Date.now() + 750;
    do {
      callback(await snapshot());
      if (Date.now() >= deadline) break;
      await page.waitForTimeout(35);
    } while (true);
  }

  async function check(scenario, callback) {
    const observedRequests = [];
    try {
      await respond('all', () => page.goto(origin + '/', { waitUntil: 'domcontentloaded' }), 200);
      const detail = await callback(statuses[scenario], observedRequests);
      checks.push({ name: names[scenario], passed: true, kind: 'pass', detail, observedRequests });
    } catch (error) {
      let screenshotError;
      const output = screenshotPaths[scenario];
      if (output) {
        try {
          await page.screenshot({ path: output, fullPage: true, animations: 'disabled' });
          screenshots.push({ name: 'failure-ticket-' + scenario, path: output });
        } catch (captureError) {
          screenshotError = String(captureError.message || captureError).slice(0, 500);
        }
      }
      const assertion = typeof error.code === 'string' && error.code.startsWith('TICKET_BUNDLE_');
      checks.push({
        name: names[scenario], passed: false, kind: assertion ? 'assertion' : 'execution',
        code: assertion ? error.code : 'VERIFICATION_EXECUTION_ERROR',
        detail: String(error.message || error).slice(0, 2400), observedRequests,
        ...(error.evidence ? { evidence: error.evidence } : {}),
        ...(screenshotError ? { screenshotError } : {}),
      });
    }
  }

  await check('repeat', async (status, observedRequests) => {
    const gate = holdRequests(status, 1);
    await gate.install();
    try {
      const first = await selectAndObserve(status);
      await respond(status, () => choose(status), 200, observedRequests);
      expectQueue(await snapshot(), 'repeat');
      gate.held[0].release(503);
      await verifyTerminal(first, status, 503, observedRequests);
      await observe((state) => {
        assert(!state.error, '同一状态的第二次请求成功后，前一次失败清空了工单并显示错误。', staleErrorCode, {
          selectedStatus: state.selection[0], expectedIds: expected.repeat, actualIds: state.ids,
          actualSummary: state.summary, errorVisible: state.error,
        });
        expectQueue(state, 'repeat');
      });
      return '同一状态的旧请求失败或被取消后，仍显示第二次请求的工单。';
    } finally {
      await gate.close();
    }
  });

  if (hidden) {
    await check('loading', async (status, observedRequests) => {
      const gate = holdRequests(status, 2);
      await gate.install();
      try {
        const first = await selectAndObserve(status);
        const second = await selectAndObserve(status);
        const pending = await snapshot();
        gate.held[0].release(200);
        await verifyTerminal(first, status, 200, observedRequests);
        await observe((state) => {
          assert(same(state.selection, [status]) && state.loading && state.loadingState === 'true' && !state.error,
            '第二次请求仍未返回，旧请求结束后加载提示应继续显示。', 'TICKET_BUNDLE_LOADING_LOST');
          assert(same(state.ids, pending.ids) && state.summary === pending.summary && state.empty === pending.empty,
            '最新请求仍未返回，旧响应不应更新列表、数量或空态。', 'TICKET_BUNDLE_PENDING_QUEUE_CHANGED',
            { expectedIds:pending.ids, actualIds:state.ids, expectedSummary:pending.summary, actualSummary:state.summary });
        });
        gate.held[1].release(200);
        await verifyTerminal(second, status, 200, observedRequests, false);
        await settled();
        expectQueue(await snapshot(), 'loading');
        return '最新请求仍挂起时，旧响应没有更改列表、数量、空态和加载提示。';
      } finally {
        await gate.close();
      }
    });

    await check('retry', async (status, observedRequests) => {
      const gate = holdRequests(status, 1);
      await gate.install();
      try {
        gate.held[0].release(503);
        await respond(status, () => choose(status), 503, observedRequests);
        const failure = await snapshot();
        assert(same(failure.selection, [status]) && failure.error && !failure.loading && failure.loadingState === 'false'
          && !failure.empty && !failure.ids.length,
          '当前筛选失败时应显示错误并结束加载。', 'TICKET_BUNDLE_CURRENT_ERROR_HIDDEN');
        await respond(status, () => choose(status), 200, observedRequests);
        expectQueue(await snapshot(), 'retry');
        return '最新请求失败时显示错误，重新选择同一状态后恢复正常队列。';
      } finally {
        await gate.close();
      }
    });
  }
  return { checks, screenshots };
}
