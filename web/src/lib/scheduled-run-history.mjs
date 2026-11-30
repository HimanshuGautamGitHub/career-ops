// Fork addition: the shaping behind the scheduled-scan run history (filtering,
// day grouping, one-line summaries). Pure and React-free so it is tested
// directly; web/src/components/scheduled-scans/run-history-panel.tsx renders it.

import { countRunMatches, formatRunRoles } from "./scheduled-run-roles.mjs";

/** @typedef {{ id?: string, jobId?: string, at: string, state: string, durationMs?: number, message?: string, rolesFound?: number, roles?: unknown[], engine?: string, attempt?: number }} HistoryRun */
/** @typedef {"all" | "matches" | "roles" | "failed"} RunFilter */

/** @type {{ id: RunFilter, label: string }[]} */
export const RUN_FILTERS = [
  { id: "all", label: "All" },
  { id: "matches", label: "Matches" },
  { id: "roles", label: "Found roles" },
  { id: "failed", label: "Failed" },
];

const MS_PER_DAY = 86_400_000;

/**
 * @param {HistoryRun} run
 * @param {RunFilter} filter
 * @returns {boolean}
 */
export function runPassesFilter(run, filter) {
  if (filter === "matches") return (countRunMatches(run) ?? 0) > 0;
  if (filter === "roles") return (run.rolesFound ?? 0) > 0;
  if (filter === "failed") return run.state === "failed";
  return true;
}

/**
 * @param {HistoryRun[]} runs
 * @returns {Record<RunFilter, number>}
 */
export function runFilterCounts(runs) {
  const counts = { all: 0, matches: 0, roles: 0, failed: 0 };
  for (const run of runs) {
    for (const { id } of RUN_FILTERS) if (runPassesFilter(run, id)) counts[id] += 1;
  }
  return counts;
}

/**
 * @param {number | undefined} ms
 * @returns {string} "" when unknown, else "45s", "2m 11s" or "15m"
 */
export function formatRunDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * @param {Date} date
 * @param {Date} now
 * @returns {string} "Today", "Yesterday" or a short local date
 */
export function dayLabel(date, now) {
  const days = Math.round((startOfDay(now) - startOfDay(date)) / MS_PER_DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/**
 * Runs bucketed by local calendar day, newest day first, order within a day
 * kept as given (the store is already newest first). A run with an unreadable
 * timestamp lands in an "Unknown date" group rather than vanishing.
 * @template {HistoryRun} T
 * @param {T[]} runs
 * @param {Date} [now]
 * @returns {{ key: string, label: string, runs: T[] }[]}
 */
export function groupRunsByDay(runs, now = new Date()) {
  /** @type {Map<string, { key: string, label: string, sort: number, runs: T[] }>} */
  const groups = new Map();
  for (const run of runs) {
    const at = new Date(run.at);
    const valid = !Number.isNaN(at.getTime());
    const sort = valid ? startOfDay(at) : Number.NEGATIVE_INFINITY;
    const key = valid ? String(sort) : "unknown";
    const group = groups.get(key) ?? { key, label: valid ? dayLabel(at, now) : "Unknown date", sort, runs: [] };
    groups.set(key, { ...group, runs: [...group.runs, run] });
  }
  return [...groups.values()]
    .sort((a, b) => b.sort - a.sort)
    .map(({ key, label, runs: dayRuns }) => ({ key, label, runs: dayRuns }));
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : (word.endsWith("ch") ? "es" : "s")}`;

/**
 * The one line a run shows when collapsed.
 * @param {HistoryRun} run
 * @returns {string}
 */
export function runHeadline(run) {
  if (run.state === "running") return "Scanning now";
  if (run.state === "queued") return "Waiting to start";
  if (run.state === "cancelled") return "Cancelled";
  const found = run.rolesFound ?? 0;
  if (run.state === "failed") return found > 0 ? `Stopped early, ${plural(found, "role")} saved` : "Failed";
  if (found === 0) return "No new roles";
  const matches = countRunMatches(run);
  if (matches === null) return `${plural(found, "role")}, not evaluated`;
  return matches === 0 ? `${plural(found, "role")}, no matches` : `${plural(found, "role")}, ${plural(matches, "match")}`;
}

/**
 * Totals for the panel header.
 * @param {HistoryRun[]} runs
 * @returns {{ runs: number, roles: number, matches: number, failed: number }}
 */
export function runHistoryTotals(runs) {
  let roles = 0;
  let matches = 0;
  let failed = 0;
  for (const run of runs) {
    roles += run.rolesFound ?? 0;
    matches += countRunMatches(run) ?? 0;
    if (run.state === "failed") failed += 1;
  }
  return { runs: runs.length, roles, matches, failed };
}

/** A run opens by default when it has something worth reading. */
export function runOpensByDefault(run) {
  return run.state === "failed" || formatRunRoles(run).length > 0;
}
