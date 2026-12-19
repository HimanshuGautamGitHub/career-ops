// @ts-check
// board-search/inbox.mjs — queue an outreach item in the candidate's approval
// inbox through agent-inbox.mjs's public CLI, never its internals.
//
// Fork-owned (config/local-paths.txt). The same spawn outreach-scan.mjs uses,
// kept as a copy here so neither CLI has to import the other. Keep the two in
// step: tests/board-search-cli.test.mjs pins the argument shape.

import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CODE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/**
 * The agent-inbox.mjs argv for one queue item.
 * @param {import('../outreach/run.mjs').QueueItem} item
 */
export function inboxArgs(item) {
  return item.kind === 'message'
    // Values travel as single `--flag=value` tokens: agent-inbox scans all of
    // argv for flags, so a separate value token shaped like `--note=...`
    // (from an untrusted post) would otherwise be read as a flag of its own.
    ? ['enqueue', '--category=message', '--sink=linkedin', '--producer=outreach', `--ref=${item.ref}`, `--note=${item.note}`, item.headline]
    : ['add', item.text];
}

/** @param {import('../outreach/run.mjs').QueueItem} item */
export function enqueue(item) {
  const r = spawnSync(process.execPath, [join(CODE_ROOT, 'agent-inbox.mjs'), ...inboxArgs(item)], { encoding: 'utf-8', env: process.env, timeout: 30000 });
  if (r.status !== 0) throw new Error((r.stderr || r.stdout || `agent-inbox exited ${r.status}`).trim());
}
