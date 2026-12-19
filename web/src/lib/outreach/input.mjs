// @ts-check
// Request validation for the Outreach page's routes. Fork-owned.
//
// Every value here comes from the browser and is passed on to a root CLI
// (outreach-scan.mjs, board-search.mjs). The routes spawn those with argv
// arrays, never a shell. Free text for outreach-scan travels as ONE
// `--flag=value` token so a value shaped like `--json` or `--dry-run` can never
// be read as a flag of its own; search queries have leading dashes stripped.
// The CLIs clean and cap every field again: this layer only rejects what is
// plainly wrong and keeps the argv small.

/** Boards a session can be connected for. */
export const BOARDS = Object.freeze(["linkedin", "indeed", "naukri"]);

/** @type {Readonly<Record<string, string>>} */
export const BOARD_LABELS = Object.freeze({ linkedin: "LinkedIn", indeed: "Indeed", naukri: "Naukri" });

/** Only LinkedIn has hiring posts to search. */
export const POST_SEARCH_BOARDS = Object.freeze(["linkedin"]);

// board-search/common.mjs LIMITS: at most 3 queries a run, 1-25 items per query.
// No limit sent means the CLI's own default.
export const SEARCH_LIMIT = Object.freeze({ min: 1, max: 25 });
export const MAX_QUERIES = 3;

/** Caps a little above outreach/leads.mjs MAX_LEN: the CLI does the real capping. */
export const ADD_MAX = Object.freeze({ name: 120, title: 200, company: 100, url: 600, text: 20000, query: 120 });

// C0/C1 controls, zero-width characters and bidi overrides (same class as
// outreach/leads.mjs) — a pasted post can carry these to hide text.
const UNSAFE_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/** @param {unknown} board */
export function isBoard(board) {
  return typeof board === "string" && BOARDS.includes(board);
}

/** @param {string} board */
export function boardLabel(board) {
  return BOARD_LABELS[board] ?? board;
}

/**
 * One single-line field: unsafe characters stripped, whitespace collapsed,
 * leading dashes removed (a value is never allowed to look like a flag).
 * @param {unknown} value
 * @param {number} max
 */
export function cleanLine(value, max) {
  if (value == null) return "";
  const s = String(value).replace(/\r\n?/g, "\n").replace(UNSAFE_CHARS, "").replace(/\s+/g, " ").trim();
  const capped = Array.from(s).slice(0, max).join("");
  return capped.replace(/^[-\u2013\u2014=\s]+/, "").trim();
}

/** Multi-line post text: keep paragraph breaks, strip unsafe characters. @param {unknown} value */
export function cleanPostText(value) {
  if (value == null) return "";
  const s = String(value).replace(/\r\n?/g, "\n").replace(UNSAFE_CHARS, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  return Array.from(s).slice(0, ADD_MAX.text).join("");
}

/** http(s) only, no credentials; '' when absent; null when present but invalid. @param {unknown} value */
export function cleanHttpUrl(value) {
  const s = cleanLine(value, ADD_MAX.url);
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.username || u.password) return null;
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * argv for `outreach-scan.mjs add ... --json`.
 * @param {unknown} body
 * @returns {{ok: true, args: string[]} | {ok: false, error: string}}
 */
export function buildAddArgs(body) {
  if (!body || typeof body !== "object") return { ok: false, error: "Send the post details as JSON." };
  const b = /** @type {Record<string, unknown>} */ (body);
  const company = cleanLine(b.company, ADD_MAX.company);
  if (!company) return { ok: false, error: "Add the company that is hiring." };
  const text = cleanPostText(b.text);
  const name = cleanLine(b.name, ADD_MAX.name);
  const title = cleanLine(b.title, ADD_MAX.title);
  const url = cleanHttpUrl(b.url);
  if (url === null) return { ok: false, error: "The link must be a full http(s) address, like https://www.linkedin.com/posts/…" };
  if (!text && !title) return { ok: false, error: "Paste the post text (or at least the person's title) so the match can be scored." };
  const args = ["add", `--company=${company}`];
  if (name) args.push(`--name=${name}`);
  if (title) args.push(`--title=${title}`);
  if (url) args.push(`--url=${url}`);
  if (text) args.push(`--text=${text}`);
  args.push("--json");
  return { ok: true, args };
}

/**
 * argv for `board-search.mjs <jobs|posts> --board <b> [--query q]... [--limit N] --json`.
 * @param {unknown} body
 * @returns {{ok: true, args: string[], board: string, mode: "jobs"|"posts", queries: string[], limit: number|null}
 *   | {ok: false, error: string}}
 */
export function buildSearchArgs(body) {
  if (!body || typeof body !== "object") return { ok: false, error: "Send the search as JSON." };
  const b = /** @type {Record<string, unknown>} */ (body);
  if (!isBoard(b.board)) return { ok: false, error: "Pick LinkedIn, Indeed or Naukri." };
  const board = /** @type {string} */ (b.board);
  const mode = b.mode === "posts" ? "posts" : b.mode === "jobs" ? "jobs" : null;
  if (!mode) return { ok: false, error: "Search for jobs or for hiring posts." };
  if (mode === "posts" && !POST_SEARCH_BOARDS.includes(board)) return { ok: false, error: `Hiring-post search is only available for LinkedIn, not ${boardLabel(board)}.` };

  const rawQueries = Array.isArray(b.queries) ? b.queries : typeof b.query === "string" ? b.query.split(/[\n,;]+/) : [];
  const queries = [...new Set(rawQueries.map((q) => cleanLine(q, ADD_MAX.query)).filter(Boolean))];
  if (queries.length > MAX_QUERIES) return { ok: false, error: `Use at most ${MAX_QUERIES} search terms at a time.` };

  /** @type {number|null} */
  let limit = null;
  if (b.limit != null && b.limit !== "") {
    const n = Number(b.limit);
    if (!Number.isInteger(n) || n < SEARCH_LIMIT.min || n > SEARCH_LIMIT.max) {
      return { ok: false, error: `Limit must be a whole number from ${SEARCH_LIMIT.min} to ${SEARCH_LIMIT.max}.` };
    }
    limit = n;
  }
  // The documented `--flag value` spelling. Safe here because every value is
  // either fixed (board, limit) or a cleaned query that cannot start with a dash.
  const args = [mode, "--board", board, ...queries.flatMap((q) => ["--query", q]), ...(limit == null ? [] : ["--limit", String(limit)]), "--json"];
  return { ok: true, args, board, mode, queries, limit };
}
