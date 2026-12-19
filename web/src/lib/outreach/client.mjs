// @ts-check
// Browser-side request helper for the Outreach page. Fork-owned.

/**
 * POST/DELETE JSON and read the reply. Never throws: a network failure or a
 * non-JSON reply comes back as `{ok: false, error}` the page can show.
 * @param {string} url
 * @param {{method?: string, body?: unknown}} [opts]
 * @param {typeof fetch} [fetcher]
 * @returns {Promise<{ok: boolean, status: number, body: Record<string, any>, error: string|null}>}
 */
export async function requestJson(url, opts = {}, fetcher = fetch) {
  try {
    const res = await fetcher(url, {
      method: opts.method ?? "POST",
      cache: "no-store",
      headers: opts.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    /** @type {Record<string, any>} */
    let body = {};
    try {
      const parsed = await res.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
    } catch {
      /* empty or non-JSON reply */
    }
    const error = res.ok ? null : typeof body.error === "string" && body.error ? body.error : `Request failed (${res.status}).`;
    return { ok: res.ok, status: res.status, body, error };
  } catch {
    return { ok: false, status: 0, body: {}, error: "Couldn't reach the career-ops app. Is it still running?" };
  }
}
