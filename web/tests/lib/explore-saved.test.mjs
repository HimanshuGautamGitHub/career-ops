// Explore's saved filters: a Save keeps the filters across reloads and
// restarts in data/explore-filters.json, and never writes portals.yml.
//
// Run:  node --experimental-strip-types --test tests/lib/explore-saved.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "../helpers/web-ts-alias-loader.mjs";

const {
  SAVED_FILTERS_LABEL,
  applySavedExploreFilters,
  clearSavedExploreFilters,
  readSavedExploreFilters,
  savedExploreFiltersPath,
  writeSavedExploreFilters,
} = await import("../../src/lib/core/explore-saved.ts");
const { DEFAULT_FILTERS } = await import("../../src/lib/explore.ts");

function withRoot(fn) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "career-ops-explore-saved-")));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const SEED = { filters: { ...DEFAULT_FILTERS, positive: ["from portals"] }, seededFrom: ["portals.yml"] };

test("no saved file reads as null and leaves the seed alone", () => {
  withRoot((root) => {
    assert.equal(readSavedExploreFilters(root), null);
    assert.equal(applySavedExploreFilters(SEED, root), SEED);
  });
});

test("saved filters survive a round trip and replace the seed", () => {
  withRoot((root) => {
    const filters = {
      ...DEFAULT_FILTERS,
      positive: ["product manager"],
      allow: ["Portland, OR"],
      sinceDays: 14,
      ats: ["lever"],
      roleType: ["staff"],
      workSetup: ["remote-india"],
    };
    writeSavedExploreFilters(filters, root);
    assert.deepEqual(readSavedExploreFilters(root), filters);
    assert.deepEqual(applySavedExploreFilters(SEED, root), { filters, seededFrom: [SAVED_FILTERS_LABEL] });
  });
});

test("the file lives under data/ in the data root, and portals.yml is untouched", () => {
  withRoot((root) => {
    writeFileSync(path.join(root, "portals.yml"), "title_filter:\n  positive: [keep]\n");
    writeSavedExploreFilters({ positive: ["other"] }, root);
    assert.equal(savedExploreFiltersPath(root), path.join(root, "data", "explore-filters.json"));
    assert.equal(readFileSync(path.join(root, "portals.yml"), "utf8"), "title_filter:\n  positive: [keep]\n");
    assert.equal(JSON.parse(readFileSync(savedExploreFiltersPath(root), "utf8")).version, 1);
  });
});

test("unknown and out-of-range values are cleaned on write", () => {
  withRoot((root) => {
    const saved = writeSavedExploreFilters(
      { positive: ["a", "A", "  "], sinceDays: 9999, ats: ["nope"], roleType: ["wizard"], workSetup: ["remote", "moon"], extra: 1 },
      root,
    );
    assert.deepEqual(saved.positive, ["a"]);
    assert.equal(saved.sinceDays, 60);
    assert.deepEqual(saved.ats, DEFAULT_FILTERS.ats);
    assert.equal(saved.roleType, undefined);
    assert.deepEqual(saved.workSetup, ["remote"]);
    assert.equal("extra" in saved, false);
  });
});

test("a non-object is refused", () => {
  withRoot((root) => {
    assert.throws(() => writeSavedExploreFilters(null, root), /filters must be an object/);
    assert.throws(() => writeSavedExploreFilters(["x"], root), /filters must be an object/);
    assert.equal(existsSync(savedExploreFiltersPath(root)), false);
  });
});

test("clearing removes the file and reports whether one was there", () => {
  withRoot((root) => {
    writeSavedExploreFilters({ positive: ["x"] }, root);
    assert.equal(clearSavedExploreFilters(root), true);
    assert.equal(clearSavedExploreFilters(root), false);
    assert.equal(readSavedExploreFilters(root), null);
  });
});

test("a damaged file throws on read but never blocks the page seed", () => {
  withRoot((root) => {
    mkdirSync(path.join(root, "data"));
    writeFileSync(savedExploreFiltersPath(root), "{ not json");
    assert.throws(() => readSavedExploreFilters(root));
    assert.equal(applySavedExploreFilters(SEED, root), SEED);
  });
});
