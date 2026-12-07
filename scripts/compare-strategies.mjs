import {randomBytes, randomInt} from 'node:crypto';
import {mkdir, open} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {isDeepStrictEqual, parseArgs} from 'node:util';
import {getCase} from '../src/cases.mjs';
import {RUNS} from '../src/paths.mjs';
import {fetchRunJson} from '../src/poll-json.mjs';

const usage = 'Usage: node scripts/compare-strategies.mjs --run-model --case=CASE_ID [--repeats=1|2|3] [--output=NAME.json]';
const attemptLimits = {'single-pass': 1, 'feedback-loop': 3};
const pairAllowance = attemptLimits['single-pass'] + attemptLimits['feedback-loop'];
const strategies = Object.keys(attemptLimits);
const modelSources = {free: 'free-quota', local: 'local', provided: 'institution-provided'};
const sha256 = /^[a-f0-9]{64}$/i;

function options(args) {
  const {values, tokens} = parseArgs({args, tokens: true, options: {
    'run-model': {type: 'boolean'}, case: {type: 'string'},
    repeats: {type: 'string', default: '1'}, output: {type: 'string'},
  }});
  if (new Set(tokens.map((token) => token.name)).size !== tokens.length) throw new Error('Use each option once.');
  if (!values['run-model']) throw new Error('Explicit --run-model opt-in is required.');
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(values.case ?? '')) throw new Error('Select one case with --case=CASE_ID.');
  if (!/^[1-3]$/.test(values.repeats)) throw new Error('--repeats must be 1, 2, or 3.');
  if (values.output !== undefined && !/^[a-z0-9][a-z0-9_-]{0,99}\.json$/i.test(values.output)) {
    throw new Error('--output must be a JSON filename in runs/.');
  }
  const origin = new URL(process.env.WENXIU_ORIGIN || 'http://127.0.0.1:38330');
  if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(origin.hostname)
    || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('WENXIU_ORIGIN must be a local Wenxiu HTTP origin.');
  }
  return {caseId: values.case, repeats: Number(values.repeats), filename: values.output, origin: origin.origin};
}

async function preflight(request, allowance, expectedSource) {
  const health = await request('/api/health');
  const {budget} = health;
  if (!budget?.available || !Number.isSafeInteger(budget.remaining) || budget.remaining < 0) {
    throw new Error('The model call budget is unavailable.');
  }
  if (budget.remaining < allowance) {
    throw new Error(`Budget requires ${allowance} remaining model attempts; ${budget.remaining} available.`);
  }
  const source = Object.hasOwn(modelSources, health.costMode) ? modelSources[health.costMode] : null;
  if (!source || !health.modelConfigured || !health.jiuwenAvailable || !health.canGenerateRepair || budget.exhausted) {
    throw new Error('The Wenxiu model service is not ready.');
  }
  if (expectedSource && expectedSource !== source) throw new Error('Model configuration changed during the comparison.');
  return {source, remaining: budget.remaining};
}

async function pollRun(request, id) {
  const deadline = Date.now() + 30 * 60 * 1000;
  while (Date.now() < deadline) {
    const run = await request(`/api/runs/${id}`);
    if (!['queued', 'running'].includes(run?.status)) return run;
    await wait(1000);
  }
  throw new Error(`Wait expired for ${id}. Inspect this run before submitting any new comparison.`);
}

function modelConfiguration(info) {
  if (!info) return null;
  const {name, maxTokens, timeoutSeconds, disableThinking, temperature, topP, outputFormat, source} = info;
  if (typeof name !== 'string' || !name.trim() || !Number.isInteger(maxTokens) || maxTokens <= 0
    || !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || typeof disableThinking !== 'boolean'
    || !Number.isFinite(temperature) || !Number.isFinite(topP) || !['edits', 'javascript', 'bundle-edits', 'bundle-source'].includes(outputFormat)
    || !Object.values(modelSources).includes(source)) return null;
  return {name, maxTokens, timeoutSeconds, disableThinking, temperature, topP, outputFormat, source};
}

function digest(value) {
  return typeof value === 'string' && sha256.test(value) ? value.toLowerCase() : null;
}

function runEvidence(record) {
  const startedAt = record?.startedAt ?? null;
  const finishedAt = record?.finishedAt ?? null;
  const elapsed = Date.parse(finishedAt) - Date.parse(startedAt);
  return {
    status: record?.status ?? null,
    startedAt, finishedAt, durationMs: Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null,
    maxAttempts: record?.repairLoop?.maxAttempts ?? null,
    candidateAttempts: record?.repairLoop?.completedAttempts ?? null,
    stopReason: record?.repairLoop?.stopReason ?? null,
    attempts: Array.isArray(record?.attempts) ? record.attempts.map((attempt) => ({
      number: attempt?.number, status: attempt?.status, durationMs: attempt?.durationMs,
    })) : [],
    publicOracleSha256: digest(record?.baseline?.oracleSha256),
    baselineScriptSha256: digest(record?.integrity?.baselineScriptHash),
    publicSetupSha256: digest(record?.publicSetupSha256),
    preparedHiddenDatasetSha256: digest(record?.pairedDatasetSha256),
    exercisedHiddenDatasetSha256: digest(record?.heldoutDataset?.sha256),
    heldoutPassed: record?.heldout?.passed ?? null,
    protectedFilesUnchanged: record?.integrity?.protectedFilesUnchanged ?? null,
    acceptancePassed: record?.acceptance?.passed ?? null,
    acceptanceReasons: record?.acceptance?.reasons ?? [],
    modelConfiguration: modelConfiguration(record?.modelInfo),
    error: record?.error ?? null,
  };
}

function checkVerdict(result, names, oracleSource, expectedHash) {
  if (result?.oracleSource !== oracleSource || digest(result.oracleSha256) !== expectedHash
    || typeof result.passed !== 'boolean' || !Array.isArray(result.checks) || result.checks.length !== names.size) return false;
  const observed = new Set();
  for (const check of result.checks) {
    if (!names.has(check?.name) || observed.has(check.name) || typeof check.passed !== 'boolean'
      || check.kind !== (check.passed ? 'pass' : 'assertion') || check.screenshotError) return false;
    observed.add(check.name);
  }
  return result.passed === result.checks.every((check) => check.passed);
}

function classifyRun(record, leg, job, source) {
  if (!record || record.id !== leg.id || record.mode !== job.mode || record.caseId !== job.caseId
    || record.strategy !== job.strategy || record.comparisonId !== job.comparisonId) {
    throw new Error('The run did not confirm its requested case, strategy and comparison ID.');
  }
  if (!record.finalized || !['passed', 'failed'].includes(leg.status)) {
    throw new Error(`Run status ${leg.status ?? 'unknown'} did not produce a terminal measurement.`);
  }
  if (!leg.modelConfiguration || leg.modelConfiguration.source !== source) {
    throw new Error('Model configuration is missing or inconsistent with the health check.');
  }
  if (leg.durationMs === null || !leg.publicOracleSha256 || !leg.baselineScriptSha256 || !leg.publicSetupSha256
    || !leg.preparedHiddenDatasetSha256 || leg.publicOracleSha256 === leg.preparedHiddenDatasetSha256) {
    throw new Error('Run timing or baseline/hidden dataset evidence is incomplete.');
  }
  if (leg.protectedFilesUnchanged !== true || typeof leg.acceptancePassed !== 'boolean') {
    throw new Error('Run integrity or acceptance evidence is incomplete.');
  }
  if (leg.maxAttempts !== attemptLimits[job.strategy] || leg.candidateAttempts !== leg.attempts.length
    || leg.candidateAttempts < 1 || leg.candidateAttempts > leg.maxAttempts
    || leg.attempts.some((attempt, index) => attempt.number !== index + 1 || !['failed', 'passed'].includes(attempt.status))) {
    throw new Error('Candidate attempts are incomplete or exceed the requested strategy allowance.');
  }

  const checks = Array.isArray(record.baseline.checks) ? record.baseline.checks : [];
  const names = new Set(checks.map((check) => check?.name));
  if (names.size === 0 || names.has(undefined) || names.size !== checks.length
    || !checkVerdict(record.baseline, names, 'frozen', leg.publicOracleSha256)) {
    throw new Error('Baseline browser checks are incomplete.');
  }
  if (record.validation && !checkVerdict(record.validation, names, 'frozen', leg.publicOracleSha256)) {
    throw new Error('Public browser checks are incomplete.');
  }
  const publicPassed = leg.stopReason === 'public-passed';
  if (record.repairLoop.publicPassed !== publicPassed || Boolean(record.validation?.passed) !== publicPassed
    || leg.attempts.slice(0, -1).some((attempt) => attempt.status !== 'failed')
    || leg.attempts.at(-1).status !== (publicPassed ? 'passed' : 'failed')
    || (!publicPassed && (leg.stopReason !== 'attempt-limit' || leg.candidateAttempts !== leg.maxAttempts))) {
    throw new Error(`Repair loop did not reach a comparable outcome (${leg.stopReason ?? 'no stop reason'}).`);
  }

  if (publicPassed) {
    const hiddenNames = new Set(getCase(job.caseId)?.hiddenChecks ?? names);
    if (leg.exercisedHiddenDatasetSha256 !== leg.preparedHiddenDatasetSha256
      || !checkVerdict(record.heldout, hiddenNames, 'provided', leg.preparedHiddenDatasetSha256)) {
      throw new Error('Hidden dataset validation is incomplete or inconsistent.');
    }
  } else if (record.heldout || record.heldoutDataset) {
    throw new Error('The run exercised hidden checks before public acceptance.');
  }
  const passed = publicPassed && leg.heldoutPassed === true;
  if (leg.acceptancePassed !== passed || (leg.status === 'passed') !== passed) {
    throw new Error('Run status and acceptance verdict disagree.');
  }
  return passed ? 'passed' : 'rejected';
}

function summarize(pairs) {
  const complete = pairs.filter((pair) => pair.complete);
  const runs = complete.flatMap((pair) => pair.runs);
  const pairedOutcomes = {bothPassed: 0, singlePassOnly: 0, feedbackLoopOnly: 0, neitherPassed: 0};
  for (const pair of complete) {
    const singlePassed = pair.runs.find((run) => run.strategy === 'single-pass').outcome === 'passed';
    const feedbackPassed = pair.runs.find((run) => run.strategy === 'feedback-loop').outcome === 'passed';
    if (singlePassed && feedbackPassed) pairedOutcomes.bothPassed++;
    else if (singlePassed) pairedOutcomes.singlePassOnly++;
    else if (feedbackPassed) pairedOutcomes.feedbackLoopOnly++;
    else pairedOutcomes.neitherPassed++;
  }
  const byStrategy = Object.fromEntries(strategies.map((strategy) => {
    const relevant = runs.filter((run) => run.strategy === strategy);
    return [strategy, {
      completedRuns: relevant.length,
      passed: relevant.filter((run) => run.outcome === 'passed').length,
      hiddenEvaluations: relevant.filter((run) => run.exercisedHiddenDatasetSha256 !== null).length,
      hiddenPassed: relevant.filter((run) => run.heldoutPassed === true).length,
      candidateAttempts: relevant.reduce((total, run) => total + run.candidateAttempts, 0),
      totalDurationMs: relevant.reduce((total, run) => total + run.durationMs, 0),
    }];
  }));
  return {completePairs: complete.length, pairedOutcomes, strategies: byStrategy};
}

async function compare({caseId, origin, repeats}) {
  const request = (route, settings) => fetchRunJson(`${origin}${route}`, {redirect: 'error', ...settings});
  const report = {
    schemaVersion: 1,
    scope: 'Paired observations for one Wenxiu case. Metrics include complete pairs only.',
    caseId, requestedPairs: repeats, modelAttemptAllowance: repeats * pairAllowance,
    startedAt: new Date().toISOString(), pairs: [], measurementFailures: [], complete: false,
  };
  let baseline, pair, leg, stage = 'preflight';
  try {
    const cases = await request('/api/cases');
    if (!Array.isArray(cases) || !cases.some((item) => item?.id === caseId)) throw new Error(`Unsupported case ${caseId}.`);
    const initial = await preflight(request, report.modelAttemptAllowance);
    report.initialBudgetRemaining = initial.remaining;
    const first = randomInt(strategies.length);
    for (let index = 0; index < repeats; index++) {
      stage = 'pair-preflight';
      leg = null;
      const order = (first + index) % 2 === 0 ? [...strategies] : [...strategies].reverse();
      pair = {number: index + 1, comparisonId: randomBytes(16).toString('hex'), order, runs: [], complete: false};
      report.pairs.push(pair);
      const budget = index === 0 ? initial : await preflight(request, (repeats - index) * pairAllowance, initial.source);
      for (const [position, strategy] of order.entries()) {
        leg = {strategy, id: null, outcome: null};
        pair.runs.push(leg);
        stage = 'strategy-preflight';
        leg.budgetRemainingBeforeRun = position === 0 ? budget.remaining
          : (await preflight(request, attemptLimits[strategy] + (repeats - index - 1) * pairAllowance, initial.source)).remaining;
        stage = 'create-run';
        const job = {caseId, mode: 'model', strategy, comparisonId: pair.comparisonId};
        const created = await request('/api/runs', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(job)});
        if (typeof created?.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(created.id)) throw new Error('The server did not return a valid run ID.');
        leg.id = created.id;
        console.error(`Pair ${pair.number}/${repeats}, ${strategy}, run ${leg.id}`);
        stage = 'poll-run';
        const record = await pollRun(request, leg.id);
        stage = 'verify-run';
        Object.assign(leg, runEvidence(record));
        leg.outcome = classifyRun(record, leg, job, initial.source);
        baseline ??= leg;
        if (!isDeepStrictEqual(leg.modelConfiguration, baseline.modelConfiguration)) {
          throw new Error('Model configuration changed between runs.');
        }
        if (leg.publicOracleSha256 !== baseline.publicOracleSha256 || leg.baselineScriptSha256 !== baseline.baselineScriptSha256) {
          throw new Error('Public oracle or baseline source changed between runs.');
        }
        if (leg.publicSetupSha256 !== baseline.publicSetupSha256) {
          throw new Error('Public setup changed between runs.');
        }
      }
      stage = 'verify-pair';
      leg = null;
      pair.matchingPreparedHiddenDataset = pair.runs[0].preparedHiddenDatasetSha256 === pair.runs[1].preparedHiddenDatasetSha256;
      pair.bothExercisedHiddenDataset = pair.matchingPreparedHiddenDataset
        && pair.runs.every((run) => run.exercisedHiddenDatasetSha256 !== null);
      if (!pair.matchingPreparedHiddenDataset) throw new Error('The two strategies prepared different hidden datasets.');
      pair.complete = true;
    }
    report.complete = true;
  } catch (error) {
    const failure = {stage, pair: pair?.number ?? null, strategy: leg?.strategy ?? null, runId: leg?.id ?? null, reason: error.message};
    report.measurementFailures.push(failure);
    console.error(`Comparison incomplete (${stage}): ${failure.reason}`);
  }
  report.finishedAt = new Date().toISOString();
  report.metrics = summarize(report.pairs);
  return report;
}

async function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage);
    return;
  }
  let config;
  try {
    config = options(args);
  } catch (error) {
    console.error(usage);
    throw error;
  }
  const filename = config.filename ?? `strategy-comparison-${Date.now()}-${randomBytes(6).toString('hex')}.json`;
  const output = path.join(RUNS, filename);
  await mkdir(RUNS, {recursive: true});
  const file = await open(output, 'wx');
  try {
    const report = await compare(config);
    await file.writeFile(`${JSON.stringify(report, null, 2)}\n`);
    console.log(output);
    if (!report.complete) process.exitCode = 1;
  } finally {
    await file.close();
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
