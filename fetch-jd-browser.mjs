#!/usr/bin/env node
// @ts-check
/**
 * fetch-jd-browser.mjs — fork-only: read a posting's JD by rendering the page,
 * for the web app's evaluate prefetch when fetch-jd.mjs misses.
 *
 *   node fetch-jd-browser.mjs <url>
 *
 * JD text on stdout and exit 0 when the rendered page is a posting. Exit 3 with
 * `CLOSED_POSTING <evidence>` on stdout when the rendered page says the posting
 * is closed (the same contract as fetch-jd.mjs). Exit 1 with empty stdout
 * otherwise: a miss, never a guessed JD.
 *
 * Why this exists next to browser-extract.mjs, which already renders pages:
 *   - the web app's evaluate worker reads the web through WebFetch only, so a
 *     posting whose body is drawn by script (iimjobs.com) or whose site answers
 *     plain HTTP with 403 (careersatagoda.com) ends as "Needs review";
 *   - browser-extract.mjs waits a fixed two seconds, which on a slow page
 *     returns the navigation shell as if it were the JD, and its process can
 *     outlive its own output when the browser is slow to close. A prefetch
 *     that hangs costs the caller its whole timeout.
 * So this waits until the page shows a title and a body that has stopped
 * growing, and always exits. The DOM read, JD shaping, launch options and the
 * private-host guard are browser-extract.mjs' own, imported, not copied.
 *
 * READ-ONLY: it navigates and reads. No clicks, typing or form fills. A bot
 * challenge, a login wall or an error status is a miss; nothing here tries to
 * get past one. LinkedIn is never opened (AGENTS.md → LinkedIn JD loading guard).
 */

import { leftPosting, normalizeJd, readDom } from './browser-extract.mjs';
import { classifyLiveness, cloudflareInterstitial } from './liveness-core.mjs';
import { LIVENESS_CONTEXT_OPTIONS, rejectPrivateOrInvalid } from './liveness-browser.mjs';
import { browserLaunchOptions } from './lib/browser-launch.mjs';
import { isMainModule } from './lib/is-main-module.mjs';

/** Above this the text may be cut, and a cut JD must not be scored as whole. */
export const TEXT_CAP = 40_000;
/** A rendered posting below this is a shell, a consent wall or a stub. */
export const MIN_BROWSER_JD_CHARS = 600;

const NAVIGATION_TIMEOUT_MS = 12_000;
const SETTLE_POLL_MS = 1_000;
const SETTLE_MAX_POLLS = 8;
const CLOSE_GRACE_MS = 2_000;
const NEVER_OPENED_HOST_RE = /(^|\.)linkedin\.com$/i;
// liveness-core verdicts that say the posting itself is gone; its weaker
// verdicts stay a plain miss. Same set as browser-extract.mjs uses.
const CLOSED_POSTING_CODES = new Set(['http_gone', 'expired_url', 'expired_body']);
const CLOSURE_PHRASE_RE = /[^.\n]{0,60}(?:no longer|has been removed|was removed|has expired|has been filled|been closed|is closed)[^.\n]{0,60}/i;
const EVIDENCE_MAX_CHARS = 180;

/**
 * Evidence that the rendered page reports the posting closed, or null. A
 * closed posting must reach the caller as closed: handed over as a miss, the
 * evaluate worker re-reads the page without script, sees a shell, and tells
 * the user the posting is unreadable when it is gone.
 *
 * @param {string} requestedUrl
 * @param {{ url: string, text: string, status: number, pageTitle?: string, bodyText?: string }} read
 * @returns {string | null} one line, at most EVIDENCE_MAX_CHARS
 */
export function closedEvidence(requestedUrl, read) {
  if (cloudflareInterstitial(read.pageTitle ?? '')) return null;
  const pageText = `${read.text}\n${read.bodyText ?? ''}`;
  const verdict = classifyLiveness({ status: read.status, requestedUrl, finalUrl: read.url, bodyText: pageText });
  if (verdict.result !== 'expired' || !CLOSED_POSTING_CODES.has(verdict.code)) return null;
  const phrase = CLOSURE_PHRASE_RE.exec(pageText)?.[0].replace(/\s+/g, ' ').trim();
  const moved = leftPosting(requestedUrl, read.url) ? ' The link now leads to a different page.' : '';
  const evidence = phrase
    ? `the posting page says: "${phrase}".${moved}`
    : `the posting page reports it closed (${verdict.code}${read.status >= 400 ? `, HTTP ${read.status}` : ''}).${moved}`;
  return evidence.slice(0, EVIDENCE_MAX_CHARS);
}

/** @param {unknown} url @returns {boolean} whether this script may open the page. */
export function browserReadAllowed(url) {
  if (typeof url !== 'string' || url === '') return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (NEVER_OPENED_HOST_RE.test(parsed.hostname)) return false;
  return !rejectPrivateOrInvalid(url);
}

/**
 * The JD text to hand over, or null when the rendered page is not a posting.
 *
 * @param {string} requestedUrl
 * A page that says the posting is closed is never usable; closedEvidence()
 * says whether it is reported as closed.
 *
 * @param {{ url: string, title: string, text: string, status: number, pageTitle?: string, bodyText?: string }} read
 * @returns {string | null}
 */
export function usableRead(requestedUrl, read) {
  if (read.status >= 400) return null;
  if (cloudflareInterstitial(read.pageTitle ?? '')) return null;
  if (leftPosting(requestedUrl, read.url)) return null;
  const title = read.title.trim();
  const text = read.text.trim();
  if (title === '') return null;
  if (text.length < MIN_BROWSER_JD_CHARS || text.length > TEXT_CAP) return null;
  const liveness = classifyLiveness({
    status: read.status,
    requestedUrl,
    finalUrl: read.url,
    bodyText: `${text}\n${read.bodyText ?? ''}`,
  });
  if (liveness.result === 'expired') return null;
  return text.startsWith(title) ? text : `${title}\n\n${text}`;
}

/**
 * Read the page until it settles: a title, a body over the floor, and the same
 * body length on two reads in a row. Returns the last read either way.
 *
 * @param {import('playwright').Page} page
 */
async function readSettled(page) {
  let last = null;
  let previousLength = -1;
  for (let poll = 0; poll < SETTLE_MAX_POLLS; poll += 1) {
    await page.waitForTimeout(SETTLE_POLL_MS);
    let raw;
    try {
      raw = await readDom(page);
    } catch {
      continue; // the page navigated mid-read; read where it landed next round
    }
    // No cap here: a capped text ends in an ellipsis and would pass as whole.
    const shaped = normalizeJd(raw, page.url(), Number.MAX_SAFE_INTEGER);
    last = { url: shaped.url, title: shaped.title, text: shaped.text, bodyText: shaped.bodyText, pageTitle: String(raw.pageTitle ?? '') };
    const settled = shaped.title !== '' && shaped.text.length >= MIN_BROWSER_JD_CHARS && shaped.text.length === previousLength;
    if (settled) break;
    previousLength = shaped.text.length;
  }
  return last;
}

/**
 * @param {string} url
 * @returns {Promise<{ text: string } | { closed: string } | null>} the JD, closure evidence, or null on a miss.
 */
async function readPosting(url) {
  const { chromium } = await import('./lib/hardened-chromium.mjs');
  const browser = await chromium.launch(browserLaunchOptions({ headless: true }));
  try {
    const context = await browser.newContext(LIVENESS_CONTEXT_OPTIONS);
    // Same guard as browser-extract.mjs: no hop or subresource may reach a
    // private, loopback or non-http(s) host.
    await context.route('**/*', (route) => (
      rejectPrivateOrInvalid(route.request().url()) ? route.abort('blockedbyclient') : route.continue()
    ));
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
    const read = await readSettled(page);
    if (!read || !browserReadAllowed(page.url())) return null;
    const judged = { ...read, status: response?.status() ?? 0 };
    const closed = closedEvidence(url, judged);
    if (closed) return { closed };
    const text = usableRead(url, judged);
    return text === null ? null : { text };
  } finally {
    // Bounded: a browser that will not close must not hold the answer back.
    await Promise.race([
      browser.close().catch(() => {}),
      new Promise((resolve) => { setTimeout(resolve, CLOSE_GRACE_MS); }),
    ]);
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage:
  node fetch-jd-browser.mjs <url>
  node fetch-jd-browser.mjs --help

Options:
  --help, -h  Print this usage block and exit`);
    return 0;
  }
  const url = args[0];
  if (!url) {
    console.error('usage: node fetch-jd-browser.mjs <url>');
    return 1;
  }
  if (!browserReadAllowed(url)) return 1;
  let result = null;
  try {
    result = await readPosting(url);
  } catch {
    return 1; // no browser, navigation error, timeout: all a plain miss
  }
  if (result === null) return 1;
  const closed = 'closed' in result;
  const out = closed ? `CLOSED_POSTING ${result.closed}` : result.text;
  await new Promise((resolve) => { process.stdout.write(out, () => resolve(undefined)); });
  return closed ? 3 : 0;
}

if (isMainModule(import.meta.url)) {
  // Explicit exit: a browser process that lingers past the grace period would
  // otherwise keep this one alive until the caller's timeout kills it.
  main().then((code) => process.exit(code), () => process.exit(1));
}
