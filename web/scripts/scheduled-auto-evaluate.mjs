// Fork addition: score the roles a scheduled scan just found, so a run shows
// which of them match the candidate instead of a bare list of titles.
//
// Kept in its own file so syncing from upstream stays a one-line conflict at
// most: scheduled-jobs-runner.mjs only imports withAutoEvaluation and wraps
// executeJob's result with it. Nothing here re-implements ranking. The prompt,
// the response parser, the tool-less CLI invocations and the `rank:` stamp
// grammar all come from rank-pipeline.mjs, so the stamps this writes are the
// same ones the inbox already reads.
//
// Fail-open: a scan that succeeded stays a success. A missing CLI, a timeout or
// an unreadable answer only adds a sentence to the run message.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as yaml from "js-yaml";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";

/** Roles at or above this score count as a match. Same line AGENTS.md draws
 *  for "worth applying to". */
export const MATCH_THRESHOLD = 4;
const BATCH_SIZE = 10;
const CV_EXCERPT_CHARS = 2_000;
const MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export function autoEvaluationEnabled(env = process.env) {
  const flag = String(env.CAREER_OPS_SCHEDULED_AUTO_EVAL ?? "").trim().toLowerCase();
  return flag !== "0" && flag !== "false" && flag !== "off";
}

function stringList(values) {
  return Array.isArray(values) ? values.filter((value) => typeof value === "string" && value.trim()).map((value) => value.trim()) : [];
}

/** What the scorer is told about the candidate: target roles first (they decide
 *  what "match" means), then the CV from its first section on, so the header's
 *  phone and email never enter the prompt. */
export function buildCandidateBrief(profile, cvText) {
  const targets = profile && typeof profile === "object" && profile.target_roles && typeof profile.target_roles === "object"
    ? profile.target_roles
    : {};
  const roles = stringList(targets.primary);
  const archetypes = stringList(Array.isArray(targets.archetypes) ? targets.archetypes.map((item) => item && item.name) : []);
  const cv = String(cvText ?? "");
  const firstSection = cv.search(/^##\s/m);
  const body = (firstSection >= 0 ? cv.slice(firstSection) : "").slice(0, CV_EXCERPT_CHARS).trim();
  const parts = [];
  if (roles.length) parts.push(`TARGET ROLES (a title outside this field scores low, whatever its seniority):\n${roles.map((role) => `- ${role}`).join("\n")}`);
  if (archetypes.length) parts.push(`TARGET ARCHETYPES:\n${archetypes.map((name) => `- ${name}`).join("\n")}`);
  if (body) parts.push(`CV:\n${body}`);
  return parts.join("\n\n");
}

/** Returns new role objects, best score first; roles with no score keep their
 *  scan order after the scored ones. */
export function mergeScores(roles, scoresByUrl) {
  const merged = roles.map((role, order) => {
    const hit = role.url ? scoresByUrl.get(role.url) : undefined;
    return { order, role: hit ? { ...role, score: hit.score, reason: hit.reason } : { ...role } };
  });
  merged.sort((a, b) => {
    const left = typeof a.role.score === "number" ? a.role.score : -1;
    const right = typeof b.role.score === "number" ? b.role.score : -1;
    return right - left || a.order - b.order;
  });
  return merged.map((item) => item.role);
}

export function evaluationSummary(roles) {
  const scored = roles.filter((role) => typeof role.score === "number");
  const matches = scored.filter((role) => role.score >= MATCH_THRESHOLD).length;
  const verdict = matches === 0 ? "no matches" : `${matches} match${matches === 1 ? "" : "es"}`;
  return `Evaluated ${scored.length} of ${roles.length}: ${verdict} (${MATCH_THRESHOLD.toFixed(1)}+).`;
}

function readCandidateBrief(root) {
  let profile = null;
  try {
    profile = yaml.load(fs.readFileSync(getProfilePath(root), "utf8"));
  } catch {
    // No readable profile: the CV alone still describes the candidate.
  }
  let cv = "";
  try {
    cv = fs.readFileSync(path.join(root, "cv.md"), "utf8");
  } catch {
    // No CV yet: the target roles alone still say what a match is.
  }
  return buildCandidateBrief(profile, cv);
}

// Same call shape as rank-pipeline.mjs's private callCli: an empty working
// directory keeps the agent CLI away from the user's files, and SIGKILL ends a
// CLI that traps SIGTERM.
function defaultCallCli(cli, prompt, timeout, resolveCliLaunch) {
  const launch = resolveCliLaunch(cli.bin, cli.args(prompt));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-autoeval-"));
  try {
    return execFileSync(launch.command, launch.args, {
      cwd,
      env: { ...process.env, ...cli.env },
      encoding: "utf8",
      maxBuffer: MAX_BUFFER_BYTES,
      timeout,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

async function stampPipeline(root, scoresByUrl, rank, locks) {
  const pipelinePath = path.join(root, "data", "pipeline.md");
  if (!fs.existsSync(pipelinePath)) return;
  await locks.withPipelineLock(pipelinePath, () => {
    const current = fs.readFileSync(pipelinePath, "utf8");
    const annotations = [];
    const stamped = new Set();
    for (const entry of rank.parsePendingEntries(current)) {
      const hit = scoresByUrl.get(entry.url);
      if (!hit || stamped.has(entry.url)) continue;
      const segment = rank.formatRankSegment(hit.score, hit.reason);
      if (!segment) continue;
      stamped.add(entry.url);
      annotations.push({ raw: entry.raw, index: entry.index, segment });
    }
    if (!annotations.length) return;
    const applied = rank.applyAnnotations(current, annotations, current);
    if (applied.written) locks.replaceUserFile(pipelinePath, applied.text);
  });
}

// launchd and cron start the runner with a bare PATH (/usr/bin:/bin), where an
// agent CLI installed by Homebrew, npm or a version manager is not found, and a
// `#!/usr/bin/env node` CLI cannot find node either. Append the usual install
// directories and this node's own directory. Appended, never prepended, so a
// PATH the user did set keeps its order.
export function withCliSearchPath(currentPath, { home = os.homedir(), nodeDir = path.dirname(process.execPath) } = {}) {
  const existing = String(currentPath ?? "").split(path.delimiter).filter(Boolean);
  const extras = [nodeDir, "/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin")];
  const merged = [...existing];
  for (const dir of extras) if (dir && !merged.includes(dir)) merged.push(dir);
  return merged.join(path.delimiter);
}

function pickCli(root, rank, deps, readRememberedCli) {
  if (deps.cli !== undefined) return deps.cli;
  const forced = (deps.env ?? process.env).CAREER_OPS_RANK_CLI;
  const preferred = forced || readRememberedCli(root);
  const active = rank.CLI_CANDIDATES.find((candidate) => candidate.bin === preferred || candidate.id === preferred);
  const detect = deps.detectCli || rank.detectCli;
  return detect(active ? [active, ...rank.CLI_CANDIDATES] : rank.CLI_CANDIDATES);
}

async function scoreRoles(root, roles, deps) {
  // Loaded only when there is something to score: rank-pipeline.mjs pulls in
  // scan.mjs, and the 15-minute tick should not pay for that when idle.
  const rank = await import("../../rank-pipeline.mjs");
  const { resolveCliLaunch } = await import("../../lib/agent-launch.mjs");
  const { readRememberedCli } = await import("../../lib/agent-cli.mjs");
  // Only when the real CLI is used: the runner is a short-lived process of its
  // own, and the scan has already finished by the time this runs.
  if (deps.cli === undefined && process.platform !== "win32") process.env.PATH = withCliSearchPath(process.env.PATH);
  const cli = pickCli(root, rank, deps, readRememberedCli);
  if (!cli) return { scores: new Map(), problem: "no supported AI tool was found on this machine" };

  const callCli = deps.callCli || ((chosen, prompt, timeout) => defaultCallCli(chosen, prompt, timeout, resolveCliLaunch));
  const timeout = rank.resolveRankTimeoutMs();
  const brief = readCandidateBrief(root);
  const scorable = roles.filter((role) => role.url && role.title);
  const scores = new Map();
  let problem = null;

  for (let start = 0; start < scorable.length; start += BATCH_SIZE) {
    const batch = scorable.slice(start, start + BATCH_SIZE);
    let response;
    try {
      response = callCli(cli, rank.buildPrompt(batch.map((role) => ({ company: role.company ?? "", title: role.title, url: role.url })), brief), timeout);
    } catch (error) {
      problem = rank.describeCliFailure(error, cli.bin, timeout);
      continue;
    }
    for (const item of rank.parseBatchResponse(response)) {
      const role = batch[item.id];
      // A score with no reason is not written: same contract as the stamp.
      if (!role || scores.has(role.url) || !rank.formatRankSegment(item.score, item.reason)) continue;
      const score = Number(Math.min(5, Math.max(0, item.score)).toFixed(1));
      scores.set(role.url, { score, reason: String(item.reason).trim() });
    }
  }

  if (scores.size) {
    const pipelineLock = await import("../../pipeline-lock.mjs");
    const trackerUtils = await import("../../tracker-utils.mjs");
    await stampPipeline(root, scores, rank, {
      withPipelineLock: pipelineLock.withPipelineLock,
      replaceUserFile: trackerUtils.replaceUserFile,
    });
  }
  return { scores, problem };
}

/**
 * Wraps executeJob's result. Returns the same object untouched when there is
 * nothing to evaluate; otherwise a new result whose roles carry score/reason
 * and whose message says how many matched.
 */
export async function withAutoEvaluation(root, _job, result, deps = {}) {
  if (!result || result.state !== "success") return result;
  if (!Array.isArray(result.roles) || result.roles.length === 0) return result;
  if (!autoEvaluationEnabled(deps.env ?? process.env)) return result;

  try {
    const { scores, problem } = await scoreRoles(root, result.roles, deps);
    if (!scores.size) {
      return { ...result, message: `${result.message} Auto-evaluation did not finish: ${problem || "the AI tool returned no scores"}.` };
    }
    const roles = mergeScores(result.roles, scores);
    return { ...result, roles, message: `${result.message} ${evaluationSummary(roles)}` };
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { ...result, message: `${result.message} Auto-evaluation did not finish: ${why.slice(0, 200)}.` };
  }
}
