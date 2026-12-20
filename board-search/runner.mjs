// @ts-check
// board-search/runner.mjs — open the candidate's signed-in board in a fresh,
// visible browser, load ONE results page per query, read it, close.
//
// Fork-owned (config/local-paths.txt). Design: docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11. The candidate triggers every
// run by hand; nothing schedules this.
//
// What the browser does, and all it does:
//   - launches through apply-scope.mjs freshLaunchOptions (sandboxed, headed,
//     never attached to the candidate's own browser or profile directory) using
//     the egress-filtered chromium from lib/hardened-chromium.mjs;
//   - opens a new context from the board's saved storageState (the session the
//     candidate captured themselves with authorized-session.mjs login);
//   - goes to one search URL per query (max 3), waits for it to render, reads
//     page.content(), and pauses 4–8 s before the next page load.
// It never clicks, types, scrolls, submits, connects, messages, applies,
// follows or likes, never runs script in the board's page, and never spoofs a
// user agent or fingerprint. A login wall, security checkpoint or CAPTCHA ends
// the whole run with code `checkpoint`: the tool does not solve, wait out or
// route around one.

import { freshLaunchOptions } from '../apply-scope.mjs';
import { BoardSearchError, LIMITS, classifyEmpty, detectCheckpoint } from './common.mjs';
import { parseHtml } from './html.mjs';
import * as linkedin from './linkedin.mjs';
import * as indeed from './indeed.mjs';
import * as naukri from './naukri.mjs';

export const BOARD_MODULES = Object.freeze({ linkedin, indeed, naukri });

const GOTO_TIMEOUT_MS = 45_000;
const READY_TIMEOUT_MS = 15_000;
const DEFAULT_SETTLE_MS = 2500;

/** @param {number} ms */
const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pause in [pauseMinMs, pauseMaxMs]. @param {() => number} random */
export function politePause(random = Math.random) {
  const r = Math.min(Math.max(Number(random()) || 0, 0), 0.999999);
  return LIMITS.pauseMinMs + Math.floor(r * (LIMITS.pauseMaxMs - LIMITS.pauseMinMs + 1));
}

/**
 * The URL builder and parser for one board and mode.
 * @param {string} board @param {'jobs'|'posts'} mode @param {{indeedHost?: string}} [opts]
 */
export function planFor(board, mode, { indeedHost } = {}) {
  const mod = BOARD_MODULES[board];
  if (!mod) throw new BoardSearchError('usage', `unknown board "${board}" (supported: ${Object.keys(BOARD_MODULES).join(', ')})`);
  if (mode === 'posts') {
    if (!mod.BOARD.supportsPosts) throw new BoardSearchError('unsupported', `posts search is LinkedIn only; ${board} has no hiring-post search`);
    return { board: mod.BOARD, url: (q) => linkedin.postsSearchUrl(q), parse: (page) => linkedin.parseHiringPosts(page) };
  }
  const host = board === 'indeed' ? indeedHost : undefined;
  return { board: mod.BOARD, url: (q) => mod.searchUrl(q, { host }), parse: (page) => mod.parseJobResults(page, { host }) };
}

/**
 * Run one board search. Returns every query's parsed items; throws
 * BoardSearchError on a wall, a changed layout or a failed load, in which case
 * the caller writes nothing.
 *
 * @param {{board: string, mode: 'jobs'|'posts', queries: string[], limit: number,
 *          storageStatePath: string, indeedHost?: string, playwright?: any,
 *          sleep?: (ms: number) => Promise<unknown>, random?: () => number,
 *          settleMs?: number}} opts
 * @returns {Promise<{pages: {query: string, url: string, items: any[]}[], warnings: string[]}>}
 */
export async function runBoardSearch(opts) {
  const { board, mode, queries, limit, storageStatePath, indeedHost, sleep = realSleep, random = Math.random, settleMs = DEFAULT_SETTLE_MS } = opts;
  if (!Array.isArray(queries) || queries.length === 0) throw new BoardSearchError('usage', 'no queries');
  if (queries.length > LIMITS.maxQueries) throw new BoardSearchError('usage', `at most ${LIMITS.maxQueries} queries per run`);
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.maxItemsPerQuery) throw new BoardSearchError('usage', `--limit must be 1-${LIMITS.maxItemsPerQuery}`);
  const plan = planFor(board, mode, { indeedHost });

  let pw = opts.playwright;
  if (!pw) {
    try {
      pw = await import('../lib/hardened-chromium.mjs');
    } catch (err) {
      throw new BoardSearchError('failed', `Playwright is not available (${err instanceof Error ? err.message : String(err)}). Run: npx playwright install chromium`);
    }
  }

  const browser = await pw.chromium.launch(freshLaunchOptions({ headless: false }));
  const pages = [];
  const warnings = [];
  try {
    const context = await browser.newContext({ storageState: storageStatePath });
    const page = await context.newPage();
    for (let i = 0; i < queries.length; i++) {
      const query = queries[i];
      if (i > 0) await sleep(politePause(random));
      const url = plan.url(query);
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: GOTO_TIMEOUT_MS });
      } catch (err) {
        throw new BoardSearchError('failed', `could not load ${board} results for "${query}": ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
      }
      // Waiting for render is reading, not interacting. A timeout is fine: the
      // checks below decide what the page is.
      await page.waitForSelector(plan.board.readySelector, { state: 'attached', timeout: READY_TIMEOUT_MS }).catch(() => {});
      if (settleMs > 0) await sleep(settleMs);
      const finalUrl = page.url();
      // Parsed once: the wall/empty checks and the board parser share the tree.
      const doc = parseHtml(await page.content());
      const wall = detectCheckpoint({ url: finalUrl, doc, loginHosts: plan.board.loginHosts });
      if (wall) {
        throw new BoardSearchError('checkpoint', `${board} showed a login wall or security check (${wall}). Stopped without touching it. Open the board yourself, clear it, then reconnect: node authorized-session.mjs login ${board}`);
      }
      const items = plan.parse(doc).slice(0, limit);
      if (items.length === 0) {
        const kind = classifyEmpty(doc, plan.board.noResults);
        if (kind === 'layout-changed') {
          throw new BoardSearchError('layout-changed', `${board} results for "${query}" loaded but no result cards were recognised. The page layout probably changed; the parser needs updating.`);
        }
        if (kind === 'empty') warnings.push(`"${query}": the results page was empty`);
      }
      pages.push({ query, url, items });
    }
  } finally {
    await browser.close().catch(() => {});
  }
  return { pages, warnings };
}
