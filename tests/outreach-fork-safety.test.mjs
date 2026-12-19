// tests/outreach-fork-safety.test.mjs — keystone invariants for the outreach
// + authorized-session feature (design docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §8, §11).
//
// 1. Fork safety: every new path is outside SYSTEM_PATHS (the updater never
//    overwrites it) and declared in config/local-paths.txt (protected, not a
//    coverage orphan).
// 2. Static tripwires for the safety contract, so a later edit that "just
//    adds" a fetch or a CDP attach fails CI instead of shipping:
//    - outreach/ and outreach-scan.mjs make no network calls and load no browser;
//    - authorized-session.mjs never attaches to an existing browser, uses a
//      persistent profile, or types into a page;
//    - nothing in the feature writes the tracker or submits/sends anything.

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT, stripJsComments } from './helpers.mjs';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { localUserPaths } from '../update-system.mjs';

console.log('\noutreach + authorized-session — fork-safety invariants');

const check = (cond, okMsg, failMsg) => (cond ? pass(okMsg) : fail(failMsg));
const MODULE_FILES = readdirSync(join(ROOT, 'outreach')).filter((f) => f.endsWith('.mjs')).map((f) => `outreach/${f}`);
const CLIS = ['outreach-scan.mjs', 'authorized-session.mjs'];
const NEW_PATHS = [...MODULE_FILES, ...CLIS];

check(MODULE_FILES.length >= 5, `outreach/ holds the module files (${MODULE_FILES.length})`, `outreach/ has ${MODULE_FILES.length} files`);

// 1. Fork safety.
const system = new Set(SYSTEM_PATHS);
const shadowed = NEW_PATHS.filter((p) => system.has(p) || SYSTEM_PATHS.some((s) => s.endsWith('/') && p.startsWith(s)));
check(shadowed.length === 0, 'no new path is in SYSTEM_PATHS (the updater never overwrites them)', `in SYSTEM_PATHS: ${shadowed.join(', ')}`);

const declared = localUserPaths(ROOT);
const covered = (p) => declared.some((d) => d === p || (d.endsWith('/') && p.startsWith(d)));
const undeclared = NEW_PATHS.filter((p) => !covered(p));
check(undeclared.length === 0, 'every new path is declared in config/local-paths.txt', `undeclared: ${undeclared.join(', ')}`);

// 2. Static tripwires (comments stripped so prose can name the forbidden things).
const code = (p) => stripJsComments(readFileSync(join(ROOT, p), 'utf-8'));

const NETWORK = /\bfetch\s*\(|\bnode:https?\b|['"]https?['"]|\bXMLHttpRequest\b|\bWebSocket\b|\bplaywright\b|\bundici\b|\baxios\b/;
for (const p of [...MODULE_FILES, 'outreach-scan.mjs']) {
  check(!NETWORK.test(code(p)), `${p} makes no network call and loads no browser`, `${p} matches ${NETWORK}`);
}

const ATTACH = /connectOverCDP|chromium\.connect\b|launchPersistentContext|userDataDir|user-data-dir|DevToolsActivePort|remote-debugging/;
const session = code('authorized-session.mjs');
check(!ATTACH.test(session), 'authorized-session.mjs never attaches to an existing browser or a profile directory', `matches ${ATTACH}`);
check(/freshLaunchOptions\(/.test(session) && /from '\.\/apply-scope\.mjs'/.test(session), 'every launch goes through apply-scope.mjs freshLaunchOptions', 'launch bypasses apply-scope');
check(!/\.(fill|type|press|click)\s*\(/.test(session), 'authorized-session.mjs never types into or clicks the page', 'page interaction found');

const ALL = NEW_PATHS.map(code).join('\n');
check(!/applications\.md|set-status\.mjs|merge-tracker\.mjs/.test(ALL), 'the feature never writes the tracker', 'tracker write path referenced');
check(!/--category['"],\s*['"]submit|category submit/.test(ALL), 'the feature never queues a SUBMIT item', 'submit category referenced');
check(!/from '\.\.?\/agent-inbox\.mjs'/.test(ALL), 'the inbox is used through its CLI, never imported', 'agent-inbox.mjs imported');
