import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BASE_SCHEDULE_LABEL,
  DATA_SELECTING_VARS,
  DEFAULT_PROFILE,
  PROFILE_FILE,
  buildDir,
  nextFreePort,
  parseProfileFile,
  profileEnv,
  profileFileContents,
  profileLocationError,
  profileNameError,
  profilesHome,
  scheduleLabel,
  shellExports,
  tsconfigContents,
  tsconfigFile,
} from "../../src/lib/candidate-profiles.mjs";

const WEB = path.resolve(import.meta.dirname, "../..");
const CLI = path.join(WEB, "scripts", "candidate.mjs");

test("accepts names that are safe in a folder, a launchd label and a build directory", () => {
  for (const name of ["himanshu", "nikita-2", "a", "7up"]) assert.equal(profileNameError(name), null, name);
});

test("refuses names that would escape a folder or break a label", () => {
  for (const name of ["", "Himanshu", "../x", "a b", "a.b", "-a", "a/b", "a'b", "x".repeat(32), undefined]) {
    assert.ok(profileNameError(name), String(name));
  }
});

test("refuses the reserved default name for a new profile", () => {
  assert.match(profileNameError(DEFAULT_PROFILE), /reserved/);
});

test("profiles live in ~/career-ops-profiles unless CAREER_OPS_PROFILES_DIR says otherwise", () => {
  assert.equal(profilesHome({}, "/home/u"), path.join("/home/u", "career-ops-profiles"));
  assert.equal(profilesHome({ CAREER_OPS_PROFILES_DIR: "/data/people" }, "/home/u"), path.resolve("/data/people"));
});

test("refuses a profile inside the checkout, and a checkout inside a profile", () => {
  assert.match(profileLocationError("/repo/profiles/h", "/repo"), /inside the career-ops checkout/);
  assert.match(profileLocationError("/repo", "/repo"), /inside the career-ops checkout/);
  assert.match(profileLocationError("/home/u", "/home/u/repo"), /contains the career-ops checkout/);
  assert.equal(profileLocationError("/home/u/career-ops-profiles/h", "/home/u/repo"), null);
  assert.equal(profileLocationError("/repo-profiles/h", "/repo"), null);
});

test("each profile gets its own schedule label, and default keeps upstream's", () => {
  assert.equal(scheduleLabel(DEFAULT_PROFILE), BASE_SCHEDULE_LABEL);
  assert.equal(scheduleLabel("himanshu"), `${BASE_SCHEDULE_LABEL}.himanshu`);
  assert.notEqual(scheduleLabel("himanshu"), scheduleLabel("nikita"));
});

test("build directory and tsconfig stay under web/.gitignore's /.next* pattern", () => {
  assert.equal(buildDir(DEFAULT_PROFILE), ".next");
  assert.equal(buildDir("himanshu"), ".next-himanshu");
  assert.ok(tsconfigFile("himanshu").startsWith(".next"));
  const ignore = fs.readFileSync(path.join(WEB, ".gitignore"), "utf8");
  assert.match(ignore, /^\/\.next\*$/m);
});

test("the profile tsconfig extends the tracked one and names its own type folders", () => {
  const parsed = JSON.parse(tsconfigContents("himanshu"));
  assert.equal(parsed.extends, "./tsconfig.json");
  assert.ok(parsed.include.includes(".next-himanshu/types/**/*.ts"));
  assert.ok(parsed.include.includes(".next-himanshu/dev/types/**/*.ts"));
});

test("ports start at 3001 and skip the ones already held", () => {
  assert.equal(nextFreePort([]), 3001);
  assert.equal(nextFreePort([3001, 3002]), 3003);
  assert.equal(nextFreePort([3002]), 3001);
});

test("a settings file round-trips, and anything else reads as no profile", () => {
  assert.deepEqual(parseProfileFile(profileFileContents(3004)), { port: 3004 });
  assert.equal(parseProfileFile(null), null);
  assert.equal(parseProfileFile("not json"), null);
  assert.equal(parseProfileFile('{"port":"3001"}'), null);
  assert.equal(parseProfileFile('{"port":80}'), null);
});

test("a named profile sets its root and drops every inherited data-selecting variable", () => {
  const inherited = Object.fromEntries(DATA_SELECTING_VARS.map((key) => [key, "/someone/else"]));
  const env = profileEnv({ name: "himanshu", root: "/p/himanshu", env: { ...inherited, PATH: "/bin" } });
  assert.equal(env.CAREER_OPS_ROOT, "/p/himanshu");
  assert.equal(env.CAREER_OPS_SCHEDULE_LABEL, `${BASE_SCHEDULE_LABEL}.himanshu`);
  assert.equal(env.BUILD_DIST, ".next-himanshu");
  assert.equal(env.CAREER_OPS_TSCONFIG, ".next-himanshu.tsconfig.json");
  assert.equal(env.PATH, "/bin");
  for (const key of ["CAREER_OPS_DATA_DIR", "CAREER_OPS_TRACKER", "CAREER_OPS_PROFILE", "CAREER_OPS_PORTALS", "CAREER_OPS_SCHEDULED_JOBS_PATH"]) {
    assert.equal(env[key], undefined, key);
  }
});

test("the default profile leaves the environment exactly as it was", () => {
  const env = { CAREER_OPS_ROOT: "/elsewhere", PATH: "/bin" };
  assert.deepEqual(profileEnv({ name: DEFAULT_PROFILE, root: "/repo", env }), env);
});

test("shell exports quote the root and clear the other selectors", () => {
  const out = shellExports({ name: "himanshu", root: "/p/it's here" });
  assert.match(out, /^unset CAREER_OPS_TRACKER$/m);
  assert.match(out, /^export CAREER_OPS_ROOT='\/p\/it'\\''s here'$/m);
  assert.doesNotMatch(shellExports({ name: DEFAULT_PROFILE, root: "/repo" }), /export/);
});

// ---- the hooks in upstream files: one line each, and the default unchanged ----

test("the schedule scripts and the status check read the label hook with upstream's default", () => {
  for (const script of ["install-scan-schedule.sh", "uninstall-scan-schedule.sh"]) {
    const text = fs.readFileSync(path.join(WEB, "scripts", script), "utf8");
    assert.match(text, /^LABEL=\$\{CAREER_OPS_SCHEDULE_LABEL:-io\.career-ops\.scheduled-scan\}$/m, script);
  }
  const status = fs.readFileSync(path.join(WEB, "src", "lib", "scheduler-status.ts"), "utf8");
  assert.match(status, /CAREER_OPS_SCHEDULE_LABEL\?\.trim\(\) \|\| "io\.career-ops\.scheduled-scan"/);
});

test("next.config.mjs reads the tsconfig hook", () => {
  const text = fs.readFileSync(path.join(WEB, "next.config.mjs"), "utf8");
  assert.match(text, /CAREER_OPS_TSCONFIG \? \{ typescript: \{ tsconfigPath: process\.env\.CAREER_OPS_TSCONFIG \} \}/);
});

// ---- the CLI, against a throwaway profiles home ----

function sandbox(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "co-candidates-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (...args) =>
    spawnSync(process.execPath, [CLI, ...args], {
      encoding: "utf8",
      env: { ...process.env, CAREER_OPS_PROFILES_DIR: dir, CAREER_OPS_ROOT: "", CAREER_OPS_DATA_DIR: "" },
    });
  return { dir, run };
}

test("create makes a profile folder with onboarding templates and its own port", (t) => {
  const { dir, run } = sandbox(t);
  const first = run("create", "himanshu");
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(parseProfileFile(fs.readFileSync(path.join(dir, "himanshu", PROFILE_FILE), "utf8")), { port: 3001 });
  assert.ok(fs.existsSync(path.join(dir, "himanshu", "modes", "_profile.md")), "doctor --init-templates ran under the new root");

  const second = run("create", "other");
  assert.equal(second.status, 0, second.stderr);
  assert.equal(parseProfileFile(fs.readFileSync(path.join(dir, "other", PROFILE_FILE), "utf8")).port, 3002);
});

test("create refuses an existing folder, a taken port and a bad name, and writes nothing", (t) => {
  const { dir, run } = sandbox(t);
  fs.mkdirSync(path.join(dir, "taken"));
  fs.writeFileSync(path.join(dir, "taken", "cv.md"), "someone's CV");

  const existing = run("create", "taken");
  assert.equal(existing.status, 2);
  assert.match(existing.stderr, /already exists/);
  assert.deepEqual(fs.readdirSync(path.join(dir, "taken")), ["cv.md"]);

  assert.equal(run("create", "x", "--port", "3000").status, 2);
  assert.equal(run("create", "../escape").status, 2);
  assert.equal(run("create", "default").status, 2);
  assert.deepEqual(fs.readdirSync(dir), ["taken"]);
});

test("list shows the default profile first, then created ones with their ports", (t) => {
  const { dir, run } = sandbox(t);
  run("create", "himanshu");
  const out = run("list");
  assert.equal(out.status, 0, out.stderr);
  const lines = out.stdout.split("\n");
  assert.match(lines[0], /^default\s+http:\/\/localhost:3000/);
  assert.ok(out.stdout.includes("http://localhost:3001"));
  assert.ok(out.stdout.includes(path.join(dir, "himanshu")));
});

test("env prints the profile's root, and an unknown profile is a usage error", (t) => {
  const { dir, run } = sandbox(t);
  run("create", "himanshu");
  assert.ok(run("env", "himanshu").stdout.includes(`export CAREER_OPS_ROOT='${path.join(dir, "himanshu")}'`));
  const missing = run("env", "nobody");
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /no profile "nobody"/);
});

// ---- two schedules side by side, against the real scripts with launchctl stubbed ----

const SCHEDULE_STUBS = {
  uname: "echo Darwin",
  id: 'if [ "${1:-}" = "-u" ]; then echo 1000; else exit 1; fi',
  launchctl: 'echo "$*" >> "$FAKE_LAUNCHCTL_LOG"',
  sleep: "exit 0",
};

test("a profile's schedule installs beside the default one, and uninstalling it leaves the default alone", { skip: process.platform === "win32" }, (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "co-candidate-sched-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  for (const [name, body] of Object.entries(SCHEDULE_STUBS)) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  }
  const home = path.join(dir, "home");
  const nikita = path.join(dir, "nikita");
  const himanshu = path.join(dir, "himanshu");
  for (const d of [home, nikita, himanshu]) fs.mkdirSync(d);
  const log = path.join(dir, "launchctl.log");
  const base = { ...process.env, HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_LAUNCHCTL_LOG: log };
  const sh = (script, env) => spawnSync("sh", [path.join(WEB, "scripts", script)], { encoding: "utf8", env });
  const agents = path.join(home, "Library", "LaunchAgents");
  const defaultPlist = path.join(agents, `${BASE_SCHEDULE_LABEL}.plist`);
  const profilePlist = path.join(agents, `${BASE_SCHEDULE_LABEL}.himanshu.plist`);

  // The first candidate, installed the way upstream documents it.
  const first = sh("install-scan-schedule.sh", profileEnv({ name: DEFAULT_PROFILE, root: nikita, env: { ...base, CAREER_OPS_ROOT: nikita } }));
  assert.equal(first.status, 0, first.stderr);
  const defaultBefore = fs.readFileSync(defaultPlist, "utf8");
  fs.writeFileSync(log, "");

  const second = sh("install-scan-schedule.sh", profileEnv({ name: "himanshu", root: himanshu, env: { ...base, CAREER_OPS_ROOT: nikita } }));
  assert.equal(second.status, 0, second.stderr);
  const profileText = fs.readFileSync(profilePlist, "utf8");
  assert.ok(profileText.includes(`<string>${BASE_SCHEDULE_LABEL}.himanshu</string>`));
  assert.ok(profileText.includes(`CAREER_OPS_ROOT=&apos;${himanshu}&apos;`) || profileText.includes(`CAREER_OPS_ROOT='${himanshu}'`));
  assert.ok(!profileText.includes(nikita), "the profile's job never names the other candidate's root");
  assert.equal(fs.readFileSync(defaultPlist, "utf8"), defaultBefore, "the default schedule is byte-for-byte unchanged");
  assert.ok(fs.existsSync(path.join(himanshu, "data")), "the store folder is created under the profile");
  for (const call of fs.readFileSync(log, "utf8").trim().split("\n")) {
    assert.ok(!call.endsWith(`/${BASE_SCHEDULE_LABEL}`) && !call.endsWith(`${BASE_SCHEDULE_LABEL}.plist`), `touched the default job: ${call}`);
  }

  const removed = sh("uninstall-scan-schedule.sh", profileEnv({ name: "himanshu", root: himanshu, env: base }));
  assert.equal(removed.status, 0, removed.stderr);
  assert.ok(!fs.existsSync(profilePlist));
  assert.equal(fs.readFileSync(defaultPlist, "utf8"), defaultBefore);
});
