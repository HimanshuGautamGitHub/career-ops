// @ts-check
// outreach/run.mjs — one pipeline for every lead source:
//   normalize → dedup → score → (draft) → queue for the candidate → store.
//
// Nothing here sends, connects or submits. "Queue" means an item in the
// candidate's own approval inbox (agent-inbox.mjs): a MESSAGE item holding a
// draft the candidate edits and sends themselves, or a general nudge to find
// the decision-maker with /career-ops contacto. The enqueue function is
// injected so the CLI can spawn agent-inbox.mjs (its public interface) and
// tests can observe calls without touching the inbox.
//
// Ordering is deliberate: a lead is stored only AFTER its queue item is
// written. A failed enqueue leaves the lead out of the store so the next run
// retries it; a crash between the two costs at most one duplicate inbox item,
// which the candidate can dismiss, never a silently dropped lead.

import { normalizeLead, leadKey, readLeads, appendLeads } from './leads.mjs';
import { scoreLead } from './match.mjs';
import { draftConnection, LINKEDIN_LIMIT } from './draft.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';

export const DEFAULT_THRESHOLD = 3.5;

/**
 * @typedef {{kind: 'message', headline: string, ref: string, note: string, leadId: string}
 *   | {kind: 'general', text: string, leadId: string}} QueueItem
 */

/** Decide what the candidate should see for a lead that cleared the threshold. */
function queueItemFor(lead, scored, draft) {
  if (lead.kind === 'person' && draft.ok) {
    return {
      kind: 'message',
      // Fixed literal first: the headline is a positional CLI argument, so it
      // must never start with a dash whatever the lead's fields say.
      headline: `Outreach: ${lead.company}: ${lead.name} connection note ready (${scored.score}/5) — node outreach-scan.mjs draft ${lead.id}`,
      ref: `${lead.name} @ ${lead.company}`,
      note: draft.text,
      leadId: lead.id,
    };
  }
  const target = lead.ref ? `/career-ops contacto ${lead.ref}` : `/career-ops contacto (company: ${lead.company})`;
  const what = lead.kind === 'person'
    ? `${lead.name} (${lead.title || 'no title'}) at ${lead.company} is a ${scored.score}/5 match, but no grounded draft fit (${draft.reason})`
    : `${lead.company} — ${lead.title || 'role'} (${scored.score}/5) has no saved contact yet`;
  return { kind: 'general', text: `Outreach: ${what}. Find or draft for the decision-maker: ${target}`, leadId: lead.id };
}

/**
 * @param {Record<string, unknown>[]} raws
 * @param {{source: string, storePath: string, targeting: any, profile: any,
 *          config?: {threshold?: number, linkedin_premium?: boolean},
 *          enqueue: (item: QueueItem) => unknown, now?: Date, dryRun?: boolean}} opts
 */
export async function processLeads(raws, opts) {
  // Read-dedup-append must be one critical section: two runs back to back
  // (e.g. after two evaluations) would otherwise both queue the same lead.
  // The same lock agent-inbox.mjs and scan.mjs use. A dry run writes nothing.
  return opts.dryRun ? processUnlocked(raws, opts) : withPipelineLock(opts.storePath, () => processUnlocked(raws, opts));
}

/** @param {Record<string, unknown>[]} raws @param {Parameters<typeof processLeads>[1]} opts */
async function processUnlocked(raws, opts) {
  const { source, storePath, targeting, profile, config = {}, enqueue, now = new Date(), dryRun = false } = opts;
  // Strict types: YAML `threshold:` with no value is null (Number(null) is 0,
  // which would queue everything) and "false" as a string is truthy.
  const threshold = typeof config.threshold === 'number' && Number.isFinite(config.threshold) ? config.threshold : DEFAULT_THRESHOLD;
  const limit = config.linkedin_premium === true ? LINKEDIN_LIMIT.premium : LINKEDIN_LIMIT.free;

  const { leads: existing } = readLeads(storePath);
  const seen = new Set(existing.map((l) => leadKey(l)));
  const result = { added: /** @type {any[]} */ ([]), skipped: 0, invalid: /** @type {any[]} */ ([]), errors: /** @type {any[]} */ ([]) };

  for (const raw of raws) {
    const norm = normalizeLead(raw, { source, now });
    if (!norm.ok) { result.invalid.push({ error: norm.error }); continue; }
    const lead = norm.lead;
    const key = leadKey(lead);
    if (seen.has(key)) { result.skipped++; continue; }
    seen.add(key);

    // A tracker lead already has a full evaluation score; it outranks the
    // keyword heuristic, which only sees a role title.
    const heuristic = scoreLead(lead, targeting);
    const scored = lead.evalScore != null ? { ...heuristic, score: lead.evalScore, signals: ['evaluation'] } : heuristic;
    const draft = draftConnection({ lead, profile, matchedPhrase: scored.matchedPhrase, limit });
    const passes = scored.score >= threshold;
    const item = passes ? queueItemFor(lead, scored, draft) : null;

    const record = {
      ...lead,
      score: scored.score,
      coverage: scored.coverage,
      matchedPhrase: scored.matchedPhrase,
      persona: scored.persona,
      signals: scored.signals,
      action: item ? (item.kind === 'message' ? 'message' : 'nudge') : 'none',
      draft: draft.ok ? draft.text : null,
      draftSources: draft.ok ? draft.sources : [],
      processedAt: now.toISOString(),
    };

    if (dryRun) { result.added.push(record); continue; }
    if (item) {
      try {
        await enqueue(item);
      } catch (err) {
        seen.delete(key);
        result.errors.push({ leadId: lead.id, company: lead.company, error: err instanceof Error ? err.message : String(err) });
        continue;
      }
    }
    appendLeads(storePath, [record]);
    result.added.push(record);
  }
  return result;
}
