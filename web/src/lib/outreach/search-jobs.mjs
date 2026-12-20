// @ts-check
// In-memory registry of board searches the user started from the Outreach
// page. Fork-owned.
//
// A board search takes a minute or two (board-search.mjs pauses politely
// between pages), longer than a request should hang. So POST starts the child
// and returns a job id at once, and the page polls GET for its state. The web
// app is one local Node process, so a module-level map is enough (the same
// reasoning as lib/core/run-registry.ts); the route keeps it on globalThis so a
// dev-server hot reload does not orphan a running child.
//
// One search at a time, across every board: career-ops only runs small
// searches the user starts, never a fan-out.

import { classifySearchRun } from "./search-result.mjs";

export const SEARCH_TIMEOUT_MS = 5 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const MAX_OUTPUT = 1024 * 1024;
const MAX_JOBS = 20;

/**
 * @typedef {import("./search-result.mjs").SearchSummary} SearchSummary
 * @typedef {{
 *   id: string, board: string, mode: "jobs"|"posts", queries: string[], limit: number|null,
 *   state: "running"|"done"|"error", startedAt: string, finishedAt: string|null,
 *   summary: SearchSummary|null, error: {code: string, message: string, nextAllowedAt?: string}|null
 * }} SearchJob
 * @typedef {{
 *   stdout: {on(e: "data", f: (c: Buffer|string) => void): unknown} | null,
 *   stderr: {on(e: "data", f: (c: Buffer|string) => void): unknown} | null,
 *   once(e: "error", f: (err: Error) => void): unknown,
 *   once(e: "close", f: (code: number|null) => void): unknown,
 *   kill(signal?: string): unknown,
 * }} ChildLike
 */

/** Callers get deep copies: the registry's own records never leak out. @param {SearchJob} j @returns {SearchJob} */
const copy = (j) => structuredClone(j);

/**
 * @param {{
 *   spawnSearch: (args: string[]) => ChildLike,
 *   now?: () => Date,
 *   newId?: () => string,
 *   timeoutMs?: number,
 *   onFinish?: (job: SearchJob) => void,
 * }} deps
 */
export function createSearchJobs(deps) {
  const now = deps.now ?? (() => new Date());
  let seq = 0;
  const newId = deps.newId ?? (() => `s${Date.now().toString(36)}${(++seq).toString(36)}`);
  const timeoutMs = deps.timeoutMs ?? SEARCH_TIMEOUT_MS;
  /** @type {Map<string, SearchJob>} */
  const jobs = new Map();

  function prune() {
    const done = [...jobs.values()].filter((j) => j.state !== "running");
    for (const j of done.slice(0, Math.max(0, jobs.size - MAX_JOBS))) jobs.delete(j.id);
  }

  /** @returns {SearchJob|null} */
  function running() {
    for (const j of jobs.values()) if (j.state === "running") return j;
    return null;
  }

  /**
   * @param {{board: string, mode: "jobs"|"posts", queries: string[], limit: number|null, args: string[]}} req
   * @returns {{ok: true, job: SearchJob} | {ok: false, busy: SearchJob}}
   */
  function start(req) {
    const busy = running();
    if (busy) return { ok: false, busy: copy(busy) };
    /** @type {SearchJob} */
    const job = {
      id: newId(),
      board: req.board,
      mode: req.mode,
      queries: [...req.queries],
      limit: req.limit,
      state: "running",
      startedAt: now().toISOString(),
      finishedAt: null,
      summary: null,
      error: null,
    };
    jobs.set(job.id, job);
    prune();

    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let timer;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let killTimer;

    /** @param {{code: number|null, spawnError?: string}} end */
    const finish = (end) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const outcome = classifySearchRun({ code: end.code, stdout, stderr, timedOut, spawnError: end.spawnError }, job);
      const next = /** @type {SearchJob} */ ({
        ...job,
        state: outcome.ok ? "done" : "error",
        finishedAt: now().toISOString(),
        summary: outcome.ok ? outcome.summary : null,
        error: outcome.ok ? null : { code: outcome.code, message: outcome.message, ...(outcome.nextAllowedAt ? { nextAllowedAt: outcome.nextAllowedAt } : {}) },
      });
      jobs.set(job.id, next);
      deps.onFinish?.(next);
    };

    /** @type {ChildLike} */
    let child;
    try {
      child = deps.spawnSearch(req.args);
    } catch (err) {
      finish({ code: null, spawnError: err instanceof Error ? err.message : String(err) });
      return { ok: true, job: copy(jobs.get(job.id) ?? job) };
    }
    /** @param {string} cur @param {Buffer|string} chunk */
    const append = (cur, chunk) => (cur + chunk.toString()).slice(-MAX_OUTPUT);
    child.stdout?.on("data", (c) => { stdout = append(stdout, c); });
    child.stderr?.on("data", (c) => { stderr = append(stderr, c); });
    child.once("error", (err) => finish({ code: null, spawnError: err.message }));
    child.once("close", (code) => finish({ code }));
    timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      try { child.kill("SIGTERM"); } catch { /* close settles the job */ }
      killTimer = setTimeout(() => {
        try { child.kill("SIGKILL"); } catch { /* already gone */ }
        // A child that ignores both signals must not leave the page spinning.
        finish({ code: null });
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    }, timeoutMs);
    // The child keeps the process alive while it runs; the watchdog need not.
    timer.unref?.();
    return { ok: true, job: copy(job) };
  }

  /** @param {string} id */
  function get(id) {
    const j = jobs.get(id);
    return j ? copy(j) : null;
  }

  /** Most recent job first. */
  function list() {
    return [...jobs.values()].reverse().map(copy);
  }

  return { start, get, list, running: () => { const r = running(); return r ? copy(r) : null; } };
}
