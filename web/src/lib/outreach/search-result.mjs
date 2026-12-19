// @ts-check
// Read what `board-search.mjs ... --json` printed and turn it into something
// the Outreach page can show. Fork-owned.
//
// Contract (board-search.mjs):
//   jobs  → {board, mode:"jobs", queries, found, added, duplicates, filtered,
//            items:[{title,company,location,url,added,reason:"added"|"duplicate"|"filtered"}], warnings}
//   posts → {board, mode:"posts", queries, found, queued, skipped, invalid, leads:[{id,name,company,title,score,queued}], warnings}
//   error → exit 1, stdout {"error":{"code","message"}}; code "rate-limited"
//           also carries nextAllowedAt (ISO): one search per board every
//           10 minutes and 6 per board per local day, enforced by the CLI.
//
// Item text (titles, names) is untrusted page content: it is kept as plain
// strings, capped, and only ever rendered as text.

import { boardLabel } from "./input.mjs";

const MAX_ITEMS = 100;
const MAX_TEXT = 200;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const JOB_REASONS = new Set(["added", "duplicate", "filtered"]);

/** The value as an ISO instant, or undefined. @param {unknown} v */
function isoInstant(v) {
  return typeof v === "string" && ISO_INSTANT.test(v) && Number.isFinite(Date.parse(v)) ? v : undefined;
}

/**
 * "09:10" today, or "09:10 on 2026-12-22", in this machine's local time (the
 * web app runs on the user's own machine, like the CLI).
 * @param {string} iso @param {Date} now
 */
function localTime(iso, now) {
  const when = new Date(iso);
  const p = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const day = (/** @type {Date} */ d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const time = `${p(when.getHours())}:${p(when.getMinutes())}`;
  return day(when) === day(now) ? time : `${time} on ${day(when)}`;
}

/**
 * The message the user sees for a board-search error code. The app never
 * solves a security check: it tells the user to do it themselves.
 * @param {string} code
 * @param {string} board
 * @param {string} [fallback]
 * @param {{nextAllowedAt?: string, now?: Date}} [extra]
 */
export function searchErrorMessage(code, board, fallback, extra = {}) {
  const name = boardLabel(board);
  switch (code) {
    case "rate-limited": {
      const next = isoInstant(extra.nextAllowedAt);
      const when = next ? ` You can search ${name} again at ${localTime(next, extra.now ?? new Date())}.` : " Try again later.";
      return `${name} was searched recently. To keep your account safe, career-ops allows one search per board every 10 minutes and 6 searches a day.${when}`;
    }
    case "not-enabled":
    case "not-connected":
      return `${name} isn't connected. Connect it under Connected accounts, then search again.`;
    case "checkpoint":
      return `${name} asked for a security check. Open ${name} yourself, complete it, then try again.`;
    case "layout-changed":
      return `${name} changed how its pages look, so career-ops couldn't read the results. Nothing was saved. Paste a post by hand below, or try again later.`;
    case "unsupported":
      return `That kind of search isn't available for ${name}.`;
    case "usage":
      return "career-ops couldn't start that search with those options. Check the search terms and limit.";
    case "timeout":
      return "The search took too long and was stopped. Try fewer search terms or a smaller limit.";
    case "missing":
      return "Board search isn't installed in this career-ops checkout yet (board-search.mjs not found).";
    case "spawn":
      return "career-ops couldn't start the search. Check that Node can run the scripts in your career-ops folder.";
    default:
      return fallback && fallback.trim() ? fallback.trim().slice(0, 300) : `The ${name} search failed.`;
  }
}

/** @param {unknown} v */
function text(v) {
  return typeof v === "string" ? v.slice(0, MAX_TEXT) : "";
}

/** @param {unknown} v */
function count(v) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

/** @param {unknown} v */
function httpUrl(v) {
  if (typeof v !== "string") return "";
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
}

/** Last line of stdout that parses as a JSON object (progress may precede it). @param {string} stdout */
export function lastJsonObject(stdout) {
  const trimmed = String(stdout ?? "").trim();
  if (!trimmed) return null;
  try {
    const whole = JSON.parse(trimmed);
    if (whole && typeof whole === "object" && !Array.isArray(whole)) return whole;
  } catch {
    /* fall through to line scan */
  }
  const lines = trimmed.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith("{")) continue;
    try {
      const parsed = JSON.parse(lines.slice(i).join("\n"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/**
 * @typedef {{title: string, company: string, location: string, url: string, added: boolean, reason: "added"|"duplicate"|"filtered"}} JobItem
 * @typedef {{id: string, name: string, company: string, title: string, score: number|null, queued: boolean}} PostLead
 * @typedef {{mode: "jobs", found: number, added: number, duplicates: number, filtered: number, items: JobItem[], warnings: string[], queries: string[]}
 *   | {mode: "posts", found: number, queued: number, skipped: number, invalid: number, leads: PostLead[], warnings: string[], queries: string[]}} SearchSummary
 */

/**
 * @param {Record<string, any>} doc
 * @param {"jobs"|"posts"} mode
 * @returns {SearchSummary}
 */
export function summarizeSearch(doc, mode) {
  const warnings = (Array.isArray(doc.warnings) ? doc.warnings : []).map(text).filter(Boolean).slice(0, 10);
  const queries = (Array.isArray(doc.queries) ? doc.queries : []).map(text).filter(Boolean).slice(0, 10);
  if (mode === "posts") {
    const leads = (Array.isArray(doc.leads) ? doc.leads : []).slice(0, MAX_ITEMS).map((l) => ({
      id: text(l?.id),
      name: text(l?.name),
      company: text(l?.company),
      title: text(l?.title),
      score: Number.isFinite(Number(l?.score)) ? Number(l.score) : null,
      queued: l?.queued === true,
    }));
    return { mode, found: count(doc.found), queued: count(doc.queued), skipped: count(doc.skipped), invalid: count(doc.invalid), leads, warnings, queries };
  }
  const items = (Array.isArray(doc.items) ? doc.items : []).slice(0, MAX_ITEMS).map((it) => {
    const added = it?.added === true;
    // `reason` and `added` must agree; an older CLI without `reason` reads as before.
    const raw = JOB_REASONS.has(it?.reason) ? it.reason : null;
    const reason = added ? "added" : raw && raw !== "added" ? raw : "duplicate";
    return {
      title: text(it?.title),
      company: text(it?.company),
      location: text(it?.location),
      url: httpUrl(it?.url),
      added,
      reason: /** @type {JobItem["reason"]} */ (reason),
    };
  });
  return { mode: "jobs", found: count(doc.found), added: count(doc.added), duplicates: count(doc.duplicates), filtered: count(doc.filtered), items, warnings, queries };
}

/**
 * Classify a finished board-search process.
 * @param {{code: number|null, stdout: string, stderr: string, timedOut?: boolean, spawnError?: string}} run
 * @param {{board: string, mode: "jobs"|"posts"}} meta
 * @returns {{ok: true, summary: SearchSummary} | {ok: false, code: string, message: string, nextAllowedAt?: string}}
 */
export function classifySearchRun(run, { board, mode }) {
  if (run.spawnError) return { ok: false, code: "spawn", message: searchErrorMessage("spawn", board) };
  if (run.timedOut) return { ok: false, code: "timeout", message: searchErrorMessage("timeout", board) };
  const doc = lastJsonObject(run.stdout);
  if (doc && doc.error && typeof doc.error === "object") {
    const code = typeof doc.error.code === "string" ? doc.error.code : "unknown";
    const nextAllowedAt = code === "rate-limited" ? isoInstant(doc.error.nextAllowedAt) : undefined;
    const message = searchErrorMessage(code, board, typeof doc.error.message === "string" ? doc.error.message : "", { nextAllowedAt });
    return nextAllowedAt ? { ok: false, code, message, nextAllowedAt } : { ok: false, code, message };
  }
  if (run.code === 0 && doc) return { ok: true, summary: summarizeSearch(doc, mode) };
  const lastErr = String(run.stderr || "").trim().split("\n").filter(Boolean).pop() || "";
  return { ok: false, code: "unknown", message: searchErrorMessage("unknown", board, lastErr) };
}
