// tests/board-search-cli.test.mjs — board-search.mjs end to end against a
// throwaway data root.
//
// The error paths run the real CLI. The browser paths run the real CLI's
// main() in a child process through a small driver that injects a fake
// Playwright serving a fixture, so the real write paths run: scan.mjs
// appendToPipeline / appendToScanHistory for jobs, outreach/run.mjs
// processLeads + the real agent-inbox.mjs for posts. No browser, no network.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { pass, fail, ROOT, rmSync } from './helpers.mjs';
import { inboxArgs } from '../board-search/inbox.mjs';

console.log('\nboard-search.mjs — CLI (end-to-end, fake browser)');

const check = (cond, okMsg, failMsg = okMsg) => (cond ? pass(okMsg) : fail(failMsg));
const dir = mkdtempSync(join(tmpdir(), 'co-board-search-'));
const env = {
  ...process.env,
  CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_INBOX: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '',
  CAREER_OPS_PIPELINE: '', CAREER_OPS_SCAN_HISTORY: '', CAREER_OPS_PORTALS: '',
};
const fixture = (name) => join(ROOT, 'tests', 'fixtures', 'board-search', name);
const read = (p) => (existsSync(p) ? readFileSync(p, 'utf-8') : '');
const pipeline = () => read(join(dir, 'data', 'pipeline.md'));
const history = () => read(join(dir, 'data', 'scan-history.tsv'));
const inbox = () => read(join(dir, 'data', 'agent-inbox.md'));
const leads = () => read(join(dir, 'data', 'leads.jsonl')).split('\n').filter(Boolean);

const DRIVER = `
import { readFileSync } from 'node:fs';
const { main } = await import(process.env.BS_ENTRY);
const html = readFileSync(process.env.BS_FIXTURE, 'utf-8');
let url = '';
const page = { goto: async (u) => { url = u; }, waitForSelector: async () => null, content: async () => html, url: () => url };
const playwright = { chromium: { launch: async () => { process.stderr.write('BROWSER-LAUNCHED\\n'); return { newContext: async () => ({ newPage: async () => page }), close: async () => {} }; } } };
const now = process.env.BS_NOW ? { now: () => new Date(process.env.BS_NOW) } : {};
process.exitCode = await main(process.argv.slice(2), { playwright, sleep: async () => {}, settleMs: 0, ...now });
`;
const driverPath = join(dir, 'driver.mjs');

/** The real CLI, no browser (error paths). */
const cli = (args) => spawnSync(process.execPath, [join(ROOT, 'board-search.mjs'), ...args], { cwd: dir, env, encoding: 'utf-8', timeout: 30000 });
const runsFile = join(dir, 'data', 'board-search-runs.json');
/** main() with a fake browser serving one fixture for every query, at wall-clock time or at `nowIso`. */
const driveAt = (fixtureName, args, nowIso) => spawnSync(process.execPath, [driverPath, ...args], {
  cwd: dir, env: { ...env, BS_ENTRY: pathToFileURL(join(ROOT, 'board-search.mjs')).href, BS_FIXTURE: fixture(fixtureName), BS_NOW: nowIso || '' }, encoding: 'utf-8', timeout: 60000,
});
/** The same, with the per-board run log cleared first so back-to-back cases are not rate-limited. */
const drive = (fixtureName, args) => { rmSync(runsFile, { force: true }); return driveAt(fixtureName, args); };
const launched = (r) => /BROWSER-LAUNCHED/.test(r.stderr);
/** A local wall-clock instant, as ISO. */
const at = (day, h, m) => new Date(2026, 11, day, h, m).toISOString();
const json = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
const errCode = (r) => json(r)?.error?.code;

const PROFILE = `candidate:
  full_name: Test Candidate
target_roles:
  primary:
    - Head of People
    - VP Human Resources
    - People Operations Lead
    - Chief People Officer
narrative:
  headline: People leader who has scaled HR teams across three high-growth companies
  proof_points:
    - name: Rewards redesign
      hero_metric: cut regretted attrition 40%
`;
const SESSION = JSON.stringify({ cookies: [{ name: 'li_at', value: 'x', domain: '.linkedin.com', path: '/', expires: -1 }], origins: [] });

try {
  writeFileSync(driverPath, DRIVER);
  mkdirSync(join(dir, 'config'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'config', 'profile.yml'), PROFILE);

  // ── refusals before any browser ──────────────────────────────────────────
  check(errCode(cli(['jobs', '--json'])) === 'usage', 'no --board → usage');
  check(errCode(cli(['crawl', '--board', 'linkedin', '--json'])) === 'usage', 'unknown command → usage');
  check(errCode(cli(['jobs', '--board', 'monster', '--json'])) === 'usage', 'unknown board → usage');
  check(errCode(cli(['jobs', '--board', 'linkedin', '--limit', '26', '--json'])) === 'usage', '--limit above 25 → usage');
  check(errCode(cli(['jobs', '--board', 'linkedin', '--query', 'a', '--query', 'b', '--query', 'c', '--query', 'd', '--json'])) === 'usage', 'four queries → usage');
  check(errCode(cli(['posts', '--board', 'indeed', '--json'])) === 'unsupported', 'posts on Indeed → unsupported');
  const off = cli(['jobs', '--board', 'linkedin', '--json']);
  check(off.status === 1 && errCode(off) === 'not-enabled' && /authorized_sessions\.boards/.test(json(off)?.error?.message || ''), 'a board not opted into → not-enabled, exit 1', off.stdout);

  writeFileSync(join(dir, 'config', 'outreach.yml'), 'authorized_sessions:\n  boards: [linkedin, naukri]\nthreshold: 3.0\n');
  const nc = cli(['jobs', '--board', 'linkedin', '--json']);
  check(errCode(nc) === 'not-connected' && /authorized-session\.mjs login linkedin/.test(json(nc)?.error?.message || ''), 'enabled but no saved session → not-connected', nc.stdout);
  const human = cli(['jobs', '--board', 'linkedin']);
  check(human.status === 1 && human.stdout === '' && /not connected/.test(human.stderr), 'without --json the error is a human line on stderr');

  mkdirSync(join(dir, 'data', 'sessions'), { recursive: true });
  writeFileSync(join(dir, 'data', 'sessions', 'linkedin.storageState.json'), JSON.stringify({ cookies: [{ name: 'li_at', value: 'x', expires: 1 }], origins: [] }));
  check(errCode(cli(['jobs', '--board', 'linkedin', '--json'])) === 'not-connected', 'an expired session → not-connected');
  // A session saved before the candidate finished signing in has cookies but no
  // li_at: it is not connected, and no browser opens.
  writeFileSync(join(dir, 'data', 'sessions', 'linkedin.storageState.json'), JSON.stringify({ cookies: [{ name: 'bcookie', value: 'x', domain: '.linkedin.com', path: '/', expires: -1 }], origins: [] }));
  const noLiAt = drive('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--json']);
  check(errCode(noLiAt) === 'not-connected' && !launched(noLiAt), 'a LinkedIn session without li_at → not-connected, no browser', noLiAt.stdout + noLiAt.stderr);
  writeFileSync(join(dir, 'data', 'sessions', 'linkedin.storageState.json'), SESSION);

  // ── jobs: dry run writes nothing ─────────────────────────────────────────
  const dry = drive('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json']);
  const d = json(dry);
  check(dry.status === 0 && d?.found === 3 && d?.added === 3 && d?.duplicates === 0, 'jobs --dry-run reports what would be added', dry.stdout + dry.stderr);
  check(JSON.stringify(d?.queries) === JSON.stringify(['Head of People', 'VP Human Resources', 'People Operations Lead']), 'default queries are the first 3 target_roles.primary', JSON.stringify(d?.queries));
  check(d && Object.keys(d).join(',') === 'board,mode,queries,found,added,duplicates,filtered,items,warnings', 'jobs JSON shape', d && Object.keys(d).join(','));
  check(d?.items?.every((i) => Object.keys(i).join(',') === 'title,company,location,url,added,reason'), 'item shape {title, company, location, url, added, reason}', JSON.stringify(d?.items?.[0]));
  check(d?.items?.every((i) => i.added === true && i.reason === 'added'), 'a new posting carries reason "added"');
  check(pipeline() === '' && history() === '', '--dry-run writes no pipeline and no scan-history');

  // ── jobs: a real run goes through scan.mjs's write path ──────────────────
  const real = drive('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--query', 'Head of People', '--json']);
  const r = json(real);
  check(real.status === 0 && r?.added === 3 && r?.items.every((i) => i.added), 'jobs adds new postings', real.stdout + real.stderr);
  check(/- \[ \] https:\/\/www\.linkedin\.com\/jobs\/view\/4012345678\/ \| Acme Robotics \| Head of People/.test(pipeline()), 'pipeline.md gets a standard pending row', pipeline());
  check((history().match(/linkedin-signed-in/g) || []).length === 3, 'scan-history records each posting with source linkedin-signed-in', history());
  const again = json(drive('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--query', 'Head of People', '--json']));
  check(again?.added === 0 && again?.duplicates === 3 && again?.items.every((i) => !i.added && i.reason === 'duplicate'), 'a second run finds them all as duplicates (reason "duplicate")', JSON.stringify(again));
  check((pipeline().match(/4012345678/g) || []).length === 1, 'no duplicate pipeline rows');

  writeFileSync(join(dir, 'portals.yml'), 'title_filter:\n  positive: ["People"]\n  negative: []\n');
  writeFileSync(join(dir, 'data', 'sessions', 'naukri.storageState.json'), SESSION);
  const nk = json(drive('naukri-jobs.html', ['jobs', '--board', 'naukri', '--query', 'Head of People', '--json']));
  check(nk?.found === 2 && nk?.added === 1 && nk?.filtered === 1 && nk?.warnings.some((w) => /title\/location filter/.test(w)), 'portals.yml title_filter applies to board results', JSON.stringify(nk));
  check(/naukri-signed-in/.test(history()), 'Naukri postings are recorded with their own source');
  check(nk?.items?.filter((i) => i.reason === 'filtered').length === 1 && nk?.items?.filter((i) => i.reason === 'added').length === 1
    && nk.items.every((i) => i.added === (i.reason === 'added')), 'a posting dropped by portals.yml carries reason "filtered", not "duplicate"', JSON.stringify(nk?.items));

  const lc = drive('linkedin-changed-layout.html', ['jobs', '--board', 'linkedin', '--query', 'Chief People Officer', '--json']);
  check(lc.status === 1 && errCode(lc) === 'layout-changed', 'a changed layout → layout-changed, exit 1', lc.stdout);
  const cp = drive('linkedin-checkpoint.html', ['jobs', '--board', 'linkedin', '--query', 'Chief People Officer', '--json']);
  check(cp.status === 1 && errCode(cp) === 'checkpoint', 'a security check → checkpoint, exit 1', cp.stdout);
  check(!/Chief People Officer/.test(pipeline()), 'a failed run writes nothing');

  // ── posts → outreach leads ───────────────────────────────────────────────
  const pdry = json(drive('linkedin-posts.html', ['posts', '--board', 'linkedin', '--dry-run', '--json']));
  check(pdry && Object.keys(pdry).join(',') === 'board,mode,queries,found,queued,skipped,invalid,leads,warnings', 'posts JSON shape', pdry && Object.keys(pdry).join(','));
  check(pdry?.queries?.[0] === 'hiring Head of People', 'default posts queries are "hiring <role>"', JSON.stringify(pdry?.queries));
  check(pdry?.found === 4 && pdry?.invalid === 1, 'four posts; the one with no recoverable company is invalid, not guessed', JSON.stringify(pdry));
  check(leads().length === 0 && inbox() === '', 'posts --dry-run writes no lead store and no inbox item');

  const p = drive('linkedin-posts.html', ['posts', '--board', 'linkedin', '--query', 'hiring head of people', '--json']);
  const pr = json(p);
  check(p.status === 0 && pr?.leads?.length === 3 && pr.leads.every((l) => Object.keys(l).join(',') === 'id,name,company,title,score,queued'), 'posts → 3 leads with {id, name, company, title, score, queued}', p.stdout + p.stderr);
  const stored = leads().map((l) => JSON.parse(l));
  check(stored.length === 3 && stored.every((l) => l.source === 'linkedin-posts'), 'leads stored with source linkedin-posts', JSON.stringify(stored.map((l) => l.source)));
  const asha = pr?.leads?.find((l) => l.name === 'Asha Rao');
  check(asha?.queued && asha?.company === 'Acme Robotics' && /Asha Rao/.test(inbox()) && /producer: outreach|outreach/.test(inbox()), 'a strong match queues a draft in the inbox', inbox());
  const mallory = stored.find((l) => l.company === 'Initech');
  check(mallory && !mallory.name.startsWith('-'), 'a flag-shaped name from page text is defanged', JSON.stringify(mallory?.name));
  check(!/send my CV|connect with me/i.test(stored.map((l) => l.draft || '').join('\n')), 'post text never reaches a draft');
  const prAgain = json(drive('linkedin-posts.html', ['posts', '--board', 'linkedin', '--query', 'hiring head of people', '--json']));
  check(prAgain?.skipped === 3 && prAgain?.queued === 0, 're-running posts skips leads already seen', JSON.stringify(prAgain));

  // ── per-board run rate: 10 min apart, 6 per local day, persisted ─────────
  rmSync(runsFile, { force: true });
  const first = driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(21, 9, 0));
  check(first.status === 0 && launched(first), 'first run of the day goes ahead', first.stdout + first.stderr);
  const runs = JSON.parse(read(runsFile) || '{}');
  check(Array.isArray(runs?.runs?.linkedin) && runs.runs.linkedin.length === 1, 'the run (a dry run opens the board too) is recorded in data/board-search-runs.json', read(runsFile));
  const soon = driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(21, 9, 5));
  const soonErr = json(soon)?.error;
  check(soon.status === 1 && soonErr?.code === 'rate-limited' && !launched(soon), '5 minutes later → rate-limited, exit 1, no browser', soon.stdout + soon.stderr);
  check(soonErr?.nextAllowedAt === at(21, 9, 10) && /09:10/.test(soonErr?.message || ''), 'the error says when the next run is allowed (machine and human forms)', JSON.stringify(soonErr));
  check(JSON.parse(read(runsFile)).runs.linkedin.length === 1, 'a refused run is not recorded');
  const otherBoard = driveAt('naukri-jobs.html', ['jobs', '--board', 'naukri', '--dry-run', '--json'], at(21, 9, 5));
  check(otherBoard.status === 0, 'the interval is per board: Naukri can run while LinkedIn waits', otherBoard.stdout);
  const crashed = driveAt('linkedin-checkpoint.html', ['jobs', '--board', 'linkedin', '--json'], at(21, 9, 10));
  check(errCode(crashed) === 'checkpoint', 'a run that stops on a checkpoint…');
  check(errCode(driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--json'], at(21, 9, 12))) === 'rate-limited', '…still counts: the next run waits the full interval');
  for (const m of [20, 30, 40, 50]) driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(21, 9, m));
  check(JSON.parse(read(runsFile)).runs.linkedin.length === 6, 'six runs recorded for LinkedIn today', read(runsFile));
  const capped = driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(21, 11, 0));
  const capErr = json(capped)?.error;
  check(capErr?.code === 'rate-limited' && capErr?.nextAllowedAt === at(22, 0, 0) && /6/.test(capErr?.message || '') && !launched(capped),
    'a seventh run the same local day → rate-limited until local midnight', JSON.stringify(capErr));
  check(driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(22, 0, 5)).status === 0, 'the next local day starts a fresh count');
  writeFileSync(runsFile, '{"runs": {"linkedin": "oops"');
  const broken = driveAt('linkedin-jobs.html', ['jobs', '--board', 'linkedin', '--dry-run', '--json'], at(23, 9, 0));
  check(broken.status === 1 && errCode(broken) === 'failed' && /board-search-runs\.json/.test(json(broken)?.error?.message || '') && !launched(broken),
    'a malformed run log is an error, no browser', broken.stdout + broken.stderr);
  check(read(runsFile) === '{"runs": {"linkedin": "oops"', 'a malformed run log is never silently reset');
  rmSync(runsFile, { force: true });

  // ── inbox argv shape stays the same as outreach-scan.mjs's ───────────────
  const args = inboxArgs({ kind: 'message', headline: 'Outreach: x', ref: '--evil', note: '--note=x', leadId: 'L1' });
  check(args.slice(0, 4).join(' ') === 'enqueue --category=message --sink=linkedin --producer=outreach' && args.includes('--ref=--evil') && args.includes('--note=--note=x'),
    'inbox values travel as single --flag=value tokens', JSON.stringify(args));

  const help = cli(['--help']);
  check(help.status === 0 && /Read-only/.test(help.stdout), '--help prints usage');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
