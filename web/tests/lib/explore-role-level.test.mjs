// Role level must narrow the role keywords, not widen them. The fold used to
// append "staff" / "manager" as positive entries of their own, and the scanner
// keeps a title that matches ANY positive entry, so a "product manager" search
// returned "Member of Technical Staff" and "Sales Manager".
//
// These cases run the fold through the scanner's own title filter.
//
// Run:  node --experimental-strip-types --test tests/lib/explore-role-level.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTitleFilter } from "../../../title-keywords.mjs";
import { foldRoleLevels } from "../../src/lib/explore-role-level.mjs";
import { expandFiltersForScan, ROLE_TYPE_KEYWORDS } from "../../src/lib/explore-expand.mjs";

const titleFilterFor = (filters) => buildTitleFilter({ positive: expandFiltersForScan(filters).positive });

test("a role level narrows the role keywords in the scanner's title filter", () => {
  const passes = titleFilterFor({ positive: ["product manager"], roleType: ["staff", "senior"] });
  assert.equal(passes("Staff Product Manager"), true);
  assert.equal(passes("Senior Product Manager, Payments"), true);
  assert.equal(passes("Member of Technical Staff"), false);
  assert.equal(passes("Senior Sales Engineer"), false);
  assert.equal(passes("Product Manager"), false);
});

test("the manager level no longer admits unrelated manager titles", () => {
  const passes = titleFilterFor({ positive: ["product manager"], roleType: ["staff", "manager"] });
  assert.equal(passes("Sales Manager"), false);
  assert.equal(passes("Member of Technical Staff"), false);
  assert.equal(passes("Staff Product Manager"), true);
});

test("role keywords alone are unchanged, and levels alone stand by themselves", () => {
  assert.deepEqual(expandFiltersForScan({ positive: ["engineer"] }).positive, ["engineer"]);
  const levelsOnly = titleFilterFor({ positive: [], roleType: ["staff"] });
  assert.equal(levelsOnly("Staff Engineer"), true);
  assert.equal(levelsOnly("Engineer"), false);
});

test("every role is paired with every level keyword", () => {
  assert.deepEqual(foldRoleLevels(["engineer", "designer"], ["senior", "lead"]), [
    "engineer + senior",
    "engineer + lead",
    "designer + senior",
    "designer + lead",
  ]);
  const vp = expandFiltersForScan({ positive: ["engineering"], roleType: ["vp"] }).positive;
  assert.deepEqual(vp, ROLE_TYPE_KEYWORDS.vp.map((kw) => `engineering + ${kw}`));
});

test("a short level keyword keeps its word boundary inside the pair", () => {
  const passes = titleFilterFor({ positive: ["engineering"], roleType: ["vp"] });
  assert.equal(passes("VP, Engineering"), true);
  assert.equal(passes("Engineering MVP Lead"), false);
});

test("folding is idempotent and de-dupes case-insensitively", () => {
  const once = foldRoleLevels(["Engineer", "engineer"], ["senior", "lead"]);
  assert.deepEqual(once, ["Engineer + senior", "Engineer + lead"]);
  assert.deepEqual(foldRoleLevels(once, ["senior", "lead"]), once);
  assert.deepEqual(foldRoleLevels(["senior"], ["senior"]), ["senior"]);
});

test("a long role list is not cut by the chip cap", () => {
  const roles = Array.from({ length: 200 }, (_, i) => `role ${i}`);
  assert.equal(foldRoleLevels(roles, ["senior", "staff", "lead"]).length, 600);
});

test("malformed input folds to an empty or unchanged list", () => {
  assert.deepEqual(foldRoleLevels(undefined, undefined), []);
  assert.deepEqual(foldRoleLevels(["engineer", 7, "  "], null), ["engineer"]);
});
