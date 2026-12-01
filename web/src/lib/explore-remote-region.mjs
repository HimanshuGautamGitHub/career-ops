// "Remote, and located in X" for Explore and scheduled scans.
//
// The location allow list is OR over keywords, so [Remote, India] means "remote
// anywhere OR anything in India". It cannot say "remote AND in India". The
// scanner's `location_filter.workplace_policy` can (docs/WORKPLACE_GEOGRAPHY.md):
// a remote role must show one of `remote_countries` or a covering region label,
// and an office role must name one of `onsite_locations`.
//
// A region the scanner knows only as a word ("Europe" matches the literal label
// "Remote - Europe", never "Remote - Germany") needs its countries listed. That
// list lives here, in REMOTE_REGIONS.
//
// Plain JS so the scheduled-jobs runner can import it under plain `node`.

/** Region labels that cover every country. */
const GLOBAL_LABELS = ["Worldwide", "Anywhere", "Global"];

// EU member states, the EEA/EFTA countries and the United Kingdom.
const EUROPE_COUNTRIES = [
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE",
  "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO", "CH", "GB",
];

/**
 * Regional remote choices, keyed by their work-setup value.
 * `countries` are ISO 3166-1 alpha-2 codes. `labels` are region words a board
 * may write in place of a country. `aliases` are everyday country spellings
 * that differ from the CLDR name.
 */
export const REMOTE_REGIONS = {
  "remote-india": {
    label: "Remote (India)",
    countries: ["IN"],
    labels: [...GLOBAL_LABELS, "APAC", "Asia"],
    aliases: [],
  },
  "remote-europe": {
    label: "Remote (Europe)",
    countries: EUROPE_COUNTRIES,
    labels: [...GLOBAL_LABELS, "Europe", "EU", "European Union", "EMEA"],
    aliases: ["UK", "Great Britain", "Czech Republic"],
  },
};

export const REMOTE_REGION_SETUPS = Object.keys(REMOTE_REGIONS);

/** No office location can match this, so only remote roles pass the policy. */
export const NO_ONSITE_LOCATION = "no-onsite-location-selected";

const OFFICE_SETUPS = ["hybrid", "onsite"];
// Work-arrangement and region words in the location chips are not office places.
const NOT_A_PLACE = new Set(["remote", "hybrid", "onsite", "on-site", "in-office", "worldwide", "anywhere", "global", "distributed"]);

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const countryNames = (codes) => codes.map((code) => regionNames.of(code)).filter((name) => typeof name === "string" && name.length > 2);

const unique = (values) => {
  const seen = new Set();
  return values.filter((value) => {
    const k = value.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** Location allow-list entries for one regional remote setup: the remote tag,
 *  the covering region labels and the country names. The policy decides which
 *  of the matching postings are eligible; the allow list must not then drop a
 *  remote role whose location is only "Germany". */
function allowFor(region) {
  return unique(["Remote", ...region.labels, ...countryNames(region.countries), ...region.aliases]);
}

export const REMOTE_REGION_ALLOW = {
  "remote-india": allowFor(REMOTE_REGIONS["remote-india"]),
  "remote-europe": allowFor(REMOTE_REGIONS["remote-europe"]),
};

export const REMOTE_REGION_LABEL = {
  "remote-india": REMOTE_REGIONS["remote-india"].label,
  "remote-europe": REMOTE_REGIONS["remote-europe"].label,
};

const isRegionSetup = (value) => Object.hasOwn(REMOTE_REGIONS, value);

/**
 * The workplace policy a filter's work setup asks for, or undefined when it
 * asks for none (no regional remote chosen, or "Remote (anywhere)" chosen too,
 * which is wider than any region).
 *
 * Office roles: with Hybrid or In-office also chosen, the user's location chips
 * are the office places (the region's countries when there are none). Without
 * them, no office role passes.
 *
 * @param {{ workSetup?: unknown, allow?: unknown } | null | undefined} filters
 *   the filters as the user set them, before expandFiltersForScan
 * @returns {{ onsite_locations: string[], remote_countries: string[], remote_regions: string[] } | undefined}
 */
export function remoteRegionPolicy(filters) {
  const setups = Array.isArray(filters?.workSetup) ? filters.workSetup : [];
  const chosen = setups.filter(isRegionSetup);
  if (!chosen.length || setups.includes("remote")) return undefined;
  const regions = chosen.map((id) => REMOTE_REGIONS[id]);
  const countries = unique(regions.flatMap((region) => region.countries));
  const wantsOffice = setups.some((setup) => OFFICE_SETUPS.includes(setup));
  const chips = (Array.isArray(filters?.allow) ? filters.allow : [])
    .filter((chip) => typeof chip === "string" && chip.trim() && !NOT_A_PLACE.has(chip.trim().toLowerCase()))
    .map((chip) => chip.trim());
  let onsite = [NO_ONSITE_LOCATION];
  if (wantsOffice) onsite = chips.length ? unique(chips) : unique([...countryNames(countries), ...regions.flatMap((region) => region.aliases)]);
  return {
    onsite_locations: onsite,
    remote_countries: countries,
    remote_regions: unique(regions.flatMap((region) => region.labels)),
  };
}

/**
 * Toggle one work-setup value. "Remote (anywhere)" and the regional remotes
 * exclude each other: anywhere already contains every region, so keeping both
 * on would show a narrowing that does nothing.
 *
 * @template {string} T
 * @param {readonly T[]} current
 * @param {T} value
 * @returns {T[]}
 */
export function toggleWorkSetupValue(current, value) {
  if (current.includes(value)) return current.filter((item) => item !== value);
  if (value === "remote") return [...current.filter((item) => !isRegionSetup(item)), value];
  if (isRegionSetup(value)) return [...current.filter((item) => item !== "remote"), value];
  return [...current, value];
}
