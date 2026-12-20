// Request validation for the Outreach routes (src/lib/outreach/input.mjs).
//
// Run: node --experimental-strip-types --test tests/lib/outreach-input.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAddArgs, buildSearchArgs, cleanLine, cleanHttpUrl } from "../../src/lib/outreach/input.mjs";

test("add: company is required", () => {
  const r = buildAddArgs({ name: "Asha", text: "We're hiring" });
  assert.equal(r.ok, false);
});

test("add: needs post text or a title to score", () => {
  assert.equal(buildAddArgs({ company: "Acme" }).ok, false);
  assert.equal(buildAddArgs({ company: "Acme", title: "Founder" }).ok, true);
});

test("add: every value travels as one --flag=value token, and --json is last", () => {
  const r = buildAddArgs({ name: "Asha Rao", title: "Founder", company: "Acme", url: "https://www.linkedin.com/posts/x", text: "We're hiring\n\na VP HR" });
  assert.ok(r.ok);
  assert.deepEqual(r.args, [
    "add",
    "--company=Acme",
    "--name=Asha Rao",
    "--title=Founder",
    "--url=https://www.linkedin.com/posts/x",
    "--text=We're hiring\n\na VP HR",
    "--json",
  ]);
});

test("add: a flag-shaped value can never become a flag of its own", () => {
  const r = buildAddArgs({ name: "--dry-run", company: "--json Acme", text: "--from-file /etc/passwd" });
  assert.ok(r.ok);
  // Single-line fields lose their leading dashes; the post text stays one token.
  assert.ok(r.args.includes("--company=json Acme"));
  assert.ok(!r.args.some((a) => a === "--dry-run" || a === "--from-file"));
  assert.ok(r.args.includes("--text=--from-file /etc/passwd"));
  assert.equal(r.args.filter((a) => a === "--json").length, 1);
});

test("add: only http(s) links without credentials", () => {
  assert.equal(buildAddArgs({ company: "Acme", text: "x", url: "javascript:alert(1)" }).ok, false);
  assert.equal(buildAddArgs({ company: "Acme", text: "x", url: "https://user:pw@example.com" }).ok, false);
  assert.equal(cleanHttpUrl(""), "");
  assert.equal(cleanHttpUrl("http://example.com/a"), "http://example.com/a");
});

test("cleanLine strips control, zero-width and bidi characters and caps length", () => {
  assert.equal(cleanLine("A\u202Ecme\u200B\u0007 Corp", 100), "Acme Corp");
  assert.equal(cleanLine("x".repeat(500), 10), "x".repeat(10));
  assert.equal(cleanLine(null, 10), "");
});

test("search: board must be one of the three", () => {
  assert.equal(buildSearchArgs({ board: "monster", mode: "jobs" }).ok, false);
  assert.equal(buildSearchArgs({ board: "indeed", mode: "jobs" }).ok, true);
});

test("search: hiring posts are LinkedIn only", () => {
  assert.equal(buildSearchArgs({ board: "naukri", mode: "posts" }).ok, false);
  assert.equal(buildSearchArgs({ board: "linkedin", mode: "posts" }).ok, true);
  assert.equal(buildSearchArgs({ board: "linkedin", mode: "apply" }).ok, false);
});

test("search: documented argv; no query means target roles, no limit means the CLI default", () => {
  const r = buildSearchArgs({ board: "linkedin", mode: "jobs" });
  assert.ok(r.ok);
  assert.deepEqual(r.args, ["jobs", "--board", "linkedin", "--json"]);
});

test("search: queries are cleaned, de-duplicated, dash-stripped and capped at three", () => {
  const r = buildSearchArgs({ board: "indeed", mode: "jobs", queries: ["VP HR", "VP HR", "--json", " "], limit: 5 });
  assert.ok(r.ok);
  assert.deepEqual(r.args, ["jobs", "--board", "indeed", "--query", "VP HR", "--query", "json", "--limit", "5", "--json"]);
  assert.equal(buildSearchArgs({ board: "indeed", mode: "jobs", queries: ["a", "b", "c", "d"] }).ok, false);
});

test("search: a comma-separated query string is accepted", () => {
  const r = buildSearchArgs({ board: "linkedin", mode: "posts", query: "Head of People, CHRO" });
  assert.ok(r.ok);
  assert.deepEqual(r.queries, ["Head of People", "CHRO"]);
});

test("search: limit must be a whole number in range", () => {
  for (const limit of [0, 26, 2.5, "ten"]) assert.equal(buildSearchArgs({ board: "linkedin", mode: "jobs", limit }).ok, false, String(limit));
  assert.equal(buildSearchArgs({ board: "linkedin", mode: "jobs", limit: 25 }).ok, true);
});
