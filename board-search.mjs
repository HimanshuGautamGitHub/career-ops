#!/usr/bin/env node
// @ts-check
// board-search.mjs — a user-triggered, low-volume look at the candidate's own
// signed-in job boards.
//
// Fork-owned (config/local-paths.txt). Design: docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11.
//
//   jobs   one results page per query on LinkedIn, Indeed or Naukri; new
//          postings go to the pipeline inbox through scan.mjs's own write path
//          (deduped against pipeline, tracker and scan-history; portals.yml
//          filters and the blacklist apply).
//   posts  LinkedIn "we're hiring" posts; each poster becomes an outreach lead
//          scored by outreach/run.mjs processLeads, and a strong match queues
//          a draft connection note for the candidate to edit and send.
//
// Read-only on the boards (board-search/runner.mjs says exactly what the
// browser does). Only runs for a board the candidate enabled in
// config/outreach.yml AND connected with `authorized-session.mjs login`.
// Never schedules itself, never sends, connects, applies or submits.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot, getProfilePath } from './path-resolver.mjs';
import { isEnabled, sessionFile, sessionStatus } from './authorized-session.mjs';
import { cleanText } from './outreach/leads.mjs';
import { buildTargeting } from './outreach/match.mjs';
import { processLeads } from './outreach/run.mjs';
import { BoardSearchError, LIMITS, uniqueByUrl } from './board-search/common.mjs';
import { resolveHost } from './board-search/indeed.mjs';
import { BOARD_MODULES, runBoardSearch } from './board-search/runner.mjs';
import { admitToPipeline } from './board-search/pipeline.mjs';
import { claimRun } from './board-search/rate-limit.mjs';
import { enqueue as inboxEnqueue } from './board-search/inbox.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { loadYaml } from './lib/yaml-document.mjs';

const USAGE = `Usage:
  node board-search.mjs jobs  --board linkedin|indeed|naukri [--query "..."]... [--limit N] [--dry-run] [--json]
      One results page per query (max ${LIMITS.maxQueries}); new postings go to your pipeline inbox.
  node board-search.mjs posts --board linkedin [--query "..."]... [--limit N] [--dry-run] [--json]
      LinkedIn "we're hiring" posts, newest first; strong matches queue a draft
      connection note in your inbox (you edit and send it yourself).

Default queries: the first ${LIMITS.maxQueries} of target_roles.primary in config/profile.yml
("hiring <role>" for posts). --limit caps items per query (1-${LIMITS.maxItemsPerQuery}, default ${LIMITS.maxItemsPerQuery}).
--dry-run reads the boards but writes nothing.

Requires, per board: authorized_sessions.boards: [<board>] in config/outreach.yml
and a session saved with: node authorized-session.mjs login <board>
Read-only: never clicks, applies, connects, messages or submits. A login wall
or CAPTCHA stops the run (code "checkpoint").
At most one run per board every ${Math.round(LIMITS.minRunIntervalMs / 60_000)} minutes and ${LIMITS.maxRunsPerBoardPerDay} per board per day
(dry runs included: they open the board too); otherwise code "rate-limited".`;

const VALUE_FLAGS = new Set(['--board', '--query', '--limit']);
const BOOL_FLAGS = new Set(['--dry-run', '--json', '--help', '-h']);

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {{mode?: string, board?: string, queries: string[], limit?: string, dryRun: boolean, json: boolean, help: boolean}} */
  const out = { queries: [], dryRun: false, json: false, help: false };
  const set = (flag, value) => {
    if (flag === '--query') out.queries.push(value);
    else if (flag === '--board') out.board = value;
    else out.limit = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0 && VALUE_FLAGS.has(a.slice(0, eq))) { set(a.slice(0, eq), a.slice(eq + 1)); continue; }
    if (VALUE_FLAGS.has(a)) {
      if (i + 1 >= argv.length) throw new BoardSearchError('usage', `${a} needs a value`);
      set(a, argv[++i]);
    } else if (BOOL_FLAGS.has(a)) {
      if (a === '--dry-run') out.dryRun = true;
      else if (a === '--json') out.json = true;
      else out.help = true;
    } else if (a.startsWith('-')) throw new BoardSearchError('usage', `unknown flag ${a}`);
    else if (!out.mode) out.mode = a;
    else throw new BoardSearchError('usage', `unexpected argument "${cleanText(a, 40)}"`);
  }
  return out;
}

function loadYamlFile(file) {
  if (!existsSync(file)) return null;
  return loadYaml(readFileSync(file, 'utf-8')) || null;
}

/** @param {any} profile @param {'jobs'|'posts'} mode */
export function defaultQueries(profile, mode) {
  const primary = profile?.target_roles?.primary;
  const roles = (Array.isArray(primary) ? primary : []).filter((r) => typeof r === 'string' && r.trim()).slice(0, LIMITS.maxQueries);
  return roles.map((r) => (mode === 'posts' ? `hiring ${r.trim()}` : r.trim()));
}

/** @param {string[]} raw */
function cleanQueries(raw) {
  const out = [];
  for (const q of raw) {
    const c = cleanText(q, LIMITS.maxQueryChars);
    if (!c) throw new BoardSearchError('usage', '--query cannot be empty');
    if (!out.includes(c)) out.push(c);
  }
  if (out.length > LIMITS.maxQueries) throw new BoardSearchError('usage', `at most ${LIMITS.maxQueries} queries per run (got ${out.length})`);
  return out;
}

/** @param {string|undefined} raw */
function parseLimit(raw) {
  if (raw == null) return LIMITS.maxItemsPerQuery;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > LIMITS.maxItemsPerQuery) throw new BoardSearchError('usage', `--limit must be a whole number 1-${LIMITS.maxItemsPerQuery}`);
  return n;
}

/**
 * Check everything that does not need a browser, in the order the errors are
 * reported: usage, unsupported, not-enabled, not-connected. The run-rate check
 * (rate-limited) comes after, in main(), right before the browser launches.
 * @param {ReturnType<typeof parseArgs>} args
 */
function prepare(args) {
  if (args.mode !== 'jobs' && args.mode !== 'posts') throw new BoardSearchError('usage', args.mode ? `unknown command "${cleanText(args.mode, 20)}" (jobs or posts)` : 'missing command (jobs or posts)');
  const mode = /** @type {'jobs'|'posts'} */ (args.mode);
  if (!args.board) throw new BoardSearchError('usage', `--board is required (${Object.keys(BOARD_MODULES).join(', ')})`);
  const board = args.board.trim().toLowerCase();
  if (!Object.hasOwn(BOARD_MODULES, board)) throw new BoardSearchError('usage', `unknown board "${cleanText(args.board, 20)}" (${Object.keys(BOARD_MODULES).join(', ')})`);
  const limit = parseLimit(args.limit);
  let queries = cleanQueries(args.queries);
  if (mode === 'posts' && !BOARD_MODULES[board].BOARD.supportsPosts) throw new BoardSearchError('unsupported', `posts search is LinkedIn only; ${board} has no hiring-post search`);

  const root = getDataRoot();
  const config = loadYamlFile(join(root, 'config', 'outreach.yml')) || {};
  if (!isEnabled(config, board)) {
    throw new BoardSearchError('not-enabled', `${board} is not enabled. Opt in by adding it to authorized_sessions.boards in config/outreach.yml (automated use of a logged-in account can get it restricted).`);
  }
  const status = sessionStatus(root, board);
  if (!status.connected) {
    const why = !status.exists ? '' : status.unreadable ? ' (the saved session could not be read)' : status.expired ? ' (the saved session expired)' : ' (the saved session is not signed in)';
    throw new BoardSearchError('not-connected', `${board} is not connected${why}. Connect it: node authorized-session.mjs login ${board}`);
  }
  const indeedHost = board === 'indeed' ? resolveHost(config?.board_search?.indeed_host) : undefined;
  if (indeedHost === null) throw new BoardSearchError('usage', 'board_search.indeed_host in config/outreach.yml is not a recognised Indeed host (e.g. in.indeed.com)');

  const profile = loadYamlFile(getProfilePath(root));
  if (!queries.length) {
    queries = defaultQueries(profile, mode);
    if (!queries.length) throw new BoardSearchError('usage', 'no queries: pass --query "..." or set target_roles.primary in config/profile.yml');
  }
  if (mode === 'posts' && !profile) throw new BoardSearchError('usage', `posts needs your profile at ${getProfilePath(root)} to score leads; run career-ops onboarding first`);
  return { mode, board, limit, queries, root, config, profile, indeedHost, storageStatePath: sessionFile(root, board) };
}

async function runJobs(ctx, deps, dryRun) {
  const { pages, warnings } = await runBoardSearch({ ...ctx, playwright: deps.playwright, sleep: deps.sleep, random: deps.random, settleMs: deps.settleMs });
  const found = uniqueByUrl(pages.flatMap((p) => p.items));
  const admitted = await admitToPipeline(found, { source: BOARD_MODULES[ctx.board].BOARD.source, dryRun });
  return {
    board: ctx.board,
    mode: 'jobs',
    queries: ctx.queries,
    found: found.length,
    added: admitted.added,
    duplicates: admitted.duplicates,
    filtered: admitted.filtered,
    items: admitted.items.map(({ title, company, location, url, added, reason }) => ({ title, company, location, url, added, reason })),
    warnings: [...warnings, ...admitted.warnings],
    dryRun,
  };
}

async function runPosts(ctx, deps, dryRun) {
  const { pages, warnings } = await runBoardSearch({ ...ctx, playwright: deps.playwright, sleep: deps.sleep, random: deps.random, settleMs: deps.settleMs });
  const raws = uniqueByUrl(pages.flatMap((p) => p.items));
  const result = await processLeads(raws, {
    source: 'linkedin-posts',
    storePath: join(ctx.root, 'data', 'leads.jsonl'),
    targeting: buildTargeting(ctx.profile, ctx.config),
    profile: ctx.profile,
    config: ctx.config,
    enqueue: deps.enqueue,
    dryRun,
  });
  const leads = result.added.map((r) => ({ id: r.id, name: r.name, company: r.company, title: r.title, score: r.score, queued: r.action !== 'none' }));
  return {
    board: 'linkedin',
    mode: 'posts',
    queries: ctx.queries,
    found: raws.length,
    queued: leads.filter((l) => l.queued).length,
    skipped: result.skipped,
    invalid: result.invalid.length,
    leads,
    warnings: [
      ...warnings,
      ...(result.invalid.length ? [`${result.invalid.length} post(s) skipped: ${[...new Set(result.invalid.map((i) => i.error))].join('; ')}`] : []),
      ...result.errors.map((e) => `not queued (will retry next run): ${e.company}: ${e.error}`),
    ],
    dryRun,
  };
}

function humanSummary(r, write) {
  const pre = r.dryRun ? '[dry-run] ' : '';
  if (r.mode === 'jobs') {
    write(`${pre}${r.board}: ${r.found} found, ${r.added} ${r.dryRun ? 'would be ' : ''}added to the pipeline, ${r.duplicates} already known${r.filtered ? `, ${r.filtered} filtered` : ''}.`);
    for (const it of r.items) write(`  ${it.added ? '+' : ' '} ${it.title} — ${it.company || '?'}${it.location ? ` (${it.location})` : ''}  ${it.url}`);
    if (r.added && !r.dryRun) write('Run /career-ops pipeline to evaluate them.');
  } else {
    write(`${pre}linkedin posts: ${r.found} found, ${r.queued} ${r.dryRun ? 'would be ' : ''}queued, ${r.skipped} already seen, ${r.invalid} invalid.`);
    for (const l of r.leads) write(`  ${l.id}  ${Number(l.score).toFixed(1)}/5  ${l.queued ? 'queued ' : '       '} ${l.company}: ${l.name || '(company)'}${l.title ? ` — ${l.title}` : ''}`);
  }
  for (const w of r.warnings) write(`  note: ${w}`);
}

/**
 * @param {string[]} argv
 * @param {{playwright?: any, sleep?: (ms: number) => Promise<unknown>, random?: () => number, settleMs?: number,
 *          enqueue?: (item: any) => unknown, stdout?: (s: string) => void, stderr?: (s: string) => void,
 *          now?: () => Date}} [deps]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, deps = {}) {
  const stdout = deps.stdout || ((s) => process.stdout.write(`${s}\n`));
  const stderr = deps.stderr || ((s) => process.stderr.write(`${s}\n`));
  const json = argv.includes('--json');
  try {
    const args = parseArgs(argv);
    if (args.help) { stdout(USAGE); return 0; }
    const ctx = prepare(args);
    // Counted before the browser launches: a run that crashes still loaded the board.
    await claimRun(ctx.root, ctx.board, { now: deps.now ? deps.now() : new Date() });
    const run = ctx.mode === 'jobs' ? runJobs : runPosts;
    const result = await run(ctx, { ...deps, enqueue: deps.enqueue || inboxEnqueue }, args.dryRun);
    if (json) {
      const { dryRun: _dryRun, ...out } = result;
      stdout(JSON.stringify(out));
    } else humanSummary(result, stdout);
    return 0;
  } catch (err) {
    const code = err instanceof BoardSearchError ? err.code : 'failed';
    const message = err instanceof Error ? err.message : String(err);
    const nextAllowedAt = err instanceof BoardSearchError ? err.nextAllowedAt : undefined;
    if (json) stdout(JSON.stringify({ error: { code, message, ...(nextAllowedAt ? { nextAllowedAt } : {}) } }));
    else {
      stderr(`board-search: ${message}`);
      if (code === 'usage') stderr(`\n${USAGE}`);
    }
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
