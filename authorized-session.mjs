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
// This module itself never drives a board. Two callers use a saved session,
// both started by the candidate: board-search.mjs (a capped, read-only search,
// design §12) and the dashboard's Apply window below. LinkedIn's User Agreement
// restricts automated access and the penalty lands on the candidate's account
// (design §6), which is why every board is opt-in and the UI says so first.
// `contextOptionsFor(url)` lets the dashboard's Apply window (web/src/lib/
// board-sessions/apply-context.mjs) open a posting on a connected board signed
// in; the candidate still drives and submits that form by hand.
//
// Login is usable from a server: the dashboard spawns `login <board> --json`,
// writes "\n" to its stdin for "I'm signed in", or sends SIGTERM to cancel. On a
// board with a known sign-in cookie (LinkedIn's li_at) it also saves on its own
// once that cookie appears; Indeed and Naukri save only on the candidate's
// confirmation, since a URL cannot tell a 2FA step from a finished sign-in. It
// gives up after 10 min.
//
// Every board is OFF until the candidate lists it in config/outreach.yml:
//   authorized_sessions:
//     boards: [linkedin]

import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import * as yaml from 'js-yaml';
import { freshLaunchOptions } from './apply-scope.mjs';
import { getDataRoot } from './path-resolver.mjs';
import { withPipelineLock } from './pipeline-lock.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { renameSyncWithRetry } from './lib/rename-retry.mjs';
import { loadYaml } from './lib/yaml-document.mjs';

/** Supported boards and their own login pages. Anything else is refused. */
export const BOARDS = Object.freeze({
  linkedin: 'https://www.linkedin.com/login',
  indeed: 'https://secure.indeed.com/auth',
  naukri: 'https://www.naukri.com/nlogin/login',
});

/** Each board's registrable domain: the domain itself and any subdomain match. */
const BOARD_DOMAINS = Object.freeze({ linkedin: 'linkedin.com', indeed: 'indeed.com', naukri: 'naukri.com' });

/**
 * The cookie that proves a signed-in session, where a board has one we know.
 * Only these boards auto-save on sign-in and report `verified: true`.
 */
const AUTH_COOKIE = Object.freeze({ linkedin: 'li_at' });

/** Login auto-detect timing. The candidate can always confirm by hand sooner. */
export const LOGIN_DEFAULTS = Object.freeze({ pollMs: 1500, timeoutMs: 10 * 60_000 });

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
  if (!existsSync(file)) return { board, exists: false, savedAt: null, cookies: 0, liveCookies: 0, expired: false, connected: false, verified: false, expiresAt: null };
  let cookies = [];
  try {
    const state = JSON.parse(readFileSync(file, 'utf-8'));
    cookies = Array.isArray(state?.cookies) ? state.cookies : [];
  } catch {
    return { board, exists: true, savedAt: statSync(file).mtime.toISOString(), cookies: 0, liveCookies: 0, expired: true, unreadable: true, connected: false, verified: false, expiresAt: null };
  }
  const live = cookies.filter((c) => isLiveCookie(c, now));
  const liveCookies = live.length;
  return {
    board,
    exists: true,
    savedAt: statSync(file).mtime.toISOString(),
    cookies: cookies.length,
    liveCookies,
    expired: cookies.length > 0 && liveCookies === 0,
    connected: isConnected(board, live),
    // True only when a known sign-in cookie proves it; on Indeed and Naukri a
    // connected session rests on the candidate's own "I'm signed in".
    verified: live.some((c) => isAuthCookie(board, c)),
    expiresAt: sessionExpiry(board, live),
  };
}

/** Cookies with no expiry (-1) live for the browser session, so they count as live. */
function isLiveCookie(c, now) {
  return Boolean(c) && !(typeof c.expires === 'number' && c.expires > 0 && c.expires <= now.getTime() / 1000);
}

/** @param {string} board @param {any} c */
function isAuthCookie(board, c) {
  const name = AUTH_COOKIE[board];
  if (!name || c?.name !== name || typeof c.value !== 'string' || c.value === '') return false;
  const domain = String(c.domain || '').toLowerCase().replace(/^\./, '');
  return domain === BOARD_DOMAINS[board] || domain.endsWith(`.${BOARD_DOMAINS[board]}`);
}

/**
 * Connected = at least one live cookie; on a board with a known sign-in cookie
 * (LinkedIn's li_at) that cookie must be among them, or a session saved before
 * the candidate finished signing in would read as connected.
 * @param {string} board @param {any[]} cookies @param {Date} now
 */
export function hasLiveSession(board, cookies, now = new Date()) {
  const live = (Array.isArray(cookies) ? cookies : []).filter((c) => isLiveCookie(c, now));
  return isConnected(board, live);
}

function isConnected(board, live) {
  if (live.length === 0) return false;
  return AUTH_COOKIE[board] ? live.some((c) => isAuthCookie(board, c)) : true;
}

/** ISO expiry of the sign-in cookie, else the latest dated live cookie; null if only session cookies. */
function sessionExpiry(board, live) {
  const auth = live.find((c) => isAuthCookie(board, c));
  const dated = (auth ? [auth] : live).map((c) => c.expires).filter((e) => typeof e === 'number' && e > 0);
  return dated.length ? new Date(Math.max(...dated) * 1000).toISOString() : null;
}

/**
 * The board a URL belongs to, by registrable domain: the domain or a subdomain
 * of it (in.indeed.com counts; linkedin.com.evil.io and evillinkedin.com do not).
 * @param {unknown} url
 * @returns {'linkedin'|'indeed'|'naukri'|null}
 */
export function boardForUrl(url) {
  let u;
  try {
    u = new URL(String(url ?? '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  for (const [board, domain] of Object.entries(BOARD_DOMAINS)) {
    if (host === domain || host.endsWith(`.${domain}`)) return /** @type {any} */ (board);
  }
  return null;
}

/**
 * Options to merge into `browser.newContext(...)` for a page at `url`:
 * `{ storageState }` only when the URL is on a supported board, the candidate
 * opted that board in, and its saved session has a live sign-in; else `{}`.
 * @param {string} url @param {{config?: any, dataRoot?: string, now?: Date}} [opts]
 */
export function contextOptionsFor(url, { config, dataRoot, now = new Date() } = {}) {
  const board = boardForUrl(url);
  if (!board) return {};
  const root = dataRoot || getDataRoot();
  const cfg = config === undefined ? loadOutreachConfig(root) : config;
  if (!isEnabled(cfg, board)) return {};
  const st = sessionStatus(root, board, now);
  return st.connected ? { storageState: sessionFile(root, board) } : {};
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

/**
 * Wait for Enter on stdin. EOF (the parent closed our stdin) reads as a cancel.
 * @returns {{promise: Promise<'enter'|'eof'>, cancel: () => void}}
 */
function enterPrompt(message) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  let cancelled = false;
  const promise = new Promise((resolve) => {
    rl.on('close', () => { if (!cancelled) resolve('eof'); });
    rl.question(message, () => resolve('enter'));
  });
  return { promise, cancel: () => { cancelled = true; rl.close(); } };
}

/** One auto-detect probe: a live sign-in cookie, on a board that has one we know. */
async function signedInProbe(board, context, nowMs) {
  const cookies = typeof context.cookies === 'function' ? await context.cookies().catch(() => []) : [];
  return hasLiveSession(board, cookies, new Date(nowMs));
}

function saveState(dataRoot, file, state) {
  const dir = join(dataRoot, 'data', 'sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSyncWithRetry(tmp, file);
}

/**
 * Capture a session: the candidate logs in by hand. It finishes when they
 * confirm (waitForUser / Enter on stdin) or, on a board with a known sign-in
 * cookie, when that cookie appears; it ends
 * WITHOUT saving on timeout, cancel (signal or stdin EOF) or a closed window.
 *
 * @param {string} dataRoot @param {string} board
 * @param {{config: any, playwright?: any, waitForUser?: () => Promise<unknown>, log?: (s: string) => void,
 *   signal?: AbortSignal, pollMs?: number, timeoutMs?: number, autoDetect?: boolean}} opts
 * @returns {Promise<{board: string, connected: boolean, savedAt: string|null, reason?: string, how?: string, file?: string}>}
 */
export async function captureSession(dataRoot, board, opts) {
  const { config, playwright, waitForUser, log = (s) => console.error(s), signal, autoDetect = true } = opts;
  const { pollMs, timeoutMs } = { ...LOGIN_DEFAULTS, ...definedOnly({ pollMs: opts.pollMs, timeoutMs: opts.timeoutMs }) };
  assertEnabled(config, board);
  const file = sessionFile(dataRoot, board);
  // The hardened chromium: same launch API, but every connection, redirect
  // hops included, goes through the egress filter (lib/egress-proxy.mjs).
  // Playwright's own signal handlers would exit the process before we can
  // report; ours (CLI main) abort the signal and the finally closes the browser.
  const pw = playwright || (await import('./lib/hardened-chromium.mjs'));
  const browser = await pw.chromium.launch({ ...freshLaunchOptions({ headless: false }), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const stops = [];
  let prompt = null;
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    let settled = false;
    /** @type {(r: string) => void} */
    let resolveOutcome = () => {};
    /** @type {Promise<string>} */
    const outcome = new Promise((resolve) => { resolveOutcome = resolve; });
    const done = (r) => { if (!settled) { settled = true; resolveOutcome(r); } };
    browser.on?.('disconnected', () => done('closed'));
    context.on?.('close', () => done('closed'));
    page.on?.('close', () => { if ((context.pages?.() ?? []).length === 0) done('closed'); });
    if (signal?.aborted) done('cancelled');
    signal?.addEventListener?.('abort', () => done('cancelled'), { once: true });
    const timer = setTimeout(() => done('timeout'), timeoutMs);
    stops.push(() => clearTimeout(timer));
    if (!settled) await page.goto(BOARDS[board]).catch((err) => { if (!settled) throw err; });
    log(`A fresh browser window is open on ${BOARDS[board]}.\nLog in there yourself (including any 2FA). career-ops never sees or types your password.`);
    if (waitForUser) {
      Promise.resolve().then(waitForUser).then(() => done('confirmed'), () => done('cancelled'));
    } else {
      prompt = enterPrompt(`When you are logged in, press Enter here to save the session (Ctrl-C to cancel).${AUTH_COOKIE[board] ? ' It also saves on its own once sign-in is detected' : ''}: `);
      prompt.promise.then((r) => done(r === 'enter' ? 'confirmed' : 'cancelled'));
    }
    if (autoDetect && AUTH_COOKIE[board]) {
      let pollTimer = null;
      const tick = async () => {
        if (settled) return;
        if (await signedInProbe(board, context, Date.now()).catch(() => false)) return done('detected');
        if (!settled) pollTimer = setTimeout(tick, pollMs);
      };
      pollTimer = setTimeout(tick, pollMs);
      stops.push(() => clearTimeout(pollTimer));
    }
    const how = await outcome;
    if (how !== 'confirmed' && how !== 'detected') return { board, connected: false, savedAt: null, reason: how };
    let state;
    try {
      state = await context.storageState();
    } catch {
      return { board, connected: false, savedAt: null, reason: 'closed' };
    }
    saveState(dataRoot, file, state);
    const st = sessionStatus(dataRoot, board);
    log(`Saved ${board} session to ${file} (owner-only). Remove it any time: node authorized-session.mjs forget ${board}`);
    return { board, connected: st.connected, savedAt: st.savedAt, how, file };
  } finally {
    for (const stop of stops) stop();
    prompt?.cancel();
    await browser.close().catch(() => {});
  }
}

function definedOnly(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && v >= 0));
}

/**
 * Capture a session and return the saved file's path. Throws SessionError when
 * nothing was saved (timeout, cancel, closed window).
 * @param {string} dataRoot @param {string} board @param {Parameters<typeof captureSession>[2]} opts
 */
export async function login(dataRoot, board, opts) {
  const result = await captureSession(dataRoot, board, opts);
  if (!result.savedAt) throw new SessionError(`${board} login ended without saving (${result.reason})`);
  return /** @type {string} */ (result.file);
}

const USAGE = `Usage:
  node authorized-session.mjs status [board] [--json]   counts and dates only, never cookie values
  node authorized-session.mjs login <board> [--json]    log in yourself in a fresh browser; the session is saved locally.
                                                        Saves on Enter (LinkedIn also on its own once its sign-in cookie appears);
                                                        gives up after 10 min.
  node authorized-session.mjs provide <board>           print launch/context options (a file path, not cookies)
  node authorized-session.mjs forget <board>            delete the saved session
  node authorized-session.mjs enable <board> [--json]   opt a board in (authorized_sessions.boards in config/outreach.yml)
  node authorized-session.mjs disable <board> [--json]  opt a board out
Boards: ${Object.keys(BOARDS).join(', ')}. Each is off until listed under
authorized_sessions.boards in config/outreach.yml.`;

/** @param {string} dataRoot */
function outreachConfigFile(dataRoot) {
  return join(dataRoot, 'config', 'outreach.yml');
}

/**
 * The candidate's config/outreach.yml. A missing file is an empty config; a
 * malformed one is an error naming the file, never a silent default.
 * @param {string} dataRoot
 */
export function loadOutreachConfig(dataRoot) {
  const file = outreachConfigFile(dataRoot);
  let text;
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'ENOENT') return {};
    throw err;
  }
  try {
    return loadYaml(text) || {};
  } catch (err) {
    throw new SessionError(`${file} is not valid YAML (${err instanceof Error ? err.message.split('\n')[0] : String(err)}). Fix it by hand; career-ops will not overwrite it.`);
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Rewrite `authorized_sessions.boards` in YAML text as a one-line flow list,
 * touching no other line, so comments and key order survive. Returns null when
 * the layout is one this line editor does not handle (a flow mapping, odd
 * indentation); the caller then falls back to a full re-dump.
 * @param {string} text @param {string[]} boards
 */
export function setBoardsInText(text, boards) {
  const list = `[${boards.join(', ')}]`;
  const lines = text.split('\n');
  const head = lines.findIndex((l) => /^authorized_sessions\s*:\s*(#.*)?$/.test(l));
  if (head === -1) {
    const sep = text === '' || text.endsWith('\n') ? '' : '\n';
    return `${text}${sep}authorized_sessions:\n  boards: ${list}\n`;
  }
  let end = head + 1;
  while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]))) end++;
  while (end > head + 1 && lines[end - 1].trim() === '') end--;
  const child = lines.slice(head + 1, end).find((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
  const indent = child ? (/^(\s*)/.exec(child)?.[1] ?? '') : '  ';
  if (indent === '' || /\t/.test(indent)) return null;
  const at = lines.findIndex((l, i) => i > head && i < end && l.startsWith(`${indent}boards`) && /^\s*boards\s*:/.test(l));
  if (at === -1) {
    return [...lines.slice(0, head + 1), `${indent}boards: ${list}`, ...lines.slice(head + 1)].join('\n');
  }
  const m = /^(\s*boards\s*:)\s*([^#]*?)\s*(#.*)?$/.exec(lines[at]);
  if (!m) return null;
  const comment = m[3] ? ` ${m[3]}` : '';
  let stop = at + 1;
  if (m[2] === '') {
    // Block sequence: items indented deeper than the key, or "- " at the key's own indent.
    while (stop < end) {
      const l = lines[stop];
      if (l.trim() === '' || (l.startsWith(indent) && (/^\s/.test(l.slice(indent.length)) || l.slice(indent.length).startsWith('-')))) stop++;
      else break;
    }
    while (stop > at + 1 && lines[stop - 1].trim() === '') stop--;
  }
  return [...lines.slice(0, at), `${indent}boards: ${list}${comment}`, ...lines.slice(stop)].join('\n');
}

/**
 * Opt a board in or out by editing authorized_sessions.boards in
 * {DATA_ROOT}/config/outreach.yml. A missing file is created (enable only); a
 * malformed one, or one whose top level is not a mapping, is refused unchanged.
 * The read-modify-write runs under a cross-process lock on the file, so two
 * parallel enables (two dashboard requests, a CLI run beside the dashboard)
 * cannot drop each other's board.
 * @param {string} dataRoot @param {string} board @param {boolean} enabled
 * @returns {Promise<{board: string, enabled: boolean, changed: boolean}>}
 */
export async function setBoardEnabled(dataRoot, board, enabled) {
  assertBoard(board);
  const file = outreachConfigFile(dataRoot);
  // Nothing to opt out of, and no lock directory (or config/) to create for it.
  if (!enabled && !existsSync(file)) return { board, enabled: false, changed: false };
  return withPipelineLock(file, () => setBoardEnabledLocked(dataRoot, board, enabled));
}

/** @param {string} dataRoot @param {string} board @param {boolean} enabled */
function setBoardEnabledLocked(dataRoot, board, enabled) {
  const file = outreachConfigFile(dataRoot);
  let text = '';
  try {
    text = readFileSync(file, 'utf-8');
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err)?.code !== 'ENOENT') throw err;
    if (!enabled) return { board, enabled: false, changed: false };
  }
  const doc = loadOutreachConfig(dataRoot);
  if (!isPlainObject(doc)) throw new SessionError(`${file} must be a YAML mapping at the top level; refusing to edit it.`);
  const section = doc.authorized_sessions;
  if (section != null && !isPlainObject(section)) throw new SessionError(`${file}: authorized_sessions must be a mapping; refusing to edit it.`);
  const current = Array.isArray(section?.boards) ? section.boards : [];
  if (section?.boards != null && !Array.isArray(section.boards)) throw new SessionError(`${file}: authorized_sessions.boards must be a list; refusing to edit it.`);
  const has = current.includes(board);
  if (has === enabled) return { board, enabled, changed: false };
  const boards = enabled ? [...current, board] : current.filter((b) => b !== board);
  const expected = { ...doc, authorized_sessions: { ...(section || {}), boards } };
  let next = setBoardsInText(text, boards);
  if (next !== null) {
    let reparsed;
    try { reparsed = loadYaml(next); } catch { reparsed = undefined; }
    if (JSON.stringify(reparsed) !== JSON.stringify(expected)) next = null;
  }
  if (next === null) next = yaml.dump(expected, { lineWidth: -1 });
  mkdirSync(join(dataRoot, 'config'), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, next);
  renameSyncWithRetry(tmp, file);
  return { board, enabled, changed: true };
}

/** Public status row: counts and dates only. */
function statusRow(dataRoot, config, board) {
  return { ...sessionStatus(dataRoot, board), enabled: isEnabled(config, board) };
}

async function runLogin(dataRoot, board, config, json) {
  const ac = new AbortController();
  const onSignal = () => ac.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    const { file: _file, ...result } = await captureSession(dataRoot, board, { config, signal: ac.signal });
    if (json) console.log(JSON.stringify(result));
    else if (!result.savedAt) console.error(`No session saved (${result.reason}).`);
    return result.savedAt ? 0 : 2;
  } catch (err) {
    if (!json) throw err;
    console.log(JSON.stringify({ board, connected: false, reason: 'error', error: err instanceof Error ? err.message : String(err) }));
    return 1;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

async function main(argv) {
  const json = argv.includes('--json');
  const [cmd, board] = argv.filter((a) => a !== '--json');
  if (!cmd || cmd === '--help' || cmd === '-h') { console.log(USAGE); return cmd ? 0 : 1; }
  const dataRoot = getDataRoot();
  const needsBoard = (name) => { if (!board) throw new SessionError(`${name} needs a board`); assertBoard(board); };
  switch (cmd) {
    case 'status': {
      const config = loadOutreachConfig(dataRoot);
      const rows = (board ? [board] : Object.keys(BOARDS)).map((b) => statusRow(dataRoot, config, b));
      if (json) console.log(JSON.stringify(rows, null, 2));
      else for (const r of rows) console.log(`${r.board.padEnd(9)} ${r.enabled ? 'enabled ' : 'disabled'}  ${r.exists ? `saved ${r.savedAt}, ${r.liveCookies}/${r.cookies} cookies live${r.connected ? '' : ' (NOT SIGNED IN: log in again)'}` : 'no session'}`);
      return 0;
    }
    case 'provide':
      needsBoard('provide');
      console.log(JSON.stringify(provide(dataRoot, board, { config: loadOutreachConfig(dataRoot) }), null, 2));
      return 0;
    case 'login':
      needsBoard('login');
      return runLogin(dataRoot, board, loadOutreachConfig(dataRoot), json);
    case 'forget': {
      needsBoard('forget');
      const removed = forget(dataRoot, board);
      if (json) console.log(JSON.stringify({ board, removed }));
      else console.log(removed ? `Deleted the saved ${board} session.` : `No saved ${board} session.`);
      return 0;
    }
    case 'enable':
    case 'disable': {
      needsBoard(cmd);
      const r = await setBoardEnabled(dataRoot, board, cmd === 'enable');
      if (json) console.log(JSON.stringify(r));
      else console.log(`${board} ${r.enabled ? 'enabled' : 'disabled'}${r.changed ? '' : ' (no change)'}.`);
      return 0;
    }
    default:
      throw new SessionError(`unknown command ${cmd}\n\n${USAGE}`);
  }
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => { console.error(`authorized-session: ${err instanceof Error ? err.message : String(err)}`); process.exit(1); },
  );
}
