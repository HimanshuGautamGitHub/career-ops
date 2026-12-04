// @ts-check
/**
 * location-relocation.mjs — fork-only: let a posting whose TITLE advertises
 * relocation ("Bangkok-based, Relocation Provided") through the location
 * filter, wherever the role sits.
 *
 * The location filter reads where a role is. A relocation offer changes what
 * that means for the candidate: the office is abroad, and the employer moves
 * you there. Opt in with `location_filter.relocation_title_fallback: true` in
 * portals.yml. Off by default, so a config without the key is unchanged.
 *
 * It only ever rescues a posting the filter rejected, and never one whose
 * location matches `block` or `block_hard`. Only the title is read: a
 * relocation offer stated in the JD body alone is not seen here.
 *
 * Kept out of scan.mjs on purpose (fork-sync): scan.mjs calls
 * withRelocationRescue once, at the end of buildLocationFilter.
 */

const BENEFIT_WORDS = '(?:provided|offered|available|supported|included|assistance|support|package|bonus|allowance)';
// "Relocation Support Specialist" is a job, not a benefit.
const JOB_NOUNS = '(?:specialist|coordinator|manager|consultant|analyst|advisor|adviser|lead|agent|associate|officer|partner|director|administrator)';
const RELOCATION_BENEFIT_RE = new RegExp(
  `\\brelocation\\s+(?:is\\s+|will\\s+be\\s+)?${BENEFIT_WORDS}\\b(?!\\s+${JOB_NOUNS}\\b)`
  + `|\\b(?:with|including|incl\\.?)\\s+relocation\\b(?!\\s+${JOB_NOUNS}\\b)`,
);
// Over-rejecting is the safe direction: this tier only rescues.
const RELOCATION_NEGATED_RE = /\b(?:no|not|non|without)[^a-z]*relocation|\brelocation[^a-z]*(?:is[^a-z]*)?not\b/;

/** @param {unknown} title @returns {boolean} whether the title offers relocation. */
export function titleSignalsRelocation(title) {
  if (typeof title !== 'string' || title.trim() === '') return false;
  const lower = title.toLowerCase();
  if (RELOCATION_NEGATED_RE.test(lower)) return false;
  return RELOCATION_BENEFIT_RE.test(lower);
}

/** @param {unknown} value @returns {string[]} lowercased, trimmed, non-empty keywords. */
function keywordList(value) {
  const items = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return items
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Wrap a location filter built by scan.mjs' buildLocationFilter.
 *
 * @template {((location: unknown, url?: unknown, title?: unknown, offer?: unknown) => boolean) & { workplacePolicyOnly?: Function }} F
 * @param {F} filter
 * @param {Record<string, unknown> | null | undefined} locationFilter the portals.yml `location_filter` block
 * @returns {F} the same filter when the option is off
 */
export function withRelocationRescue(filter, locationFilter) {
  if (locationFilter?.relocation_title_fallback !== true) return filter;
  const blocked = [...keywordList(locationFilter.block), ...keywordList(locationFilter.block_hard)];
  /** @param {unknown} location @param {unknown} title */
  const rescues = (location, title) => {
    if (!titleSignalsRelocation(title)) return false;
    const where = typeof location === 'string' ? location.toLowerCase() : '';
    return !blocked.some((keyword) => where.includes(keyword));
  };
  /** @type {any} */
  const wrapped = (location, url, title, offer) => filter(location, url, title, offer) || rescues(location, title);
  Object.assign(wrapped, filter);
  if (typeof filter.workplacePolicyOnly === 'function') {
    const policyOnly = filter.workplacePolicyOnly;
    wrapped.workplacePolicyOnly = (location, url, title, offer) => policyOnly(location, url, title, offer) || rescues(location, title);
  }
  return wrapped;
}
