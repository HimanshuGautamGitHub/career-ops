// @ts-check
// Read the board-sessions API for the Outreach page. Fork-owned.
//
// GET /api/board-sessions → { boards: [{ board, label, enabled, connected,
// savedAt, expiresAt, loginInProgress }] }. Anything missing or malformed is
// read as "not connected": the page never claims a session it cannot see.

import { BOARDS, boardLabel } from "./input.mjs";

/**
 * @typedef {{
 *   board: string, label: string, enabled: boolean, connected: boolean,
 *   savedAt: string|null, expiresAt: string|null, loginInProgress: boolean,
 *   lastLoginProblem: string|null,
 * }} BoardSession
 */

/** @param {unknown} v */
function iso(v) {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * One row per known board, in a fixed order, whatever the API returned.
 * @param {unknown} body
 * @returns {BoardSession[]}
 */
export function normalizeBoardSessions(body) {
  const list = body && typeof body === "object" && Array.isArray(/** @type {any} */ (body).boards) ? /** @type {any[]} */ (/** @type {any} */ (body).boards) : [];
  return BOARDS.map((board) => {
    const row = list.find((b) => b && b.board === board) ?? {};
    return {
      board,
      label: typeof row.label === "string" && row.label.trim() ? row.label.trim().slice(0, 40) : boardLabel(board),
      enabled: row.enabled === true,
      connected: row.connected === true,
      savedAt: iso(row.savedAt),
      expiresAt: iso(row.expiresAt),
      loginInProgress: row.loginInProgress === true,
      lastLoginProblem: lastLoginProblem(row.lastLogin),
    };
  });
}

/**
 * Why the last sign-in window ended without a session, if it did
 * (`lastLogin: {connected, reason, error, endedAt}` from the sessions API).
 * @param {unknown} last
 */
function lastLoginProblem(last) {
  if (!last || typeof last !== "object") return null;
  const l = /** @type {Record<string, unknown>} */ (last);
  if (l.connected === true) return null;
  const why = typeof l.error === "string" && l.error.trim() ? l.error : typeof l.reason === "string" ? l.reason : "";
  return why.trim() ? why.trim().slice(0, 300) : null;
}

/** Poll while any login window is open. @param {BoardSession[]} boards */
export function anyLoginInProgress(boards) {
  return boards.some((b) => b.loginInProgress);
}

/**
 * A session past its expiry is shown as needing a reconnect even if the API
 * still says connected.
 * @param {BoardSession} s @param {Date} [now]
 */
export function sessionState(s, now = new Date()) {
  if (s.loginInProgress) return "signing-in";
  if (!s.connected) return "disconnected";
  if (s.expiresAt && new Date(s.expiresAt).getTime() <= now.getTime()) return "expired";
  return "connected";
}

/** "12 Mar 2026" in the user's locale; '' when absent. @param {string|null} value @param {string} [locale] */
export function formatDay(value, locale) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
}
