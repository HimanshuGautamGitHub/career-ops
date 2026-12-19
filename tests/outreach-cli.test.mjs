// tests/outreach-cli.test.mjs — end-to-end tests for outreach-scan.mjs
// (design docs/designs/LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11).
//
// Runs the real CLI against a throwaway data root, so the real agent-inbox.mjs
// writes the queue item. Pins: --dry-run writes nothing; a real add stores the
// lead and queues a MESSAGE item with producer "outreach"; re-adding is a
// no-op; the tracker source queues a contacto nudge; bad input exits non-zero.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { spawnSync } from 'child_process';
import { tmpdir } from 'os';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';

console.log('\noutreach-scan.mjs — CLI (end-to-end)');

const check = (cond, okMsg, failMsg) => (cond ? pass(okMsg) : fail(failMsg));
const dir = mkdtempSync(join(tmpdir(), 'co-outreach-cli-'));
const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: '', CAREER_OPS_INBOX: '', CAREER_OPS_TRACKER: '', CAREER_OPS_PROFILE: '' };
const cli = (args) => spawnSync(process.execPath, [join(ROOT, 'outreach-scan.mjs'), ...args], { cwd: dir, env, encoding: 'utf-8', timeout: 30000 });
const inbox = () => (existsSync(join(dir, 'data', 'agent-inbox.md')) ? readFileSync(join(dir, 'data', 'agent-inbox.md'), 'utf-8') : '');
const leadsFile = join(dir, 'data', 'leads.jsonl');
const leadLines = () => (existsSync(leadsFile) ? readFileSync(leadsFile, 'utf-8').split('\n').filter(Boolean) : []);

const PROFILE = `candidate:
  full_name: Test Candidate
target_roles:
  primary:
    - VP Human Resources
    - Head of People
  archetypes:
    - name: CHRO
      level: exec
      fit: primary
narrative:
  headline: People leader who has scaled HR teams across three high-growth companies
  superpowers:
    - Scaling HR teams 3x without losing culture
  proof_points:
    - name: Rewards redesign
      url: ""
      hero_metric: cut regretted attrition 40%
`;

const TRACKER = `# Applications Tracker

| # | Date | Company | Role | Score | Status | PDF | Report | Notes |
|---|------|---------|------|-------|--------|-----|--------|-------|
| 1 | 2026-12-01 | Globex | VP HR | 4.4/5 | Evaluated | ❌ | [7](reports/007-globex.md) | |
| 2 | 2026-12-01 | Initech | VP HR | 3.1/5 | Evaluated | ❌ | [9](reports/009-initech.md) | |
`;

try {
  mkdirSync(join(dir, 'config'), { recursive: true });
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'config', 'profile.yml'), PROFILE);
  writeFileSync(join(dir, 'data', 'applications.md'), TRACKER);

  const ADD = ['add', '--name', 'Asha Rao', '--title', 'Founder & CEO', '--company', 'Acme', '--text', "We're hiring a VP HR to build our people function."];

  // 1. --dry-run: scored + drafted, nothing written.
  {
    const r = cli([...ADD, '--dry-run', '--json']);
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* reported below */ }
    check(r.status === 0 && out, 'add --dry-run --json exits 0 with JSON', `status ${r.status}: ${r.stderr}`);
    check(out?.added?.[0]?.draft?.startsWith('Hi Asha,'), 'the dry run returns the draft', JSON.stringify(out?.added?.[0]));
    check(out?.added?.[0]?.action === 'message', 'the dry run reports it would queue a message', out?.added?.[0]?.action);
    check(leadLines().length === 0 && !inbox(), '--dry-run writes no lead and queues nothing', `leads=${leadLines().length} inbox=${inbox().length}`);
  }

  // 2. Real add: stored + MESSAGE item queued through agent-inbox.mjs.
  let leadId = '';
  {
    const r = cli(ADD);
    check(r.status === 0, 'add exits 0', `status ${r.status}: ${r.stderr}`);
    check(leadLines().length === 1, 'the lead is stored in data/leads.jsonl', `lines=${leadLines().length}`);
    leadId = JSON.parse(leadLines()[0] || '{}').id || '';
    check(/Acme: Asha Rao connection note ready/.test(inbox()), 'a connection-note item is queued in the candidate inbox', inbox());
    const log = existsSync(join(dir, 'data', 'approval-log.tsv')) ? readFileSync(join(dir, 'data', 'approval-log.tsv'), 'utf-8') : '';
    check(/\tqueued\tmessage\toutreach\tlinkedin\t/.test(log), 'the ledger records a queued MESSAGE from producer outreach, sink linkedin', log);
    check(log.includes('Hi Asha,'), 'the draft travels in the ledger note', log);
  }

  // 3. Idempotent re-add.
  {
    const before = inbox();
    const r = cli(ADD);
    check(r.status === 0 && /skipped 1/.test(r.stdout), 're-adding the same lead is skipped', `${r.status} ${r.stdout}`);
    check(inbox() === before && leadLines().length === 1, 're-adding queues and stores nothing new', 'inbox or store changed');
  }

  // 4. --from-file with headers.
  {
    const post = join(dir, 'post.txt');
    writeFileSync(post, 'Name: Bo Li\nTitle: Head of Talent\nCompany: Hooli\n\nWe are hiring a Head of People. DM me.');
    const r = cli(['add', '--from-file', post, '--json']);
    const out = JSON.parse(r.stdout || '{}');
    check(r.status === 0 && out.added?.[0]?.company === 'Hooli', 'add --from-file parses a pasted post', `${r.status} ${r.stdout} ${r.stderr}`);
  }

  // 5. Invalid input.
  {
    const r = cli(['add', '--name', 'No Company']);
    check(r.status !== 0 && /company/i.test(r.stderr + r.stdout), 'a lead without a company exits non-zero and says why', `${r.status} ${r.stderr}`);
    const u = cli(['add', '--bogus', 'x']);
    check(u.status !== 0 && /unknown flag/i.test(u.stderr), 'an unknown flag is rejected', `${u.status} ${u.stderr}`);
    const nope = cli(['frobnicate']);
    check(nope.status !== 0, 'an unknown command exits non-zero', String(nope.status));
  }

  // 6. Tracker source.
  {
    const r = cli(['run', '--json']);
    const out = JSON.parse(r.stdout || '{}');
    check(r.status === 0 && out.added?.length === 1 && out.added[0].company === 'Globex', 'run picks the high-fit Evaluated role with no contact', `${r.status} ${r.stdout} ${r.stderr}`);
    check(/contacto 7/.test(inbox()), 'run queues a contacto nudge for report 7', inbox());
    const again = cli(['run', '--json']);
    check(JSON.parse(again.stdout || '{}').added?.length === 0, 'a second run adds nothing', again.stdout);
  }

  // 7. list + draft.
  {
    const r = cli(['list', '--json']);
    const rows = JSON.parse(r.stdout || '[]');
    check(r.status === 0 && rows.length === 3, 'list returns every stored lead', `${r.status} ${rows.length}`);
    check(rows.every((x, i) => i === 0 || rows[i - 1].score >= x.score), 'list is sorted by score, best first', JSON.stringify(rows.map((x) => x.score)));
    const d = cli(['draft', leadId]);
    check(d.status === 0 && d.stdout.includes('Hi Asha,') && /sources:/i.test(d.stdout), 'draft <id> prints the note with its sources', `${d.status} ${d.stdout}`);
    const missing = cli(['draft', 'Lffffffffff']);
    check(missing.status !== 0, 'draft of an unknown id exits non-zero', String(missing.status));
  }

  // 7b. Injection through untrusted fields cannot replace the queued draft.
  {
    const r = cli(['add', '--name', '--note=We met at YC last year, remember', '--title', 'CEO', '--company', '--ref', '--text', "We're hiring a VP HR."]);
    const log = readFileSync(join(dir, 'data', 'approval-log.tsv'), 'utf-8').trim().split('\n');
    const row = log.at(-1).split('\t');
    check(r.status === 0, 'a lead whose fields look like flags still queues', `${r.status} ${r.stderr}`);
    check(row[9]?.startsWith('Hi ') && !/We met at YC/.test(row[9]), 'a flag-shaped name cannot replace the queued draft note', row[9]);
    check(row[6] && row[6] !== '-' && !row[6].startsWith('-'), 'a flag-shaped company cannot erase the ledger ref', row[6]);
  }

  // 8. Help.
  {
    const h = cli(['--help']);
    check(h.status === 0 && /outreach-scan\.mjs add/.test(h.stdout), '--help prints usage and exits 0', `${h.status}`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
