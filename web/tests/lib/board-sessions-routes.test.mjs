// /api/board-sessions route handlers, driven for real: handlers imported under
// the @/ loader, the core script replaced by a stand-in authorized-session.mjs
// in a temp checkout (CAREER_OPS_CODE_ROOT), data in a temp data root. The
// stand-in keeps its state in that data root and answers like the core: one
// JSON line, a login that waits for "\n" on stdin or exits on SIGTERM.
// No browser, no network, no real user data.
//
// Run (from web/): node --experimental-strip-types --test tests/lib/board-sessions-routes.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import "../helpers/web-ts-alias-loader.mjs";
import { checkRequest } from "../../src/lib/origin-guard.mjs";

const codeRoot = mkdtempSync(join(tmpdir(), "co-board-routes-code-"));
const dataRoot = mkdtempSync(join(tmpdir(), "co-board-routes-data-"));
const ENV_KEYS = ["CAREER_OPS_CODE_ROOT", "CAREER_OPS_ROOT", "CAREER_OPS_DATA_DIR"];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

const STAND_IN = String.raw`
import fs from "node:fs";
import path from "node:path";
const file = path.join(process.env.CAREER_OPS_ROOT, "stand-in-state.json");
const st = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { enabled: [], saved: {}, mode: "ok" };
const save = () => fs.writeFileSync(file, JSON.stringify(st));
fs.appendFileSync(path.join(process.env.CAREER_OPS_ROOT, "calls.log"), process.argv.slice(2).join(" ") + "\n");
const [cmd, board] = process.argv.slice(2).filter((a) => a !== "--json");
const BOARDS = ["linkedin", "indeed", "naukri"];
if (cmd === "status") {
  if (st.mode === "broken-config") { console.error("authorized-session: config/outreach.yml is not valid YAML"); process.exit(1); }
  console.log(JSON.stringify(BOARDS.map((b) => ({ board: b, exists: !!st.saved[b], enabled: st.enabled.includes(b), connected: !!st.saved[b], verified: !!st.saved[b] && b === "linkedin", savedAt: st.saved[b] || null, expiresAt: st.saved[b] ? "2027-06-01T00:00:00.000Z" : null, cookies: 3, liveCookies: 2 }))));
} else if (cmd === "enable" || cmd === "disable") {
  if (st.mode === "broken-config") { console.error("authorized-session: config/outreach.yml is not valid YAML"); process.exit(1); }
  st.enabled = st.enabled.filter((b) => b !== board);
  if (cmd === "enable") st.enabled.push(board);
  save();
  console.log(JSON.stringify({ board, enabled: cmd === "enable", changed: !fs.existsSync(path.join(process.env.CAREER_OPS_ROOT, "enable-unchanged")) }));
} else if (cmd === "forget") {
  const removed = !!st.saved[board];
  delete st.saved[board];
  save();
  console.log(JSON.stringify({ board, removed }));
} else if (cmd === "login") {
  if (st.mode === "no-browser") { console.error("authorized-session: the browser could not start"); console.log(JSON.stringify({ board, connected: false, reason: "error", error: "the browser could not start" })); process.exit(1); }
  console.error("A fresh browser window is open.");
  process.on("SIGTERM", () => {
    if (JSON.parse(fs.readFileSync(file, "utf8")).mode === "slow-save") {
      // Already saving when the cancel lands: the save finishes, then it exits.
      setTimeout(() => {
        const cur = JSON.parse(fs.readFileSync(file, "utf8"));
        cur.saved[board] = new Date().toISOString();
        fs.writeFileSync(file, JSON.stringify(cur));
        process.exit(0);
      }, 300);
      return;
    }
    console.log(JSON.stringify({ board, connected: false, savedAt: null, reason: "cancelled" })); process.exit(2);
  });
  process.stdin.on("data", () => {
    const now = new Date().toISOString();
    const cur = JSON.parse(fs.readFileSync(file, "utf8"));
    cur.saved[board] = now;
    fs.writeFileSync(file, JSON.stringify(cur));
    console.log(JSON.stringify({ board, connected: true, savedAt: now, how: "confirmed" }));
    process.exit(0);
  });
  setTimeout(() => {}, 60_000);
} else { console.error("authorized-session: unknown command"); process.exit(1); }
`;

const setMode = (mode) => {
  const file = join(dataRoot, "stand-in-state.json");
  let st = { enabled: [], saved: {}, mode: "ok" };
  try { st = JSON.parse(readFileSync(file, "utf8")); } catch { /* first write */ }
  writeFileSync(file, JSON.stringify({ ...st, mode }));
};

before(() => {
  process.env.CAREER_OPS_CODE_ROOT = codeRoot;
  process.env.CAREER_OPS_ROOT = dataRoot;
  process.env.CAREER_OPS_DATA_DIR = "";
  writeFileSync(join(codeRoot, "authorized-session.mjs"), STAND_IN);
});

after(async () => {
  const { loginRegistry } = await import("../../src/lib/board-sessions/login-registry.mjs");
  for (const b of ["linkedin", "indeed", "naukri"]) await loginRegistry().cancel(b, { waitMs: 2000 });
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(codeRoot, { recursive: true, force: true });
  rmSync(dataRoot, { recursive: true, force: true });
});

const list = async () => (await import("@/app/api/board-sessions/route.ts")).GET;
const one = async (sub) => import(`@/app/api/board-sessions/[board]${sub}/route.ts`);
const ctx = (board) => ({ params: Promise.resolve({ board }) });
const post = (body) => new Request("http://localhost/api/board-sessions/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const json = async (res) => ({ status: res.status, body: await res.json() });

test("GET lists every board with the documented fields", async () => {
  const { status, body } = await json(await (await list())());
  assert.equal(status, 200);
  assert.deepEqual(body.boards.map((b) => b.board), ["linkedin", "indeed", "naukri"]);
  assert.deepEqual(Object.keys(body.boards[0]).sort(), ["board", "connected", "enabled", "expiresAt", "hasSessionFile", "label", "lastLogin", "loginInProgress", "savedAt", "verified"]);
  assert.deepEqual(body.boards.map((b) => b.label), ["LinkedIn", "Indeed", "Naukri"]);
});

test("unknown board → 404 on every board route; no script runs", async () => {
  const { POST: connect } = await one("/connect");
  const { POST: finish } = await one("/finish");
  const { POST: cancel } = await one("/cancel");
  const { DELETE: del } = await one("");
  const calls = () => readFileSync(join(dataRoot, "calls.log"), "utf8");
  const before = calls();
  for (const res of [await connect(post({ acknowledgeRisk: true }), ctx("myspace")), await finish(post({}), ctx("../x")), await cancel(post({}), ctx("__proto__")), await del(post({}), ctx("LinkedIn"))]) {
    assert.equal(res.status, 404);
  }
  assert.equal(calls(), before, "no core script ran for an unknown board");
});

test("connect requires acknowledgeRisk: true", async () => {
  const { POST: connect } = await one("/connect");
  for (const body of [{}, { acknowledgeRisk: "yes" }, { acknowledgeRisk: 1 }]) {
    assert.equal((await connect(post(body), ctx("linkedin"))).status, 400, JSON.stringify(body));
  }
  const bad = new Request("http://localhost/x", { method: "POST", body: "not json" });
  assert.equal((await connect(bad, ctx("linkedin"))).status, 400);
});

test("connect → in progress → 409 on a second connect → finish saves → GET shows connected", async () => {
  const { POST: connect } = await one("/connect");
  const { POST: finish } = await one("/finish");
  const started = await json(await connect(post({ acknowledgeRisk: true }), ctx("linkedin")));
  assert.deepEqual(started, { status: 200, body: { started: true } });
  let li = (await json(await (await list())())).body.boards[0];
  assert.equal(li.enabled, true, "connect opted the board in");
  assert.equal(li.loginInProgress, true);
  assert.equal((await connect(post({ acknowledgeRisk: true }), ctx("linkedin"))).status, 409);
  const done = await json(await finish(post({}), ctx("linkedin")));
  assert.equal(done.status, 200);
  assert.equal(done.body.connected, true);
  assert.match(done.body.savedAt, /^\d{4}-\d\d-\d\dT/);
  await new Promise((r) => setTimeout(r, 100));
  li = (await json(await (await list())())).body.boards[0];
  assert.equal(li.connected, true);
  assert.equal(li.loginInProgress, false);
  assert.equal(li.expiresAt, "2027-06-01T00:00:00.000Z");
  assert.equal(li.verified, true);
  assert.equal(li.hasSessionFile, true);
});

test("finish with no login running answers from the saved status", async () => {
  const { POST: finish } = await one("/finish");
  const r = await json(await finish(post({}), ctx("linkedin")));
  assert.equal(r.status, 200);
  assert.equal(r.body.connected, true);
});

test("cancel closes the login without saving", async () => {
  const { POST: connect } = await one("/connect");
  const { POST: cancel } = await one("/cancel");
  assert.equal((await connect(post({ acknowledgeRisk: true }), ctx("naukri"))).status, 200);
  assert.deepEqual(await json(await cancel(post({}), ctx("naukri"))), { status: 200, body: { cancelled: true } });
  const nk = (await json(await (await list())())).body.boards[2];
  assert.equal(nk.loginInProgress, false);
  assert.equal(nk.connected, false);
  assert.equal(nk.lastLogin.reason, "cancelled");
  assert.equal(nk.enabled, false, "a cancelled connect does not leave the board opted in");
  assert.deepEqual(await json(await cancel(post({}), ctx("naukri"))), { status: 200, body: { cancelled: false } });
});

test("cancelling a connect on a board that was already enabled leaves it enabled", async () => {
  const { POST: connect } = await one("/connect");
  const { POST: cancel } = await one("/cancel");
  const file = join(dataRoot, "stand-in-state.json");
  const st = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, JSON.stringify({ ...st, enabled: [...st.enabled.filter((b) => b !== "naukri"), "naukri"] }));
  // The stand-in always says changed:true; make it say what the core would.
  writeFileSync(join(dataRoot, "enable-unchanged"), "1");
  try {
    assert.equal((await connect(post({ acknowledgeRisk: true }), ctx("naukri"))).status, 200);
    await cancel(post({}), ctx("naukri"));
  } finally {
    rmSync(join(dataRoot, "enable-unchanged"), { force: true });
  }
  const nk = (await json(await (await list())())).body.boards[2];
  assert.equal(nk.enabled, true);
  assert.equal(nk.connected, false);
  const { DELETE: del } = await one("");
  await del(new Request("http://localhost/x", { method: "DELETE" }), ctx("naukri"));
});

test("parallel connects of different boards all stay enabled (enable/disable/forget are serialized)", async () => {
  const { POST: connect } = await one("/connect");
  const { POST: cancel } = await one("/cancel");
  const { DELETE: del } = await one("");
  for (const b of ["linkedin", "indeed", "naukri"]) await del(new Request("http://localhost/x", { method: "DELETE" }), ctx(b));
  const started = await Promise.all(["linkedin", "indeed", "naukri"].map((b) => connect(post({ acknowledgeRisk: true }), ctx(b))));
  assert.deepEqual(started.map((r) => r.status), [200, 200, 200]);
  const g = (await json(await (await list())())).body.boards;
  assert.deepEqual(g.map((b) => b.enabled), [true, true, true]);
  await Promise.all(["linkedin", "indeed", "naukri"].map((b) => cancel(post({}), ctx(b))));
  const after = (await json(await (await list())())).body.boards;
  assert.deepEqual(after.map((b) => b.enabled), [false, false, false], "each cancelled connect opted its own board back out");
});

test("disconnect waits for a saving login to exit before forgetting, so no session survives", async () => {
  const { POST: connect } = await one("/connect");
  const { DELETE: del } = await one("");
  assert.equal((await connect(post({ acknowledgeRisk: true }), ctx("indeed"))).status, 200);
  setMode("slow-save");
  try {
    const r = await json(await del(new Request("http://localhost/x", { method: "DELETE" }), ctx("indeed")));
    assert.deepEqual(r, { status: 200, body: { connected: false, enabled: false } });
  } finally {
    setMode("ok");
  }
  const ind = (await json(await (await list())())).body.boards[1];
  assert.equal(ind.connected, false, "the save that raced the disconnect was forgotten");
  assert.equal(ind.hasSessionFile, false);
  assert.equal(ind.enabled, false);
});

test("DELETE forgets and disables", async () => {
  const { DELETE: del } = await one("");
  assert.deepEqual(await json(await del(new Request("http://localhost/x", { method: "DELETE" }), ctx("linkedin"))), { status: 200, body: { connected: false, enabled: false } });
  const li = (await json(await (await list())())).body.boards[0];
  assert.equal(li.connected, false);
  assert.equal(li.enabled, false);
});

test("a login that fails at once is reported by connect, and the slot is free again", async () => {
  setMode("no-browser");
  const { POST: connect } = await one("/connect");
  const r = await json(await connect(post({ acknowledgeRisk: true }), ctx("indeed")));
  assert.equal(r.status, 500);
  assert.match(r.body.error, /browser could not start/);
  const ind = (await json(await (await list())())).body.boards[1];
  assert.equal(ind.loginInProgress, false);
  setMode("ok");
});

test("a broken outreach.yml surfaces as 422 with the core's message, and no login starts", async () => {
  setMode("broken-config");
  const { POST: connect } = await one("/connect");
  const r = await json(await connect(post({ acknowledgeRisk: true }), ctx("indeed")));
  assert.equal(r.status, 422);
  assert.match(r.body.error, /not valid YAML/);
  const g = await json(await (await list())());
  assert.equal(g.status, 422);
  setMode("ok");
  const ind = (await json(await (await list())())).body.boards[1];
  assert.equal(ind.loginInProgress, false);
});

test("the dashboard's origin guard refuses a cross-site call to these routes", () => {
  // src/proxy.ts runs checkRequest on every path but build assets.
  const cross = checkRequest({ secFetchSite: "cross-site", origin: "https://evil.example", host: "localhost:3000", allowedHosts: new Set() });
  assert.equal(cross.ok, false);
  const same = checkRequest({ secFetchSite: "same-origin", origin: "http://localhost:3000", host: "localhost:3000", allowedHosts: new Set() });
  assert.equal(same.ok, true);
});
