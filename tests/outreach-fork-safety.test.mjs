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
//    - nothing in the feature writes the tracker or submits/sends anything;
//    - board-search/ launches only the hardened, fresh, headed browser, never
//      attaches to one, never interacts with the page, never spoofs, and
//      never fetches on its own.

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT, stripJsComments } from './helpers.mjs';
import { SYSTEM_PATHS } from '../lib/update-manifest.mjs';
import { localUserPaths } from '../update-system.mjs';

console.log('\noutreach + authorized-session — fork-safety invariants');

const check = (cond, okMsg, failMsg) => (cond ? pass(okMsg) : fail(failMsg));
const MODULE_FILES = readdirSync(join(ROOT, 'outreach')).filter((f) => f.endsWith('.mjs')).map((f) => `outreach/${f}`);
const BOARD_FILES = readdirSync(join(ROOT, 'board-search')).filter((f) => f.endsWith('.mjs')).map((f) => `board-search/${f}`);
const CLIS = ['outreach-scan.mjs', 'authorized-session.mjs', 'board-search.mjs'];
const NEW_PATHS = [...MODULE_FILES, ...BOARD_FILES, ...CLIS];

check(MODULE_FILES.length >= 5, `outreach/ holds the module files (${MODULE_FILES.length})`, `outreach/ has ${MODULE_FILES.length} files`);
check(BOARD_FILES.length >= 7, `board-search/ holds the module files (${BOARD_FILES.length})`, `board-search/ has ${BOARD_FILES.length} files`);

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

// board-search: the only part of the feature that loads a board page.
const BOARD_CODE = [...BOARD_FILES, 'board-search.mjs'].map((p) => [p, code(p)]);
const runner = code('board-search/runner.mjs');
check(/from '\.\.\/apply-scope\.mjs'/.test(runner) && /chromium\.launch\(freshLaunchOptions\(\{ headless: false \}\)\)/.test(runner),
  'board-search launches through apply-scope freshLaunchOptions, headed', 'board-search launch bypasses freshLaunchOptions or is headless');
check(/import\('\.\.\/lib\/hardened-chromium\.mjs'\)/.test(runner), 'board-search uses the egress-filtered chromium from lib/hardened-chromium.mjs', 'hardened chromium not imported');
const launches = BOARD_CODE.flatMap(([p, c]) => (c.match(/\.launch(PersistentContext)?\s*\(/g) || []).map(() => p));
check(launches.length === 1 && launches[0] === 'board-search/runner.mjs', 'board-search has exactly one browser launch, in runner.mjs', `launches: ${launches.join(', ')}`);
const BARE_PW = /from\s+['"]playwright(-core)?['"]|import\(\s*['"]playwright(-core)?['"]\s*\)/;
const INTERACT = /\.(click|dblclick|fill|type|press|tap|check|uncheck|hover|focus|selectOption|selectText|dispatchEvent|evaluate|evaluateHandle|setInputFiles|dragTo|addInitScript|exposeFunction)\s*\(|\b(keyboard|mouse|touchscreen)\b/;
const SPOOF = /stealth|userAgent|user-agent|extraHTTPHeaders|fingerprint|--proxy-server|\bproxy\s*:/i;
const DIRECT_NET = /\bfetch\s*\(|\bnode:https?\b|\bXMLHttpRequest\b|\bWebSocket\b|\bundici\b|\baxios\b/;
for (const [p, c] of BOARD_CODE) {
  check(!BARE_PW.test(c), `${p} never imports bare playwright`, `${p} imports playwright directly`);
  check(!ATTACH.test(c), `${p} never attaches to an existing browser or a profile directory`, `${p} matches ${ATTACH}`);
  check(!INTERACT.test(c), `${p} never clicks, types, fills, presses or runs script in the page`, `${p} matches ${INTERACT}`);
  check(!SPOOF.test(c), `${p} never spoofs a user agent or fingerprint, or adds a proxy`, `${p} matches ${SPOOF}`);
  check(!DIRECT_NET.test(c), `${p} makes no network call of its own`, `${p} matches ${DIRECT_NET}`);
}
const { LIMITS } = await import('../board-search/common.mjs');
check(LIMITS.maxQueries <= 3 && LIMITS.maxItemsPerQuery <= 25 && LIMITS.pauseMinMs >= 4000 && Object.isFrozen(LIMITS),
  'board-search volume caps hold: <=3 queries, <=25 items/query, >=4 s between loads', JSON.stringify(LIMITS));
const { ERROR_CODES } = await import('../board-search/common.mjs');
check(LIMITS.minRunIntervalMs >= 10 * 60 * 1000 && LIMITS.maxRunsPerBoardPerDay <= 6 && ERROR_CODES.includes('rate-limited'),
  'board-search run-rate caps hold: >=10 min between runs and <=6 runs per board per day, refused as "rate-limited"', JSON.stringify(LIMITS));
const cliCode = code('board-search.mjs');
const claimAt = cliCode.indexOf('await claimRun(');
check(claimAt > 0 && claimAt < cliCode.indexOf('await run(ctx'), 'board-search.mjs claims the run (rate limit) before the browser search starts', 'claimRun missing or after the run');

const ALL = NEW_PATHS.map(code).join('\n');
check(!/applications\.md|set-status\.mjs|merge-tracker\.mjs/.test(ALL), 'the feature never writes the tracker', 'tracker write path referenced');
check(!/--category['"],\s*['"]submit|category submit/.test(ALL), 'the feature never queues a SUBMIT item', 'submit category referenced');
check(!/from '\.\.?\/agent-inbox\.mjs'/.test(ALL), 'the inbox is used through its CLI, never imported', 'agent-inbox.mjs imported');
