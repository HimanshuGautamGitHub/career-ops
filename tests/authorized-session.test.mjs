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
import { spawn, spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import {
  BOARDS, sessionFile, sessionStatus, provide, forget, login, SessionError,
  boardForUrl, contextOptionsFor, captureSession, LOGIN_DEFAULTS, setBoardEnabled, setBoardsInText, loadOutreachConfig,
} from '../authorized-session.mjs';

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

  // 8. boardForUrl: registrable domain only.
  const cases = [
    ['https://www.linkedin.com/jobs/view/123', 'linkedin'], ['https://linkedin.com/', 'linkedin'], ['https://LINKEDIN.COM./in/x', 'linkedin'],
    ['https://in.indeed.com/viewjob?jk=1', 'indeed'], ['https://secure.indeed.com/auth', 'indeed'], ['https://www.naukri.com/job-listings-x', 'naukri'],
    ['https://linkedin.com.evil.io/jobs', null], ['https://evillinkedin.com/', null], ['https://linkedin.com@evil.io/', null],
    ['javascript:alert(1)//linkedin.com', null], ['not a url', null], [undefined, null], ['ftp://linkedin.com/', null], ['https://boards.greenhouse.io/x', null],
  ];
  const wrong = cases.filter(([u, want]) => boardForUrl(u) !== want);
  check(wrong.length === 0, 'boardForUrl matches a board by registrable domain and rejects look-alikes', JSON.stringify(wrong.map(([u]) => [u, boardForUrl(u)])));

  // 9. contextOptionsFor + connected/expiresAt.
  const ctxDir = mkdtempSync(join(tmpdir(), 'co-authctx-'));
  try {
    const writeState = (board, cookies) => {
      mkdirSync(join(ctxDir, 'data', 'sessions'), { recursive: true });
      writeFileSync(sessionFile(ctxDir, board), JSON.stringify({ cookies, origins: [] }));
    };
    const URL_LI = 'https://www.linkedin.com/jobs/view/1';
    check(JSON.stringify(contextOptionsFor(URL_LI, { config: ON, dataRoot: ctxDir, now: NOW })) === '{}', 'contextOptionsFor: no saved session → {}', 'returned options without a session');
    writeState('linkedin', STATE.cookies);
    const opts = contextOptionsFor(URL_LI, { config: ON, dataRoot: ctxDir, now: NOW });
    check(opts.storageState === sessionFile(ctxDir, 'linkedin') && Object.keys(opts).length === 1, 'contextOptionsFor: enabled board + live session → { storageState: <path> }', JSON.stringify(opts));
    check(JSON.stringify(contextOptionsFor(URL_LI, { config: OFF, dataRoot: ctxDir, now: NOW })) === '{}', 'contextOptionsFor: board not opted in → {}', 'ignored opt-out');
    check(JSON.stringify(contextOptionsFor('https://boards.greenhouse.io/acme/jobs/1', { config: ON, dataRoot: ctxDir, now: NOW })) === '{}', 'contextOptionsFor: URL on no board → {}', 'non-board URL got a session');
    check(JSON.stringify(contextOptionsFor('https://linkedin.com.evil.io/x', { config: ON, dataRoot: ctxDir, now: NOW })) === '{}', 'contextOptionsFor: look-alike host never gets the session', 'look-alike got a session');
    check(JSON.stringify(contextOptionsFor(URL_LI, { config: ON, dataRoot: ctxDir, now: new Date('2027-07-01') })) === '{}', 'contextOptionsFor: an expired li_at → {} (session cookies alone do not count on LinkedIn)', 'expired session used');
    const st9 = sessionStatus(ctxDir, 'linkedin', NOW);
    check(st9.verified === true, 'status: a live li_at marks the LinkedIn session as verified', JSON.stringify(st9));
    check(st9.connected === true && st9.expiresAt === new Date(Date.parse('2027-06-01')).toISOString(), 'status: connected, and expiresAt is the sign-in cookie\'s expiry', JSON.stringify(st9));
    writeState('linkedin', [{ name: 'bcookie', value: 'v', domain: '.linkedin.com', path: '/', expires: -1 }]);
    check(sessionStatus(ctxDir, 'linkedin', NOW).connected === false && sessionStatus(ctxDir, 'linkedin', NOW).verified === false, 'status: a LinkedIn session without li_at is neither connected nor verified', 'connected without li_at');
    writeState('indeed', [{ name: 'CTK', value: 'v', domain: '.indeed.com', path: '/', expires: Date.parse('2027-01-01') / 1000 }]);
    const ind9 = sessionStatus(ctxDir, 'indeed', NOW);
    check(ind9.connected === true && ind9.verified === false, 'status: a board with no known sign-in cookie is connected (the candidate confirmed) but never verified', JSON.stringify(ind9));
    check(sessionStatus(ctxDir, 'naukri', NOW).verified === false, 'status: no session → not verified', 'verified without a session');
    const both = { authorized_sessions: { boards: ['linkedin', 'indeed'] } };
    check(contextOptionsFor('https://in.indeed.com/viewjob?jk=1', { config: both, dataRoot: ctxDir, now: NOW }).storageState === sessionFile(ctxDir, 'indeed'), 'contextOptionsFor: a country subdomain uses the board\'s session', 'indeed subdomain missed');
    mkdirSync(join(ctxDir, 'config'), { recursive: true });
    writeFileSync(join(ctxDir, 'config', 'outreach.yml'), 'authorized_sessions:\n  boards: [indeed]\n');
    check(contextOptionsFor('https://www.indeed.com/viewjob?jk=1', { dataRoot: ctxDir, now: NOW }).storageState === sessionFile(ctxDir, 'indeed'), 'contextOptionsFor reads config/outreach.yml when no config is passed', 'config not loaded');
    writeFileSync(join(ctxDir, 'config', 'outreach.yml'), 'authorized_sessions: [unclosed\n');
    check(throwsSession(() => contextOptionsFor('https://www.indeed.com/x', { dataRoot: ctxDir, now: NOW })), 'a malformed outreach.yml is an error, not a silent default', 'malformed config swallowed');
  } finally {
    rmSync(ctxDir, { recursive: true, force: true });
  }

  // 10. captureSession: auto-detect, timeout, closed window, cancel.
  const evented = () => {
    const handlers = {};
    return { on: (ev, fn) => { (handlers[ev] ||= []).push(fn); }, emit: (ev) => (handlers[ev] || []).forEach((fn) => fn()) };
  };
  function livePlaywright({ cookies = () => [], urls = () => 'about:blank' } = {}) {
    const calls = { launch: null, typed: 0, closed: false };
    const page = { ...evented(), goto: async () => {}, url: () => urls(), fill: async () => { calls.typed++; }, click: async () => { calls.typed++; } };
    const context = { ...evented(), newPage: async () => page, pages: () => [page], cookies: async () => cookies(), storageState: async () => ({ cookies: cookies(), origins: [] }) };
    const browser = { ...evented(), newContext: async () => context, close: async () => { calls.closed = true; } };
    return { calls, page, context, browser, chromium: { launch: async (o) => { calls.launch = o; return browser; } } };
  }
  const never = () => new Promise(() => {});
  const fast = { pollMs: 5, stableMs: 20, timeoutMs: 2000, log: () => {} };
  const capDir = mkdtempSync(join(tmpdir(), 'co-authcap-'));
  try {
    let polls = 0;
    const li = livePlaywright({ cookies: () => (++polls > 3 ? [{ name: 'li_at', value: 'SECRET', domain: '.linkedin.com', path: '/', expires: -1 }] : []) });
    const r1 = await captureSession(capDir, 'linkedin', { ...fast, config: ON, playwright: li, waitForUser: never });
    check(r1.connected === true && r1.how === 'detected' && existsSync(sessionFile(capDir, 'linkedin')) && li.calls.closed && li.calls.typed === 0,
      'login finishes on its own once a live li_at cookie appears, saves, closes the browser, never types', JSON.stringify({ ...r1, ...li.calls }));
    check(li.calls.launch?.headless === false && !(li.calls.launch?.args || []).some((a) => /remote-debugging|user-data-dir/i.test(a)), 'auto-detect login still launches through apply-scope\'s guard', JSON.stringify(li.calls.launch));
    check(!JSON.stringify(r1).includes('SECRET'), 'the login result carries no cookie value', 'cookie value in result');

    const IN_BOARDS = { authorized_sessions: { boards: ['indeed'] } };
    const NK_BOARDS = { authorized_sessions: { boards: ['naukri'] } };
    const CTK = () => [{ name: 'CTK', value: 'v', domain: '.indeed.com', path: '/', expires: -1 }];
    // A 2FA step mid-login (Indeed's /account/passcode, Naukri's /emailotp) or the
    // home page must never auto-save: only the candidate's confirmation does.
    const midLogin = [
      ['indeed', IN_BOARDS, ['https://secure.indeed.com/auth?hl=en', 'https://secure.indeed.com/account/passcode', 'https://in.indeed.com/', 'https://secure.indeed.com/settings']],
      ['naukri', NK_BOARDS, ['https://www.naukri.com/nlogin/login', 'https://www.naukri.com/emailotp', 'https://www.naukri.com/', 'https://www.naukri.com/mnjuser/homepage']],
    ];
    for (const [board, cfg, seq] of midLogin) {
      let k = 0;
      const pw = livePlaywright({ urls: () => seq[Math.min(k++, seq.length - 1)], cookies: CTK });
      const r = await captureSession(capDir, board, { ...fast, timeoutMs: 200, config: cfg, playwright: pw, waitForUser: never });
      check(r.connected === false && r.reason === 'timeout' && !existsSync(sessionFile(capDir, board)) && pw.calls.closed,
        `${board}: leaving the sign-in page (2FA step, home page, settings) never auto-saves; only "I'm signed in" does`, JSON.stringify(r));
    }
    const confirmed = livePlaywright({ urls: () => 'https://secure.indeed.com/account/passcode', cookies: CTK });
    const r2 = await captureSession(capDir, 'indeed', { ...fast, config: IN_BOARDS, playwright: confirmed, waitForUser: async () => {} });
    const st2 = sessionStatus(capDir, 'indeed');
    check(r2.how === 'confirmed' && r2.connected === true && st2.verified === false, 'Indeed: the candidate\'s confirmation saves; the status stays unverified (no known sign-in cookie)', JSON.stringify({ r2, st2 }));
    forget(capDir, 'indeed');

    const shut = livePlaywright();
    setTimeout(() => shut.browser.emit('disconnected'), 30);
    const r4 = await captureSession(capDir, 'indeed', { ...fast, config: IN_BOARDS, playwright: shut, waitForUser: never });
    check(r4.connected === false && r4.reason === 'closed' && !existsSync(sessionFile(capDir, 'indeed')), 'closing the browser ends login without saving', JSON.stringify(r4));

    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);
    const cancelled = livePlaywright();
    const r5 = await captureSession(capDir, 'indeed', { ...fast, config: IN_BOARDS, playwright: cancelled, waitForUser: never, signal: ac.signal });
    check(r5.reason === 'cancelled' && !existsSync(sessionFile(capDir, 'indeed')) && cancelled.calls.closed, 'cancel ends login without saving and closes the browser', JSON.stringify(r5));

    check(await rejectsSession(login(capDir, 'indeed', { ...fast, timeoutMs: 30, config: IN_BOARDS, playwright: livePlaywright(), waitForUser: never })),
      'login() throws when nothing was saved', 'login resolved without a session');
    check(LOGIN_DEFAULTS.timeoutMs === 600_000 && LOGIN_DEFAULTS.pollMs === 1500, 'login defaults: 10 min timeout, 1.5 s poll', JSON.stringify(LOGIN_DEFAULTS));
  } finally {
    rmSync(capDir, { recursive: true, force: true });
  }

  // 11. enable / disable edit outreach.yml, keeping comments and other keys.
  const cfgDir = mkdtempSync(join(tmpdir(), 'co-authcfg-'));
  try {
    const cfgFile = join(cfgDir, 'config', 'outreach.yml');
    const r0 = await setBoardEnabled(cfgDir, 'linkedin', false);
    check(r0.changed === false && !existsSync(join(cfgDir, 'config')), 'disable with no outreach.yml creates nothing', JSON.stringify(r0));
    await setBoardEnabled(cfgDir, 'linkedin', true);
    check(existsSync(cfgFile) && loadOutreachConfig(cfgDir).authorized_sessions.boards.join() === 'linkedin', 'enable with no outreach.yml creates it with the board', readFileSync(cfgFile, 'utf-8'));

    const original = '# my outreach settings\nthreshold: 4.2 # keep high\nauthorized_sessions:\n  # boards I trust\n  boards:\n    - linkedin\n  note: keep\nlinkedin_premium: true\n';
    writeFileSync(cfgFile, original);
    await setBoardEnabled(cfgDir, 'naukri', true);
    const after = readFileSync(cfgFile, 'utf-8');
    const parsed = loadOutreachConfig(cfgDir);
    check(after.includes('# my outreach settings') && after.includes('# keep high') && after.includes('# boards I trust') && after.includes('note: keep'),
      'enable keeps comments and sibling keys', after);
    check(parsed.authorized_sessions.boards.join() === 'linkedin,naukri' && parsed.threshold === 4.2 && parsed.linkedin_premium === true && parsed.authorized_sessions.note === 'keep',
      'enable appends the board and leaves every other value', JSON.stringify(parsed));
    await setBoardEnabled(cfgDir, 'linkedin', false);
    check(loadOutreachConfig(cfgDir).authorized_sessions.boards.join() === 'naukri' && readFileSync(cfgFile, 'utf-8').includes('# my outreach settings'), 'disable removes only that board', readFileSync(cfgFile, 'utf-8'));
    check((await setBoardEnabled(cfgDir, 'naukri', true)).changed === false, 'enabling an enabled board is a no-op', 'rewrote unchanged config');

    writeFileSync(cfgFile, 'threshold: 4\nauthorized_sessions: {boards: [indeed]}\n');
    await setBoardEnabled(cfgDir, 'linkedin', true);
    check(loadOutreachConfig(cfgDir).authorized_sessions.boards.join() === 'indeed,linkedin' && loadOutreachConfig(cfgDir).threshold === 4, 'a flow-mapping layout still gets a correct edit', readFileSync(cfgFile, 'utf-8'));
    check(setBoardsInText('a: 1', ['indeed']) === 'a: 1\nauthorized_sessions:\n  boards: [indeed]\n', 'a file without the section gets it appended', JSON.stringify(setBoardsInText('a: 1', ['indeed'])));

    const broken = 'authorized_sessions:\n  boards: [linkedin\nthreshold: 4\n';
    writeFileSync(cfgFile, broken);
    check(await rejectsSession(setBoardEnabled(cfgDir, 'indeed', true)) && readFileSync(cfgFile, 'utf-8') === broken, 'a malformed outreach.yml is refused and left untouched', readFileSync(cfgFile, 'utf-8'));
    writeFileSync(cfgFile, '- a\n- b\n');
    check(await rejectsSession(setBoardEnabled(cfgDir, 'indeed', true)) && readFileSync(cfgFile, 'utf-8') === '- a\n- b\n', 'a non-mapping outreach.yml is refused and left untouched', 'list file edited');

    // CLI: enable/disable/status/login --json.
    const env2 = { ...process.env, CAREER_OPS_ROOT: cfgDir, CAREER_OPS_DATA_DIR: '' };
    const cli2 = (args) => spawnSync(process.execPath, [join(ROOT, 'authorized-session.mjs'), ...args], { env: env2, encoding: 'utf-8', timeout: 30000 });
    const badCli = cli2(['enable', 'linkedin']);
    check(badCli.status !== 0 && /not valid YAML|mapping/.test(badCli.stderr), 'CLI enable on a broken config fails with a clear error', `${badCli.status} ${badCli.stderr}`);
    rmSync(cfgFile);
    const en = cli2(['enable', 'linkedin', '--json']);
    check(en.status === 0 && JSON.parse(en.stdout).enabled === true, 'CLI enable --json', `${en.status} ${en.stdout} ${en.stderr}`);
    const st11 = cli2(['status', '--json']);
    const li11 = JSON.parse(st11.stdout).find((x) => x.board === 'linkedin');
    check(st11.status === 0 && li11.enabled === true && li11.connected === false && 'expiresAt' in li11 && 'savedAt' in li11, 'CLI status --json gives board, enabled, connected, savedAt, expiresAt', st11.stdout);
    const dis = cli2(['disable', 'linkedin', '--json']);
    check(dis.status === 0 && JSON.parse(dis.stdout).enabled === false, 'CLI disable --json', `${dis.status} ${dis.stdout}`);
    const lj = cli2(['login', 'linkedin', '--json']);
    const lastLine = JSON.parse(lj.stdout.trim().split('\n').pop() || '{}');
    check(lj.status !== 0 && lastLine.board === 'linkedin' && lastLine.connected === false, 'CLI login --json on a board not opted in prints one JSON line and launches nothing', `${lj.status} ${lj.stdout}`);
    const badBoard = cli2(['enable', '../x']);
    check(badBoard.status !== 0, 'CLI enable refuses an unknown board', String(badBoard.status));
    check(!existsSync(`${cfgFile}.lock`), 'enable/disable leave no lock directory behind', 'stale outreach.yml.lock');

    // Concurrent enable/disable: every CLI run is a read-modify-write of
    // outreach.yml, so without the lock parallel runs drop each other's board.
    const cliAsync = (args) => new Promise((resolve) => {
      const c = spawn(process.execPath, [join(ROOT, 'authorized-session.mjs'), ...args], { env: env2 });
      let err = '';
      c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => resolve({ code, err }));
    });
    const ALL = Object.keys(BOARDS);
    const lost = [];
    for (let round = 0; round < 5; round++) {
      writeFileSync(cfgFile, '# keep me\nthreshold: 3\n');
      const runs = await Promise.all(ALL.map((b) => cliAsync(['enable', b, '--json'])));
      const got = loadOutreachConfig(cfgDir).authorized_sessions?.boards || [];
      if (runs.some((r) => r.code !== 0) || ALL.some((b) => !got.includes(b))) lost.push({ round, got, errs: runs.map((r) => r.err).filter(Boolean) });
      const offs = await Promise.all(ALL.map((b) => cliAsync(['disable', b, '--json'])));
      const left = loadOutreachConfig(cfgDir).authorized_sessions?.boards || [];
      if (offs.some((r) => r.code !== 0) || left.length !== 0) lost.push({ round, left });
    }
    check(lost.length === 0 && readFileSync(cfgFile, 'utf-8').includes('# keep me'), 'parallel CLI enables (and disables) of different boards all persist', JSON.stringify(lost));
  } finally {
    rmSync(cfgDir, { recursive: true, force: true });
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
