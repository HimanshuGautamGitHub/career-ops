import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MATCH_THRESHOLD,
  autoEvaluationEnabled,
  buildCandidateBrief,
  mergeScores,
  evaluationSummary,
  withAutoEvaluation,
  withCliSearchPath,
  scheduledScanExtraArgs,
  pipelineSnapshot,
  rolesAddedSince,
} from "../../scripts/scheduled-auto-evaluate.mjs";
import { formatRunRoles, countRunMatches } from "../../src/lib/scheduled-run-roles.mjs";

const ROLES = [
  { title: "Product Manager", company: "amber", url: "https://jobs.example/amber/1" },
  { title: "Head of Talent Management", company: "acme", url: "https://jobs.example/acme/2" },
];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "auto-eval-"));
  fs.mkdirSync(path.join(root, "data"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "config", "profile.yml"),
    "target_roles:\n  primary:\n    - Head of Talent Management\n  archetypes:\n    - name: Talent Management Leader\n",
  );
  fs.writeFileSync(
    path.join(root, "cv.md"),
    "# CV -- Test Person\n\n**Phone:** 5550100\n**Email:** person@example.com\n\n## Professional Summary\n\nTalent management leader.\n",
  );
  fs.writeFileSync(
    path.join(root, "data", "pipeline.md"),
    [
      "## Pending",
      "",
      "- [ ] https://jobs.example/amber/1 | amber | Product Manager | Berlin",
      "- [ ] https://jobs.example/acme/2 | acme | Head of Talent Management | Remote",
      "",
    ].join("\n"),
  );
  return root;
}

const scanResult = (roles = ROLES) => ({
  state: "success",
  attempt: 1,
  rolesFound: roles.length,
  roles,
  durationMs: 10,
  message: `Scan finished with ${roles.length} matching roles.`,
});

test("autoEvaluationEnabled is on by default and off for CAREER_OPS_SCHEDULED_AUTO_EVAL=0", () => {
  assert.equal(autoEvaluationEnabled({}), true);
  assert.equal(autoEvaluationEnabled({ CAREER_OPS_SCHEDULED_AUTO_EVAL: "0" }), false);
  assert.equal(autoEvaluationEnabled({ CAREER_OPS_SCHEDULED_AUTO_EVAL: "false" }), false);
});

test("buildCandidateBrief leads with target roles and leaves contact details out", () => {
  const brief = buildCandidateBrief(
    { target_roles: { primary: ["Head of Talent Management"], archetypes: [{ name: "OD Leader" }] } },
    "# CV\n**Phone:** 5550100\n**Email:** person@example.com\n\n## Professional Summary\n\nTalent leader.\n",
  );
  assert.match(brief, /TARGET ROLES/);
  assert.match(brief, /Head of Talent Management/);
  assert.match(brief, /OD Leader/);
  assert.match(brief, /Talent leader\./);
  assert.doesNotMatch(brief, /5550100|person@example\.com/);
});

test("buildCandidateBrief survives a missing profile and CV", () => {
  assert.equal(buildCandidateBrief(null, ""), "");
});

test("mergeScores attaches score and reason and sorts best first, unscored last", () => {
  const merged = mergeScores(
    [...ROLES, { title: "Unscored", url: "https://jobs.example/x/3" }],
    new Map([
      ["https://jobs.example/amber/1", { score: 0.5, reason: "Product role, not HR" }],
      ["https://jobs.example/acme/2", { score: 4.6, reason: "Direct target role" }],
    ]),
  );
  assert.deepEqual(merged.map((role) => role.title), ["Head of Talent Management", "Product Manager", "Unscored"]);
  assert.equal(merged[0].score, 4.6);
  assert.equal(merged[0].reason, "Direct target role");
  assert.equal("score" in merged[2], false);
});

test("evaluationSummary counts matches at the threshold", () => {
  assert.equal(MATCH_THRESHOLD, 4);
  assert.equal(
    evaluationSummary([{ title: "a", score: 4 }, { title: "b", score: 3.9 }, { title: "c" }]),
    "Evaluated 2 of 3: 1 match (4.0+).",
  );
  assert.equal(evaluationSummary([{ title: "a", score: 1 }]), "Evaluated 1 of 1: no matches (4.0+).");
});

test("withAutoEvaluation scores the run's roles, stamps pipeline.md and extends the message", async () => {
  const root = tempRoot();
  const prompts = [];
  const result = await withAutoEvaluation(root, { id: "job" }, scanResult(), {
    env: {},
    cli: { bin: "fake", args: (prompt) => [prompt] },
    callCli: (_cli, prompt) => {
      prompts.push(prompt);
      return '[{"id":0,"score":0.5,"reason":"Product role, not HR"},{"id":1,"score":4.6,"reason":"Direct target role"}]';
    },
  });

  assert.equal(result.state, "success");
  assert.equal(result.rolesFound, 2);
  assert.equal(result.roles[0].title, "Head of Talent Management");
  assert.equal(result.roles[0].score, 4.6);
  assert.match(result.message, /^Scan finished with 2 matching roles\. Evaluated 2 of 2: 1 match \(4\.0\+\)\.$/);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Head of Talent Management/);
  assert.doesNotMatch(prompts[0], /person@example\.com/);

  const pipeline = fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
  assert.match(pipeline, /acme\/2 \| acme \| Head of Talent Management \| Remote \| rank: 4\.6\/5 — Direct target role/);
  assert.match(pipeline, /amber\/1 \| amber \| Product Manager \| Berlin \| rank: 0\.5\/5 — Product role, not HR/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("withAutoEvaluation leaves failed runs, empty runs and disabled runs untouched", async () => {
  const root = tempRoot();
  const never = { cli: { bin: "fake", args: () => [] }, callCli: () => { throw new Error("must not be called"); } };
  const failed = { state: "failed", attempt: 1, rolesFound: 0, durationMs: 1, message: "Scan failed" };
  assert.equal(await withAutoEvaluation(root, {}, failed, { env: {}, ...never }), failed);
  const empty = scanResult([]);
  assert.equal(await withAutoEvaluation(root, {}, empty, { env: {}, ...never }), empty);
  const disabled = scanResult();
  assert.equal(await withAutoEvaluation(root, {}, disabled, { env: { CAREER_OPS_SCHEDULED_AUTO_EVAL: "0" }, ...never }), disabled);
  fs.rmSync(root, { recursive: true, force: true });
});

test("withAutoEvaluation keeps the scan a success when the AI call fails", async () => {
  const root = tempRoot();
  const result = await withAutoEvaluation(root, {}, scanResult(), {
    env: {},
    cli: { bin: "fake", args: () => [] },
    callCli: () => { throw Object.assign(new Error("boom"), { code: "ETIMEDOUT" }); },
  });
  assert.equal(result.state, "success");
  assert.deepEqual(result.roles, ROLES);
  assert.match(result.message, /Auto-evaluation did not finish/);
  const pipeline = fs.readFileSync(path.join(root, "data", "pipeline.md"), "utf8");
  assert.doesNotMatch(pipeline, /rank:/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("withAutoEvaluation reports a missing AI tool without failing the scan", async () => {
  const root = tempRoot();
  const result = await withAutoEvaluation(root, {}, scanResult(), { env: {}, cli: null, detectCli: () => null });
  assert.equal(result.state, "success");
  assert.match(result.message, /no supported AI tool/i);
  fs.rmSync(root, { recursive: true, force: true });
});

test("formatRunRoles carries score, reason and match flag; countRunMatches counts them", () => {
  const run = { roles: [{ title: "Head of Talent", company: "acme", score: 4.6, reason: "Direct target" }, { title: "PM", score: 0.5, reason: "no" }, { title: "Plain" }] };
  const formatted = formatRunRoles(run);
  assert.deepEqual(formatted[0], { label: "Head of Talent — acme", url: undefined, score: 4.6, reason: "Direct target", isMatch: true });
  assert.equal(formatted[1].isMatch, false);
  assert.deepEqual(formatted[2], { label: "Plain", url: undefined });
  assert.equal(countRunMatches(run), 1);
  assert.equal(countRunMatches({ rolesFound: 3 }), null);
  assert.equal(countRunMatches({ roles: [{ title: "Plain" }] }), null);
});

test("withCliSearchPath appends install dirs after the existing PATH without duplicates", () => {
  const result = withCliSearchPath("/usr/bin:/opt/homebrew/bin", { home: "/Users/x", nodeDir: "/opt/node/bin" });
  assert.deepEqual(result.split(":"), ["/usr/bin", "/opt/homebrew/bin", "/opt/node/bin", "/usr/local/bin", "/Users/x/.local/bin", "/Users/x/.npm-global/bin"]);
  assert.equal(withCliSearchPath("", { home: "/Users/x", nodeDir: "/n" }).split(":")[0], "/n");
});

test("scheduled full scans ask for a shuffled company sample; portal scans do not", () => {
  assert.deepEqual(scheduledScanExtraArgs({ script: "scan-ats-full.mjs", args: ["--since", "7", "--limit", "150"] }), ["--shuffle"]);
  assert.deepEqual(scheduledScanExtraArgs({ script: "scan-ats-full.mjs", args: ["--shuffle"] }), []);
  assert.deepEqual(scheduledScanExtraArgs({ script: "scan.mjs", args: ["--since", "7", "--quiet"] }), []);
});

test("a portals run that names no roles is evaluated from the rows it added to the inbox", async () => {
  const root = tempRoot();
  const before = pipelineSnapshot(root);
  assert.equal(before.size, 2);
  fs.appendFileSync(
    path.join(root, "data", "pipeline.md"),
    "- [ ] https://jobs.example/new/9 | Bosch | Talent Management Lead | Bengaluru\n- [x] https://jobs.example/done/1 | X | Done | Y\n",
  );
  assert.deepEqual(rolesAddedSince(root, before), [{ title: "Talent Management Lead", company: "Bosch", url: "https://jobs.example/new/9" }]);

  const portalsResult = { state: "success", attempt: 1, rolesFound: 1, roles: [], durationMs: 5, message: "Scan finished with 1 matching role." };
  const result = await withAutoEvaluation(root, { engine: "portals" }, portalsResult, {
    env: {},
    before,
    cli: { bin: "fake", args: (prompt) => [prompt] },
    callCli: () => '[{"id":0,"score":4.4,"reason":"Target role"}]',
  });
  assert.equal(result.roles.length, 1);
  assert.equal(result.roles[0].score, 4.4);
  assert.match(result.message, /Evaluated 1 of 1: 1 match/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("without new inbox rows a count-only run is left as it was", async () => {
  const root = tempRoot();
  const portalsResult = { state: "success", attempt: 1, rolesFound: 2, roles: [], durationMs: 5, message: "Scan finished with 2 matching roles." };
  const result = await withAutoEvaluation(root, {}, portalsResult, { env: {}, before: pipelineSnapshot(root), cli: null });
  assert.equal(result, portalsResult);
  fs.rmSync(root, { recursive: true, force: true });
});
