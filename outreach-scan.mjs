#!/usr/bin/env node
// @ts-check
// outreach-scan.mjs — find decision-makers hiring for roles like yours, score
// them against your profile, and queue a draft connection note for YOU to
// review and send. Fork-owned (config/local-paths.txt); design
// docs/designs/LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11.
//
// Never sends, connects, logs in or fetches anything. Zero network.

import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadYaml as parseYaml } from './lib/yaml-document.mjs';
import { getDataRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';
import { parseContacts } from './contacts.mjs';
import { readLeads } from './outreach/leads.mjs';
import { buildTargeting } from './outreach/match.mjs';
import { parsePostedLead, trackerLeads } from './outreach/sources.mjs';
import { processLeads, DEFAULT_THRESHOLD } from './outreach/run.mjs';
import { LINKEDIN_LIMIT } from './outreach/draft.mjs';

const CODE_ROOT = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TRACKER_MIN = 4.0;

const USAGE = `Usage:
  node outreach-scan.mjs add  [--name N] [--title T] [--company C] [--url U] [--role R]
                              [--text "post body" | --from-file post.txt] [--dry-run] [--json]
      Score one pasted "we're hiring" post. A strong match queues a draft
      connection note in your inbox (you edit and send it yourself).
  node outreach-scan.mjs run  [--dry-run] [--json]
      Tracker source: strong-fit Evaluated roles with no saved contact get a
      "find the decision-maker" nudge (/career-ops contacto <report#>).
  node outreach-scan.mjs list [--min-score N] [--json]
  node outreach-scan.mjs draft <lead-id>
  node outreach-scan.mjs --help

Config (optional): config/outreach.yml
  threshold: 3.5            # 0-5 score that queues an item
  tracker_min_score: 4.0    # evaluation score a tracker role needs
  linkedin_premium: false   # true = 300-char notes instead of 200
  personas: [founder, ceo, hr-head, recruiter, hiring-manager]`;

const VALUE_FLAGS = new Set(['--name', '--title', '--company', '--url', '--role', '--text', '--from-file', '--min-score']);
const BOOL_FLAGS = new Set(['--dry-run', '--json', '--help', '-h']);

class UsageError extends Error {}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string|boolean>} */
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    // `--flag=value` as ONE token: how the web app passes untrusted values, so
    // a value can never be read as a flag of its own (see enqueue below).
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 2 && VALUE_FLAGS.has(a.slice(0, eq))) {
      flags[a.slice(0, eq)] = a.slice(eq + 1);
      continue;
    }
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
      flags[a] = argv[++i];
    } else if (BOOL_FLAGS.has(a)) flags[a] = true;
    else if (a.startsWith('-')) throw new UsageError(`unknown flag ${a}`);
    else positional.push(a);
  }
  return { flags, positional };
}

function loadYaml(file) {
  if (!existsSync(file)) return null;
  return parseYaml(readFileSync(file, 'utf-8')) || null;
}

function context() {
  const root = getDataRoot();
  const profile = loadYaml(getProfilePath(root));
  if (!profile) throw new UsageError(`no profile at ${getProfilePath(root)} — run career-ops onboarding first`);
  const config = loadYaml(join(root, 'config', 'outreach.yml')) || {};
  return { root, profile, config, storePath: join(root, 'data', 'leads.jsonl'), targeting: buildTargeting(profile, config) };
}

/** Queue through agent-inbox.mjs's public CLI — never its internals. */
function enqueue(item) {
  const script = join(CODE_ROOT, 'agent-inbox.mjs');
  const args = item.kind === 'message'
    // Values travel as single `--flag=value` tokens: agent-inbox scans all of
    // argv for flags, so a separate value token shaped like `--note=...`
    // (from an untrusted post) would otherwise be read as a flag of its own.
    ? ['enqueue', '--category=message', '--sink=linkedin', '--producer=outreach', `--ref=${item.ref}`, `--note=${item.note}`, item.headline]
    : ['add', item.text];
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf-8', env: process.env, timeout: 30000 });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `agent-inbox exited ${r.status}`).trim());
}

function report(result, { json, dryRun }) {
  if (json) { console.log(JSON.stringify(result, null, 2)); return; }
  const queued = result.added.filter((r) => r.action !== 'none');
  console.log(`${dryRun ? '[dry-run] ' : ''}${result.added.length} new lead(s), skipped ${result.skipped} already seen, ${result.invalid.length} invalid, ${queued.length} ${dryRun ? 'would be ' : ''}queued.`);
  for (const r of result.added) {
    const who = r.kind === 'person' ? `${r.name} (${r.title || '—'})` : r.title || 'role';
    console.log(`  ${r.id}  ${r.score.toFixed(1)}/5  ${r.action.padEnd(7)} ${r.company}: ${who}`);
    if (dryRun && r.draft) console.log(`      draft: ${r.draft}`);
  }
  for (const i of result.invalid) console.error(`  invalid: ${i.error}`);
  for (const e of result.errors) console.error(`  not queued (will retry next run): ${e.company}: ${e.error}`);
}

async function cmdAdd(flags) {
  const ctx = context();
  const pasted = flags['--from-file'] ? readFileSync(String(flags['--from-file']), 'utf-8') : '';
  /** @type {Record<string, string>} */
  const overrides = {};
  for (const k of ['name', 'title', 'company', 'url', 'role', 'text']) if (typeof flags[`--${k}`] === 'string') overrides[k] = /** @type {string} */ (flags[`--${k}`]);
  const raw = parsePostedLead(pasted, overrides);
  const dryRun = Boolean(flags['--dry-run']);
  const result = await processLeads([raw], { source: 'manual', ...ctx, enqueue, dryRun });
  report(result, { json: Boolean(flags['--json']), dryRun });
  return result.invalid.length || result.errors.length ? 1 : 0;
}

async function cmdRun(flags) {
  const ctx = context();
  const trackerPath = resolveTrackerPath(ctx.root);
  const trackerText = existsSync(trackerPath) ? readFileSync(trackerPath, 'utf-8') : '';
  const contactsPath = join(ctx.root, 'data', 'contacts.tsv');
  const contacts = existsSync(contactsPath) ? parseContacts(readFileSync(contactsPath, 'utf-8')).contacts : [];
  const minScore = Number(ctx.config.tracker_min_score ?? DEFAULT_TRACKER_MIN);
  const raws = trackerLeads({ trackerText, contacts, minScore });
  const dryRun = Boolean(flags['--dry-run']);
  const result = await processLeads(raws, { source: 'tracker', ...ctx, enqueue, dryRun });
  report(result, { json: Boolean(flags['--json']), dryRun });
  return result.errors.length ? 1 : 0;
}

function storeLeads() {
  const { leads, corrupt } = readLeads(join(getDataRoot(), 'data', 'leads.jsonl'));
  if (corrupt) console.error(`warning: skipped ${corrupt} unreadable line(s) in data/leads.jsonl`);
  return leads;
}

/** 200 free / 300 Premium, from config/outreach.yml `linkedin_premium` (strictly true). */
function noteLimit() {
  try {
    const config = loadYaml(join(getDataRoot(), 'config', 'outreach.yml')) || {};
    return config.linkedin_premium === true ? LINKEDIN_LIMIT.premium : LINKEDIN_LIMIT.free;
  } catch (err) {
    console.error(`warning: config/outreach.yml unreadable (${err instanceof Error ? err.message : String(err)}); using the ${LINKEDIN_LIMIT.free}-character limit`);
    return LINKEDIN_LIMIT.free;
  }
}

function cmdList(flags) {
  const min = flags['--min-score'] != null ? Number(flags['--min-score']) : -Infinity;
  if (Number.isNaN(min)) throw new UsageError('--min-score needs a number');
  const rows = storeLeads().filter((l) => l.score >= min).sort((a, b) => b.score - a.score);
  if (flags['--json']) {
    // Additive: each row carries the note limit the draft was written for, so a
    // UI can count characters without re-reading config/outreach.yml itself.
    const charLimit = noteLimit();
    console.log(JSON.stringify(rows.map((r) => ({ ...r, charLimit })), null, 2));
    return 0;
  }
  if (!rows.length) { console.log('No leads yet. Add one: node outreach-scan.mjs add --from-file post.txt'); return 0; }
  for (const r of rows) console.log(`${r.id}  ${Number(r.score).toFixed(1)}/5  ${String(r.action).padEnd(7)} ${r.company}: ${r.kind === 'person' ? r.name : r.title}`);
  return 0;
}

function cmdDraft(positional) {
  const id = positional[1];
  if (!id) throw new UsageError('draft needs a lead id (see `list`)');
  const lead = storeLeads().find((l) => l.id === id);
  if (!lead) { console.error(`no lead ${id}`); return 1; }
  if (!lead.draft) { console.error(`${id} has no draft (${lead.kind === 'person' ? 'nothing grounded fit the limit' : 'company lead, no person yet'}). Try /career-ops contacto.`); return 1; }
  console.log(lead.draft);
  console.log(`\n(${lead.draft.length} chars) sources: ${lead.draftSources.join(', ')}`);
  console.log('Review and edit before sending. You send it on LinkedIn yourself.');
  return 0;
}

async function main(argv) {
  const { flags, positional } = parseArgs(argv);
  if (flags['--help'] || flags['-h']) { console.log(USAGE); return 0; }
  switch (positional[0]) {
    case 'add': return cmdAdd(flags);
    case 'run': return cmdRun(flags);
    case 'list': return cmdList(flags);
    case 'draft': return cmdDraft(positional);
    default: throw new UsageError(positional[0] ? `unknown command ${positional[0]}` : 'missing command');
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(`outreach-scan: ${err instanceof Error ? err.message : String(err)}`);
    if (err instanceof UsageError) console.error(`\n${USAGE}`);
    process.exit(1);
  },
);
