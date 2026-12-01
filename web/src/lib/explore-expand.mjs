// Pure JS implementation of the roleType / workSetup fold (AGEN-254) — no
// TypeScript types so it can be imported directly by BOTH explore.ts (the
// client/server Explorer codec, which re-exports it with types) AND the
// scheduled-jobs-runner.mjs, which runs in production as plain `node` with no
// bundler and so cannot import explore.ts. This is the single source of truth
// for the fold and its keyword maps; duplicating them in the runner would let
// the two scan paths drift.

import { cleanChips } from "./clean-chips.mjs";
import { foldRoleLevels } from "./explore-role-level.mjs";
import { REMOTE_REGION_ALLOW } from "./explore-remote-region.mjs";

/** Keywords a RoleType injects into title_filter.positive. The value itself is
 *  the default; multi-word / ambiguous families get hand-picked substrings. */
export const ROLE_TYPE_KEYWORDS = {
  intern: ["intern"],
  junior: ["junior"],
  mid: ["mid-level", "mid level"],
  senior: ["senior"],
  staff: ["staff"],
  principal: ["principal"],
  lead: ["lead"],
  manager: ["manager"],
  director: ["director"],
  vp: ["vice president", "vp"],
  "c-level": ["chief", "cto", "ceo", "cfo"],
};

/** Location allow-list entries a WorkSetup adds. "onsite" is the absence of a
 *  remote/hybrid signal, so it adds nothing — the location allow/block already
 *  governs it. */
export const WORK_SETUP_ALLOW = {
  remote: ["Remote", "Worldwide"],
  ...REMOTE_REGION_ALLOW,
  hybrid: ["Hybrid"],
  onsite: [],
};

/** Fold the coarse roleType/workSetup axes into the scanner's keyword/location
 *  lists (AGEN-249 contract). roleType NARROWS: each role keyword is paired with
 *  each seniority keyword as an AND-group ("role + level"), and with no role
 *  keywords the seniority keywords stand alone (explore-role-level.mjs).
 *  workSetup APPENDS allow-list entries. Idempotent, and case-insensitively
 *  de-duped. A regional remote setup also needs remoteRegionPolicy
 *  (explore-remote-region.mjs) written next to these lists. Returns a new object; the input is never mutated. positive/allow
 *  default to [] so a partial (e.g. a legacy persisted job) folds safely. */
export function expandFiltersForScan(f) {
  const roleType = Array.isArray(f.roleType) ? f.roleType : [];
  const workSetup = Array.isArray(f.workSetup) ? f.workSetup : [];
  if (!roleType.length && !workSetup.length) return f;
  const basePositive = Array.isArray(f.positive) ? f.positive : [];
  const baseAllow = Array.isArray(f.allow) ? f.allow : [];
  const positive = roleType.length
    ? foldRoleLevels(cleanChips(basePositive), roleType.flatMap((r) => ROLE_TYPE_KEYWORDS[r] ?? [r]))
    : f.positive;
  const allow = workSetup.length
    ? cleanChips([...baseAllow, ...workSetup.flatMap((w) => WORK_SETUP_ALLOW[w] ?? [])])
    : f.allow;
  return { ...f, positive, allow };
}
