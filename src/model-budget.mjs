import fs from 'node:fs/promises';
import path from 'node:path';
import { RUNS } from './paths.mjs';

const DEFAULT_DIRECTORY = path.join(RUNS, 'model-attempts');

export function modelAttemptLimit(env = process.env) {
  const raw = env.WENXIU_MODEL_ATTEMPT_LIMIT;
  if (raw === undefined) return 5;
  const text = String(raw).trim();
  if (!/^\d{1,3}$/.test(text)) return validateLimit(NaN);
  return validateLimit(Number(text));
}

function validateLimit(limit) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    const error = new TypeError('模型调用总额度必须为 1 至 100 的整数。');
    error.code = 'MODEL_ATTEMPT_LIMIT_INVALID';
    throw error;
  }
  return limit;
}

function exhaustedError(limit) {
  const error = new Error(`累计 ${limit} 次模型调用额度已用尽；请核对已授权的总额度配置。`);
  error.code = 'MODEL_ATTEMPT_LIMIT_REACHED';
  return error;
}

/** Read metadata only. The default ledger can start empty; a shared ledger must already exist. */
export async function readModelBudget({ directory = DEFAULT_DIRECTORY, limit = modelAttemptLimit(), requireExisting = false } = {}) {
  validateLimit(limit);
  let names;
  try { names = await fs.readdir(directory); }
  catch (error) { if (error.code === 'ENOENT' && !requireExisting) names = []; else throw error; }
  // The highest reserved slot is a persistent high-water mark. Gaps, empty
  // files, or a lower configured limit never refund earlier reservations.
  const slots = names.filter(name => /^[1-9]\d*\.txt$/.test(name)).map(name => Number(name.slice(0, -4)));
  const used = slots.length ? Math.max(...slots) : 0;
  if (!Number.isSafeInteger(used)) throw new Error('模型调用账本无法读取。');
  return Object.freeze({ used, limit, remaining: Math.max(0, limit - used), exhausted: used >= limit });
}

/**
 * Reserve one persistent model candidate before spawning the bridge.
 * Atomic exclusive file creation makes the limit apply across concurrent calls
 * and application restarts. A created slot is never refunded or removed here.
 */
export async function reserveModelAttempt({ directory = DEFAULT_DIRECTORY, limit = modelAttemptLimit(), requireExisting = false } = {}) {
  validateLimit(limit);
  const budget = await readModelBudget({ directory, limit, requireExisting });
  if (budget.exhausted) throw exhaustedError(limit);
  if (!requireExisting) await fs.mkdir(directory, { recursive: true });

  for (let slot = budget.used + 1; slot <= limit; slot += 1) {
    let handle;
    try {
      handle = await fs.open(path.join(directory, `${slot}.txt`), 'wx', 0o600);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }

    const reservedAt = new Date().toISOString();
    try {
      // Time only: no credentials, prompt text, task metadata, or model output.
      await handle.writeFile(`${reservedAt}\n`, 'utf8');
      await handle.sync();
    } finally {
      // A write/sync/close error propagates and the occupied slot remains, so
      // inability to persist evidence cannot grant another model invocation.
      await handle.close();
    }
    return Object.freeze({ slot, reservedAt });
  }

  throw exhaustedError(limit);
}
