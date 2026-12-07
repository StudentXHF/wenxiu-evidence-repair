import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { chromium } from 'playwright-core';
import { startTicketFixture } from '../fixtures/tickets/host.mjs';
import { assessTicketBaseline, buildMcpTicketVerificationCode, generateTicketHeldout, ticketHiddenCheckNames, ticketPublicCheckNames, verifyTickets } from './tickets.mjs';

const targetName = '快速切换：迟到的待处理响应不会覆盖已解决';
const ticketFixture = new URL('../fixtures/tickets/', import.meta.url);
const reference = new URL('../reference/tickets.fixed.js', import.meta.url);

test('ticket host serves filtered read-only records and keeps its workspace private', async (t) => {
  const fixture = await startTicketFixture();
  t.after(() => fixture.close());
  const index = await fetch(fixture.url);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /工单队列/);
  assert.match(index.headers.get('cache-control'), /no-store/);
  assert.match(index.headers.get('content-security-policy'), /connect-src 'self'/);

  const resolved = await (await fetch(fixture.url + '/api/tickets?status=resolved')).json();
  assert.equal(resolved.total, 3);
  assert.deepEqual(resolved.items.map((item) => item.id), ['WX-3103', 'WX-3099', 'WX-3097']);
  const empty = await (await fetch(fixture.url + '/api/tickets?status=escalated')).json();
  assert.deepEqual(empty, { items: [], total: 0 });
  const head = await fetch(fixture.url + '/api/tickets?status=open', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await fetch(fixture.url + '/api/tickets?status=unknown')).status, 400);
  assert.equal((await fetch(fixture.url + '/api/tickets', { method: 'POST' })).status, 405);
  for (const resource of ['/data.json', '/verification/tickets-oracle.json', '/api/products', '/..%2fhost.mjs']) {
    assert.equal((await fetch(fixture.url + resource)).status, 404);
  }
});

test('protected ticket data is replayable and uses an isolated oracle digest', async () => {
  const seed = 'ticket-hidden-replay';
  const heldout = generateTicketHeldout(seed);
  assert.deepEqual(heldout, generateTicketHeldout(seed));
  assert.notEqual(heldout.sha256, generateTicketHeldout('different-ticket-seed').sha256);
  assert.match(heldout.sha256, /^[a-f\d]{64}$/);
  assert.deepEqual(new Set(heldout.items.map((item) => item.status)), new Set(['open', 'in-progress', 'resolved']));
  assert.ok(heldout.items.every((item) => !item.id.startsWith('WX-')));
  await assert.rejects(buildMcpTicketVerificationCode({ baseURL: 'http://example.com' }), /localhost/);
  await assert.rejects(buildMcpTicketVerificationCode({ baseURL: 'http://127.0.0.1:1000/?unexpected=1' }), /origin/);
  await assert.rejects(buildMcpTicketVerificationCode({ baseURL: 'http://127.0.0.1:1000', oracleData: [] }), /至少包含/);
  await assert.rejects(buildMcpTicketVerificationCode({ baseURL: 'http://127.0.0.1:1000', oracleData: [...heldout.items, heldout.items[0]] }), /重复 ID/);
});

test('browser acceptance distinguishes stale overwrites, repairs, and fixture failures', async (t) => {
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (error) {
    if (/Chromium distribution .* is not found/.test(error.message)) return t.skip('Chrome executable is unavailable');
    throw error;
  }
  t.after(() => browser.close());
  const workspaceDir = await mkdtemp(path.join(tmpdir(), 'wenxiu-ticket-test-'));
  t.after(() => rm(workspaceDir, { recursive: true, force: true }));
  const copyWorkspace = async (app) => {
    await Promise.all(['index.html', 'styles.css', 'data.json'].map((file) => copyFile(new URL(file, ticketFixture), path.join(workspaceDir, file))));
    await copyFile(app, path.join(workspaceDir, 'app.js'));
  };
  const context = await browser.newContext({ viewport: { width: 1240, height: 860 } });
  const page = await context.newPage();
  const abortPatch = (source) => source
    .replace('const list = document.querySelector', 'let requestController;\nconst list = document.querySelector')
    .replace("const response = await fetch('/api/tickets?status=' + encodeURIComponent(status));",
      "requestController?.abort();\n    requestController = new AbortController();\n    const response = await fetch('/api/tickets?status=' + encodeURIComponent(status), { signal: requestController.signal });")
    .replace('} catch {\n    showError();', "} catch (error) {\n    if (error.name !== 'AbortError') showError();");

  await t.test('seed produces exactly the stale-response failure and healthy controls', async () => {
    const fixture = await startTicketFixture();
    try {
      const result = await verifyTickets({ page, baseURL: fixture.url, artifactDir: workspaceDir, phase: 'test-baseline' });
      assert.equal(result.schemaVersion, 2);
      assert.equal(result.oracleSource, 'frozen');
      assert.equal(result.passed, false);
      assert.deepEqual(result.checks.map((check) => check.name), ticketPublicCheckNames);
      assert.deepEqual(result.checks.filter((check) => !check.passed).map((check) => check.name), [targetName], JSON.stringify(result.checks));
      const stale = result.checks.find((check) => check.name === targetName);
      assert.equal(stale.kind, 'assertion');
      assert.equal(stale.code, 'TICKET_STALE_RESPONSE');
      assert.deepEqual(stale.observedRequests, [
        { requestPath: '/api/tickets?status=resolved', status: 200 },
        { requestPath: '/api/tickets?status=open', status: 200 },
      ]);
      assert.deepEqual(stale.evidence.expectedIds, ['WX-3103', 'WX-3099', 'WX-3097']);
      assert.deepEqual(stale.evidence.actualIds, ['WX-3104', 'WX-3101', 'WX-3098', 'WX-3096']);
      assert.equal(assessTicketBaseline(result).reproduced, true);
      assert.equal(assessTicketBaseline({ ...result, checks: [stale, stale, stale, stale] }).reproduced, false);
      assert.equal(assessTicketBaseline({ ...result, checks: result.checks.map((check) => check === stale
        ? { ...stale, observedRequests: [...stale.observedRequests].reverse() } : check) }).reproduced, false);
      assert.equal(assessTicketBaseline({ ...result, checks: result.checks.map((check) => check === stale
        ? { ...stale, kind: 'execution' } : check) }).reproduced, false);
      assert.ok(result.screenshots.some((shot) => shot.name.startsWith('failure-')));
    } finally { await fixture.close(); }
  });

  await t.test('reference passes protected races through sandboxed MCP code', async () => {
    await copyWorkspace(reference);
    const heldout = generateTicketHeldout('ticket-acceptance');
    await writeFile(path.join(workspaceDir, 'data.json'), JSON.stringify(heldout.items));
    const fixture = await startTicketFixture({ workspaceDir });
    try {
      const callerURL = page.url();
      const source = await buildMcpTicketVerificationCode({ baseURL: fixture.url, oracleData: heldout.items });
      const result = await vm.runInNewContext('(' + source + ')')(page);
      assert.equal(page.url(), callerURL);
      assert.equal(page.context().pages().length, 1);
      assert.equal(result.oracleSource, 'provided');
      assert.equal(result.oracleSha256, heldout.sha256);
      assert.equal(result.passed, true, JSON.stringify(result.checks));
      assert.deepEqual(Array.from(result.checks, (check) => check.name), ticketHiddenCheckNames);
      assert.equal(assessTicketBaseline(result).reproduced, false);
    } finally { await fixture.close(); }
  });

  await t.test('a real AbortController repair satisfies the race', async () => {
    const candidate = new URL('app.js', ticketFixture);
    await copyWorkspace(candidate);
    const source = await readFile(candidate, 'utf8');
    const patched = abortPatch(source);
    assert.match(patched, /signal: requestController.signal/);
    await writeFile(path.join(workspaceDir, 'app.js'), patched);
    const fixture = await startTicketFixture({ workspaceDir });
    try {
      const result = await verifyTickets({ page, baseURL: fixture.url });
      assert.equal(result.passed, true, JSON.stringify(result.checks));
      assert.match(result.checks.find((check) => check.name === targetName).detail, /取消/);
    } finally { await fixture.close(); }
  });

  await t.test('late scheduled stale rendering still fails the race', async () => {
    const candidate=new URL('app.js',ticketFixture);
    await copyWorkspace(candidate);
    const source=await readFile(candidate,'utf8');
    const delayed=source.replace('renderTickets(status, await response.json());',`const result = await response.json();
    if (status === 'open') setTimeout(() => renderTickets(status, result), 600);
    else renderTickets(status, result);`);
    assert.notEqual(delayed,source);
    await writeFile(path.join(workspaceDir,'app.js'),delayed);
    const fixture=await startTicketFixture({workspaceDir});
    try {
      const result=await verifyTickets({page,baseURL:fixture.url});
      assert.equal(result.checks.find(check=>check.name===targetName)?.code,'TICKET_STALE_RESPONSE');
    } finally { await fixture.close(); }
  });

  await t.test('frozen expectations reject fixture data changes instead of admitting the baseline', async () => {
    await copyWorkspace(reference);
    await writeFile(path.join(workspaceDir, 'data.json'), JSON.stringify(generateTicketHeldout('false-frozen').items));
    const fixture = await startTicketFixture({ workspaceDir });
    try {
      const result = await verifyTickets({ page, baseURL: fixture.url });
      assert.equal(result.passed, false);
      assert.equal(result.checks[0].kind, 'assertion');
      assert.equal(assessTicketBaseline(result).reproduced, false);
    } finally { await fixture.close(); }
  });
});
