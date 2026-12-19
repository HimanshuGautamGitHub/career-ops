// @ts-check
// board-sessions/login-registry.mjs — the `authorized-session.mjs login <board>
// --json` children this server started, one per board.
//
// The map lives on globalThis so a hot reload in `next dev` keeps the handle to
// a login window that is still open (the same reason apply/session.ts keeps
// __coApplySessions there). Only children recorded here are ever signalled:
// cancel never looks a process up by name or pid.
//
// The child is the core CLI. It finishes by itself when LinkedIn's sign-in
// cookie appears (Indeed and Naukri wait for the candidate), on
// "\n" written to its stdin ("I'm signed in"), on SIGTERM (cancel), on its own
// 10-minute timeout, or when the candidate closes the window, and in every case
// prints one JSON line: {board, connected, savedAt} or {board, connected:false,
// reason}. This module watches for that line and for the exit.

import { coreErrorMessage, lastJsonObjectLine } from "./boards.mjs";

/** How long finish() waits for the core to save after "I'm signed in". */
export const FINISH_TIMEOUT_MS = 30_000;
/** How long cancel() lets the child close its browser and exit after SIGTERM. */
export const CANCEL_WAIT_MS = 5_000;
/** How long cancel() then waits for the exit after SIGKILL. */
export const KILL_WAIT_MS = 5_000;

/**
 * @typedef {{ board: string, connected: boolean, savedAt?: string|null, reason?: string, error?: string, how?: string }} LoginResult
 * @typedef {{ pid?: number, stdin: NodeJS.WritableStream | null, stdout: NodeJS.ReadableStream | null, stderr?: NodeJS.ReadableStream | null,
 *   kill: (signal?: NodeJS.Signals) => boolean, on: (ev: string, fn: (...a: any[]) => void) => unknown,
 *   exitCode: number | null, signalCode?: NodeJS.Signals | null }} LoginChild
 * @typedef {{ child: LoginChild | null, result: Promise<LoginResult>, settle: (r: LoginResult) => void, exited: Promise<void>, hasExited: boolean }} Entry
 * @typedef {{ connected: boolean, reason: string|null, error: string|null, endedAt: string }} LastLogin
 */

/**
 * @param {{ entries: Map<string, Entry>, last: Map<string, LastLogin> }} [store]
 * @param {{ now?: () => Date }} [deps]
 */
export function createLoginRegistry(store = { entries: new Map(), last: new Map() }, deps = {}) {
  const now = deps.now || (() => new Date());
  const { entries, last } = store;

  /** @param {string} board */
  const inProgress = (board) => entries.has(board);

  /**
   * Reserve the board's slot before anything slow runs (enable, spawn), so two
   * racing connects cannot both start a login. Returns null when one is running.
   * @param {string} board
   * @returns {{ attach: (child: LoginChild, opts?: { onEnd?: (r: LoginResult) => void }) => void, release: () => void } | null}
   */
  function reserve(board) {
    if (entries.has(board)) return null;
    /** @type {(r: LoginResult) => void} */
    let settle = () => {};
    /** @type {() => void} */
    let markExited = () => {};
    /** @type {Entry} */
    const entry = {
      child: null,
      result: new Promise((resolve) => { settle = resolve; }),
      settle: (r) => settle(r),
      exited: new Promise((resolve) => { markExited = () => { entry.hasExited = true; resolve(undefined); }; }),
      hasExited: false,
    };
    entries.set(board, entry);
    /** @type {((r: LoginResult) => void) | undefined} */
    let endHandler;
    const finalize = (/** @type {LoginResult} */ r) => {
      entry.settle(r);
      last.set(board, { connected: r.connected === true, reason: r.reason ?? null, error: r.error ?? null, endedAt: now().toISOString() });
      if (entries.get(board) === entry) entries.delete(board);
      // Before markExited, so whatever the end handler starts is queued by the time
      // cancel() returns.
      try {
        endHandler?.(r);
      } catch (err) {
        console.error(`board-sessions: ${board} login end handler failed:`, err);
      }
      markExited();
    };
    return {
      attach(child, opts = {}) {
        entry.child = child;
        endHandler = opts.onEnd;
        let out = "";
        let reported = /** @type {LoginResult|null} */ (null);
        child.stdout?.on("data", (chunk) => {
          out += String(chunk);
          const line = lastJsonObjectLine(out);
          if (line && line.board === board) {
            reported = /** @type {LoginResult} */ (/** @type {unknown} */ (line));
            entry.settle(reported);
          }
        });
        // Drained so a chatty child can never block on a full pipe; the tail
        // explains a failure that printed no JSON line.
        let errTail = "";
        child.stderr?.on("data", (chunk) => { errTail = (errTail + String(chunk)).slice(-2000); });
        // stdin errors (EPIPE after the child exits) are reported through exit.
        child.stdin?.on?.("error", () => {});
        let done = false;
        const onEnd = (/** @type {number|null} */ code, /** @type {string|null} */ signal) => {
          if (done) return;
          done = true;
          finalize(reported || { board, connected: false, reason: signal ? "cancelled" : "exited", error: code ? coreErrorMessage(errTail, `login exited with code ${code}`) : undefined });
        };
        child.on("close", onEnd);
        child.on("error", (/** @type {Error} */ err) => {
          if (done) return;
          done = true;
          finalize({ board, connected: false, reason: "error", error: err.message });
        });
      },
      release() {
        if (entries.get(board) === entry && !entry.child) {
          entries.delete(board);
          markExited();
        }
      },
    };
  }

  /**
   * "I'm signed in": ask the core to save now, and wait for its answer.
   * @param {string} board
   * @param {{ timeoutMs?: number }} [opts]
   * @returns {Promise<{ running: false } | { running: true, timedOut: true } | { running: true, timedOut: false, result: LoginResult }>}
   */
  async function finish(board, opts = {}) {
    const entry = entries.get(board);
    if (!entry || !entry.child) return { running: false };
    entry.child.stdin?.write("\n");
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), opts.timeoutMs ?? FINISH_TIMEOUT_MS); });
    const result = await Promise.race([entry.result, timeout]);
    clearTimeout(timer);
    return result ? { running: true, timedOut: false, result: /** @type {LoginResult} */ (result) } : { running: true, timedOut: true };
  }

  /**
   * Stop this server's own login child for the board and wait for it to exit:
   * SIGTERM (the core closes its browser and exits without saving), then
   * SIGKILL if it is still running after the grace period. A child that was
   * already saving when SIGTERM landed may still write the session, so a
   * caller that deletes the session afterwards must wait for `exited: true`.
   * @param {string} board
   * @param {{ waitMs?: number, killWaitMs?: number }} [opts]
   * @returns {Promise<{ cancelled: boolean, exited: boolean }>}
   */
  async function cancel(board, opts = {}) {
    const entry = entries.get(board);
    if (!entry || !entry.child) return { cancelled: false, exited: true };
    entry.child.kill("SIGTERM");
    if (!(await exitWithin(entry, opts.waitMs ?? CANCEL_WAIT_MS))) {
      entry.child.kill("SIGKILL");
      await exitWithin(entry, opts.killWaitMs ?? KILL_WAIT_MS);
    }
    return { cancelled: true, exited: entry.hasExited };
  }

  /** @param {Entry} entry @param {number} ms @returns {Promise<boolean>} */
  async function exitWithin(entry, ms) {
    let timer;
    await Promise.race([entry.exited, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    clearTimeout(timer);
    return entry.hasExited;
  }

  /**
   * Resolve with the child's result if it ends within `ms`, else null. Lets
   * connect report a login that failed at once (browser missing, not enabled).
   * @param {string} board @param {number} ms
   * @returns {Promise<LoginResult | null>}
   */
  async function earlyResult(board, ms) {
    const entry = entries.get(board);
    if (!entry) return null;
    let timer;
    const r = await Promise.race([entry.exited.then(() => entry.result), new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
    clearTimeout(timer);
    return /** @type {LoginResult|null} */ (r);
  }

  /** @param {string} board */
  const lastLogin = (board) => last.get(board) ?? null;

  return { inProgress, reserve, finish, cancel, earlyResult, lastLogin };
}

/** @typedef {ReturnType<typeof createLoginRegistry>} LoginRegistry */

/** The process-wide registry, kept across hot reloads. */
export function loginRegistry() {
  const g = /** @type {{ __coBoardLogins?: { entries: Map<string, Entry>, last: Map<string, LastLogin> } }} */ (/** @type {unknown} */ (globalThis));
  g.__coBoardLogins ??= { entries: new Map(), last: new Map() };
  return createLoginRegistry(g.__coBoardLogins);
}
