import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const names = Object.freeze({
  initial: '默认队列：显示全部工单及准确总数',
  normal: '常规筛选：显示处理中工单',
  empty: '空队列：显示已升级空态并能返回全部工单',
  stale: '快速切换：迟到的待处理响应不会覆盖已解决',
  reverse: '反向切换：迟到的已解决响应不会覆盖待处理',
  staleEmpty: '切换到空队列：迟到的处理中响应不会清除空态',
  staleError: '过期请求失败：保持最新的已解决队列',
});
export const ticketPublicCheckNames = Object.freeze([names.initial, names.normal, names.empty, names.stale]);
export const ticketHiddenCheckNames = Object.freeze([...ticketPublicCheckNames, names.reverse, names.staleEmpty, names.staleError]);
const ticketStatuses = ['open', 'in-progress', 'resolved'];
const priorities = ['urgent', 'high', 'normal'];
const staleCode = 'TICKET_STALE_RESPONSE';
const digest = (value) => createHash('sha256').update(value).digest('hex');

// The verifier owns this copy. API values and candidate files are only observations.
const frozenBytes = await readFile(new URL('./tickets-oracle.json', import.meta.url));
const frozenOracle = prepareData(JSON.parse(frozenBytes));
const frozenDigest = digest(frozenBytes);

function prepareData(value) {
  if (!Array.isArray(value)) throw new TypeError('oracleData 必须是可信宿主提供的工单数组。');
  const ids = new Set();
  const counts = { open: 0, 'in-progress': 0, resolved: 0 };
  const data = value.map((item) => {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || ids.has(item.id)
      || typeof item.title !== 'string' || !item.title.trim()
      || typeof item.team !== 'string' || !item.team.trim()
      || !ticketStatuses.includes(item.status) || !priorities.includes(item.priority)) {
      throw new TypeError('oracleData 工单字段无效或存在重复 ID。');
    }
    ids.add(item.id);
    counts[item.status] += 1;
    return Object.freeze({ id: item.id, title: item.title, team: item.team, priority: item.priority, status: item.status });
  });
  if (Object.values(counts).some((count) => count < 2)) {
    throw new TypeError('oracleData 需至少包含两张待处理、处理中及已解决工单。');
  }
  return Object.freeze(data);
}

export function generateTicketHeldout(seed = randomBytes(16).toString('hex')) {
  if (typeof seed !== 'string' || !seed.length || seed.length > 128) throw new TypeError('Invalid ticket held-out seed');
  let counter = 0;
  const next = () => createHash('sha256').update(`${seed}:${counter++}`).digest().readUInt32LE(0);
  const teams = ['技术支持', '现场运营', '客户服务', '平台值班'];
  const titles = ['通知接收异常', '数据同步延迟', '现场设备待确认', '服务记录核对', '附件读取超时', '业务资料待补充'];
  const items = [];
  for (const status of ticketStatuses) {
    const count = 2 + next() % 5;
    for (let i = 0; i < count; i += 1) {
      const id = `TK-${status}-${i}-${next().toString(16).padStart(8, '0')}`;
      const title = `${titles[next() % titles.length]} #${100 + next() % 900}`;
      const team = teams[next() % teams.length];
      const priority = priorities[next() % priorities.length];
      items.push({ id, title, team, priority, status });
    }
  }
  for (let i = items.length - 1; i > 0; i -= 1) {
    const index = next() % (i + 1);
    [items[i], items[index]] = [items[index], items[i]];
  }
  return { seed, items, sha256: digest(JSON.stringify(items)) };
}

async function verificationOptions({ baseURL, artifactDir, phase = 'verification', oracleData }) {
  const base = new URL(baseURL);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) {
    throw new Error('Verification is restricted to a localhost HTTP fixture.');
  }
  if (base.username || base.password || base.pathname !== '/' || base.search || base.hash) {
    throw new Error('The fixture URL must be a plain localhost origin.');
  }
  const provided = oracleData !== undefined;
  const oracle = provided ? prepareData(oracleData) : frozenOracle;
  const oracleSource = provided ? 'provided' : 'frozen';
  const oracleSha256 = provided ? digest(JSON.stringify(oracle)) : frozenDigest;
  const screenshotPaths = {};
  if (artifactDir) {
    await mkdir(artifactDir, { recursive: true });
    const prefix = String(phase).replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const name of ['ticket-queue', 'ticket-empty', 'ticket-race', ...Object.keys(names).map((_, index) => `failure-0${index + 1}`)]) {
      screenshotPaths[name] = path.resolve(artifactDir, `${prefix}-${name}.png`);
    }
  }
  return { origin: base.origin, oracle, oracleSource, oracleSha256, screenshotPaths, names, staleCode };
}

/** Run on a caller-owned Playwright page. */
export async function verifyTickets({ page, ...options }) {
  if (!page || typeof page.goto !== 'function') throw new TypeError('An existing Playwright page is required.');
  return runTicketChecks(page, await verificationOptions(options));
}

/** Generate a self-contained verifier for Playwright MCP's restricted JavaScript VM. */
export async function buildMcpTicketVerificationCode(options) {
  const prepared = await verificationOptions(options);
  return `async (page) => {
  const fixturePage = await page.context().newPage();
  try {
    return await (${runTicketChecks.toString()})(fixturePage, ${JSON.stringify(prepared)});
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

export function assessTicketBaseline(result) {
  const reject = (detail) => ({ reproduced: false, detail });
  if (result?.schemaVersion !== 2 || result.oracleSource !== 'frozen' || result.oracleSha256 !== frozenDigest
    || !Array.isArray(result.checks) || result.checks.length !== ticketPublicCheckNames.length) {
    return reject('工单基线必须使用完整的公开冻结验收结果。');
  }
  const checks = new Map(result.checks.map((check) => [check?.name, check]));
  if (!ticketPublicCheckNames.every((name) => checks.has(name))) return reject('工单基线的检查名称缺失或重复。');
  if (result.checks.some((check) => check.screenshotError || check.kind === 'execution' || typeof check.detail !== 'string')) {
    return reject('浏览器、接口或取证执行异常，无法证明工单故障已复现。');
  }
  if (!ticketPublicCheckNames.slice(0, -1).every((name) => checks.get(name).passed === true && checks.get(name).kind === 'pass')) {
    return reject('普通筛选或空队列控制检查失败，无法确认单一故障。');
  }
  const target = checks.get(names.stale);
  const evidence = target.evidence;
  const statusIds = (status) => frozenOracle.filter((item) => item.status === status).map((item) => item.id);
  const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
  if (result.passed !== false || target.passed !== false || target.kind !== 'assertion' || target.code !== staleCode
    || evidence?.selectedStatus !== 'resolved'
    || !same(evidence.expectedIds, statusIds('resolved')) || !same(evidence.actualIds, statusIds('open'))
    || evidence.actualSummary !== `待处理 · ${statusIds('open').length} 张工单`
    || !same(target.observedRequests, [
      { requestPath: '/api/tickets?status=resolved', status: 200 },
      { requestPath: '/api/tickets?status=open', status: 200 },
    ])) {
    return reject('未取得已解决响应先到、待处理响应后到并覆盖记录的完整证据。');
  }
  return { reproduced: true, detail: '较早发出的待处理请求最后返回，覆盖了已解决列表。三项控制检查通过。' };
}

// This function must stay self-contained. The MCP evaluator provides JavaScript
// built-ins and Playwright's page, but no Node imports, URL global, or timers.
async function runTicketChecks(page, { origin, oracle, oracleSource, oracleSha256, screenshotPaths, names, staleCode }) {
  const labels = { all: '全部', open: '待处理', 'in-progress': '处理中', resolved: '已解决', escalated: '已升级' };
  const priorities = { normal: '普通', high: '高', urgent: '紧急' };
  const checks = [];
  const screenshots = [];
  let observedRequests = [];
  page.setDefaultTimeout(6_000);
  await page.bringToFront();

  const apiPath = (status) => '/api/tickets?status=' + status;
  const requestMatches = (request, status) => request.method() === 'GET'
    && (request.url() === origin + apiPath(status) || (status === 'all' && request.url() === origin + '/api/tickets'));
  const itemsFor = (status) => status === 'all' ? oracle : oracle.filter((item) => item.status === status);
  const summaryFor = (status, count) => `${labels[status]} · ${count} 张工单`;
  const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);

  async function settled() {
    await page.locator('#ticket-app[data-loading="false"]').waitFor({ state: 'attached' });
  }

  async function choose(status) {
    const control = page.locator(`button[data-status="${status}"]`);
    if (!await control.isVisible() || !await control.isEnabled()) throw new Error(`筛选控件不可用：${labels[status]}`);
    try {
      await control.click({ timeout: 2500 });
    } catch (error) {
      if (!String(error.message).includes('Timeout') || !await control.isVisible() || !await control.isEnabled()) throw error;
      await page.bringToFront();
      await control.click({ force: true, timeout: 2500 });
    }
  }

  function trace(response, status) {
    const requestPath = response.url() === origin + '/api/tickets' ? '/api/tickets' : apiPath(status);
    observedRequests.push({ requestPath, status: response.status() });
  }

  async function responseFor(status, action, record = true) {
    const [response] = await Promise.all([
      page.waitForResponse((item) => requestMatches(item.request(), status)),
      action(),
    ]);
    if (record) trace(response, status);
    if (!response.ok()) throw new Error(`${labels[status]}工单接口返回 ${response.status()}`);
    const readError = await response.finished();
    if (readError) throw readError;
    await settled();
  }

  async function screenshot(name) {
    const output = screenshotPaths[name];
    if (!output) return;
    await page.screenshot({ path: output, fullPage: true, animations: 'disabled' });
    screenshots.push({ name, path: output });
  }

  async function check(name, callback) {
    observedRequests = [];
    try {
      await responseFor('all', () => page.goto(origin + '/', { waitUntil: 'domcontentloaded' }), false);
      const detail = await callback();
      checks.push({ name, passed: true, kind: 'pass', detail: detail ?? '工单明细、筛选和总数与独立数据一致。', observedRequests });
    } catch (error) {
      let screenshotError;
      try {
        await screenshot(`failure-0${checks.length + 1}`);
      } catch (captureError) {
        screenshotError = String(captureError.message || captureError).slice(0, 500);
      }
      const assertion = error.failureKind === 'assertion';
      checks.push({
        name, passed: false, kind: assertion ? 'assertion' : 'execution',
        code: assertion ? error.code : 'VERIFICATION_EXECUTION_ERROR',
        detail: String(error.message || error).slice(0, 2400), observedRequests,
        ...(error.evidence ? { evidence: error.evidence } : {}),
        ...(screenshotError ? { screenshotError } : {}),
      });
    }
  }

  function assert(condition, detail, code = 'TICKET_QUEUE_MISMATCH', evidence) {
    if (condition) return;
    const error = new Error(detail);
    error.failureKind = 'assertion';
    error.code = code;
    error.evidence = evidence;
    throw error;
  }

  async function expectQueue(status, staleStatus, transportDetail) {
    const expected = itemsFor(status);
    const observed = await page.locator('#ticket-app').evaluate((app) => {
      const visible = (selector) => Boolean(app.querySelector(selector)?.getClientRects().length);
      const text = (node, selector) => node.querySelector(selector)?.textContent.trim() ?? null;
      return {
        rows: Array.from(app.querySelectorAll('#ticket-table tbody tr')).filter((row) => row.getClientRects().length).map((row) => ({
          id: row.getAttribute('data-ticket-id'),
          cells: [text(row, '.ticket-title'), text(row, '.ticket-id'), text(row, 'td:nth-child(2)'), text(row, 'td:nth-child(3)'), text(row, 'td:nth-child(4)')],
        })),
        active: Array.from(app.querySelectorAll('button[data-status][aria-pressed="true"]'), (button) => button.dataset.status),
        summary: text(app, '#ticket-summary'),
        empty: visible('#ticket-empty'),
        error: visible('#ticket-error'),
        loading: visible('#ticket-loading'),
      };
    });
    const expectedIds = expected.map((ticket) => ticket.id);
    const actualIds = observed.rows.map((row) => row.id);
    const evidence = { expectedIds, actualIds, selectedStatus: observed.active[0], actualSummary: observed.summary };
    const context = transportDetail ? transportDetail + ' ' : '';
    assert(same(observed.active, [status]), context + `所选筛选项应为「${labels[status]}」。`);
    if (staleStatus && same(actualIds, itemsFor(staleStatus).map((ticket) => ticket.id))
      && observed.summary === summaryFor(staleStatus, itemsFor(staleStatus).length)) {
      assert(false, context + `筛选仍为「${labels[status]}」，但列表被「${labels[staleStatus]}」响应覆盖。期望 ${JSON.stringify(expectedIds)}，实际 ${JSON.stringify(actualIds)}。`, staleCode, evidence);
    }
    assert(same(actualIds, expectedIds), context + `工单记录不匹配：期望 ${JSON.stringify(expectedIds)}，实际 ${JSON.stringify(actualIds)}。`, 'TICKET_RECORD_MISMATCH', evidence);
    const cells = expected.map((item) => [item.title, item.id, item.team, priorities[item.priority], labels[item.status]]);
    assert(same(observed.rows.map((row) => row.cells), cells), context + '工单标题、负责团队、优先级或状态与验收数据不一致。');
    assert(observed.summary === summaryFor(status, expected.length), context + '队列状态或总数错误。');
    assert(observed.empty === (expected.length === 0), context + '空队列提示状态不正确。');
    assert(!observed.error && !observed.loading, context + '队列仍在加载或显示错误。');
  }

  async function race(oldStatus, newStatus, oldStatusCode = 200) {
    const oldUrl = origin + apiPath(oldStatus);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let heldFirst = false;
    const holdOld = async (route) => {
      if (heldFirst || !requestMatches(route.request(), oldStatus)) {
        await route.fallback();
        return;
      }
      heldFirst = true;
      await held;
      try {
        if (oldStatusCode === 200) await route.continue();
        else await route.fulfill({ status: oldStatusCode, json: { error: 'Ticket fixture unavailable' } });
      } catch {
        // An AbortController may already have canceled the held request. Its
        // actual terminal event is required and checked independently below.
      }
    };

    await page.route(oldUrl, holdOld);
    try {
      const [oldRequest] = await Promise.all([
        page.waitForRequest((request) => requestMatches(request, oldStatus)),
        choose(oldStatus),
      ]);
      let oldTerminal;
      const observe = (event) => page.waitForEvent(event, { predicate: (request) => request === oldRequest }).then((request) => {
        oldTerminal = event;
        return request;
      });
      const oldFinished = Promise.race([observe('requestfinished'), observe('requestfailed')]);
      oldFinished.catch(() => {});
      await responseFor(newStatus, () => choose(newStatus));
      const early = oldTerminal === 'requestfinished';
      if (early) throw new Error('旧请求未被挂起，无法确认响应乱序。');
      await expectQueue(newStatus);

      release();
      const completedOld = await oldFinished;
      let detail;
      if (oldTerminal === 'requestfailed') {
        const failure = completedOld.failure()?.errorText ?? '';
        if (!/ERR_ABORTED|NS_BINDING_ABORTED/.test(failure)) throw new Error(`旧请求失败：${failure || '原因未知'}`);
        detail = `「${labels[newStatus]}」响应已显示，旧的「${labels[oldStatus]}」请求已取消。`;
      } else {
        const oldResponse = await completedOld.response();
        if (!oldResponse) throw new Error('无法读取已完成的旧响应。');
        trace(oldResponse, oldStatus);
        if (oldResponse.status() !== oldStatusCode) throw new Error(`旧请求状态码异常：${oldResponse.status()}`);
        detail = `「${labels[newStatus]}」响应先返回，旧的「${labels[oldStatus]}」请求随后返回 HTTP ${oldResponse.status()}。`;
      }
      await settled();
      // A navigation's network-idle event can predate these requests. Sample
      // the latest view after the old request ends to catch delayed rendering.
      const observationEnd=Date.now()+750;
      do {
        await expectQueue(newStatus, oldStatus, detail);
        if(Date.now()>=observationEnd) break;
        await page.waitForTimeout(35);
      } while(true);
      return detail + ' 队列保留最新筛选结果。';
    } finally {
      release();
      await page.unroute(oldUrl, holdOld);
    }
  }

  await check(names.initial, async () => {
    await expectQueue('all');
    await screenshot('ticket-queue');
  });
  await check(names.normal, async () => {
    await responseFor('in-progress', () => choose('in-progress'));
    await expectQueue('in-progress');
  });
  await check(names.empty, async () => {
    await responseFor('escalated', () => choose('escalated'));
    await expectQueue('escalated');
    await screenshot('ticket-empty');
    await responseFor('all', () => choose('all'));
    await expectQueue('all');
  });
  await check(names.stale, async () => {
    const detail = await race('open', 'resolved');
    await screenshot('ticket-race');
    return detail;
  });
  if (oracleSource === 'provided') {
    await check(names.reverse, () => race('resolved', 'open'));
    await check(names.staleEmpty, () => race('in-progress', 'escalated'));
    await check(names.staleError, () => race('open', 'resolved', 503));
  }

  return { schemaVersion: 2, oracleSource, oracleSha256, passed: checks.every((check) => check.passed), checks, screenshots };
}
