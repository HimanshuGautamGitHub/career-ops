#!/usr/bin/env node
// Fork addition: candidate.mjs — run one checkout for more than one candidate.
//
//   node web/scripts/candidate.mjs create <name> [--port N]
//   node web/scripts/candidate.mjs list
//   node web/scripts/candidate.mjs web <name> [dev|start] [-- next flags]
//   node web/scripts/candidate.mjs schedule <name> install|uninstall
//   node web/scripts/candidate.mjs env <name>
//
// A profile is a normal data root in ~/career-ops-profiles/<name> (or under
// CAREER_OPS_PROFILES_DIR). `default` is the checkout's own data root: it is
// listed and can be started, and is never created, moved or written by this
// script. The decisions are in ../src/lib/candidate-profiles.mjs; see
// docs/MULTI_CANDIDATE.md for what is and is not isolated.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../lib/is-main-module.mjs";
import { getCareerOpsRoot } from "../../path-resolver.mjs";
import {
  DEFAULT_PORT,
  DEFAULT_PROFILE,
  PROFILE_FILE,
  buildDir,
  isValidPort,
  nextFreePort,
  parseProfileFile,
  profileEnv,
  profileFileContents,
  profileLocationError,
  profileNameError,
  profileRoot,
  profilesHome,
  scheduleLabel,
  shellExports,
  tsconfigContents,
  tsconfigFile,
} from "../src/lib/candidate-profiles.mjs";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const codeRoot = path.resolve(webDir, "..");

const USAGE = `Usage: node web/scripts/candidate.mjs <command>

  create <name> [--port N]         Create a profile folder with onboarding templates.
  list                             Show every profile, its folder, port and schedule.
  web <name> [dev|start] [-- ...]  Run the web app for a profile on its own port.
  schedule <name> install|uninstall
                                   Install or remove that profile's scheduled-scan worker.
  env <name>                       Print shell exports: eval "$(node web/scripts/candidate.mjs env <name>)"

"${DEFAULT_PROFILE}" names the checkout's own data root (port ${DEFAULT_PORT}).
`;

class UsageError extends Error {}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return null;
    throw err;
  }
}

function home() {
  return profilesHome(process.env, os.homedir());
}

/** Every created profile: a folder under the profiles home that holds a settings file. */
function createdProfiles() {
  let names;
  try {
    names = fs.readdirSync(home());
  } catch (err) {
    if (err.code === "ENOENT") return [];
    throw err;
  }
  return names
    .map((name) => {
      const root = profileRoot(home(), name);
      const settings = parseProfileFile(readText(path.join(root, PROFILE_FILE)));
      return settings && !profileNameError(name) ? { name, root, port: settings.port } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The profile a command names, or a UsageError that says how to get one. */
function requireProfile(name) {
  if (!name) throw new UsageError("name a profile (see `list`)");
  if (name === DEFAULT_PROFILE) return { name, root: getCareerOpsRoot(), port: DEFAULT_PORT };
  const found = createdProfiles().find((p) => p.name === name);
  if (!found) throw new UsageError(`no profile "${name}" in ${home()}; create it with: node web/scripts/candidate.mjs create ${name}`);
  return found;
}

function create(args) {
  const [name, ...rest] = args;
  const nameError = profileNameError(name);
  if (nameError) throw new UsageError(nameError);

  const existing = createdProfiles();
  let port = nextFreePort(existing.map((p) => p.port));
  const portAt = rest.indexOf("--port");
  if (portAt !== -1) {
    port = Number(rest[portAt + 1]);
    if (!isValidPort(port)) throw new UsageError("--port takes a number from 1024 to 65535");
    const holder = port === DEFAULT_PORT ? DEFAULT_PROFILE : existing.find((p) => p.port === port)?.name;
    if (holder) throw new UsageError(`port ${port} belongs to the "${holder}" profile`);
  }

  const root = profileRoot(home(), name);
  const locationError = profileLocationError(root, codeRoot);
  if (locationError) throw new UsageError(locationError);
  // An existing folder is never adopted: it may be someone's data root already.
  if (fs.existsSync(root)) throw new UsageError(`${root} already exists; choose another name or remove it yourself`);

  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, PROFILE_FILE), profileFileContents(port));

  // The same command onboarding runs, pointed at the new folder.
  const doctor = spawnSync(process.execPath, [path.join(codeRoot, "doctor.mjs"), "--json", "--init-templates"], {
    cwd: codeRoot,
    env: profileEnv({ name, root, env: process.env }),
    encoding: "utf8",
  });
  if (doctor.status !== 0) {
    process.stderr.write(doctor.stderr || doctor.stdout || "");
    throw new Error(`doctor.mjs --init-templates failed for ${root} (exit ${doctor.status}); the folder was created and is otherwise empty`);
  }

  console.log(`Created profile "${name}" at ${root} (port ${port}).

Next:
  node web/scripts/candidate.mjs web ${name}            # open http://localhost:${port} and finish onboarding there
  eval "$(node web/scripts/candidate.mjs env ${name})"  # or point an agent CLI at it, then run it from the checkout
  node web/scripts/candidate.mjs schedule ${name} install`);
}

function scheduleInstalled(name) {
  if (process.platform !== "darwin") return null;
  return fs.existsSync(path.join(os.homedir(), "Library", "LaunchAgents", `${scheduleLabel(name)}.plist`));
}

function list() {
  const rows = [{ name: DEFAULT_PROFILE, root: getCareerOpsRoot(), port: DEFAULT_PORT }, ...createdProfiles()];
  for (const row of rows) {
    const installed = scheduleInstalled(row.name);
    const schedule = installed === null ? "" : installed ? "  schedule: installed" : "  schedule: not installed";
    console.log(`${row.name.padEnd(16)} http://localhost:${row.port}${schedule}\n${" ".repeat(17)}${row.root}`);
  }
}

function runWeb(args) {
  const split = args.indexOf("--");
  const [name, mode = "dev"] = split === -1 ? args : args.slice(0, split);
  const extra = split === -1 ? [] : args.slice(split + 1);
  if (mode !== "dev" && mode !== "start") throw new UsageError("the web mode is dev or start");
  const profile = requireProfile(name);
  const env = profileEnv({ ...profile, env: process.env });

  if (profile.name !== DEFAULT_PROFILE) {
    // Written before next starts: next adds its type folders to this file and
    // leaves the tracked tsconfig.json alone.
    const tsconfig = path.join(webDir, tsconfigFile(profile.name));
    if (!fs.existsSync(tsconfig)) fs.writeFileSync(tsconfig, tsconfigContents(profile.name));
  }

  if (mode === "start" && !fs.existsSync(path.join(webDir, buildDir(profile.name), "BUILD_ID"))) {
    console.error(`candidate: no production build in web/${buildDir(profile.name)} yet, building...`);
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const build = spawnSync(npm, ["run", "build"], { cwd: webDir, env, stdio: "inherit", shell: process.platform === "win32" });
    if (build.status !== 0) throw new Error(`next build failed (exit ${build.status})`);
  }

  console.error(`candidate: "${profile.name}" → ${profile.root} on port ${profile.port}`);
  const result = spawnSync(process.execPath, [path.join(webDir, "server.mjs"), mode, "-p", String(profile.port), ...extra], {
    cwd: webDir,
    env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.signal ? 128 + (os.constants.signals[result.signal] ?? 0) : result.status ?? 1;
}

function schedule(args) {
  const [name, action] = args;
  if (action !== "install" && action !== "uninstall") throw new UsageError("schedule takes install or uninstall");
  const profile = requireProfile(name);
  // The label hook exists for launchd only. On Linux every profile would share
  // the one marked crontab line, and on Windows the one task name, so a named
  // profile is refused there rather than replacing another candidate's schedule.
  if (profile.name !== DEFAULT_PROFILE && process.platform !== "darwin") {
    throw new UsageError("per-profile schedules are supported on macOS only; on this OS a second schedule would replace the first");
  }
  const result = spawnSync("sh", [path.join(webDir, "scripts", `${action}-scan-schedule.sh`)], {
    cwd: codeRoot,
    env: profileEnv({ ...profile, env: process.env }),
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

function printEnv(args) {
  process.stdout.write(shellExports(requireProfile(args[0])));
}

const COMMANDS = { create, list, web: runWeb, schedule, env: printEnv };

export function main(argv) {
  const [command, ...args] = argv;
  if (!command || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return;
  }
  const run = COMMANDS[command];
  if (!run) throw new UsageError(`unknown command "${command}"`);
  run(args);
}

if (isMainModule(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`candidate: ${err.message}`);
    process.exitCode = 2;
  }
}
