// The argv the Outreach routes build, run through the REAL outreach-scan.mjs
// against a throwaway data root. Pins the two things the web side depends on:
// `--flag=value` tokens are read as values (a flag-shaped value stays a value),
// and `list --json` rows carry `charLimit` (200 free, 300 Premium).
//
// Run: node --experimental-strip-types --test tests/lib/outreach-cli-contract.test.mjs

import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAddArgs } from "../../src/lib/outreach/input.mjs";
import { toLeadRows } from "../../src/lib/outreach/leads-view.mjs";
import { processResultHttp, listResultHttp } from "../../src/lib/outreach/cli-result.mjs";

const CORE = dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url)))));
const SCRIPT = join(CORE, "outreach-scan.mjs");
const dir = mkdtempSync(join(tmpdir(), "co-web-outreach-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const env = { ...process.env, CAREER_OPS_ROOT: dir, CAREER_OPS_DATA_DIR: "", CAREER_OPS_INBOX: "", CAREER_OPS_TRACKER: "", CAREER_OPS_PROFILE: "" };
const cli = (args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, env, encoding: "utf-8", timeout: 30000 });
  return { code: r.status ?? -1, stdout: r.stdout || "", stderr: r.stderr || "", spawnFailed: false, timedOut: false };
};

mkdirSync(join(dir, "config"), { recursive: true });
mkdirSync(join(dir, "data"), { recursive: true });
writeFileSync(
  join(dir, "config", "profile.yml"),
  `candidate:
  full_name: Test Candidate
target_roles:
  primary:
    - VP Human Resources
narrative:
  headline: People leader who has scaled HR teams across three high-growth companies
`,
);

test("a flag-shaped post text is stored as text, not run as --dry-run", { skip: !existsSync(SCRIPT) && "outreach-scan.mjs not in this checkout" }, () => {
  const built = buildAddArgs({ name: "Asha Rao", title: "Founder & CEO", company: "Acme", text: "--dry-run We're hiring a VP Human Resources" });
  assert.ok(built.ok);
  const run = cli(built.args);
  const mapped = processResultHttp(run, "Adding the post");
  assert.equal(mapped.status, 200, run.stderr);
  assert.equal(mapped.body.result.added, 1);
  // Not a dry run: the lead was written.
  const store = readFileSync(join(dir, "data", "leads.jsonl"), "utf-8");
  assert.match(store, /"company":"Acme"/);
  assert.match(store, /--dry-run We're hiring/);
});

test("list --json rows carry the note limit, free by default then Premium", { skip: !existsSync(SCRIPT) && "outreach-scan.mjs not in this checkout" }, () => {
  let mapped = listResultHttp(cli(["list", "--json"]));
  assert.equal(mapped.status, 200);
  assert.equal(toLeadRows(mapped.body.leads)[0].charLimit, 200);

  writeFileSync(join(dir, "config", "outreach.yml"), "linkedin_premium: true\n");
  mapped = listResultHttp(cli(["list", "--json"]));
  assert.equal(toLeadRows(mapped.body.leads)[0].charLimit, 300);
});

test("re-adding the same person is a skip, not a second lead", { skip: !existsSync(SCRIPT) && "outreach-scan.mjs not in this checkout" }, () => {
  const built = buildAddArgs({ name: "Asha Rao", company: "Acme", title: "CEO", text: "hiring again" });
  assert.ok(built.ok);
  const mapped = processResultHttp(cli(built.args), "Adding the post");
  assert.equal(mapped.status, 200);
  assert.equal(mapped.body.result.skipped, 1);
});

const BOARD_SEARCH = join(CORE, "board-search.mjs");

test("search argv parses with board-search.mjs's own parser", { skip: !existsSync(BOARD_SEARCH) && "board-search.mjs not in this checkout" }, async () => {
  const { buildSearchArgs } = await import("../../src/lib/outreach/input.mjs");
  const { parseArgs } = await import(BOARD_SEARCH);
  const built = buildSearchArgs({ board: "linkedin", mode: "posts", queries: ["Head of People", "--dry-run CHRO"], limit: 10 });
  assert.ok(built.ok);
  const parsed = parseArgs(built.args);
  assert.equal(parsed.mode, "posts");
  assert.equal(parsed.board, "linkedin");
  assert.deepEqual(parsed.queries, ["Head of People", "dry-run CHRO"]);
  assert.equal(String(parsed.limit), "10");
  assert.equal(parsed.json, true);
  assert.equal(parsed.dryRun, false);
});
