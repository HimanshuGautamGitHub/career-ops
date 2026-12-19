// Board sessions (connect LinkedIn / Indeed / Naukri from the dashboard): the
// plain-.mjs logic behind /api/board-sessions and the Apply hook.
//
//   boards.mjs         labels, CLI args, JSON-line + status parsing, response shape
//   login-registry.mjs one login child per board, finish / cancel / early failure
//   apply-context.mjs  the Apply window's newContext options, through the core
//
// No browser is launched and no real data is read: the core is either injected
// or the real root authorized-session.mjs pointed at a temp data root.
//
// Run (from web/): node --experimental-strip-types --test tests/lib/board-sessions.test.mjs

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { after, describe, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BOARD_LABELS, boardsView, coreErrorMessage, isKnownBoard, lastJsonObjectLine, parseStatusRows, sessionCliArgs, sessionFlags,
} from "../../src/lib/board-sessions/boards.mjs";
import { createLoginRegistry } from "../../src/lib/board-sessions/login-registry.mjs";
import { authorizedContextOptions } from "../../src/lib/board-sessions/apply-context.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, "..", "..", "..");
const core = await import(pathToFileURL(join(ROOT, "authorized-session.mjs")).href);

const scratch = mkdtempSync(join(tmpdir(), "co-board-sessions-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

describe("boards.mjs", () => {
  test("the web's board list is the core's", () => {
    assert.deepEqual(Object.keys(BOARD_LABELS).sort(), Object.keys(core.BOARDS).sort());
    assert.equal(BOARD_LABELS.linkedin, "LinkedIn");
  });

  test("only known boards pass; a path or prototype key does not", () => {
    for (const b of ["linkedin", "indeed", "naukri"]) assert.equal(isKnownBoard(b), true);
    for (const b of ["../x", "constructor", "__proto__", "LinkedIn", "", null, 1]) assert.equal(isKnownBoard(b), false, String(b));
  });

  test("CLI args always ask for JSON and refuse unknown boards or commands", () => {
    assert.deepEqual(sessionCliArgs("status"), ["status", "--json"]);
    assert.deepEqual(sessionCliArgs("login", "linkedin"), ["login", "linkedin", "--json"]);
    assert.deepEqual(sessionCliArgs("enable", "naukri"), ["enable", "naukri", "--json"]);
    assert.throws(() => sessionCliArgs("login", "--json"));
    assert.throws(() => sessionCliArgs("login"));
    assert.throws(() => sessionCliArgs(/** @type {any} */ ("provide"), "linkedin"));
  });

  test("the last JSON object line wins; log lines and arrays are skipped", () => {
    assert.deepEqual(lastJsonObjectLine('log\n{"a":1}\n{"board":"linkedin","connected":true}\n'), { board: "linkedin", connected: true });
    assert.equal(lastJsonObjectLine("{not json\n[1,2]\n"), null);
    assert.equal(lastJsonObjectLine(""), null);
  });

  test("status rows parse only from a JSON array", () => {
    assert.deepEqual(parseStatusRows('[{"board":"linkedin"}]'), [{ board: "linkedin" }]);
    assert.equal(parseStatusRows('{"board":"linkedin"}'), null);
    assert.equal(parseStatusRows("oops"), null);
  });

  test("GET shape: every board, in order, with defaults for a missing row", () => {
    const rows = [{ board: "linkedin", exists: true, enabled: true, connected: true, verified: true, savedAt: "2026-12-20T00:00:00.000Z", expiresAt: "2027-06-01T00:00:00.000Z", cookies: 3, liveCookies: 2 }];
    const view = boardsView(rows, { inProgress: (b) => b === "indeed" });
    assert.deepEqual(view.boards.map((b) => b.board), ["linkedin", "indeed", "naukri"]);
    assert.deepEqual(view.boards[0], {
      board: "linkedin", label: "LinkedIn", enabled: true, connected: true, verified: true, hasSessionFile: true,
      savedAt: "2026-12-20T00:00:00.000Z", expiresAt: "2027-06-01T00:00:00.000Z", loginInProgress: false, lastLogin: null,
    });
    assert.deepEqual(view.boards[1], { board: "indeed", label: "Indeed", enabled: false, connected: false, verified: false, hasSessionFile: false, savedAt: null, expiresAt: null, loginInProgress: true, lastLogin: null });
    assert.equal("cookies" in view.boards[0], false, "only the documented fields are passed through");
  });

  test("verified needs connected: an unverified confirmed session is connected, never verified", () => {
    const view = boardsView([{ board: "indeed", exists: true, enabled: true, connected: true, verified: false }, { board: "naukri", exists: true, connected: false, verified: true }], { inProgress: () => false });
    assert.equal(view.boards[1].connected, true);
    assert.equal(view.boards[1].verified, false);
    assert.equal(view.boards[2].verified, false, "a stale verified flag on a disconnected session is dropped");
    assert.equal(view.boards[2].hasSessionFile, true, "an expired/unsigned session file still exists to be cleared");
  });

  test("sessionFlags reads verified + hasSessionFile per board from a GET body, defaulting to false", () => {
    const flags = sessionFlags({ boards: [{ board: "linkedin", verified: true, hasSessionFile: true }, { board: "indeed", verified: "yes" }, null] });
    assert.deepEqual(flags.linkedin, { verified: true, hasSessionFile: true });
    assert.deepEqual(flags.indeed, { verified: false, hasSessionFile: false });
    assert.deepEqual(flags.naukri, { verified: false, hasSessionFile: false });
    assert.deepEqual(sessionFlags(null).linkedin, { verified: false, hasSessionFile: false });
  });

  test("core errors lose their prefix", () => {
    assert.equal(coreErrorMessage("authorized-session: x is not valid YAML\n", "f"), "x is not valid YAML");
    assert.equal(coreErrorMessage("", "fallback"), "fallback");
  });
});

/** A child process double: stdin records writes, kill() closes it like the core does. */
function fakeChild() {
  const child = new EventEmitter();
  const written = [];
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  stdin.on("data", (c) => written.push(String(c)));
  const kills = [];
  Object.assign(child, {
    pid: 4242, stdin, stdout, stderr: new PassThrough(), exitCode: null, written, kills,
    kill: (sig) => { kills.push(sig); setImmediate(() => { stdout.write('{"board":"linkedin","connected":false,"savedAt":null,"reason":"cancelled"}\n'); child.emit("close", 2, null); }); return true; },
  });
  return /** @type {any} */ (child);
}

describe("login-registry.mjs", () => {
  test("one login per board; the slot is reserved before anything slow runs", () => {
    const reg = createLoginRegistry();
    const slot = reg.reserve("linkedin");
    assert.ok(slot);
    assert.equal(reg.inProgress("linkedin"), true);
    assert.equal(reg.reserve("linkedin"), null, "a second connect is refused while the first is starting");
    assert.ok(reg.reserve("indeed"), "another board is independent");
    slot.release();
    assert.equal(reg.inProgress("linkedin"), false, "a reservation that never started is released");
  });

  test("finish writes a newline and resolves with the core's JSON line; the child then leaves the map", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    reg.reserve("linkedin").attach(child);
    const pending = reg.finish("linkedin", { timeoutMs: 1000 });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(child.written, ["\n"]);
    child.stdout.write('A fresh browser window is open\n{"board":"linkedin","connected":true,"savedAt":"2026-12-20T10:00:00.000Z","how":"confirmed"}\n');
    const done = await pending;
    assert.equal(done.running, true);
    assert.equal(done.timedOut, false);
    assert.equal(done.result.connected, true);
    assert.equal(done.result.savedAt, "2026-12-20T10:00:00.000Z");
    child.emit("close", 0, null);
    assert.equal(reg.inProgress("linkedin"), false);
    assert.equal(reg.lastLogin("linkedin").connected, true);
  });

  test("finish times out without killing the child; finish with no login says so", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    reg.reserve("naukri").attach(child);
    const done = await reg.finish("naukri", { timeoutMs: 20 });
    assert.deepEqual(done, { running: true, timedOut: true });
    assert.deepEqual(child.kills, []);
    assert.deepEqual(await reg.finish("indeed"), { running: false });
  });

  test("cancel signals only its own child and waits for it to exit", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    reg.reserve("linkedin").attach(child);
    assert.deepEqual(await reg.cancel("linkedin", { waitMs: 1000 }), { cancelled: true, exited: true });
    assert.deepEqual(child.kills, ["SIGTERM"]);
    assert.equal(reg.inProgress("linkedin"), false);
    assert.equal(reg.lastLogin("linkedin").reason, "cancelled");
    assert.deepEqual(await reg.cancel("linkedin"), { cancelled: false, exited: true }, "nothing running: nothing signalled");
  });

  test("cancel escalates to SIGKILL after the grace period and resolves only once the child has exited", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    let closed = false;
    // A child mid-save: ignores SIGTERM, and takes a moment to die even on SIGKILL.
    child.kill = (sig) => {
      child.kills.push(sig);
      if (sig === "SIGKILL") setTimeout(() => { closed = true; child.emit("close", null, "SIGKILL"); }, 60);
      return true;
    };
    reg.reserve("indeed").attach(child);
    const r = await reg.cancel("indeed", { waitMs: 20, killWaitMs: 2000 });
    assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"]);
    assert.equal(closed, true, "cancel did not return before the child exited");
    assert.deepEqual(r, { cancelled: true, exited: true });
    assert.equal(reg.inProgress("indeed"), false);
  });

  test("cancel reports a child that would not die instead of claiming it exited", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    child.kill = (sig) => { child.kills.push(sig); return true; };
    reg.reserve("naukri").attach(child);
    assert.deepEqual(await reg.cancel("naukri", { waitMs: 10, killWaitMs: 20 }), { cancelled: true, exited: false });
    child.emit("close", null, "SIGKILL");
  });

  test("attach's onEnd hears how the login ended, once", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    const ends = [];
    reg.reserve("linkedin").attach(child, { onEnd: (r) => ends.push(r) });
    await reg.cancel("linkedin", { waitMs: 1000 });
    child.emit("close", 0, null);
    assert.equal(ends.length, 1);
    assert.equal(ends[0].savedAt, null);
    assert.equal(ends[0].reason, "cancelled");
  });

  test("a login that fails at once is visible to connect, with the core's message", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    reg.reserve("indeed").attach(child);
    child.stderr.write("authorized-session: Apply feature needs Google Chrome\n");
    setImmediate(() => child.emit("close", 1, null));
    const early = await reg.earlyResult("indeed", 1000);
    assert.equal(early.connected, false);
    assert.match(early.error, /needs Google Chrome/);
  });

  test("a login still running after the early window reads as started", async () => {
    const reg = createLoginRegistry();
    reg.reserve("indeed").attach(fakeChild());
    assert.equal(await reg.earlyResult("indeed", 20), null);
  });

  test("a spawn error ends the entry", async () => {
    const reg = createLoginRegistry();
    const child = fakeChild();
    reg.reserve("linkedin").attach(child);
    child.emit("error", new Error("spawn ENOENT"));
    assert.equal(reg.inProgress("linkedin"), false);
    assert.equal(reg.lastLogin("linkedin").error, "spawn ENOENT");
  });

  test("a real child: stdin newline in, one JSON line out", async () => {
    const reg = createLoginRegistry();
    const script = 'process.stdin.once("data", () => { console.log(JSON.stringify({ board: "linkedin", connected: true, savedAt: "2026-12-20T00:00:00.000Z" })); process.exit(0); });';
    const child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"] });
    reg.reserve("linkedin").attach(/** @type {any} */ (child));
    const done = await reg.finish("linkedin", { timeoutMs: 10_000 });
    assert.equal(done.running && !done.timedOut && done.result.connected, true);
    await new Promise((r) => child.once("close", r));
    assert.equal(reg.inProgress("linkedin"), false);
  });
});

describe("apply-context.mjs", () => {
  const LI = "https://www.linkedin.com/jobs/view/123";
  const quiet = () => {};

  test("no core function or no session → {} (Apply unchanged)", async () => {
    assert.deepEqual(await authorizedContextOptions(LI, { loadCore: async () => ({}), dataRoot: scratch, onError: quiet }), {});
    assert.deepEqual(await authorizedContextOptions(LI, { loadCore: async () => ({ contextOptionsFor: () => ({}) }), dataRoot: scratch, onError: quiet }), {});
  });

  test("passes the URL and data root to the core and keeps only a storageState path", async () => {
    let seen;
    const loadCore = async () => ({ contextOptionsFor: (url, o) => { seen = { url, o }; return { storageState: "/x/linkedin.storageState.json", extra: "dropped" }; } });
    assert.deepEqual(await authorizedContextOptions(LI, { loadCore, dataRoot: scratch }), { storageState: "/x/linkedin.storageState.json" });
    assert.equal(seen.url, LI);
    assert.equal(seen.o.dataRoot, scratch);
    const objectState = async () => ({ contextOptionsFor: () => ({ storageState: { cookies: [] } }) });
    assert.deepEqual(await authorizedContextOptions(LI, { loadCore: objectState, dataRoot: scratch }), {}, "never an inline cookie object");
  });

  test("a core failure is reported and Apply opens without a session", async () => {
    const errors = [];
    const r = await authorizedContextOptions(LI, { loadCore: async () => ({ contextOptionsFor: () => { throw new Error("outreach.yml is not valid YAML"); } }), dataRoot: scratch, onError: (e) => errors.push(e) });
    assert.deepEqual(r, {});
    assert.match(errors[0].message, /not valid YAML/);
    const r2 = await authorizedContextOptions(LI, { loadCore: async () => { throw new Error("no such module"); }, dataRoot: scratch, onError: (e) => errors.push(e) });
    assert.deepEqual(r2, {});
  });

  test("with the real core: a connected, enabled LinkedIn session applies to LinkedIn URLs only", async () => {
    const dataRoot = join(scratch, "real");
    mkdirSync(join(dataRoot, "data", "sessions"), { recursive: true });
    mkdirSync(join(dataRoot, "config"), { recursive: true });
    const file = join(dataRoot, "data", "sessions", "linkedin.storageState.json");
    writeFileSync(file, JSON.stringify({ cookies: [{ name: "li_at", value: "v", domain: ".linkedin.com", path: "/", expires: -1 }], origins: [] }));
    const loadCore = async () => core;
    const opts = { loadCore, dataRoot, onError: quiet };
    assert.deepEqual(await authorizedContextOptions(LI, opts), {}, "not opted in yet");
    writeFileSync(join(dataRoot, "config", "outreach.yml"), "authorized_sessions:\n  boards: [linkedin]\n");
    assert.deepEqual(await authorizedContextOptions(LI, opts), { storageState: file });
    assert.deepEqual(await authorizedContextOptions("https://boards.greenhouse.io/acme/jobs/1", opts), {});
    assert.deepEqual(await authorizedContextOptions("https://linkedin.com.evil.io/jobs/1", opts), {});
    assert.deepEqual(await authorizedContextOptions("https://in.indeed.com/viewjob?jk=1", opts), {}, "another board's URL does not borrow the LinkedIn session");
  });

  test("the default loader finds the checkout's core", async () => {
    const dataRoot = join(scratch, "empty");
    mkdirSync(dataRoot, { recursive: true });
    const prev = process.env.CAREER_OPS_CODE_ROOT;
    process.env.CAREER_OPS_CODE_ROOT = ROOT;
    try {
      assert.deepEqual(await authorizedContextOptions(LI, { dataRoot, onError: (e) => { throw e; } }), {});
    } finally {
      if (prev === undefined) delete process.env.CAREER_OPS_CODE_ROOT;
      else process.env.CAREER_OPS_CODE_ROOT = prev;
    }
  });
});
