// "Remote (India)" / "Remote (Europe)": remote AND located in the region. The
// location allow list is OR, so it cannot say that; the fold emits the
// scanner's workplace_policy instead. These cases run the folded filters
// through the scanner's own location filter.
//
// Run:  node --experimental-strip-types --test tests/lib/explore-remote-region.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLocationFilter } from "../../../scan.mjs";
import { expandFiltersForScan } from "../../src/lib/explore-expand.mjs";
import {
  NO_ONSITE_LOCATION,
  REMOTE_REGION_SETUPS,
  REMOTE_REGIONS,
  remoteRegionPolicy,
  toggleWorkSetupValue,
} from "../../src/lib/explore-remote-region.mjs";

/** The location filter both scan paths build: folded allow list + region policy. */
function locationFilterFor(filters) {
  const expanded = expandFiltersForScan(filters);
  const passes = buildLocationFilter({ allow: expanded.allow, workplace_policy: remoteRegionPolicy(filters) });
  return (location, title = "Product Manager", offer = {}) => passes(location, "", title, offer);
}

test("Remote (India) keeps remote roles in India and drops the rest", () => {
  const passes = locationFilterFor({ workSetup: ["remote-india"] });
  for (const location of ["Remote - India", "Remote, India", "India (Remote)", "Remote (Worldwide)", "Remote - APAC"]) {
    assert.equal(passes(location), true, location);
  }
  for (const location of ["Remote - US", "Remote - Germany", "Bengaluru, India", "Hybrid - Bengaluru, India", "Berlin, Germany", "Remote"]) {
    assert.equal(passes(location), false, location);
  }
});

test("Remote (India) keeps a remote-flagged role whose location is only the country", () => {
  const passes = locationFilterFor({ workSetup: ["remote-india"] });
  assert.equal(passes("India", "Product Manager", { isRemote: true }), true);
  assert.equal(passes("Germany", "Product Manager", { isRemote: true }), false);
});

test("Remote (Europe) covers its countries, not only the word Europe", () => {
  const passes = locationFilterFor({ workSetup: ["remote-europe"] });
  for (const location of ["Remote - Germany", "Remote, Poland", "Remote - UK", "Remote - Europe", "Remote, EMEA", "Remote (Worldwide)"]) {
    assert.equal(passes(location), true, location);
  }
  for (const location of ["Remote - US", "Remote - India", "Berlin, Germany", "London, UK", "Remote"]) {
    assert.equal(passes(location), false, location);
  }
});

test("two regions together accept either", () => {
  const passes = locationFilterFor({ workSetup: ["remote-india", "remote-europe"] });
  assert.equal(passes("Remote - India"), true);
  assert.equal(passes("Remote - Germany"), true);
  assert.equal(passes("Remote - US"), false);
});

test("with Hybrid or In-office, the location chips are the office places", () => {
  const passes = locationFilterFor({ allow: ["Bengaluru", "Remote"], workSetup: ["remote-india", "onsite"] });
  assert.equal(passes("Bengaluru, India"), true);
  assert.equal(passes("Remote - India"), true);
  assert.equal(passes("Mumbai, India"), false);
  assert.equal(passes("Remote - US"), false);
  assert.deepEqual(remoteRegionPolicy({ allow: ["Bengaluru", "Remote"], workSetup: ["remote-india", "onsite"] }).onsite_locations, ["Bengaluru"]);
});

test("with Hybrid or In-office and no chips, offices anywhere in the region pass", () => {
  const passes = locationFilterFor({ workSetup: ["remote-india", "hybrid"] });
  assert.equal(passes("Hybrid - Bengaluru, India"), true);
  assert.equal(passes("Berlin, Germany"), false);
});

test("no regional remote, or Remote (anywhere) too, means no policy", () => {
  assert.equal(remoteRegionPolicy({ workSetup: ["remote"] }), undefined);
  assert.equal(remoteRegionPolicy({ workSetup: ["hybrid", "onsite"] }), undefined);
  assert.equal(remoteRegionPolicy({ workSetup: ["remote", "remote-india"] }), undefined);
  assert.equal(remoteRegionPolicy({}), undefined);
  assert.equal(remoteRegionPolicy(null), undefined);
});

test("a remote-only regional policy names no real office location", () => {
  const policy = remoteRegionPolicy({ allow: ["Bengaluru"], workSetup: ["remote-india"] });
  assert.deepEqual(policy.onsite_locations, [NO_ONSITE_LOCATION]);
  assert.deepEqual(policy.remote_countries, ["IN"]);
  assert.ok(policy.remote_regions.includes("Worldwide"));
});

test("every region setup has a label, countries and an allow list", () => {
  assert.deepEqual(REMOTE_REGION_SETUPS, ["remote-india", "remote-europe"]);
  for (const id of REMOTE_REGION_SETUPS) {
    assert.ok(REMOTE_REGIONS[id].label.startsWith("Remote ("));
    assert.ok(REMOTE_REGIONS[id].countries.length > 0);
    const allow = expandFiltersForScan({ workSetup: [id] }).allow;
    assert.ok(allow.includes("Remote"));
    assert.ok(!allow.includes("undefined"));
  }
  assert.ok(expandFiltersForScan({ workSetup: ["remote-europe"] }).allow.includes("Germany"));
});

test("Remote (anywhere) and a regional remote exclude each other in the toggle", () => {
  assert.deepEqual(toggleWorkSetupValue(["remote", "hybrid"], "remote-india"), ["hybrid", "remote-india"]);
  assert.deepEqual(toggleWorkSetupValue(["remote-india", "remote-europe"], "remote"), ["remote"]);
  assert.deepEqual(toggleWorkSetupValue(["remote-india"], "remote-europe"), ["remote-india", "remote-europe"]);
  assert.deepEqual(toggleWorkSetupValue(["remote-india"], "remote-india"), []);
  assert.deepEqual(toggleWorkSetupValue([], "hybrid"), ["hybrid"]);
});
