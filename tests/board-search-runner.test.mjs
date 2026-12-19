// tests/board-search-runner.test.mjs — the browser half of board-search, with
// an injected fake Playwright. No real browser, no network.
//
// Pins the safety contract of board-search/runner.mjs:
//   - a fresh, headed, sandboxed launch (apply-scope freshLaunchOptions), a new
//     context from the board's saved storageState, nothing else;
//   - exactly one page load per query, at most 3 queries, at most 25 items per
//     query, and a 4-8 s pause before every load after the first;
//   - the page is only read: any click/fill/type/press/evaluate fails the test;
//   - a checkpoint ends the whole run at once (later queries never load) and
//     the browser is closed on every path;
//   - a page with content but no recognisable cards is `layout-changed`.

import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import { runBoardSearch, politePause, planFor } from '../board-search/runner.mjs';
import { BoardSearchError } from '../board-search/common.mjs';

console.log('\nboard-search — runner (fake browser)');

const check = (cond, okMsg, failMsg = okMsg) => (cond ? pass(okMsg) : fail(failMsg));
const fx = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', 'board-search', name), 'utf-8');
const STATE = '/tmp/does-not-matter/linkedin.storageState.json';

/** A fake Playwright whose page serves `pages[i]` for the i-th goto and records everything. */
function fakePlaywright(pages, { finalUrl } = {}) {
  const log = { launches: [], contexts: [], gotos: [], forbidden: [], closed: 0 };
  const forbid = (name) => () => { log.forbidden.push(name); throw new Error(`forbidden page.${name}`); };
  let current = '';
  let n = -1;
  const page = {
    goto: async (url, opts) => { n++; current = finalUrl ? finalUrl(url, n) : url; log.gotos.push({ url, opts }); },
    waitForSelector: async () => null,
    content: async () => pages[Math.min(n, pages.length - 1)],
    url: () => current,
  };
  for (const name of ['click', 'fill', 'type', 'press', 'check', 'tap', 'hover', 'focus', 'selectOption', 'evaluate', 'evaluateHandle', 'dispatchEvent', 'setInputFiles']) page[name] = forbid(name);
  page.keyboard = new Proxy({}, { get: (_, k) => forbid(`keyboard.${String(k)}`) });
  page.mouse = new Proxy({}, { get: (_, k) => forbid(`mouse.${String(k)}`) });
  const pw = {
    chromium: {
      launch: async (opts) => {
        log.launches.push(opts);
        return {
          newContext: async (opts2) => { log.contexts.push(opts2); return { newPage: async () => page }; },
          close: async () => { log.closed++; },
        };
      },
      connectOverCDP: forbid('connectOverCDP'),
      launchPersistentContext: forbid('launchPersistentContext'),
    },
  };
  return { pw, log };
}

const sleeps = [];
const sleep = async (ms) => { sleeps.push(ms); };
const base = { board: 'linkedin', mode: 'jobs', limit: 25, storageStatePath: STATE, sleep, settleMs: 0 };
const rejectsWith = async (p, code) => { try { await p; return false; } catch (e) { return e instanceof BoardSearchError && e.code === code; } };

// ── a normal run ───────────────────────────────────────────────────────────
{
  sleeps.length = 0;
  const { pw, log } = fakePlaywright([fx('linkedin-jobs.html'), fx('linkedin-no-results.html'), fx('linkedin-jobs.html')]);
  const r = await runBoardSearch({ ...base, queries: ['Head of People', 'Basket Weaving', 'VP HR'], playwright: pw, random: () => 0.5 });
  check(log.launches.length === 1, 'one browser per run');
  const launch = log.launches[0] || {};
  check(launch.headless === false && 'chromiumSandbox' in launch && !launch.args && !('userDataDir' in launch) && !('proxy' in launch),
    'launch is headed and comes from freshLaunchOptions: sandbox decided, no extra args, no profile dir', JSON.stringify(launch));
  check(log.contexts.length === 1 && log.contexts[0].storageState === STATE && Object.keys(log.contexts[0]).length === 1,
    'one new context from the saved storageState only (no user-agent, locale or header overrides)', JSON.stringify(log.contexts));
  check(log.gotos.length === 3, 'exactly one page load per query', String(log.gotos.length));
  check(log.gotos[0].url.startsWith('https://www.linkedin.com/jobs/search/?keywords=Head%20of%20People'), 'the first load is the search URL for the first query');
  check(sleeps.length === 2 && sleeps.every((ms) => ms >= 4000 && ms <= 8000), 'a 4-8 s pause before each load after the first, none before the first', JSON.stringify(sleeps));
  check(r.pages.length === 3 && r.pages[0].items.length === 3 && r.pages[1].items.length === 0, 'items per query; an honest no-results page is zero items', JSON.stringify(r.pages.map((p) => p.items.length)));
  check(r.warnings.length === 0, 'no warnings on a clean run', JSON.stringify(r.warnings));
  check(log.forbidden.length === 0, 'the page was only read: no click, type, fill, press, evaluate, mouse or keyboard', JSON.stringify(log.forbidden));
  check(log.closed === 1, 'the browser is closed');
}

check(politePause(() => 0) === 4000 && politePause(() => 0.9999999) === 8000 && politePause(() => 7) === 8000 && politePause(() => -1) === 4000, 'pauses stay within 4-8 s whatever the random source returns');

// ── caps ───────────────────────────────────────────────────────────────────
{
  const { pw, log } = fakePlaywright([fx('linkedin-jobs.html')]);
  check(await rejectsWith(runBoardSearch({ ...base, queries: ['a', 'b', 'c', 'd'], playwright: pw }), 'usage'), 'a fourth query is refused');
  check(await rejectsWith(runBoardSearch({ ...base, limit: 26, queries: ['a'], playwright: pw }), 'usage'), 'a limit above 25 is refused');
  check(await rejectsWith(runBoardSearch({ ...base, limit: 0, queries: ['a'], playwright: pw }), 'usage'), 'a limit below 1 is refused');
  check(log.launches.length === 0, 'a refused run never launches a browser');
  const r = await runBoardSearch({ ...base, limit: 2, queries: ['a'], playwright: pw });
  check(r.pages[0].items.length === 2, '--limit caps the items read from a page');
}

// ── walls and layout changes stop the run ──────────────────────────────────
{
  const { pw, log } = fakePlaywright([fx('linkedin-checkpoint.html'), fx('linkedin-jobs.html')]);
  let err = null;
  try { await runBoardSearch({ ...base, queries: ['a', 'b', 'c'], playwright: pw }); } catch (e) { err = e; }
  check(err instanceof BoardSearchError && err.code === 'checkpoint', 'a security check stops the run with code "checkpoint"', String(err));
  check(log.gotos.length === 1, 'no further query loads after a checkpoint', String(log.gotos.length));
  check(log.forbidden.length === 0 && log.closed === 1, 'the checkpoint is never touched, and the browser closes');
}
{
  const { pw, log } = fakePlaywright([fx('linkedin-jobs.html')], { finalUrl: (_, i) => (i === 1 ? 'https://www.linkedin.com/authwall?trk=x' : 'https://www.linkedin.com/jobs/search/') });
  check(await rejectsWith(runBoardSearch({ ...base, queries: ['a', 'b', 'c'], playwright: pw }), 'checkpoint'), 'a redirect to the login wall on a later query is a checkpoint');
  check(log.gotos.length === 2 && log.closed === 1, 'the run stops at that query and closes the browser', String(log.gotos.length));
}
{
  const { pw, log } = fakePlaywright([fx('linkedin-changed-layout.html')]);
  check(await rejectsWith(runBoardSearch({ ...base, queries: ['a'], playwright: pw }), 'layout-changed'), 'content with no recognisable cards is "layout-changed"');
  check(log.closed === 1, 'browser closed after a layout change');
}
{
  const { pw } = fakePlaywright(['<html><body></body></html>']);
  const r = await runBoardSearch({ ...base, queries: ['a'], playwright: pw });
  check(r.pages[0].items.length === 0 && r.warnings.length === 1, 'a blank page is a warning, not a silent zero', JSON.stringify(r.warnings));
}
{
  const { pw, log } = fakePlaywright([]);
  pw.chromium.launch = async (opts) => {
    log.launches.push(opts);
    return { newContext: async () => ({ newPage: async () => ({ goto: async () => { throw new Error('net::ERR_NAME_NOT_RESOLVED at https://x\n  stack'); } }) }), close: async () => { log.closed++; } };
  };
  let err = null;
  try { await runBoardSearch({ ...base, queries: ['a'], playwright: pw }); } catch (e) { err = e; }
  check(err instanceof BoardSearchError && err.code === 'failed' && !err.message.includes('stack'), 'a failed load is code "failed" with a one-line reason', String(err));
  check(log.closed === 1, 'browser closed after a failed load');
}

// ── per-board plans ────────────────────────────────────────────────────────
{
  const posts = planFor('linkedin', 'posts');
  check(posts.url('hiring vp hr').includes('/search/results/content/'), 'posts mode uses LinkedIn content search');
  let code = null;
  try { planFor('indeed', 'posts'); } catch (e) { code = e.code; }
  check(code === 'unsupported', 'posts on Indeed is "unsupported"');
  try { planFor('naukri', 'posts'); } catch (e) { code = e.code; }
  check(code === 'unsupported', 'posts on Naukri is "unsupported"');
  check(planFor('indeed', 'jobs', { indeedHost: 'in.indeed.com' }).url('x').startsWith('https://in.indeed.com/jobs?q=x'), 'Indeed jobs honour the configured regional host');
  const { pw } = fakePlaywright([fx('naukri-jobs.html')]);
  const r = await runBoardSearch({ ...base, board: 'naukri', queries: ['Head of People'], playwright: pw });
  check(r.pages[0].items.length === 2, 'Naukri runs through the same runner');
  const { pw: pw2 } = fakePlaywright([fx('linkedin-posts.html')]);
  const p = await runBoardSearch({ ...base, mode: 'posts', queries: ['hiring head of people'], playwright: pw2 });
  check(p.pages[0].items.length === 4 && p.pages[0].items[0].name === 'Asha Rao', 'posts mode returns raw leads');
}

// ── a large page is read quickly, and parsed once ──────────────────────────
// A real results page can be several MB with a thousand-plus inline <svg>
// icons. The reader must not rescan the whole page per raw-text element, and
// the runner must not parse the same page twice (once for the wall/empty
// checks, again in the board parser).
{
  const { parseHtml } = await import('../board-search/html.mjs');
  const filler = Array.from({ length: 1500 }, (_, i) => `<div class="icon-row"><svg viewBox="0 0 24 24"><path d="${'M0 0L1 1'.repeat(150)}"/></svg><span>${'lorem ipsum '.repeat(220)}</span><script>var s${i}=1;</script><style>.c${i}{color:red}</style></div>`).join('');
  const big = fx('linkedin-jobs.html').replace('</body>', `${filler}</body>`);
  check(big.length > 5_500_000 && big.length < 8_000_000, `the generated page is ~6 MB (${(big.length / 1e6).toFixed(1)} MB)`);
  const t0 = performance.now();
  const doc = parseHtml(big);
  const parseMs = performance.now() - t0;
  check(parseMs < 1000, `a ~6 MB page with 1500 <svg>s parses in under 1 s (${Math.round(parseMs)} ms)`);
  check(doc.children.length > 0, 'the large page still parses into a tree');
  const { pw } = fakePlaywright([big]);
  const t1 = performance.now();
  const r = await runBoardSearch({ ...base, queries: ['Head of People'], playwright: pw });
  const runMs = performance.now() - t1;
  check(r.pages[0].items.length === 3, 'the large page still yields its result cards', String(r.pages[0].items.length));
  check(runMs < 1500, `a run over the large page stays fast (${Math.round(runMs)} ms)`);
  const runnerSrc = readFileSync(join(ROOT, 'board-search', 'runner.mjs'), 'utf-8').replace(/^\s*\/\/.*$/gm, '');
  check((runnerSrc.match(/parseHtml\(/g) || []).length === 1 && /plan\.parse\(doc\)/.test(runnerSrc),
    'the runner parses each page once and hands the parsed tree to the board parser');
}
