import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { RUNS } from '../src/paths.mjs';
import { modelAttemptLimit, readModelBudget, reserveModelAttempt } from '../src/model-budget.mjs';

async function ownTestDirectory(t) {
  await fs.mkdir(RUNS, { recursive: true });
  const runsRoot = await fs.realpath(RUNS);
  const directory = await fs.mkdtemp(path.join(runsRoot, '.model-budget-test-'));
  t.after(async () => {
    const absoluteTarget = await fs.realpath(directory);
    const relative = path.relative(runsRoot, absoluteTarget);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
    assert.equal(path.dirname(absoluteTarget), runsRoot);
    assert.ok(path.basename(absoluteTarget).startsWith('.model-budget-test-'));
    assert.equal(absoluteTarget, directory);
    await fs.rm(absoluteTarget, { recursive: true });
  });
  return directory;
}

test('24 concurrent reservations permit exactly 5 calls and persist only timestamps', async (t) => {
  const directory = await ownTestDirectory(t);
  const results = await Promise.allSettled(Array.from({ length: 24 }, () => reserveModelAttempt({ directory, limit: 5 })));
  const accepted = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(accepted.length, 5);
  assert.equal(rejected.length, 19);
  assert.deepEqual(accepted.map((result) => result.value.slot).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  assert.ok(rejected.every((result) => result.reason.code === 'MODEL_ATTEMPT_LIMIT_REACHED'));
  assert.ok(rejected.every((result) => result.reason.message === '累计 5 次模型调用额度已用尽；请核对已授权的总额度配置。'));
  assert.deepEqual((await fs.readdir(directory)).sort(), ['1.txt', '2.txt', '3.txt', '4.txt', '5.txt']);
  for (const { value } of accepted) {
    const text = await fs.readFile(path.join(directory, `${value.slot}.txt`), 'utf8');
    assert.match(text, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z\n$/);
    assert.equal(text, `${value.reservedAt}\n`);
  }
});

test('attempt limit defaults to 5 and strictly accepts only integers from 1 to 100', () => {
  assert.equal(modelAttemptLimit({}), 5);
  for (const raw of ['1', '30', '100', ' 30 ']) assert.equal(modelAttemptLimit({WENXIU_MODEL_ATTEMPT_LIMIT: raw}), Number(raw));
  for (const raw of ['', '0', '101', '-1', '2.5', '1e1', 'Infinity', 'NaN', '30oops']) {
    assert.throws(() => modelAttemptLimit({WENXIU_MODEL_ATTEMPT_LIMIT: raw}), {code: 'MODEL_ATTEMPT_LIMIT_INVALID'});
  }
});

test('budget reads do not create missing ledgers and expose no path or timestamp', async (t) => {
  const directory = path.join(await ownTestDirectory(t), 'missing-ledger');
  assert.deepEqual(await readModelBudget({directory, limit: 30}), {used: 0, limit: 30, remaining: 30, exhausted: false});
  await assert.rejects(fs.access(directory), {code: 'ENOENT'});
});

test('a configured shared ledger that disappears never starts over at slot one', async (t) => {
  const directory = path.join(await ownTestDirectory(t), 'externally-managed');
  await assert.rejects(readModelBudget({directory,limit:5,requireExisting:true}),{code:'ENOENT'});
  await assert.rejects(reserveModelAttempt({directory,limit:5,requireExisting:true}),{code:'ENOENT'});
  await assert.rejects(fs.access(directory),{code:'ENOENT'});
});

test('raising the limit preserves five historical slots and permits only the additional total', async (t) => {
  const directory = await ownTestDirectory(t);
  for (let index = 0; index < 5; index++) await reserveModelAttempt({directory, limit: 5});
  const old = await Promise.all([1,2,3,4,5].map(slot => fs.readFile(path.join(directory, `${slot}.txt`), 'utf8')));
  assert.deepEqual(await readModelBudget({directory, limit: 30}), {used: 5, limit: 30, remaining: 25, exhausted: false});
  const results = await Promise.allSettled(Array.from({length: 60}, () => reserveModelAttempt({directory, limit: 30})));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 25);
  assert.ok(results.filter(result => result.status === 'rejected').every(result => result.reason.code === 'MODEL_ATTEMPT_LIMIT_REACHED'));
  assert.deepEqual(await readModelBudget({directory, limit: 30}), {used: 30, limit: 30, remaining: 0, exhausted: true});
  assert.deepEqual(await Promise.all([1,2,3,4,5].map(slot => fs.readFile(path.join(directory, `${slot}.txt`), 'utf8'))), old);
  assert.deepEqual(await readModelBudget({directory, limit: 5}), {used: 30, limit: 5, remaining: 0, exhausted: true});
  await assert.rejects(reserveModelAttempt({directory, limit: 5}), {code: 'MODEL_ATTEMPT_LIMIT_REACHED'});
});

test('ledger gaps do not refund used slots or get overwritten by later reservations', async (t) => {
  const directory = await ownTestDirectory(t);
  await fs.writeFile(path.join(directory, '5.txt'), '', {flag: 'wx'});
  await fs.writeFile(path.join(directory, 'notes.txt'), 'ignored metadata');
  assert.deepEqual(await readModelBudget({directory, limit: 6}), {used: 5, limit: 6, remaining: 1, exhausted: false});
  assert.equal((await reserveModelAttempt({directory, limit: 6})).slot, 6);
  assert.deepEqual((await fs.readdir(directory)).sort(), ['5.txt', '6.txt', 'notes.txt']);
});

test('invalid explicit limits fail before creating a ledger', async (t) => {
  const directory = path.join(await ownTestDirectory(t), 'must-not-exist');
  for (const limit of [0, 101, -1, 1.5, NaN, '30']) {
    await assert.rejects(reserveModelAttempt({directory, limit}), {code: 'MODEL_ATTEMPT_LIMIT_INVALID'});
  }
  await assert.rejects(fs.access(directory), {code: 'ENOENT'});
});

test('fresh module import and later calls cannot reset persisted usage', async (t) => {
  const directory = await ownTestDirectory(t);
  assert.equal((await reserveModelAttempt({ directory, limit: 2 })).slot, 1);
  const fresh = await import(`${new URL('../src/model-budget.mjs', import.meta.url).href}?restart=${randomUUID()}`);
  assert.equal((await fresh.reserveModelAttempt({ directory, limit: 2 })).slot, 2);
  await assert.rejects(reserveModelAttempt({ directory, limit: 2 }), { code: 'MODEL_ATTEMPT_LIMIT_REACHED' });
  await assert.rejects(fresh.reserveModelAttempt({ directory, limit: 2 }), { code: 'MODEL_ATTEMPT_LIMIT_REACHED' });
});

test('an incomplete slot from an interrupted process still consumes an attempt', async (t) => {
  const directory = await ownTestDirectory(t);
  await fs.writeFile(path.join(directory, '1.txt'), '', { flag: 'wx' });
  assert.equal((await reserveModelAttempt({ directory, limit: 2 })).slot, 2);
  await assert.rejects(reserveModelAttempt({ directory, limit: 2 }), { code: 'MODEL_ATTEMPT_LIMIT_REACHED' });
  assert.equal(await fs.readFile(path.join(directory, '1.txt'), 'utf8'), '');
});

test('a directory creation I/O error stops reservation instead of being ignored', async (t) => {
  const directory = await ownTestDirectory(t);
  const blocked = path.join(directory, 'blocked');
  await fs.writeFile(blocked, 'file occupying the requested directory');
  await assert.rejects(reserveModelAttempt({ directory: path.join(blocked, 'attempts') }), (error) => {
    assert.notEqual(error.code, 'MODEL_ATTEMPT_LIMIT_REACHED');
    assert.equal(typeof error.code, 'string');
    return true;
  });
  assert.deepEqual(await fs.readdir(directory), ['blocked']);
});

test('non-EEXIST open errors fail closed and do not advance to another slot', async (t) => {
  const directory = await ownTestDirectory(t);
  const realOpen = fs.open;
  let attempts = 0;
  try {
    fs.open = async () => {
      attempts += 1;
      const error = new Error('Simulated storage I/O error');
      error.code = 'EIO';
      throw error;
    };
    await assert.rejects(reserveModelAttempt({ directory }), { code: 'EIO' });
  } finally {
    fs.open = realOpen;
  }
  assert.equal(attempts, 1);
  assert.deepEqual(await fs.readdir(directory), []);
});

test('a timestamp write failure propagates and leaves its slot occupied', async (t) => {
  const directory = await ownTestDirectory(t);
  const realOpen = fs.open;
  try {
    fs.open = async (...args) => {
      const handle = await realOpen(...args);
      return {
        writeFile: async () => { const error = new Error('Simulated timestamp write failure'); error.code = 'EIO'; throw error; },
        sync: () => handle.sync(),
        close: () => handle.close(),
      };
    };
    await assert.rejects(reserveModelAttempt({ directory, limit: 2 }), { code: 'EIO' });
  } finally {
    fs.open = realOpen;
  }
  assert.equal(await fs.readFile(path.join(directory, '1.txt'), 'utf8'), '');
  assert.equal((await reserveModelAttempt({ directory, limit: 2 })).slot, 2);
  await assert.rejects(reserveModelAttempt({ directory, limit: 2 }), { code: 'MODEL_ATTEMPT_LIMIT_REACHED' });
});
