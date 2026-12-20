// @ts-check
// board-search/pipeline.mjs — hand found postings to the pipeline through the
// SAME write path every other non-scan writer uses.
//
// Fork-owned (config/local-paths.txt). Nothing here formats pipeline.md or
// scan-history.tsv itself:
//   - lib/admission-gate.mjs createAdmissionGate decides admission with the
//     scanner's own rules: seen in scan-history / pipeline / tracker (normalized
//     URLs, recheck window honored), data/blacklist.md, and portals.yml's
//     title_filter and location_filter;
//   - scan.mjs appendToPipeline writes the admitted rows (locked, re-deduped
//     under the lock) and appendToScanHistory records them so the next scan
//     and the next board search both see them as known.
// scan.mjs resolves its paths from the data root when it first loads, so it is
// imported lazily, after the CLI has settled the environment.

import { existsSync, readFileSync } from 'node:fs';

/**
 * @param {{title: string, company: string, location: string, url: string}[]} items  unique by URL
 * @param {{source: string, dryRun?: boolean}} opts
 * @returns {Promise<{items: (typeof items[number] & {added: boolean, reason: 'added'|'duplicate'|'filtered'})[], added: number, duplicates: number, filtered: number, warnings: string[]}>}
 */
export async function admitToPipeline(items, { source, dryRun = false }) {
  const scan = await import('../scan.mjs');
  const { createAdmissionGate } = await import('../lib/admission-gate.mjs');
  const { loadYaml } = await import('../lib/yaml-document.mjs');
  const { localToday } = await import('../lib/local-today.mjs');

  let config = {};
  if (existsSync(scan.PORTALS_PATH)) {
    try {
      config = loadYaml(readFileSync(scan.PORTALS_PATH, 'utf8')) || {};
    } catch (err) {
      throw new Error(`could not read portals.yml (${err instanceof Error ? err.message : String(err)}); fix it and run again`);
    }
  }
  const gate = createAdmissionGate({ config });
  const offers = items.map((it) => ({ ...it, source }));
  const { admitted, skipped } = gate.partition(offers);
  const admittedUrls = new Set(admitted.map((o) => o.url));
  const filteredUrls = new Set([...skipped.blacklisted, ...skipped.title, ...skipped.location].map((o) => o.url));
  const filtered = skipped.blacklisted.length + skipped.title.length + skipped.location.length;
  const warnings = [];
  if (filtered) warnings.push(`${filtered} posting(s) left out by your portals.yml title/location filter or data/blacklist.md`);

  let added = admitted.length;
  if (!dryRun && admitted.length) {
    added = await scan.appendToPipeline(admitted, { pipelinePath: scan.PIPELINE_PATH });
    if (added !== admitted.length) warnings.push(`${admitted.length - added} posting(s) were already in the pipeline when it was written`);
    try {
      await scan.appendToScanHistory(admitted, localToday(), 'added');
    } catch (err) {
      warnings.push(`pipeline written, but scan-history was not updated: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return {
    items: items.map((it) => {
      const added = admittedUrls.has(it.url);
      // 'filtered' = left out by portals.yml filters or the blacklist; anything
      // else not admitted was already known (pipeline, tracker, scan-history).
      const reason = added ? 'added' : filteredUrls.has(it.url) ? 'filtered' : 'duplicate';
      return { ...it, added, reason };
    }),
    added,
    duplicates: skipped.seen.length,
    filtered,
    warnings,
  };
}
