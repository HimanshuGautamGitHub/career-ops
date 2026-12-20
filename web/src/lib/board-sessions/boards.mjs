// @ts-check
// board-sessions/boards.mjs — the web's view of the core's authorized board
// sessions (root authorized-session.mjs; design docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11 D4).
//
// The core owns every rule: which boards exist, where a session lives, what
// "connected" means, how config/outreach.yml is edited. This module only turns
// route input into CLI arguments and CLI output into response bodies, so the
// routes stay thin and this stays testable under plain `node --test`.
// tests/lib/board-sessions.test.mjs pins BOARD_LABELS to the core's BOARDS.

/** Display labels, in display order. Keys mirror the core's BOARDS. */
export const BOARD_LABELS = Object.freeze({ linkedin: "LinkedIn", indeed: "Indeed", naukri: "Naukri" });

/** @typedef {keyof typeof BOARD_LABELS} Board */

/**
 * @param {unknown} board
 * @returns {board is Board}
 */
export function isKnownBoard(board) {
  return typeof board === "string" && Object.hasOwn(BOARD_LABELS, board);
}

const COMMANDS = new Set(["status", "enable", "disable", "forget", "login"]);

/**
 * Arguments for `node authorized-session.mjs …`. Every command asks for JSON.
 * @param {"status"|"enable"|"disable"|"forget"|"login"} cmd
 * @param {string} [board] required for every command but status
 * @returns {string[]}
 */
export function sessionCliArgs(cmd, board) {
  if (!COMMANDS.has(cmd)) throw new Error(`unknown board-session command: ${cmd}`);
  if (board === undefined && cmd === "status") return ["status", "--json"];
  if (!isKnownBoard(board)) throw new Error(`unknown board: ${String(board)}`);
  return [cmd, board, "--json"];
}

/**
 * The last line of `text` that parses as a JSON object, or null. The core
 * prints its result as the final stdout line; anything before it is ignored.
 * @param {string} text
 * @returns {Record<string, unknown> | null}
 */
export function lastJsonObjectLine(text) {
  const lines = String(text || "").split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      // Not a JSON line (a log line that happens to start with "{"); keep looking.
    }
  }
  return null;
}

/**
 * The core's `status --json` output as an array of rows, or null when it is
 * not one (the caller answers with an error instead of an empty list).
 * @param {string} stdout
 * @returns {Array<Record<string, unknown>> | null}
 */
export function parseStatusRows(stdout) {
  try {
    const v = JSON.parse(String(stdout || ""));
    return Array.isArray(v) ? v.filter((r) => r && typeof r === "object") : null;
  } catch {
    return null;
  }
}

/** @param {unknown} v */
const isoOrNull = (v) => (typeof v === "string" && v ? v : null);

/**
 * `verified`: a known sign-in cookie proves the session (LinkedIn's li_at).
 * Indeed and Naukri sessions are `connected` on the candidate's own "I'm
 * signed in" and never `verified`. `hasSessionFile`: a saved session file
 * exists, even an expired or signed-out one, so the UI can offer to clear it.
 * @typedef {{ board: Board, label: string, enabled: boolean, connected: boolean,
 *   verified: boolean, hasSessionFile: boolean,
 *   savedAt: string|null, expiresAt: string|null, loginInProgress: boolean,
 *   lastLogin: LastLogin|null }} BoardView
 * @typedef {{ connected: boolean, reason: string|null, error: string|null, endedAt: string }} LastLogin
 */

/**
 * GET /api/board-sessions body: one entry per known board, in label order.
 * A board missing from the core's rows reads as disabled and not connected.
 * @param {Array<Record<string, unknown>>} rows
 * @param {{ inProgress: (board: Board) => boolean, lastLogin?: (board: Board) => LastLogin|null }} live
 * @returns {{ boards: BoardView[] }}
 */
export function boardsView(rows, live) {
  const byBoard = new Map(rows.map((r) => [r.board, r]));
  const boards = /** @type {Board[]} */ (Object.keys(BOARD_LABELS)).map((board) => {
    const r = byBoard.get(board) || {};
    return {
      board,
      label: BOARD_LABELS[board],
      enabled: r.enabled === true,
      connected: r.connected === true,
      verified: r.connected === true && r.verified === true,
      hasSessionFile: r.exists === true,
      savedAt: isoOrNull(r.savedAt),
      expiresAt: isoOrNull(r.expiresAt),
      loginInProgress: live.inProgress(board),
      lastLogin: live.lastLogin ? live.lastLogin(board) : null,
    };
  });
  return { boards };
}

/**
 * `verified` and `hasSessionFile` per board from a GET /api/board-sessions body,
 * false when missing or malformed. The Outreach page's row normalizer keeps only
 * its own fields; the Connected accounts list merges these back in.
 * @param {unknown} body
 * @returns {Record<Board, { verified: boolean, hasSessionFile: boolean }>}
 */
export function sessionFlags(body) {
  const list = body && typeof body === "object" && Array.isArray(/** @type {any} */ (body).boards) ? /** @type {any[]} */ (/** @type {any} */ (body).boards) : [];
  const out = /** @type {Record<Board, { verified: boolean, hasSessionFile: boolean }>} */ ({});
  for (const board of /** @type {Board[]} */ (Object.keys(BOARD_LABELS))) {
    const row = list.find((b) => b && typeof b === "object" && b.board === board) || {};
    out[board] = { verified: row.verified === true, hasSessionFile: row.hasSessionFile === true };
  }
  return out;
}

/**
 * The core's one-line error ("authorized-session: <message>") without its
 * prefix, for a response body. Never cookie values: the core prints none.
 * @param {string} stderr
 * @param {string} fallback
 */
export function coreErrorMessage(stderr, fallback) {
  const lines = String(stderr || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const line = lines.find((l) => l.startsWith("authorized-session:")) || lines.pop();
  return line ? line.replace(/^authorized-session:\s*/, "") : fallback;
}
