// tests/authorized-session.test.mjs — the opt-in, local-only board session
// handler (design docs/designs/LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §3.2,
// §11 D4).
//
// Pins the safety contract:
//   - only allowlisted boards; a board name can never escape data/sessions/;
//   - nothing works for a board the candidate has not opted into;
//   - login launches a FRESH browser through apply-scope's guard (sandboxed,
//     headed, no attach/remote-debugging args), never types into the page, and
//     saves the session 0600 inside a 0700 directory;
//   - status reports counts and dates, never cookie values;
//   - provide hands back launch + context options, not cookie contents.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { BOARDS, sessionFile, sessionStatus, provide, forget, login, SessionError } from '../authorized-session.mjs';

console.log('\nauthorized-session.mjs — opt-in board sessions');

const check = (cond, okMsg, failMsg) => (cond ? pass(okMsg) : fail(failMsg));
const NOW = new Date('2026-12-20T00:00:00Z');
const ON = { authorized_sessions: { boards: ['linkedin'] } };
const OFF = {};
const throwsSession = (fn) => { try { fn(); return false; } catch (e) { return e instanceof SessionError; } };
const rejectsSession = async (p) => { try { await p; return false; } catch (e) { return e instanceof SessionError; } };

const dir = mkdtempSync(join(tmpdir(), 'co-authsession-'));
const STATE = {
  cookies: [
    { name: 'li_at', value: 'SECRET-COOKIE-VALUE', domain: '.linkedin.com', path: '/', expires: Date.parse('2027-06-01') / 1000 },
    { name: 'old', value: 'x', domain: '.linkedin.com', path: '/', expires: Date.parse('2026-01-01') / 1000 },
    { name: 'sess', value: 'y', domain: '.linkedin.com', path: '/', expires: -1 },
  ],
  origins: [],
};

function fakePlaywright() {
  const calls = { launch: null, goto: null, typed: 0, closed: false };
  const page = {
    goto: async (url) => { calls.goto = url; },
    fill: async () => { calls.typed++; }, type: async () => { calls.typed++; },
    keyboard: { type: async () => { calls.typed++; }, press: async () => { calls.typed++; } },
  };
  const context = { newPage: async () => page, storageState: async () => STATE };
  const browser = { newContext: async (opts) => { calls.contextOpts = opts; return context; }, close: async () => { calls.closed = true; } };
  return { calls, chromium: { launch: async (opts) => { calls.launch = opts; return browser; } } };
}

try {
  // 1. Board allowlist + path containment.
  check(Object.keys(BOARDS).includes('linkedin') && Object.keys(BOARDS).includes('indeed'), 'linkedin and indeed are supported boards', Object.keys(BOARDS).join(','));
  check(sessionFile(dir, 'linkedin') === join(dir, 'data', 'sessions', 'linkedin.storageState.json'), 'a session lives at data/sessions/<board>.storageState.json', sessionFile(dir, 'linkedin'));
  check(throwsSession(() => sessionFile(dir, '../../etc/passwd')), 'a path-traversal board name is refused', 'traversal accepted');
  check(throwsSession(() => sessionFile(dir, 'myspace')), 'an unknown board is refused', 'unknown board accepted');

  // 2. Status of a missing session.
  const missing = sessionStatus(dir, 'linkedin', NOW);
  check(missing.exists === false && missing.cookies === 0, 'status of a board never logged in reports no session', JSON.stringify(missing));

  // 3. Opt-in gate.
  check(await rejectsSession(login(dir, 'linkedin', { config: OFF, playwright: fakePlaywright(), waitForUser: async () => {} })),
    'login refuses a board the candidate has not opted into', 'login ran without opt-in');
  check(throwsSession(() => provide(dir, 'linkedin', { config: ON })), 'provide refuses when no session has been saved', 'provide returned without a session');

  // 4. Login with a fake browser.
  const fake = fakePlaywright();
  let waited = false;
  const saved = await login(dir, 'linkedin', { config: ON, playwright: fake, waitForUser: async () => { waited = true; }, log: () => {} });
  const L = fake.calls.launch || {};
  check(L.headless === false && 'chromiumSandbox' in L, 'login launches a headed browser through apply-scope\'s launch guard', JSON.stringify(L));
  check(!(L.args || []).some((a) => /remote-debugging|user-data-dir/i.test(a)) && !('userDataDir' in L), 'login never asks for remote debugging or a profile directory', JSON.stringify(L));
  check(fake.calls.goto === BOARDS.linkedin, 'login opens the board\'s own login page', fake.calls.goto);
  check(waited && fake.calls.typed === 0, 'login waits for the candidate and never types into the page', `waited=${waited} typed=${fake.calls.typed}`);
  check(fake.calls.closed, 'the browser is closed after saving', 'browser left open');
  const file = sessionFile(dir, 'linkedin');
  check(saved === file && existsSync(file), 'the session is saved to the board\'s file', saved);
  check((statSync(file).mode & 0o777) === 0o600, 'the session file is owner-only (0600)', (statSync(file).mode & 0o777).toString(8));
  check((statSync(join(dir, 'data', 'sessions')).mode & 0o777) === 0o700, 'the sessions directory is owner-only (0700)', (statSync(join(dir, 'data', 'sessions')).mode & 0o777).toString(8));

  // 5. Status after login: counts, never values.
  const st = sessionStatus(dir, 'linkedin', NOW);
  check(st.exists && st.cookies === 3 && st.liveCookies === 2 && st.expired === false, 'status counts cookies and live ones (session cookies count as live)', JSON.stringify(st));
  check(!JSON.stringify(st).includes('SECRET-COOKIE-VALUE'), 'status never contains a cookie value', 'cookie value leaked into status');
  const allExpired = sessionStatus(dir, 'linkedin', new Date('2028-01-01'));
  check(allExpired.liveCookies === 1 && allExpired.expired === false, 'session-lifetime cookies keep a session from reading as expired', JSON.stringify(allExpired));

  // 6. provide.
  const p = provide(dir, 'linkedin', { config: ON });
  check(p.contextOptions.storageState === file && p.launchOptions.headless === false && 'chromiumSandbox' in p.launchOptions,
    'provide returns apply-scope launch options plus a storageState path for a NEW context', JSON.stringify(p));
  check(!JSON.stringify(p).includes('SECRET-COOKIE-VALUE'), 'provide returns a path, not cookie contents', 'cookie value leaked into provide');
  check(throwsSession(() => provide(dir, 'linkedin', { config: OFF })), 'provide refuses once the board is opted out', 'provide ignored opt-out');

  // 7. CLI: status/provide never print secrets; forget removes the file.
  const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '' };
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'config', 'outreach.yml'), 'authorized_sessions:\n  boards: [linkedin]\n');
  const cli = (args) => spawnSync(process.execPath, [join(ROOT, 'authorized-session.mjs'), ...args], { env, encoding: 'utf-8', timeout: 30000 });
  const s = cli(['status', '--json']);
  check(s.status === 0 && JSON.parse(s.stdout).find((x) => x.board === 'linkedin')?.exists === true, 'CLI status lists every board', `${s.status} ${s.stdout} ${s.stderr}`);
  check(!s.stdout.includes('SECRET'), 'CLI status prints no cookie values', 'secret in CLI output');
  const pr = cli(['provide', 'linkedin']);
  check(pr.status === 0 && !pr.stdout.includes('SECRET') && pr.stdout.includes('storageState'), 'CLI provide prints options with a path only', `${pr.status} ${pr.stderr}`);
  const bad = cli(['login', 'indeed']);
  check(bad.status !== 0 && /not enabled|opt/i.test(bad.stderr), 'CLI login refuses a board not opted into, before any browser launches', `${bad.status} ${bad.stderr}`);
  const fg = cli(['forget', 'linkedin']);
  check(fg.status === 0 && !existsSync(file), 'CLI forget deletes the saved session', `${fg.status} exists=${existsSync(file)}`);
  check(forget(dir, 'linkedin') === false, 'forgetting an absent session is a harmless no-op', 'forget threw or returned true');
  const unknown = cli(['frob']);
  check(unknown.status !== 0, 'an unknown CLI command exits non-zero', String(unknown.status));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
