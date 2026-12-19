// Board sessions from the dashboard: connect (log in to) LinkedIn, Indeed or
// Naukri in a fresh browser window the core opens, then keep that session for
// Apply. Every rule runs in the core CLI (root authorized-session.mjs); this
// file only starts it, keeps the login child's handle, and shapes answers.
//
// One-shot commands go through runCoreCli (process.execPath, windowsHide, the
// code checkout as cwd, the web's profile env). The login child is the one
// long-lived process, started the same way with spawn so its stdin stays open
// for "I'm signed in".

import { spawn } from "node:child_process";
import { careerOpsRoot, rootScript } from "@/lib/career-ops";
import { resolveCodeRoot } from "@/lib/core/code-root.mjs";
import { coreProfileEnv } from "@/lib/core/profile-path.mjs";
import { runCoreCli } from "@/lib/core-cli";
import { boardsView, coreErrorMessage, lastJsonObjectLine, parseStatusRows, sessionCliArgs, type Board } from "./boards.mjs";
import { loginRegistry, type LoginChild } from "./login-registry.mjs";

const SCRIPT = "authorized-session";
/** A login that fails at once (no browser, config refused) is reported by connect itself. */
const EARLY_FAILURE_MS = 1_500;

export type Outcome<T> = { ok: true; body: T } | { ok: false; status: number; error: string };

const fail = (status: number, error: string): { ok: false; status: number; error: string } => ({ ok: false, status, error });

async function core(cmd: "status" | "enable" | "disable" | "forget", board?: Board) {
  return runCoreCli(SCRIPT, sessionCliArgs(cmd, board));
}

type CoreRun = Awaited<ReturnType<typeof core>>;

/**
 * enable / disable / forget run one at a time from this server. The core locks
 * config/outreach.yml across processes too; this keeps the dashboard's own
 * requests (and a cancelled login's clean-up) in the order they were made.
 * Kept on globalThis so a hot reload in `next dev` shares one queue.
 */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as { __coBoardSessionQueue?: Promise<unknown> };
  const run = (g.__coBoardSessionQueue ?? Promise.resolve()).then(fn, fn);
  g.__coBoardSessionQueue = run.catch(() => undefined);
  return run;
}

const mutate = (cmd: "enable" | "disable" | "forget", board: Board): Promise<CoreRun> => serialized(() => core(cmd, board));

/** Wait for every queued enable / disable / forget, including a login's clean-up. */
const drained = (): Promise<void> => serialized(async () => undefined);

function cliFailure(r: { spawnFailed: boolean; timedOut: boolean; stderr: string }, what: string) {
  if (r.spawnFailed) return fail(500, `could not run the board-session script for ${what}`);
  if (r.timedOut) return fail(504, `${what} timed out`);
  // A refused config (malformed outreach.yml) is the user's to fix: 422, with the core's message.
  return fail(422, coreErrorMessage(r.stderr, `${what} failed`));
}

async function statusRows(): Promise<Outcome<Array<Record<string, unknown>>>> {
  const r = await core("status");
  if (r.code !== 0) return cliFailure(r, "reading board sessions");
  const rows = parseStatusRows(r.stdout);
  return rows ? { ok: true, body: rows } : fail(502, "the board-session script returned no status");
}

export async function listBoards() {
  const rows = await statusRows();
  if (!rows.ok) return rows;
  const registry = loginRegistry();
  return { ok: true as const, body: boardsView(rows.body, { inProgress: registry.inProgress, lastLogin: registry.lastLogin }) };
}

function spawnLogin(board: Board): LoginChild {
  return spawn(process.execPath, [rootScript(SCRIPT), ...sessionCliArgs("login", board)], {
    cwd: resolveCodeRoot(process.cwd(), process.env),
    env: coreProfileEnv(careerOpsRoot()),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  }) as unknown as LoginChild;
}

export async function connectBoard(board: Board): Promise<Outcome<{ started: true }>> {
  const registry = loginRegistry();
  const slot = registry.reserve(board);
  if (!slot) return fail(409, `a ${board} login is already in progress`);
  let attached = false;
  try {
    const enabled = await mutate("enable", board);
    if (enabled.code !== 0) return cliFailure(enabled, `enabling ${board}`);
    // A login that ends without saving (cancel, timeout, closed window, early
    // failure) opts the board back out, but only if this connect opted it in.
    const optedIn = lastJsonObjectLine(enabled.stdout)?.changed === true;
    slot.attach(spawnLogin(board), {
      onEnd: (r) => {
        if (r.savedAt || !optedIn) return;
        void mutate("disable", board).then((d) => {
          if (d.code !== 0) console.error(`board-sessions: could not opt ${board} back out after an unfinished login: ${coreErrorMessage(d.stderr, "disable failed")}`);
        });
      },
    });
    attached = true;
  } finally {
    if (!attached) slot.release();
  }
  const early = await registry.earlyResult(board, EARLY_FAILURE_MS);
  if (early && !early.connected) {
    await drained();
    return fail(500, early.error || `the ${board} login ended (${early.reason || "unknown"})`);
  }
  return { ok: true, body: { started: true } };
}

export async function finishBoard(board: Board): Promise<Outcome<{ connected: boolean; savedAt: string | null; reason?: string }>> {
  const done = await loginRegistry().finish(board);
  if (done.running && done.timedOut) return fail(504, "the browser did not save the session in time; try again or cancel");
  if (done.running) {
    const r = done.result;
    return { ok: true, body: { connected: r.connected === true, savedAt: r.savedAt ?? null, ...(r.reason ? { reason: r.reason } : {}) } };
  }
  // No login running: it already finished on its own (LinkedIn sign-in detected), so
  // answer from what the core saved.
  const rows = await statusRows();
  if (!rows.ok) return rows;
  const row = rows.body.find((x) => x.board === board) || {};
  return { ok: true, body: { connected: row.connected === true, savedAt: typeof row.savedAt === "string" ? row.savedAt : null } };
}

export async function cancelBoard(board: Board): Promise<Outcome<{ cancelled: boolean }>> {
  const { cancelled } = await loginRegistry().cancel(board);
  await drained();
  return { ok: true, body: { cancelled } };
}

export async function disconnectBoard(board: Board): Promise<Outcome<{ connected: false; enabled: false }>> {
  // The login child must be gone before forget: one already saving when the
  // cancel lands would otherwise write the session back afterwards.
  const stop = await loginRegistry().cancel(board);
  if (!stop.exited) return fail(409, `the ${board} sign-in window is still closing; try Disconnect again in a moment`);
  const forgot = await mutate("forget", board);
  if (forgot.code !== 0) return cliFailure(forgot, `forgetting the ${board} session`);
  const disabled = await mutate("disable", board);
  if (disabled.code !== 0) return cliFailure(disabled, `disabling ${board}`);
  const parsed = lastJsonObjectLine(disabled.stdout);
  if (parsed && parsed.enabled !== false) return fail(502, `${board} is still enabled`);
  return { ok: true, body: { connected: false, enabled: false } };
}
