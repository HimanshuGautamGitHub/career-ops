/**
 * Fork-only: the server-side JD prefetch, with a rendered-page read as a
 * second attempt.
 *
 * prefetchJd (jd-prefetch.mjs, upstream) reads a posting through fetch-jd.mjs:
 * an ATS API, then the page's JSON-LD. A posting on neither path goes to the
 * evaluate worker's WebFetch, which cannot run script and is refused by sites
 * that answer plain HTTP with 403, so the run ends as "Needs review" on a
 * live posting. fetch-jd-browser.mjs renders the page instead.
 *
 * Only a plain miss is retried. Text or closure evidence from fetch-jd is
 * returned as it is. The rendered page can itself report the posting closed,
 * which is passed on as closure evidence. Any other failed browser read is the
 * same miss as before, so the worker still falls back to WebFetch.
 *
 * Kept out of jd-prefetch.mjs on purpose (fork-sync): api/run/route.ts wraps
 * its prefetchJd call in withBrowserRead, and nothing else changes.
 */

import { MIN_PREFETCH_JD_CHARS, postingUrlFrom } from "./jd-prefetch.mjs";

/**
 * @typedef {import("./jd-prefetch.mjs").Prefetch} Prefetch
 * @typedef {(script: string, args: string[], opts?: {signal?: AbortSignal}) => Promise<{code: number, stdout: string, timedOut?: boolean, spawnFailed?: boolean}>} RunScript
 * @typedef {(input: unknown, run: RunScript, signal?: AbortSignal) => Promise<Prefetch>} PrefetchFn
 */

// A prose line or full bullet is at least this long and has punctuation or a few
// lowercase words. Length alone is not enough: a board can join a whole group of
// menu labels ("Banking Corporate Banking Private Equity") into one line.
const PROSE_LINE_CHARS = 40;
const MIN_LOWERCASE_WORDS = 3;
const PUNCTUATION_RE = /[.,;:!?。，、；：！？]/;
const LOWERCASE_WORD_RE = /(?<![\p{L}\p{N}])\p{Ll}+/gu;
// Below this share of prose the text is a list of links, not a posting.
const MIN_PROSE_SHARE = 0.2;

/** @param {string} line @returns {boolean} */
function isProseLine(line) {
  if (line.length < PROSE_LINE_CHARS) return false;
  return PUNCTUATION_RE.test(line) || (line.match(LOWERCASE_WORD_RE)?.length ?? 0) >= MIN_LOWERCASE_WORDS;
}

/**
 * Is this text a site's menu and not a posting? prefetchJd accepts a page's
 * visible text, and a script-rendered board (iimjobs) serves only its category
 * menu there, which is long enough to pass for a JD and would be scored as one.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isMenuText(text) {
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const total = lines.reduce((sum, line) => sum + line.length, 0);
  const prose = lines.filter(isProseLine).reduce((sum, line) => sum + line.length, 0);
  return total > 0 && prose / total < MIN_PROSE_SHARE;
}

/**
 * Wrap a prefetch so a plain miss is retried by rendering the page.
 *
 * @param {PrefetchFn} prefetch - jd-prefetch.mjs' prefetchJd
 * @returns {PrefetchFn}
 */
export function withBrowserRead(prefetch) {
  return async (input, run, signal) => {
    const read = await prefetch(input, run, signal);
    const first = typeof read?.text === "string" && isMenuText(read.text) ? { ...read, text: null } : read;
    // Anything but a miss object goes back untouched.
    if (!first || first.text !== null || first.closedEvidence !== null) return first;
    const url = postingUrlFrom(input);
    if (!url || signal?.aborted) return first;
    try {
      const result = await run("fetch-jd-browser", [url], { signal });
      if (result.timedOut || result.spawnFailed) return first;
      const out = String(result.stdout ?? "").trim();
      // Exit 3: the rendered page says the posting is closed (fetch-jd's contract).
      if (result.code === 3) {
        const closed = /^CLOSED_POSTING ([\s\S]{1,200})$/.exec(out);
        return closed ? { text: null, closedEvidence: closed[1] } : first;
      }
      if (result.code !== 0) return first;
      return out.length >= MIN_PREFETCH_JD_CHARS ? { text: out, closedEvidence: null } : first;
    } catch {
      return first;
    }
  };
}
