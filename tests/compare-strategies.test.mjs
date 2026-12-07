import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, readFile, unlink, writeFile} from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {ROOT, RUNS} from '../src/paths.mjs';
import {ticketHiddenCheckNames, ticketPublicCheckNames} from '../verification/tickets.mjs';

const exec = promisify(execFile);
const script = path.join(ROOT, 'scripts', 'compare-strategies.mjs');
const caseId = 'inventory-filter-pagination';
const caseArg = `--case=${caseId}`;
const baselineHash = '1'.repeat(64);
const sourceHash = '2'.repeat(64);
const modelInfo = {
  name: 'test-model', maxTokens: 2000, timeoutSeconds: 120, disableThinking: true,
  temperature: 0, topP: 1, outputFormat: 'edits', source: 'local',
};

function result(oracleSource, oracleSha256, passed, kind = passed ? 'pass' : 'assertion') {
  return {oracleSource, oracleSha256, passed, checks: [{name: 'pagination', passed, kind, detail: 'test result'}]};
}

function finishedRun(job, id, count) {
  const single = job.strategy === 'single-pass';
  const heldoutHash = (count > 2 ? '4' : '3').repeat(64);
  return {
    id, ...job, status: single ? 'failed' : 'passed', finalized: true,
    startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:00:03.000Z',
    baseline: result('frozen', baselineHash, false),
    validation: result('frozen', baselineHash, !single),
    pairedDatasetSha256: heldoutHash,
    publicSetupSha256: '6'.repeat(64),
    heldout: single ? null : result('provided', heldoutHash, true),
    heldoutDataset: single ? null : {sha256: heldoutHash},
    acceptance: {passed: !single, reasons: single ? ['PUBLIC_INCOMPLETE_OR_FAILED'] : []},
    integrity: {protectedFilesUnchanged: true, protectedFileCount: 1, baselineScriptHash: sourceHash},
    modelInfo,
    attempts: single ? [{number: 1, status: 'failed', durationMs: 1000}]
      : [{number: 1, status: 'failed', durationMs: 1000}, {number: 2, status: 'passed', durationMs: 1000}],
    repairLoop: {maxAttempts: single ? 1 : 3, completedAttempts: single ? 1 : 2,
      stopReason: single ? 'attempt-limit' : 'public-passed', publicPassed: !single},
  };
}

async function localApi(t, {remaining = 12, ready = true, onHealth, alterRun, failCreation = false, selectedCase = caseId} = {}) {
  const requests = [], jobs = [], runs = new Map();
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, {'content-type': 'application/json'});
      res.end(JSON.stringify(value));
    };
    requests.push(`${req.method} ${req.url}`);
    if (req.method === 'GET' && req.url === '/api/health') {
      reply(200, {
        modelConfigured: ready, canGenerateRepair: ready && remaining > 0, jiuwenAvailable: true,
        costMode: 'local', budget: {available: true, remaining, exhausted: remaining === 0},
        ...onHealth?.(jobs),
      });
    } else if (req.method === 'GET' && req.url === '/api/cases') {
      reply(200, [{id: selectedCase}]);
    } else if (req.method === 'POST' && req.url === '/api/runs') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const job = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      jobs.push(job);
      if (failCreation) {
        reply(503, {error: 'Task creation may have reached the server'});
        return;
      }
      const id = `test-${jobs.length}`;
      const run = finishedRun(job, id, jobs.length);
      runs.set(id, alterRun?.(structuredClone(run), jobs.length) ?? run);
      remaining -= run.attempts.length;
      reply(202, {id});
    } else if (req.method === 'GET' && /^\/api\/runs\/test-\d+$/.test(req.url)) {
      reply(200, runs.get(path.basename(req.url)));
    } else {
      reply(404, {error: 'Unexpected request'});
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {origin: `http://127.0.0.1:${server.address().port}`, jobs, requests};
}

async function runCli(api, args) {
  try {
    return {code: 0, ...await exec(process.execPath, [script, ...args], {
      cwd: ROOT, env: {...process.env, WENXIU_ORIGIN: api.origin}, timeout: 15000, windowsHide: true,
    })};
  } catch (error) {
    if (typeof error.code !== 'number') throw error;
    return {code: error.code, stdout: error.stdout, stderr: error.stderr};
  }
}

function reportPath(t) {
  const filename = `comparison-test-${randomBytes(8).toString('hex')}.json`;
  const report = path.join(RUNS, filename);
  t.after(() => unlink(report).catch((error) => { if (error.code !== 'ENOENT') throw error; }));
  return {report, arg: `--output=${filename}`};
}

test('the CLI requires explicit model opt-in and one bounded case before contacting the app', async (t) => {
  const api = await localApi(t);
  const inputs = [[], [caseArg], ['--run-model'], ['--run-model', caseArg, '--repeats=4'],
    ['--run-model', caseArg, '--output=../result.json']];
  for (const args of inputs) {
    const run = await runCli(api, args);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /compare-strategies\.mjs --run-model --case=/);
  }
  assert.deepEqual(api.requests, []);
});

test('the full candidate allowance must be available to start a pair', async (t) => {
  const api = await localApi(t, {remaining: 3});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  assert.deepEqual(api.jobs, []);
  const report = JSON.parse(await readFile(out.report, 'utf8'));
  assert.equal(report.complete, false);
  assert.match(report.measurementFailures[0].reason, /4.*3/);
});

test('a cold model stops the comparison before any task creation', async (t) => {
  const api = await localApi(t, {ready: false});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  assert.deepEqual(api.jobs, []);
  assert.match((JSON.parse(await readFile(out.report, 'utf8'))).measurementFailures[0].reason, /ready/i);
});

test('a failed task creation is never retried or replaced with the other strategy', async (t) => {
  const api = await localApi(t, {failCreation: true});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  assert.equal(api.jobs.length, 1);
  const report = JSON.parse(await readFile(out.report, 'utf8'));
  assert.equal(report.complete, false);
  assert.match(report.measurementFailures[0].reason, /may have reached/);
  assert.equal(report.pairs[0].runs[0].id, null);
});

test('the CLI alternates pair order and counts a complete candidate rejection as an outcome', async (t) => {
  const api = await localApi(t);
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, '--repeats=2', out.arg]);
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stdout.trim(), out.report);
  assert.equal(api.jobs.length, 4);
  for (const job of api.jobs) {
    assert.equal(job.caseId, caseId);
    assert.equal(job.mode, 'model');
    assert.match(job.comparisonId, /^[a-f0-9]{32}$/);
  }
  assert.equal(api.jobs[0].comparisonId, api.jobs[1].comparisonId);
  assert.equal(api.jobs[2].comparisonId, api.jobs[3].comparisonId);
  assert.notEqual(api.jobs[0].comparisonId, api.jobs[2].comparisonId);
  assert.notEqual(api.jobs[0].strategy, api.jobs[1].strategy);
  assert.equal(api.jobs[0].strategy, api.jobs[3].strategy);
  assert.equal(api.jobs[1].strategy, api.jobs[2].strategy);
  const report = JSON.parse(await readFile(out.report, 'utf8'));
  assert.equal(report.complete, true);
  assert.equal(report.metrics.completePairs, 2);
  assert.equal(report.metrics.strategies['single-pass'].passed, 0);
  assert.equal(report.metrics.strategies['single-pass'].candidateAttempts, 2);
  assert.equal(report.metrics.strategies['feedback-loop'].passed, 2);
  assert.equal(report.metrics.strategies['feedback-loop'].candidateAttempts, 4);
  assert.equal(report.metrics.strategies['feedback-loop'].totalDurationMs, 6000);
  for (const pair of report.pairs) {
    assert.equal(pair.matchingPreparedHiddenDataset, true);
    assert.equal(pair.bothExercisedHiddenDataset, false);
    const single = pair.runs.find((item) => item.strategy === 'single-pass');
    assert.equal(single.outcome, 'rejected');
    assert.equal(single.heldoutPassed, null);
  }
});

test('configuration or dataset drift prevents a pair from contributing to the comparison', async (t) => {
  const changes = [
    ['configuration', (run) => { run.modelInfo.temperature = 0.8; }],
    ['public setup', (run) => { run.publicSetupSha256 = '7'.repeat(64); }],
    ['hidden dataset', (run) => {
      run.pairedDatasetSha256 = '5'.repeat(64);
      if (run.heldoutDataset) {
        run.heldoutDataset.sha256 = run.pairedDatasetSha256;
        run.heldout.oracleSha256 = run.pairedDatasetSha256;
      }
    }],
  ];
  for (const [reason, change] of changes) {
    await t.test(reason, async (sub) => {
      const api = await localApi(sub, {alterRun: (run, count) => {
        if (count === 2) change(run);
        return run;
      }});
      const out = reportPath(sub);
      const run = await runCli(api, ['--run-model', caseArg, '--repeats=2', out.arg]);
      assert.equal(run.code, 1);
      assert.equal(api.jobs.length, 2);
      const report = JSON.parse(await readFile(out.report, 'utf8'));
      assert.equal(report.complete, false);
      assert.equal(report.metrics.completePairs, 0);
      assert.match(report.measurementFailures[0].reason, new RegExp(reason, 'i'));
    });
  }
});

test('the CLI rechecks live budget before submitting the second strategy', async (t) => {
  const api = await localApi(t, {onHealth: (jobs) => jobs.length
    ? {budget: {available: true, remaining: 0, exhausted: true}, canGenerateRepair: false}
    : {}});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  assert.equal(api.jobs.length, 1);
  assert.equal((JSON.parse(await readFile(out.report, 'utf8'))).metrics.completePairs, 0);
});

test('the CLI classifies a hidden check execution error as incomplete evidence', async (t) => {
  const api = await localApi(t, {alterRun: (run) => {
    if (run.strategy === 'feedback-loop') {
      run.heldout = result('provided', run.pairedDatasetSha256, false, 'execution');
      run.status = 'failed';
      run.acceptance.passed = false;
    }
    return run;
  }});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  const report = JSON.parse(await readFile(out.report, 'utf8'));
  assert.equal(report.metrics.completePairs, 0);
  assert.match(report.measurementFailures[0].reason, /hidden.*incomplete/i);
});

test('case-specific hidden-only checks produce a measured rejection when their assertions fail', async (t) => {
  const ticketCase = 'tickets-stale-response';
  const api = await localApi(t, {selectedCase: ticketCase, alterRun: (run) => {
    const checks = (names, failed) => names.map((name, i) => ({
      name, passed: i !== failed, kind: i === failed ? 'assertion' : 'pass', detail: 'test result',
    }));
    run.baseline.checks = checks(ticketPublicCheckNames, ticketPublicCheckNames.length - 1);
    run.validation.checks = checks(ticketPublicCheckNames, run.validation.passed ? -1 : 0);
    if (run.heldout) {
      run.heldout.checks = checks(ticketHiddenCheckNames, ticketHiddenCheckNames.length - 1);
      run.heldout.passed = false;
      run.status = 'failed';
      run.acceptance = {passed: false, reasons: ['HELDOUT_INCOMPLETE_OR_FAILED']};
    }
    return run;
  }});
  const out = reportPath(t);
  const run = await runCli(api, ['--run-model', `--case=${ticketCase}`, out.arg]);
  assert.equal(run.code, 0, run.stderr);
  const report = JSON.parse(await readFile(out.report, 'utf8'));
  assert.equal(report.metrics.completePairs, 1);
  assert.equal(report.metrics.pairedOutcomes.neitherPassed, 1);
  assert.equal(report.metrics.strategies['feedback-loop'].hiddenEvaluations, 1);
  assert.equal(report.metrics.strategies['feedback-loop'].hiddenPassed, 0);
});

test('an existing report is preserved before the CLI contacts the app', async (t) => {
  const api = await localApi(t);
  const out = reportPath(t);
  await mkdir(RUNS, {recursive: true});
  await writeFile(out.report, 'existing evidence', {flag: 'wx'});
  const run = await runCli(api, ['--run-model', caseArg, out.arg]);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /exists/i);
  assert.deepEqual(api.requests, []);
  assert.equal(await readFile(out.report, 'utf8'), 'existing evidence');
});
