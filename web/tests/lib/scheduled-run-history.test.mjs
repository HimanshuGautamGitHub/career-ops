import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RUN_FILTERS,
  runPassesFilter,
  runFilterCounts,
  formatRunDuration,
  dayLabel,
  groupRunsByDay,
  runHeadline,
  runHistoryTotals,
  runOpensByDefault,
} from "../../src/lib/scheduled-run-history.mjs";

// Local-time constructors and midday timestamps keep these independent of the
// machine's timezone.
const at = (year, month, day, hour = 12) => new Date(year, month - 1, day, hour).toISOString();
const NOW = new Date(2026, 10, 30, 18);

const matched = { at: at(2026, 11, 30), state: "success", rolesFound: 2, roles: [{ title: "Head of Talent", score: 4.6, reason: "x" }, { title: "PM", score: 0.3, reason: "y" }] };
const noMatch = { at: at(2026, 11, 30, 9), state: "success", rolesFound: 1, roles: [{ title: "PM", score: 0.3, reason: "y" }] };
const unscored = { at: at(2026, 11, 29), state: "success", rolesFound: 3, roles: [{ title: "A" }] };
const empty = { at: at(2026, 11, 29, 9), state: "success", rolesFound: 0 };
const failed = { at: at(2026, 11, 20), state: "failed", rolesFound: 0, message: "Scanner timed out after 25 minutes." };
const ALL = [matched, noMatch, unscored, empty, failed];

test("filters keep the runs their label promises", () => {
  assert.deepEqual(RUN_FILTERS.map((f) => f.id), ["all", "matches", "roles", "failed"]);
  assert.deepEqual(ALL.filter((r) => runPassesFilter(r, "matches")), [matched]);
  assert.deepEqual(ALL.filter((r) => runPassesFilter(r, "roles")), [matched, noMatch, unscored]);
  assert.deepEqual(ALL.filter((r) => runPassesFilter(r, "failed")), [failed]);
  assert.deepEqual(runFilterCounts(ALL), { all: 5, matches: 1, roles: 3, failed: 1 });
});

test("formatRunDuration reads as seconds, then minutes", () => {
  assert.equal(formatRunDuration(44_148), "44s");
  assert.equal(formatRunDuration(130_959), "2m 11s");
  assert.equal(formatRunDuration(900_000), "15m");
  assert.equal(formatRunDuration(undefined), "");
  assert.equal(formatRunDuration(-5), "");
});

test("dayLabel names today and yesterday and dates the rest", () => {
  assert.equal(dayLabel(new Date(2026, 10, 30, 1), NOW), "Today");
  assert.equal(dayLabel(new Date(2026, 10, 29, 23), NOW), "Yesterday");
  assert.match(dayLabel(new Date(2026, 10, 20, 12), NOW), /20/);
});

test("groupRunsByDay buckets by local day, newest first, keeping order inside a day", () => {
  const groups = groupRunsByDay([failed, empty, matched, unscored, noMatch], NOW);
  assert.deepEqual(groups.map((g) => g.label).slice(0, 2), ["Today", "Yesterday"]);
  assert.deepEqual(groups[0].runs, [matched, noMatch]);
  assert.deepEqual(groups[1].runs, [empty, unscored]);
  assert.equal(groups.length, 3);
});

test("groupRunsByDay keeps a run with an unreadable time in its own last group", () => {
  const broken = { at: "not-a-date", state: "success" };
  const groups = groupRunsByDay([broken, matched], NOW);
  assert.equal(groups.at(-1).label, "Unknown date");
  assert.deepEqual(groups.at(-1).runs, [broken]);
});

test("runHeadline says what a run produced in one line", () => {
  assert.equal(runHeadline(matched), "2 roles, 1 match");
  assert.equal(runHeadline(noMatch), "1 role, no matches");
  assert.equal(runHeadline(unscored), "3 roles, not evaluated");
  assert.equal(runHeadline(empty), "No new roles");
  assert.equal(runHeadline(failed), "Failed");
  assert.equal(runHeadline({ at: at(2026, 11, 1), state: "failed", rolesFound: 5 }), "Stopped early, 5 roles saved");
  assert.equal(runHeadline({ at: at(2026, 11, 1), state: "running" }), "Scanning now");
  assert.equal(runHeadline({ at: at(2026, 11, 1), state: "queued" }), "Waiting to start");
});

test("runHistoryTotals adds up runs, roles, matches and failures", () => {
  assert.deepEqual(runHistoryTotals(ALL), { runs: 5, roles: 6, matches: 1, failed: 1 });
});

test("runs with roles or a failure open by default; empty successes stay closed", () => {
  assert.equal(runOpensByDefault(matched), true);
  assert.equal(runOpensByDefault(failed), true);
  assert.equal(runOpensByDefault(empty), false);
});
