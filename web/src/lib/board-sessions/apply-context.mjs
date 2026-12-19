// @ts-check
// board-sessions/apply-context.mjs — the saved board session for an Apply
// window, when the candidate connected that board from the dashboard.
//
// The rule lives in the core (`contextOptionsFor` in root authorized-session.mjs):
// the posting URL must be on a supported board by registrable domain, the board
// must be opted in under authorized_sessions.boards in config/outreach.yml, and
// its saved session must still carry a live sign-in. Otherwise the answer is
// `{}`, and Apply opens exactly as it did before this module existed.
//
// The core module is imported at runtime by file URL, as apply/session.ts
// imports apply-scope and lib/egress-proxy: Turbopack's root is web/, so a
// static import of a checkout-root module would not build.
//
// What this never does: weaken a refusal. apply/session.ts calls it only after
// unsupportedInAppAts (Workday, iCIMS, UKG, apply.handoff_hosts) and
// assertSafeApplyUrl have let the URL through, and the context still gets
// installApplyEgressGuard. A host the user listed as a handoff stays a handoff.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCodeRoot, resolveRootScript } from "../core/code-root.mjs";
import { resolveDataRoot } from "../core/data-root.mjs";

/**
 * The data root, resolved the way careerOpsRoot() and handoff-hosts.mjs do.
 * @param {NodeJS.ProcessEnv} env
 */
export function boardSessionDataRoot(env = process.env) {
  return resolveDataRoot(
    resolveCodeRoot(process.cwd(), env),
    (/** @type {string} */ p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null; // absent, unreadable, or a directory: no marker
      }
    },
    env,
    path.resolve,
    path.join,
    { homedir: os.homedir, realpath: fs.realpathSync, platform: process.platform },
  );
}

/**
 * The core's authorized-session module.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ contextOptionsFor?: (url: string, opts: { dataRoot: string, now?: Date }) => { storageState?: unknown } }>}
 */
export async function loadAuthorizedSessionCore(env = process.env) {
  const file = resolveRootScript(resolveCodeRoot(process.cwd(), env), "authorized-session");
  return import(/* webpackIgnore: true */ pathToFileURL(file).href);
}

/** @param {unknown} err */
function warnSkipped(err) {
  const message = err instanceof Error ? err.message : String(err);
  console.warn(`[apply] opened without a saved board session: ${message}`);
}

/**
 * Extra `browser.newContext()` options for an Apply window at `url`:
 * `{ storageState: <path> }` when the core says a connected session applies,
 * else `{}`. Never throws: a broken outreach.yml or an older core without the
 * function means "no session", reported through onError, never a failed Apply.
 *
 * @param {string} url
 * @param {{ loadCore?: typeof loadAuthorizedSessionCore, dataRoot?: string, env?: NodeJS.ProcessEnv,
 *   now?: Date, onError?: (err: unknown) => void }} [opts]
 * @returns {Promise<{ storageState?: string }>}
 */
export async function authorizedContextOptions(url, opts = {}) {
  const { loadCore = loadAuthorizedSessionCore, env = process.env, now, onError = warnSkipped } = opts;
  try {
    const core = await loadCore(env);
    if (typeof core?.contextOptionsFor !== "function") return {};
    const dataRoot = opts.dataRoot ?? boardSessionDataRoot(env);
    const found = core.contextOptionsFor(String(url), { dataRoot, ...(now ? { now } : {}) });
    const file = found?.storageState;
    return typeof file === "string" && file !== "" ? { storageState: file } : {};
  } catch (err) {
    onError(err);
    return {};
  }
}
