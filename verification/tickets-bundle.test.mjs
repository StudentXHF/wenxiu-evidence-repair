import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { chromium } from 'playwright-core';
import { startTicketFixture } from '../fixtures/tickets/host.mjs';
import { startTicketBundleFixture } from '../fixtures/tickets-bundle/host.mjs';
import { generateTicketHeldout } from './tickets.mjs';
import {
  assessTicketBundleBaseline, buildMcpTicketBundleVerificationCode, ticketBundleHiddenCheckNames,
  ticketBundlePublicCheckNames, verifyTicketBundle,
} from './tickets-bundle.mjs';

const seed = new URL('../fixtures/tickets-bundle/', import.meta.url);
const reference = new URL('../reference/tickets-bundle/', import.meta.url);
const failedCodes = (result) => result.checks.filter((check) => !check.passed).map((check) => check.code);

test('only the bundle host serves the additional browser module', async (t) => {
  const fixture = await startTicketBundleFixture();
  t.after(() => fixture.close());
  const classic = await startTicketFixture();
  t.after(() => classic.close());
  const module = await fetch(fixture.url + '/request-state.js');
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /javascript/);
  assert.match(await module.text(), /createRequestState/);
  assert.equal((await fetch(classic.url + '/request-state.js')).status, 404);
  for (const privatePath of ['/data.json', '/host.mjs', '/app.fixed.js', '/verification/tickets-oracle.json']) {
    assert.equal((await fetch(fixture.url + privatePath)).status, 404);
  }
});

test('bundle browser acceptance needs both changes and keeps protected checks isolated', async (t) => {
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (error) {
    if (/Chromium distribution .* is not found/.test(error.message)) return t.skip('Chrome executable is unavailable');
    throw error;
  }
  const workspaceDir = await mkdtemp(path.join(tmpdir(), 'wenxiu-ticket-bundle-test-'));
  t.after(async () => {
    await browser.close();
    await rm(workspaceDir, { recursive: true, force: true });
  });
  const context = await browser.newContext({ viewport: { width: 1240, height: 860 } });
  const page = await context.newPage();
  const heldout = generateTicketHeldout('ticket-request-bundle-browser');
  const run = async ({ fixedApp = false, fixedState = false, hidden = false, screenshot = false, transformApp } = {}) => {
    await Promise.all([
      ...['index.html', 'styles.css', 'data.json'].map((name) => copyFile(new URL(name, seed), path.join(workspaceDir, name))),
      copyFile(new URL('app.js', fixedApp ? reference : seed), path.join(workspaceDir, 'app.js')),
      copyFile(new URL('request-state.js', fixedState ? reference : seed), path.join(workspaceDir, 'request-state.js')),
    ]);
    if (transformApp) {
      const filename=path.join(workspaceDir,'app.js');
      const original=await readFile(filename,'utf8');
      const transformed=transformApp(original);
      assert.notEqual(original,transformed);
      await writeFile(filename,transformed);
    }
    if (hidden) await writeFile(path.join(workspaceDir, 'data.json'), JSON.stringify(heldout.items));
    const fixture = await startTicketBundleFixture({ workspaceDir });
    try {
      const options = { baseURL: fixture.url, ...(screenshot ? { artifactDir: workspaceDir } : {}) };
      if (!hidden) return await verifyTicketBundle({ page, ...options });
      const originalURL = page.url();
      const source = await buildMcpTicketBundleVerificationCode({ ...options, oracleData: heldout.items });
      const result = await vm.runInNewContext('(' + source + ')')(page);
      assert.equal(page.url(), originalURL);
      assert.equal(page.context().pages().length, 1);
      return JSON.parse(JSON.stringify(result));
    } finally {
      await fixture.close();
    }
  };

  await t.test('seed reproduces cross-status overwrite and same-status stale error', async () => {
    const result = await run({ screenshot: true });
    assert.deepEqual(result.checks.map((check) => check.name), ticketBundlePublicCheckNames);
    assert.deepEqual(failedCodes(result), ['TICKET_STALE_RESPONSE', 'TICKET_BUNDLE_STALE_ERROR'], JSON.stringify(result.checks));
    assert.equal(assessTicketBundleBaseline(result).reproduced, true);
    const repeat = result.checks.at(-1);
    assert.ok(result.screenshots.some((shot) => shot.name === 'failure-ticket-repeat'));
    assert.deepEqual(repeat.observedRequests, [
      { requestPath: '/api/tickets?status=resolved', status: 200 },
      { requestPath: '/api/tickets?status=resolved', status: 503 },
    ]);
    const tampered = { ...result, checks: [...result.checks.slice(0, -1), { ...repeat, observedRequests: [...repeat.observedRequests].reverse() }] };
    assert.equal(assessTicketBundleBaseline(tampered).reproduced, false);
    assert.equal(assessTicketBundleBaseline({ ...result, checks: result.checks.slice(0, -1) }).reproduced, false);
  });

  await t.test('changing just app.js still allows a stale error from the same status', async () => {
    const result = await run({ fixedApp: true });
    assert.deepEqual(failedCodes(result), ['TICKET_BUNDLE_STALE_ERROR'], JSON.stringify(result.checks));
    assert.equal(assessTicketBundleBaseline(result).reproduced, false);
  });

  await t.test('changing just request-state.js leaves cross-status and repeat races', async () => {
    const result = await run({ fixedState: true });
    assert.deepEqual(failedCodes(result), ['TICKET_STALE_RESPONSE', 'TICKET_BUNDLE_STALE_ERROR'], JSON.stringify(result.checks));
  });

  await t.test('changing both files passes public and protected browser checks', async () => {
    const publicResult = await run({ fixedApp: true, fixedState: true });
    assert.equal(publicResult.passed, true, JSON.stringify(publicResult.checks));
    const hiddenResult = await run({ fixedApp: true, fixedState: true, hidden: true });
    assert.deepEqual(hiddenResult.checks.map((check) => check.name), ticketBundleHiddenCheckNames);
    assert.equal(hiddenResult.oracleSource, 'provided');
    assert.equal(hiddenResult.oracleSha256, heldout.sha256);
    assert.equal(hiddenResult.passed, true, JSON.stringify(hiddenResult.checks));
    assert.equal(assessTicketBundleBaseline(hiddenResult).reproduced, false);
  });
  await t.test('a stale success may neither change the pending queue nor clear the loading state',async()=>{
    const result=await run({
      fixedApp:true,fixedState:true,hidden:true,
      transformApp:source=>source.replace('if (requests.isCurrent(request)) renderTickets(status, result);',
        'if (requests.isCurrent(request) || app.dataset.loading === "true") renderTickets(status, result);'),
    });
    assert.ok(failedCodes(result).includes('TICKET_BUNDLE_PENDING_QUEUE_CHANGED'),JSON.stringify(result.checks));
  });
});
