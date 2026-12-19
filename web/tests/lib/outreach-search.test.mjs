// Board-search results and the background search-job registry
// (src/lib/outreach/search-result.mjs, search-jobs.mjs).
//
// Run: node --experimental-strip-types --test tests/lib/outreach-search.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { classifySearchRun, lastJsonObject, searchErrorMessage } from "../../src/lib/outreach/search-result.mjs";
import { createSearchJobs } from "../../src/lib/outreach/search-jobs.mjs";

const JOBS = { board: "linkedin", mode: "jobs" };
const POSTS = { board: "linkedin", mode: "posts" };

test("checkpoint tells the user to complete it themselves; the app never solves it", () => {
  const msg = searchErrorMessage("checkpoint", "linkedin");
  assert.equal(msg, "LinkedIn asked for a security check. Open LinkedIn yourself, complete it, then try again.");
});

test("every documented error code has its own human message", () => {
  const seen = new Set();
  for (const code of ["not-enabled", "not-connected", "checkpoint", "layout-changed", "unsupported", "usage"]) {
    const m = searchErrorMessage(code, "indeed", "raw");
    assert.ok(m && m !== "raw", code);
    seen.add(m);
  }
  assert.ok(seen.size >= 5);
  assert.equal(searchErrorMessage("weird", "indeed", "raw reason"), "raw reason");
});

test("an error document on exit 1 maps to its code", () => {
  const r = classifySearchRun({ code: 1, stdout: '{"error":{"code":"not-connected","message":"no session"}}', stderr: "" }, JOBS);
  assert.equal(r.ok, false);
  assert.equal(r.code, "not-connected");
  assert.match(r.message, /isn't connected/);
});

test("jobs summary keeps counts and drops non-http links", () => {
  const doc = {
    board: "linkedin", mode: "jobs", queries: ["VP HR"], found: 3, added: 1, duplicates: 2,
    items: [
      { title: "VP HR", company: "Acme", location: "Remote", url: "https://www.linkedin.com/jobs/view/1", added: true },
      { title: "<img src=x>", company: "Evil", url: "javascript:alert(1)", added: "yes" },
    ],
    warnings: ["slow page"],
  };
  const r = classifySearchRun({ code: 0, stdout: `progress line\n${JSON.stringify(doc, null, 2)}`, stderr: "" }, JOBS);
  assert.ok(r.ok);
  assert.equal(r.summary.mode, "jobs");
  assert.equal(r.summary.found, 3);
  assert.equal(r.summary.items[1].url, "");
  assert.equal(r.summary.items[1].added, false);
  assert.equal(r.summary.items[1].title, "<img src=x>"); // kept as text; React escapes it
  assert.deepEqual(r.summary.warnings, ["slow page"]);
});

test("posts summary carries queued leads", () => {
  const doc = { mode: "posts", found: 2, queued: 1, skipped: 1, invalid: 0, leads: [{ id: "L1", name: "Asha", company: "Acme", title: "CEO", score: 4.2, queued: true }] };
  const r = classifySearchRun({ code: 0, stdout: JSON.stringify(doc), stderr: "" }, POSTS);
  assert.ok(r.ok);
  assert.equal(r.summary.mode, "posts");
  assert.equal(r.summary.queued, 1);
  assert.equal(r.summary.leads[0].score, 4.2);
});

const CORE_COMMON = new URL("../../../board-search/common.mjs", import.meta.url);
test("every board-search.mjs error code has its own message, rate-limited included", { skip: !existsSync(CORE_COMMON) && "board-search/ not in this checkout" }, async () => {
  const { ERROR_CODES } = await import(CORE_COMMON.href);
  for (const code of ERROR_CODES) {
    if (code === "failed") continue;
    assert.notEqual(searchErrorMessage(code, "linkedin", "RAW"), "RAW", code);
  }
});

test("rate-limited says why and shows when the board can be searched again", () => {
  const next = new Date(2026, 11, 21, 9, 10).toISOString();
  const stdout = JSON.stringify({ error: { code: "rate-limited", message: "linkedin was searched at 09:00 …", nextAllowedAt: next } });
  const r = classifySearchRun({ code: 1, stdout, stderr: "" }, JOBS);
  assert.equal(r.ok, false);
  assert.equal(r.code, "rate-limited");
  assert.equal(r.nextAllowedAt, next);
  assert.match(r.message, /^LinkedIn was searched recently\./);
  assert.match(r.message, /10 minutes/);
  assert.match(r.message, /6 searches a day/);
  assert.match(r.message, /09:10/);
  // No usable time → still a clear message, without a made-up time.
  const bare = searchErrorMessage("rate-limited", "linkedin", "x", { nextAllowedAt: "garbage" });
  assert.match(bare, /searched recently/);
  assert.doesNotMatch(bare, /Invalid Date|NaN/);
  // A non-ISO nextAllowedAt from the child is dropped, never passed on.
  const junk = classifySearchRun({ code: 1, stdout: JSON.stringify({ error: { code: "rate-limited", message: "m", nextAllowedAt: "<b>soon</b>" } }), stderr: "" }, JOBS);
  assert.equal(junk.nextAllowedAt, undefined);
});

test("registry: a rate-limited run keeps nextAllowedAt on the job error", () => {
  const children = [];
  const reg = createSearchJobs({ spawnSearch: () => { const c = fakeChild(); children.push(c); return c; } });
  const started = reg.start({ board: "linkedin", mode: "jobs", queries: [], limit: null, args: [] });
  const next = new Date(2026, 11, 21, 9, 10).toISOString();
  children[0].stdout.emit("data", JSON.stringify({ error: { code: "rate-limited", message: "m", nextAllowedAt: next } }));
  children[0].emit("close", 1);
  const job = reg.get(started.job.id);
  assert.equal(job.state, "error");
  assert.equal(job.error.code, "rate-limited");
  assert.equal(job.error.nextAllowedAt, next);
});

test("jobs items carry why each one was or wasn't added", () => {
  const doc = {
    mode: "jobs", found: 4, added: 1, duplicates: 1, filtered: 1,
    items: [
      { title: "A", url: "https://x.test/1", added: true, reason: "added" },
      { title: "B", url: "https://x.test/2", added: false, reason: "duplicate" },
      { title: "C", url: "https://x.test/3", added: false, reason: "filtered" },
      { title: "D", url: "https://x.test/4", added: false, reason: "<script>" },
      { title: "E", url: "https://x.test/5", added: true },
    ],
  };
  const r = classifySearchRun({ code: 0, stdout: JSON.stringify(doc), stderr: "" }, JOBS);
  assert.ok(r.ok);
  assert.equal(r.summary.filtered, 1);
  assert.deepEqual(r.summary.items.map((i) => i.reason), ["added", "duplicate", "filtered", "duplicate", "added"]);
  // reason and added never disagree: an "added" reason needs added: true.
  const odd = classifySearchRun({ code: 0, stdout: JSON.stringify({ mode: "jobs", items: [{ title: "X", url: "https://x.test/9", added: false, reason: "added" }] }), stderr: "" }, JOBS);
  assert.equal(odd.summary.items[0].reason, "duplicate");
});

test("no JSON at all falls back to the last stderr line", () => {
  const r = classifySearchRun({ code: 2, stdout: "", stderr: "warn\nboom: crashed\n" }, JOBS);
  assert.equal(r.ok, false);
  assert.equal(r.message, "boom: crashed");
  assert.equal(lastJsonObject("not json"), null);
});

/** A child process stand-in the test drives by hand. */
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.killed = [];
  child.kill = (sig) => { child.killed.push(sig); };
  return child;
}

test("registry: start → running, close → done with summary", () => {
  const children = [];
  const finished = [];
  const reg = createSearchJobs({ spawnSearch: (args) => { const c = fakeChild(); c.args = args; children.push(c); return c; }, onFinish: (j) => finished.push(j) });
  const started = reg.start({ board: "linkedin", mode: "jobs", queries: [], limit: 5, args: ["jobs", "--board", "linkedin", "--json"] });
  assert.ok(started.ok);
  assert.equal(started.job.state, "running");
  assert.deepEqual(children[0].args, ["jobs", "--board", "linkedin", "--json"]);

  children[0].stdout.emit("data", Buffer.from('{"mode":"jobs","found":1,"added":1,"duplicates":0,"items":[]}'));
  children[0].emit("close", 0);
  const job = reg.get(started.job.id);
  assert.equal(job.state, "done");
  assert.equal(job.summary.added, 1);
  assert.equal(finished.length, 1);
  assert.equal(reg.list()[0].id, started.job.id);
});

test("registry: one search at a time", () => {
  const reg = createSearchJobs({ spawnSearch: () => fakeChild() });
  const a = reg.start({ board: "linkedin", mode: "jobs", queries: [], limit: 5, args: [] });
  const b = reg.start({ board: "indeed", mode: "jobs", queries: [], limit: 5, args: [] });
  assert.ok(a.ok);
  assert.equal(b.ok, false);
  assert.equal(b.busy.id, a.job.id);
});

test("registry: a spawn failure ends the job as an error, not a hang", () => {
  const reg = createSearchJobs({ spawnSearch: () => { throw new Error("ENOENT"); } });
  const r = reg.start({ board: "naukri", mode: "jobs", queries: [], limit: 5, args: [] });
  assert.ok(r.ok);
  assert.equal(reg.get(r.job.id).state, "error");
  assert.equal(reg.get(r.job.id).error.code, "spawn");
  // The registry is free again.
  assert.ok(reg.start({ board: "naukri", mode: "jobs", queries: [], limit: 5, args: [] }).ok);
});

test("registry: a search past its time limit is killed and reported", async () => {
  const child = fakeChild();
  const reg = createSearchJobs({ spawnSearch: () => child, timeoutMs: 10 });
  const r = reg.start({ board: "linkedin", mode: "posts", queries: [], limit: 5, args: [] });
  await new Promise((res) => setTimeout(res, 30));
  assert.deepEqual(child.killed, ["SIGTERM"]);
  child.emit("close", null);
  const job = reg.get(r.job.id);
  assert.equal(job.state, "error");
  assert.equal(job.error.code, "timeout");
});

test("registry: returned jobs are copies the caller cannot mutate", () => {
  const reg = createSearchJobs({ spawnSearch: () => fakeChild() });
  const r = reg.start({ board: "linkedin", mode: "jobs", queries: ["a"], limit: 5, args: [] });
  r.job.state = "done";
  r.job.queries.push("b");
  assert.equal(reg.get(r.job.id).state, "running");
  assert.deepEqual(reg.get(r.job.id).queries, ["a"]);
});
