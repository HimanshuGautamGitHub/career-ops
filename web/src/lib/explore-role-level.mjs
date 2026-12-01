// Role level narrows the role keywords instead of widening them.
//
// The scanner keeps a title that matches ANY `title_filter.positive` entry, so
// appending the level keywords as entries of their own ("staff", "manager")
// admitted "Member of Technical Staff" and "Sales Manager" for a search on
// "product manager". A positive entry may be an AND-group, though: terms joined
// by " + " must ALL appear in the title (title-keywords.mjs, AND_SEPARATOR). So
// each role keyword is paired with each level keyword, and a title has to carry
// both.
//
// Plain JS for the same reason as explore-expand.mjs: the scheduled-jobs runner
// imports it under plain `node`, and both scan paths must fold the same way.

const AND_JOIN = " + ";
const AND_SEPARATOR = /\s+\+\s+/;

const key = (value) => value.trim().toLowerCase();

/** Trimmed strings, de-duped case-insensitively, first spelling kept. Not
 *  cleanChips: its 512-entry cap would cut a long role list times its levels. */
function uniqueStrings(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    if (typeof value !== "string" || !value.trim()) continue;
    const k = key(value);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(value.trim());
  }
  return out;
}

/**
 * Combine role keywords with role-level keywords for `title_filter.positive`.
 *
 * - No level keywords: the roles are returned unchanged.
 * - No roles: the level keywords stand alone, since there is nothing to narrow.
 * - Both: every role is paired with every level as "role + level".
 *
 * A role that already names one of the level keywords as an AND term is kept
 * as written, so folding an already folded list changes nothing.
 *
 * @param {unknown} roles the user's role keywords
 * @param {unknown} levelKeywords keywords of the chosen role levels
 * @returns {string[]}
 */
export function foldRoleLevels(roles, levelKeywords) {
  const base = uniqueStrings(Array.isArray(roles) ? roles : []);
  const levels = uniqueStrings(Array.isArray(levelKeywords) ? levelKeywords : []);
  if (!levels.length) return base;
  if (!base.length) return levels;
  const levelKeys = new Set(levels.map(key));
  const paired = base.flatMap((role) => {
    const terms = role.split(AND_SEPARATOR).map(key);
    if (terms.some((term) => levelKeys.has(term))) return [role];
    return levels.map((level) => `${role}${AND_JOIN}${level}`);
  });
  return uniqueStrings(paired);
}
