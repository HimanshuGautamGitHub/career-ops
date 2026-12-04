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
 * returned as it is, and a failed browser read is the same miss as before, so
 * the worker still falls back to WebFetch.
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

/**
 * Wrap a prefetch so a plain miss is retried by rendering the page.
 *
 * @param {PrefetchFn} prefetch - jd-prefetch.mjs' prefetchJd
 * @returns {PrefetchFn}
 */
export function withBrowserRead(prefetch) {
  return async (input, run, signal) => {
    const first = await prefetch(input, run, signal);
    // Anything but a miss object goes back untouched.
    if (!first || first.text !== null || first.closedEvidence !== null) return first;
    const url = postingUrlFrom(input);
    if (!url || signal?.aborted) return first;
    try {
      const result = await run("fetch-jd-browser", [url], { signal });
      if (result.timedOut || result.spawnFailed || result.code !== 0) return first;
      const out = String(result.stdout ?? "").trim();
      return out.length >= MIN_PREFETCH_JD_CHARS ? { text: out, closedEvidence: null } : first;
    } catch {
      return first;
    }
  };
}
