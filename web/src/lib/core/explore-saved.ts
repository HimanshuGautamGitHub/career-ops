import fs from "node:fs";
import path from "node:path";
import { careerOpsRoot } from "@/lib/career-ops";
import { DEFAULT_FILTERS, parseExplorePatch, type ExploreFilters } from "@/lib/explore";
import { readJsonFile } from "@/lib/json-file.mjs";
import { atomicWrite } from "./safe-write";

/**
 * Explore's saved filters: one JSON file in the data root, so a search the user
 * set up survives a reload and a restart.
 *
 * It is a file of its own, NOT a write into portals.yml. portals.yml drives
 * every scan (CLI, scheduled, Explore's seed), so saving an ad-hoc search there
 * would change what all of them use. This file only replaces the seed Explore
 * starts from.
 */
export const SAVED_FILTERS_LABEL = "saved filters";

type ExploreSeed = { filters: ExploreFilters; seededFrom: string[] };

export function savedExploreFiltersPath(root: string = careerOpsRoot()): string {
  return path.join(root, "data", "explore-filters.json");
}

/** Clean an untrusted filter object into the ExploreFilters contract. */
export function cleanExploreFilters(raw: unknown): ExploreFilters | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return parseExplorePatch(raw as Record<string, unknown>, { ...DEFAULT_FILTERS, ats: [...DEFAULT_FILTERS.ats] });
}

/** The saved filters, or null when none are saved. A file that exists but
 *  cannot be read or parsed throws: a damaged user file is reported, not
 *  silently replaced by defaults. */
export function readSavedExploreFilters(root: string = careerOpsRoot()): ExploreFilters | null {
  const doc = readJsonFile(savedExploreFiltersPath(root), null) as { filters?: unknown } | null;
  return doc ? cleanExploreFilters(doc.filters) : null;
}

export function writeSavedExploreFilters(raw: unknown, root: string = careerOpsRoot()): ExploreFilters {
  const filters = cleanExploreFilters(raw);
  if (!filters) throw new Error("filters must be an object");
  const file = savedExploreFiltersPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWrite(file, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), filters }, null, 2) + "\n");
  return filters;
}

/** Remove the saved filters. Returns whether a file was there. */
export function clearSavedExploreFilters(root: string = careerOpsRoot()): boolean {
  try {
    fs.unlinkSync(savedExploreFiltersPath(root));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Saved filters replace the portals.yml / profile.yml seed when present. An
 *  unreadable file leaves the seed as it was, so the page still opens. */
export function applySavedExploreFilters(seed: ExploreSeed, root: string = careerOpsRoot()): ExploreSeed {
  let saved: ExploreFilters | null = null;
  try {
    saved = readSavedExploreFilters(root);
  } catch {
    return seed;
  }
  return saved ? { filters: saved, seededFrom: [SAVED_FILTERS_LABEL] } : seed;
}
