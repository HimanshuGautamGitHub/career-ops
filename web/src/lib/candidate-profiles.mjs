// Fork addition: more than one candidate on one checkout.
//
// A "candidate profile" is an ordinary career-ops data root (DATA_CONTRACT.md →
// "Custom Data Directory") kept in its own folder outside the checkout, plus
// the three things that are otherwise one-per-checkout: the web port, Next's
// build directory and the scheduled-scan launchd label. Nothing here changes
// how a data root is resolved: a profile is selected by starting a process with
// CAREER_OPS_ROOT set, exactly as the core already supports.
//
// Called a *candidate* profile because `config/profile.yml` and
// CAREER_OPS_PROFILE already mean something else.
//
// Pure: every filesystem and environment access is an argument, so
// web/tests/lib/candidate-profiles.test.mjs runs it without touching the disk.
// The side effects are in web/scripts/candidate.mjs.

import path from "node:path";

/** The checkout's own data root, resolved the way it always was. Never created, moved or edited here. */
export const DEFAULT_PROFILE = "default";
export const DEFAULT_PORT = 3000;
export const FIRST_PROFILE_PORT = 3001;
export const BASE_SCHEDULE_LABEL = "io.career-ops.scheduled-scan";
/** Per-profile settings, stored inside the profile's own folder. */
export const PROFILE_FILE = ".candidate-profile.json";

// A name ends up in a folder name, a launchd label, a plist filename and a
// build-directory name, so it is limited to what is safe in all four.
const NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;

// Variables that select a data root or one of its files. A named profile sets
// CAREER_OPS_ROOT and drops the rest, so a value exported in the shell for one
// candidate cannot redirect another candidate's tracker or portals.
export const DATA_SELECTING_VARS = [
  "CAREER_OPS_ROOT",
  "CAREER_OPS_DATA_DIR",
  "CAREER_OPS_TRACKER",
  "CAREER_OPS_PROFILE",
  "CAREER_OPS_PORTALS",
  "CAREER_OPS_PIPELINE",
  "CAREER_OPS_SCAN_HISTORY",
  "CAREER_OPS_BLACKLIST",
  "CAREER_OPS_SCHEDULED_JOBS_PATH",
  "CAREER_OPS_SCHEDULE_LABEL",
  "CAREER_OPS_TSCONFIG",
  "BUILD_DIST",
];

/**
 * @param {string} name
 * @returns {string | null} Why the name is refused, or null when it is usable for a new profile.
 */
export function profileNameError(name) {
  if (typeof name !== "string" || !NAME_RE.test(name)) {
    return "a profile name is 1-31 characters: lowercase letters, digits and hyphens, starting with a letter or digit";
  }
  if (name === DEFAULT_PROFILE) return `"${DEFAULT_PROFILE}" is reserved for the checkout's own data root`;
  return null;
}

/**
 * Where profiles live: CAREER_OPS_PROFILES_DIR, else ~/career-ops-profiles.
 *
 * @param {NodeJS.ProcessEnv} env
 * @param {string} home
 * @returns {string}
 */
export function profilesHome(env, home) {
  const configured = env.CAREER_OPS_PROFILES_DIR?.trim();
  return configured ? path.resolve(configured) : path.join(home, "career-ops-profiles");
}

export function profileRoot(home, name) {
  return path.join(home, name);
}

function isWithin(child, parent) {
  const rel = path.relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * A profile inside the checkout would be swept up by git and by every script
 * that walks the checkout, and a checkout inside a profile is the same mistake
 * the other way round.
 *
 * @param {string} root      The profile folder
 * @param {string} codeRoot  The career-ops checkout
 * @returns {string | null}
 */
export function profileLocationError(root, codeRoot) {
  if (isWithin(root, codeRoot)) return `${root} is inside the career-ops checkout; profiles live outside it (set CAREER_OPS_PROFILES_DIR)`;
  if (isWithin(codeRoot, root)) return `${root} contains the career-ops checkout`;
  return null;
}

export function scheduleLabel(name) {
  return name === DEFAULT_PROFILE ? BASE_SCHEDULE_LABEL : `${BASE_SCHEDULE_LABEL}.${name}`;
}

/** Next's build directory for a profile, relative to web/. Matches web/.gitignore's `/.next*`. */
export function buildDir(name) {
  return name === DEFAULT_PROFILE ? ".next" : `.next-${name}`;
}

/** The profile's own tsconfig, relative to web/. Also under `/.next*`, so it is never tracked. */
export function tsconfigFile(name) {
  return `${buildDir(name)}.tsconfig.json`;
}

/**
 * Next adds its generated type folders to whichever tsconfig it is given. This
 * one extends the tracked file and takes those additions instead of it.
 */
export function tsconfigContents(name) {
  const dist = buildDir(name);
  return `${JSON.stringify(
    {
      extends: "./tsconfig.json",
      include: ["next-env.d.ts", "**/*.ts", "**/*.tsx", `${dist}/types/**/*.ts`, `${dist}/dev/types/**/*.ts`],
      exclude: ["node_modules"],
    },
    null,
    2,
  )}\n`;
}

export function isValidPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535;
}

/**
 * The lowest free port from 3001 up. 3000 stays with the default profile.
 *
 * @param {number[]} taken Ports other profiles already hold
 * @returns {number}
 */
export function nextFreePort(taken) {
  const used = new Set(taken);
  let port = FIRST_PROFILE_PORT;
  while (used.has(port)) port += 1;
  return port;
}

/**
 * @param {string | null} text Contents of the profile's settings file, or null when absent
 * @returns {{port: number} | null} Null when the file is missing or not a usable settings file
 */
export function parseProfileFile(text) {
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  return parsed && isValidPort(parsed.port) ? { port: parsed.port } : null;
}

export function profileFileContents(port) {
  return `${JSON.stringify({ port }, null, 2)}\n`;
}

/**
 * The environment a process needs to act as one candidate.
 *
 * The default profile returns the environment unchanged: the checkout keeps
 * resolving its data root through the variables or marker it already has.
 *
 * @param {object} input
 * @param {string} input.name
 * @param {string} input.root  Absolute profile folder (unused for the default profile)
 * @param {NodeJS.ProcessEnv} input.env
 * @returns {NodeJS.ProcessEnv}
 */
export function profileEnv({ name, root, env }) {
  if (name === DEFAULT_PROFILE) return { ...env };
  const out = { ...env };
  for (const key of DATA_SELECTING_VARS) delete out[key];
  return {
    ...out,
    CAREER_OPS_ROOT: root,
    CAREER_OPS_SCHEDULE_LABEL: scheduleLabel(name),
    BUILD_DIST: buildDir(name),
    CAREER_OPS_TSCONFIG: tsconfigFile(name),
  };
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * Shell lines that make the current shell act as one candidate, for running an
 * agent CLI or a core script: `eval "$(node web/scripts/candidate.mjs env <name>)"`.
 * Only the data root is exported; the web-only variables stay with `web`.
 */
export function shellExports({ name, root }) {
  const unset = DATA_SELECTING_VARS.map((key) => `unset ${key}`);
  if (name === DEFAULT_PROFILE) return `${unset.join("\n")}\n`;
  return `${unset.join("\n")}\nexport CAREER_OPS_ROOT=${shellQuote(root)}\n`;
}
