// @ts-check
// board-search/rate-limit.mjs — how often one board may be searched, across
// runs (the per-run caps live in common.mjs LIMITS).
//
// Fork-owned (config/local-paths.txt). board-search.mjs claims a run here
// before the browser launches, so the CLI, a shell loop and the web UI are all
// held to the same budget: at most one run per board every
// LIMITS.minRunIntervalMs, and LIMITS.maxRunsPerBoardPerDay per local day. A
// run counts once claimed, whatever happens after (a crash or a checkpoint
// still loaded the board).
//
// The log is {DATA_ROOT}/data/board-search-runs.json:
//   {"version": 1, "runs": {"linkedin": ["2026-12-21T03:30:00.000Z", ...]}}
// A missing file is an empty log. A malformed one is an error, never reset:
// resetting it would quietly lift the limit.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acquireDirLock } from '../lib/dir-lock.mjs';
import { localToday } from '../lib/local-today.mjs';
import { renameSyncWithRetry } from '../lib/rename-retry.mjs';
import { BoardSearchError, LIMITS } from './common.mjs';

const RUNS_FILE = 'board-search-runs.json';
/** Entries older than this cannot affect either limit, so they are dropped on write. */
const KEEP_MS = 48 * 60 * 60 * 1000;
const LOCK = Object.freeze({ timeoutMs: 10_000, retryMs: 25, staleMs: 30_000 });

/** @param {string} dataRoot */
export function runsFile(dataRoot) {
  return join(dataRoot, 'data', RUNS_FILE);
}

/** @param {string} file @param {string} why */
function malformed(file, why) {
  return new BoardSearchError('failed', `${file} is not a valid board-search run log (${why}). It keeps board searches rate-limited, so career-ops will not reset it: fix the file or delete it yourself, then run again.`);
}

/**
 * Read the run log. Missing → empty; malformed → BoardSearchError('failed').
 * @param {string} file
 * @returns {Record<string, string[]>}
 */
export function readRuns(file) {
  if (!existsSync(file)) return {};
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err) {
    throw malformed(file, err instanceof Error ? err.message : String(err));
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw malformed(file, 'not a JSON object');
  const runs = doc.runs ?? {};
  if (!runs || typeof runs !== 'object' || Array.isArray(runs)) throw malformed(file, '"runs" is not an object');
  /** @type {Record<string, string[]>} */
  const out = {};
  for (const [board, list] of Object.entries(runs)) {
    if (!Array.isArray(list)) throw malformed(file, `"runs.${board}" is not a list`);
    for (const ts of list) {
      if (typeof ts !== 'string' || !Number.isFinite(Date.parse(ts))) throw malformed(file, `"runs.${board}" holds a value that is not a timestamp`);
    }
    out[board] = [...list];
  }
  return out;
}

/** @param {string} file @param {Record<string, string[]>} runs */
function writeRuns(file, runs) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ version: 1, runs }, null, 2)}\n`);
  renameSyncWithRetry(tmp, file);
}

/** Local midnight at the start of the day after `now`. @param {Date} now */
function nextLocalMidnight(now) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
}

/** "09:10", or "00:00 on 2026-12-22" when not on `now`'s local day. @param {Date} when @param {Date} now */
export function formatLocal(when, now) {
  const p = (n) => String(n).padStart(2, '0');
  const time = `${p(when.getHours())}:${p(when.getMinutes())}`;
  return localToday(when) === localToday(now) ? time : `${time} on ${localToday(when)}`;
}

/**
 * Whether `board` may run at `now` given its recorded runs. Pure.
 * @param {string[]} list  ISO timestamps of this board's earlier runs
 * @param {string} board @param {Date} now
 * @returns {{ok: true} | {ok: false, nextAllowedAt: Date, message: string}}
 */
export function judgeRun(list, board, now) {
  const times = list.map((t) => Date.parse(t));
  const today = localToday(now);
  const todayCount = times.filter((t) => localToday(new Date(t)) === today).length;
  const last = times.length ? Math.max(...times) : -Infinity;
  const intervalEnd = last + LIMITS.minRunIntervalMs;
  const minutes = Math.round(LIMITS.minRunIntervalMs / 60_000);
  if (todayCount >= LIMITS.maxRunsPerBoardPerDay) {
    const next = new Date(Math.max(nextLocalMidnight(now).getTime(), intervalEnd));
    return {
      ok: false,
      nextAllowedAt: next,
      message: `${board} has already been searched ${todayCount} times today, the daily limit of ${LIMITS.maxRunsPerBoardPerDay} per board. Next search allowed at ${formatLocal(next, now)}.`,
    };
  }
  if (now.getTime() < intervalEnd) {
    const next = new Date(intervalEnd);
    return {
      ok: false,
      nextAllowedAt: next,
      message: `${board} was searched at ${formatLocal(new Date(last), now)}; career-ops allows one search per board every ${minutes} minutes. Next search allowed at ${formatLocal(next, now)}.`,
    };
  }
  return { ok: true };
}

/**
 * Claim one run of `board` at `now`: refuse it with BoardSearchError
 * 'rate-limited' (carrying `nextAllowedAt`), or record it. Locked, so two
 * runs started together cannot both slip under the limit.
 * @param {string} dataRoot @param {string} board @param {{now?: Date}} [opts]
 */
export async function claimRun(dataRoot, board, { now = new Date() } = {}) {
  const file = runsFile(dataRoot);
  const lock = await acquireDirLock(`${file}.lock`, { ...LOCK, createParent: true });
  try {
    const runs = readRuns(file);
    const verdict = judgeRun(runs[board] ?? [], board, now);
    if (!verdict.ok) {
      throw new BoardSearchError('rate-limited', verdict.message, { nextAllowedAt: verdict.nextAllowedAt.toISOString() });
    }
    const cutoff = now.getTime() - KEEP_MS;
    /** @type {Record<string, string[]>} */
    const next = {};
    for (const [b, list] of Object.entries(runs)) next[b] = list.filter((t) => Date.parse(t) >= cutoff);
    next[board] = [...(next[board] ?? []), now.toISOString()];
    writeRuns(file, next);
  } finally {
    lock.release();
  }
}
