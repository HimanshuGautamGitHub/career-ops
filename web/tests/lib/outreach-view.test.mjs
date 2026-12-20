// Lead rows, note character counts, board-session state and CLI → HTTP
// mapping for the Outreach page (src/lib/outreach/{leads-view,sessions-view,cli-result}.mjs).
//
// Run: node --experimental-strip-types --test tests/lib/outreach-view.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { linkedInTarget, noteCharState, safeHttpUrl, scoreTone, toLeadRows } from "../../src/lib/outreach/leads-view.mjs";
import { anyLoginInProgress, normalizeBoardSessions, sessionState } from "../../src/lib/outreach/sessions-view.mjs";
import { cliReason, listResultHttp, processResultHttp } from "../../src/lib/outreach/cli-result.mjs";

const RECORD = {
  id: "L1", kind: "person", name: "Asha Rao", title: "Founder & CEO", company: "Acme",
  url: "https://www.linkedin.com/posts/asha", text: "post", ref: "", source: "manual",
  capturedAt: "2026-12-01T10:00:00.000Z", score: 4.2, persona: "founder", action: "message",
  draft: "Hi Asha, saw Acme is hiring.", charLimit: 300,
};

test("rows are sorted best score first and keep the premium limit", () => {
  const rows = toLeadRows([{ ...RECORD, id: "L2", score: 2.1, charLimit: 200 }, RECORD, null, { nope: true }]);
  assert.deepEqual(rows.map((r) => r.id), ["L1", "L2"]);
  assert.equal(rows[0].charLimit, 300);
  assert.equal(rows[1].charLimit, 200);
  assert.equal(rows[0].personaLabel, "Founder");
  assert.equal(rows[0].sourceLabel, "Pasted post");
});

test("an unknown or missing limit falls back to the free 200", () => {
  assert.equal(toLeadRows([{ ...RECORD, charLimit: 9999 }])[0].charLimit, 200);
  assert.equal(toLeadRows([{ ...RECORD, charLimit: undefined }])[0].charLimit, 200);
});

test("non-http links from the store are dropped before they reach an href", () => {
  assert.equal(toLeadRows([{ ...RECORD, url: "javascript:alert(1)" }])[0].url, "");
  assert.equal(safeHttpUrl("data:text/html,hi"), "");
  assert.equal(safeHttpUrl("https://example.com/x"), "https://example.com/x");
});

test("company leads explain how to find a person", () => {
  const [row] = toLeadRows([{ ...RECORD, kind: "company", name: "", draft: null, ref: "7" }]);
  assert.equal(row.draft, "");
  assert.match(row.draftNote, /contacto 7/);
});

test("Open LinkedIn uses the lead's LinkedIn link, else a people search", () => {
  assert.equal(linkedInTarget({ url: "https://www.linkedin.com/in/asha", name: "Asha", company: "Acme", kind: "person" }), "https://www.linkedin.com/in/asha");
  const search = linkedInTarget({ url: "https://acme.com/jobs", name: "Asha Rao", company: "Acme & Co", kind: "person" });
  assert.equal(search, "https://www.linkedin.com/search/results/people/?keywords=Asha%20Rao%20Acme%20%26%20Co");
  assert.match(linkedInTarget({ url: "", name: "", company: "Acme", kind: "company" }), /\/companies\/\?keywords=Acme$/);
  // A look-alike host is not LinkedIn.
  assert.match(linkedInTarget({ url: "https://linkedin.com.evil.test/in/x", name: "A", company: "B", kind: "person" }), /^https:\/\/www\.linkedin\.com\/search/);
});

test("note counter flags going over the limit", () => {
  assert.deepEqual(noteCharState("x".repeat(200), 200), { count: 200, limit: 200, over: false, remaining: 0 });
  assert.equal(noteCharState("x".repeat(201), 200).over, true);
  assert.equal(noteCharState("", 300).count, 0);
});

test("score tones", () => {
  assert.equal(scoreTone(4.5), "good");
  assert.equal(scoreTone(3.2), "warn");
  assert.equal(scoreTone(1), "muted");
});

test("board sessions: one row per board, malformed rows read as not connected", () => {
  const rows = normalizeBoardSessions({ boards: [{ board: "linkedin", label: "LinkedIn", enabled: true, connected: true, savedAt: "2026-12-01T00:00:00Z", expiresAt: "2027-01-01T00:00:00Z", loginInProgress: false }, { board: "indeed", connected: "yes" }] });
  assert.deepEqual(rows.map((r) => r.board), ["linkedin", "indeed", "naukri"]);
  assert.equal(rows[1].connected, false);
  assert.equal(rows[2].label, "Naukri");
  assert.equal(normalizeBoardSessions(null).length, 3);
  assert.equal(rows[0].lastLoginProblem, null);
});

test("board sessions: a sign-in that ended without a session says why", () => {
  const [li] = normalizeBoardSessions({ boards: [{ board: "linkedin", connected: false, lastLogin: { connected: false, reason: "window-closed", error: null, endedAt: "2026-12-20T00:00:00Z" } }] });
  assert.equal(li.lastLoginProblem, "window-closed");
  const [ok] = normalizeBoardSessions({ boards: [{ board: "linkedin", connected: true, lastLogin: { connected: true, reason: null, error: null } }] });
  assert.equal(ok.lastLoginProblem, null);
});

test("board sessions: state and polling", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  const base = { board: "linkedin", label: "LinkedIn", enabled: true, connected: true, savedAt: null, expiresAt: null, loginInProgress: false };
  assert.equal(sessionState(base, now), "connected");
  assert.equal(sessionState({ ...base, expiresAt: "2026-12-01T00:00:00Z" }, now), "expired");
  assert.equal(sessionState({ ...base, connected: false }, now), "disconnected");
  assert.equal(sessionState({ ...base, connected: false, loginInProgress: true }, now), "signing-in");
  assert.equal(anyLoginInProgress([base, { ...base, loginInProgress: true }]), true);
  assert.equal(anyLoginInProgress([base]), false);
});

const run = (over) => ({ code: 0, stdout: "", stderr: "", spawnFailed: false, timedOut: false, ...over });

test("add: a queued draft is a 200 with counts", () => {
  const out = { added: [{ ...RECORD }], skipped: 0, invalid: [], errors: [] };
  const r = processResultHttp(run({ stdout: JSON.stringify(out, null, 2) }), "Adding the post");
  assert.equal(r.status, 200);
  assert.equal(r.body.result.added, 1);
  assert.equal(r.body.result.queued, 1);
});

test("add: a duplicate is a 200 with skipped", () => {
  const r = processResultHttp(run({ code: 0, stdout: JSON.stringify({ added: [], skipped: 1, invalid: [], errors: [] }) }), "Adding the post");
  assert.equal(r.status, 200);
  assert.equal(r.body.result.skipped, 1);
});

test("add: an invalid lead is a 422 with the CLI's reason", () => {
  const r = processResultHttp(run({ code: 1, stdout: JSON.stringify({ added: [], skipped: 0, invalid: [{ error: "company must be a name, not a sentence" }], errors: [] }) }), "Adding the post");
  assert.equal(r.status, 422);
  assert.match(r.body.error, /company must be a name/);
});

test("add: no profile yet is a 422 that says to finish onboarding", () => {
  const r = processResultHttp(run({ code: 1, stderr: "outreach-scan: no profile at /x/config/profile.yml — run career-ops onboarding first\n\nUsage: ..." }), "Adding the post");
  assert.equal(r.status, 422);
  assert.match(r.body.error, /onboarding/);
  assert.equal(cliReason("noise\noutreach-scan: boom\n"), "boom");
});

test("spawn failures and timeouts", () => {
  assert.equal(processResultHttp(run({ spawnFailed: true, code: -1 }), "X").status, 500);
  assert.equal(processResultHttp(run({ timedOut: true }), "X").status, 504);
  assert.equal(listResultHttp(run({ timedOut: true })).status, 504);
});

test("list: rows plus stderr warnings", () => {
  const r = listResultHttp(run({ stdout: JSON.stringify([RECORD]), stderr: "warning: skipped 2 unreadable line(s) in data/leads.jsonl\n" }));
  assert.equal(r.status, 200);
  assert.equal(r.body.leads.length, 1);
  assert.deepEqual(r.body.warnings, ["skipped 2 unreadable line(s) in data/leads.jsonl"]);
  assert.equal(listResultHttp(run({ code: 1, stdout: "", stderr: "outreach-scan: bad" })).status, 500);
});
