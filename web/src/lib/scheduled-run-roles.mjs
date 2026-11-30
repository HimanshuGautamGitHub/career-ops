// Formats a run's captured role identities (JobRun.roles) for display.
// Records written before this feature carry no `roles` field; those render
// count-only, so this returns an empty list for anything that is not a
// well-formed, non-empty role array.
//
// Roles scored by the scheduled auto-evaluation also carry `score` (0-5) and
// `reason`; those come back with `isMatch`. Unscored roles keep the old
// two-field shape.

/** Mirrors MATCH_THRESHOLD in web/scripts/scheduled-auto-evaluate.mjs. */
export const RUN_MATCH_THRESHOLD = 4;

function validScore(role) {
  return typeof role.score === "number" && Number.isFinite(role.score) ? role.score : null;
}

/**
 * @typedef {{ label: string, url: string | undefined, score?: number, reason?: string, isMatch?: boolean }} FormattedRunRole
 * @param {unknown} run
 * @returns {FormattedRunRole[]}
 */
export function formatRunRoles(run) {
  const roles = run && Array.isArray(run.roles) ? run.roles : [];
  /** @type {FormattedRunRole[]} */
  const formatted = [];
  for (const role of roles) {
    if (!role || typeof role !== "object") continue;
    const title = typeof role.title === "string" ? role.title.trim() : "";
    if (!title) continue;
    const company = typeof role.company === "string" ? role.company.trim() : "";
    const url = typeof role.url === "string" && role.url.trim() ? role.url.trim() : undefined;
    /** @type {FormattedRunRole} */
    const entry = { label: company ? `${title} — ${company}` : title, url };
    const score = validScore(role);
    if (score !== null) {
      entry.score = score;
      entry.reason = typeof role.reason === "string" ? role.reason.trim() : "";
      entry.isMatch = score >= RUN_MATCH_THRESHOLD;
    }
    formatted.push(entry);
  }
  return formatted;
}

/** Matches among a run's scored roles, or null when the run was never scored
 *  (so the UI can tell "0 matches" from "not evaluated"). */
export function countRunMatches(run) {
  const scored = formatRunRoles(run).filter((role) => typeof role.score === "number");
  if (!scored.length) return null;
  return scored.filter((role) => role.isMatch).length;
}
