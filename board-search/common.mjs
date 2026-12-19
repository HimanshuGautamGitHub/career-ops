// @ts-check
// board-search/common.mjs — limits, errors and page checks shared by the
// per-board parsers and the runner.
//
// Fork-owned (config/local-paths.txt). The limits below are the contract the
// candidate opted into: a low-volume, user-triggered look at their own
// signed-in boards, never a crawl.

import { cleanText } from '../outreach/leads.mjs';
import { bodyText, findAll, titleOf } from './html.mjs';

/** Hard caps. Not configurable: raising them turns a search into a crawl. */
export const LIMITS = Object.freeze({
  maxQueries: 3,
  maxItemsPerQuery: 25,
  pauseMinMs: 4000,
  pauseMaxMs: 8000,
  maxQueryChars: 100,
  // Across runs, per board (board-search/rate-limit.mjs, persisted in
  // data/board-search-runs.json): a CLI loop or repeated clicks in the UI
  // cannot turn into a crawl either.
  minRunIntervalMs: 10 * 60 * 1000,
  maxRunsPerBoardPerDay: 6,
});

export const ERROR_CODES = Object.freeze(['not-enabled', 'not-connected', 'rate-limited', 'checkpoint', 'layout-changed', 'unsupported', 'usage', 'failed']);

export class BoardSearchError extends Error {
  /** @param {string} code @param {string} message @param {{nextAllowedAt?: string}} [details] */
  constructor(code, message, details = {}) {
    super(message);
    this.code = ERROR_CODES.includes(code) ? code : 'failed';
    /** For `rate-limited`: when the board may be searched again (ISO). */
    this.nextAllowedAt = details.nextAllowedAt;
  }
}

/** Field caps for one job card. */
const JOB_MAX = Object.freeze({ title: 160, company: 80, location: 120 });

/**
 * A cleaned job item, or null when it has no title or no safe URL.
 * @param {{title?: string, company?: string, location?: string, url?: string}} raw
 */
export function cleanJob(raw) {
  const title = cleanText(raw.title, JOB_MAX.title);
  const url = typeof raw.url === 'string' && /^https:\/\//.test(raw.url) ? raw.url : '';
  if (!title || !url) return null;
  return { title, company: cleanText(raw.company, JOB_MAX.company), location: cleanText(raw.location, JOB_MAX.location), url };
}

/** Keep the first item per URL, at most `limit`. */
export function uniqueByUrl(items, limit = Infinity) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    if (!it || seen.has(it.url)) continue;
    seen.add(it.url);
    out.push(it);
    if (out.length >= limit) break;
  }
  return out;
}

// A login wall, security checkpoint or CAPTCHA. Seeing one ends the run: the
// tool never solves, waits out or routes around it.
const WALL_PATH = /(^|\/)(login|signin|sign-in|uas\/login|authwall|checkpoint|captcha|challenge|nlogin|auth)(\/|$)/i;
const WALL_TITLE = /^(just a moment\.*|security check|security verification|attention required!?|access denied|hcaptcha|verification required|additional verification required)$/i;
const WALL_TEXT = /let['’]s do a quick security check|verify (that )?you are (a )?human|please complete the security check|unusual activity from your (account|network)/i;
const CAPTCHA_MARK = /captcha|arkose|funcaptcha|cf-turnstile|challenge-form|cf-chl/i;
const CAPTCHA_FRAME = /recaptcha|hcaptcha|arkoselabs|funcaptcha|challenges\.cloudflare\.com/i;

/**
 * Why this page is a wall, or null when it is not one.
 * @param {{url: string, doc: import('./html.mjs').Node, loginHosts?: RegExp}} page
 */
export function detectCheckpoint({ url, doc, loginHosts }) {
  let u = null;
  try { u = new URL(url); } catch { /* an unparseable URL is judged by the page alone */ }
  if (u && (WALL_PATH.test(u.pathname) || (loginHosts && loginHosts.test(u.hostname)))) return `redirected to ${u.hostname}${u.pathname}`;
  const title = titleOf(doc).replace(/\s*[|\-–]\s*(linkedin|indeed(\.com)?|naukri(\.com)?|cloudflare)\s*$/i, '').trim();
  if (WALL_TITLE.test(title)) return `page title "${cleanText(title, 60)}"`;
  const marked = findAll(doc, (n) => CAPTCHA_MARK.test(n.attrs.id || '') || CAPTCHA_MARK.test(n.attrs.class || '')
    || (n.tag === 'iframe' && CAPTCHA_FRAME.test(n.attrs.src || '')));
  if (marked.length) return 'a CAPTCHA on the page';
  if (WALL_TEXT.test(bodyText(doc).slice(0, 20000))) return 'a security check on the page';
  return null;
}

/** Below this much visible text, a page with no cards is treated as empty, not changed. */
export const CONTENT_MIN_CHARS = 200;

/**
 * Decide what zero parsed cards means: an honest "no results" page, an empty
 * page (warn), or a page with content the parser no longer recognises.
 * @param {import('./html.mjs').Node} doc @param {RegExp} noResults
 * @returns {'no-results'|'empty'|'layout-changed'}
 */
export function classifyEmpty(doc, noResults) {
  const text = bodyText(doc);
  if (noResults.test(text)) return 'no-results';
  return text.length < CONTENT_MIN_CHARS ? 'empty' : 'layout-changed';
}

/** Resolve an href against the board's origin; null unless it is https on that board. */
export function absoluteUrl(href, base, hostPattern) {
  if (!href) return null;
  try {
    const u = new URL(href, base);
    if (u.protocol !== 'https:' || u.username || u.password || !hostPattern.test(u.hostname)) return null;
    return u;
  } catch {
    return null;
  }
}
