#!/usr/bin/env node
// @ts-check
// authorized-session.mjs — opt-in, local-only job-board sessions.
//
// Fork-owned (config/local-paths.txt). Design: docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §3.2 and §11 D4.
//
// How this stays inside apply-scope.mjs's rules: the candidate logs in, by
// hand, inside a FRESH Playwright browser launched through apply-scope's own
// launch guard (sandboxed, headed). The tool never types credentials, never
// solves a CAPTCHA, never attaches to the candidate's own browser, never uses
// a Chrome profile directory or remote debugging, and never copies cookies out
// of another browser. What it keeps is Playwright's storageState for that one
// fresh browser, saved owner-only under {DATA_ROOT}/data/sessions/.
//
// What it deliberately does NOT do: crawl or search a board while logged in.
// LinkedIn's User Agreement forbids automated access and the penalty lands on
// the candidate's account (design §6, ADR-A). `provide` hands options to a
// future, separately approved caller; nothing here drives a board.
//
// Every board is OFF until the candidate lists it in config/outreach.yml:
//   authorized_sessions:
//     boards: [linkedin]

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { freshLaunchOptions } from './apply-scope.mjs';
import { getDataRoot } from './path-resolver.mjs';

/** Supported boards and their own login pages. Anything else is refused. */
export const BOARDS = Object.freeze({
  linkedin: 'https://www.linkedin.com/login',
  indeed: 'https://secure.indeed.com/auth',
  naukri: 'https://www.naukri.com/nlogin/login',
});

export class SessionError extends Error {}

/** @param {string} board */
function assertBoard(board) {
  if (typeof board !== 'string' || !Object.hasOwn(BOARDS, board)) {
    throw new SessionError(`unknown board "${board}" (supported: ${Object.keys(BOARDS).join(', ')})`);
  }
}

/** @param {string} dataRoot @param {string} board */
export function sessionFile(dataRoot, board) {
  assertBoard(board);
  return join(dataRoot, 'data', 'sessions', `${board}.storageState.json`);
}

/** @param {any} config @param {string} board */
export function isEnabled(config, board) {
  const boards = config?.authorized_sessions?.boards;
  return Array.isArray(boards) && boards.includes(board);
}

/** @param {any} config @param {string} board */
function assertEnabled(config, board) {
  if (!isEnabled(config, board)) {
    throw new SessionError(`${board} is not enabled. Opt in by adding it to authorized_sessions.boards in config/outreach.yml (read docs/designs/LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §6 first: automated use of a logged-in account can get it restricted).`);
  }
}

/**
 * Describe a saved session without revealing it: counts and dates only.
 * Cookies with no expiry (-1) live for the browser session, so they count as live.
 * @param {string} dataRoot @param {string} board @param {Date} [now]
 */
export function sessionStatus(dataRoot, board, now = new Date()) {
  const file = sessionFile(dataRoot, board);
  if (!existsSync(file)) return { board, exists: false, savedAt: null, cookies: 0, liveCookies: 0, expired: false };
  let cookies = [];
  try {
    const state = JSON.parse(readFileSync(file, 'utf-8'));
    cookies = Array.isArray(state?.cookies) ? state.cookies : [];
  } catch {
    return { board, exists: true, savedAt: statSync(file).mtime.toISOString(), cookies: 0, liveCookies: 0, expired: true, unreadable: true };
  }
  const nowSec = now.getTime() / 1000;
  const liveCookies = cookies.filter((c) => !(typeof c?.expires === 'number' && c.expires > 0 && c.expires <= nowSec)).length;
  return { board, exists: true, savedAt: statSync(file).mtime.toISOString(), cookies: cookies.length, liveCookies, expired: cookies.length > 0 && liveCookies === 0 };
}

/**
 * Options for a caller that will open a NEW Playwright context with the saved
 * session: `chromium.launch(launchOptions)` then `browser.newContext(contextOptions)`.
 * @param {string} dataRoot @param {string} board @param {{config: any}} opts
 */
export function provide(dataRoot, board, { config }) {
  assertEnabled(config, board);
  const file = sessionFile(dataRoot, board);
  if (!existsSync(file)) throw new SessionError(`no saved ${board} session. Run: node authorized-session.mjs login ${board}`);
  return { launchOptions: freshLaunchOptions({ headless: false }), contextOptions: { storageState: file } };
}

/** Delete a saved session. Returns whether a file was removed. */
export function forget(dataRoot, board) {
  const file = sessionFile(dataRoot, board);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

async function waitForEnter(message) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  await new Promise((resolve) => rl.question(message, () => resolve(undefined)));
  rl.close();
}

/**
 * Capture a session: the candidate logs in by hand, then confirms.
 * @param {string} dataRoot @param {string} board
 * @param {{config: any, playwright?: any, waitForUser?: () => Promise<void>, log?: (s: string) => void}} opts
 */
export async function login(dataRoot, board, { config, playwright, waitForUser, log = (s) => console.error(s) }) {
  assertEnabled(config, board);
  const file = sessionFile(dataRoot, board);
  // The hardened chromium: same launch API, but every connection, redirect
  // hops included, goes through the egress filter (lib/egress-proxy.mjs).
  const pw = playwright || (await import('./lib/hardened-chromium.mjs'));
  const browser = await pw.chromium.launch(freshLaunchOptions({ headless: false }));
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(BOARDS[board]);
    log(`A fresh browser window is open on ${BOARDS[board]}.\nLog in there yourself (including any 2FA). career-ops never sees or types your password.`);
    await (waitForUser || (() => waitForEnter('When you are logged in, press Enter here to save the session (Ctrl-C to cancel): ')))();
    const state = await context.storageState();
    const dir = join(dataRoot, 'data', 'sessions');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const tmp = `${file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    log(`Saved ${board} session to ${file} (owner-only). Remove it any time: node authorized-session.mjs forget ${board}`);
    return file;
  } finally {
    await browser.close();
  }
}

const USAGE = `Usage:
  node authorized-session.mjs status [board] [--json]   counts and dates only, never cookie values
  node authorized-session.mjs login <board>             log in yourself in a fresh browser; the session is saved locally
  node authorized-session.mjs provide <board>           print launch/context options (a file path, not cookies)
  node authorized-session.mjs forget <board>            delete the saved session
Boards: ${Object.keys(BOARDS).join(', ')}. Each is off until listed under
authorized_sessions.boards in config/outreach.yml.`;

function loadConfig(dataRoot) {
  const file = join(dataRoot, 'config', 'outreach.yml');
  return existsSync(file) ? yaml.load(readFileSync(file, 'utf-8')) || {} : {};
}

async function main(argv) {
  const json = argv.includes('--json');
  const [cmd, board] = argv.filter((a) => a !== '--json');
  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(USAGE); return cmd ? 0 : 1; }
  const dataRoot = getDataRoot();
  const config = loadConfig(dataRoot);
  switch (cmd) {
    case 'status': {
      const rows = (board ? [board] : Object.keys(BOARDS)).map((b) => ({ ...sessionStatus(dataRoot, b), enabled: isEnabled(config, b) }));
      if (json) console.log(JSON.stringify(rows, null, 2));
      else for (const r of rows) console.log(`${r.board.padEnd(9)} ${r.enabled ? 'enabled ' : 'disabled'}  ${r.exists ? `saved ${r.savedAt}, ${r.liveCookies}/${r.cookies} cookies live${r.expired ? ' (EXPIRED: log in again)' : ''}` : 'no session'}`);
      return 0;
    }
    case 'provide':
      if (!board) throw new SessionError('provide needs a board');
      console.log(JSON.stringify(provide(dataRoot, board, { config }), null, 2));
      return 0;
    case 'login':
      if (!board) throw new SessionError('login needs a board');
      await login(dataRoot, board, { config });
      return 0;
    case 'forget':
      if (!board) throw new SessionError('forget needs a board');
      console.log(forget(dataRoot, board) ? `Deleted the saved ${board} session.` : `No saved ${board} session.`);
      return 0;
    default:
      throw new SessionError(`unknown command ${cmd}\n\n${USAGE}`);
  }
}

// realpath on both sides: invoked through a symlink, argv[1] is the link (#3170).
const isMain = (() => { try { return Boolean(process.argv[1]) && realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]); } catch { return false; } })();
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { console.error(`authorized-session: ${err instanceof Error ? err.message : String(err)}`); process.exit(1); },
  );
}
