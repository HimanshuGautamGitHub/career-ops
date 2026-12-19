// @ts-check
// Map `outreach-scan.mjs <add|run|list> --json` results to HTTP. Fork-owned.
//
// The CLI is the only writer of data/leads.jsonl and the agent inbox; the
// routes only orchestrate it (web/AGENTS.md rule 1). Its JSON:
//   add/run → {added:[record], skipped, invalid:[{error}], errors:[{leadId,company,error}]}
//             exit 1 when anything was invalid or failed to queue
//   list    → [record] (sorted by score); warnings on stderr
//   usage / missing profile → exit 1, no JSON, `outreach-scan: <message>` on stderr

/** @typedef {{code: number, stdout: string, stderr: string, spawnFailed: boolean, timedOut: boolean}} CliRun */

/** The CLI's own one-line reason, without its prefix. @param {string} stderr */
export function cliReason(stderr) {
  const line = String(stderr || "")
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("outreach-scan:"));
  return line ? line.replace(/^outreach-scan:\s*/, "").slice(0, 300) : "";
}

/** @param {string} stdout */
function parseJson(stdout) {
  try {
    return JSON.parse(String(stdout || "").trim());
  } catch {
    return undefined;
  }
}

/** @param {string} reason */
function friendlyReason(reason) {
  if (/^no profile at /.test(reason)) return "career-ops has no profile yet (config/profile.yml). Finish onboarding first, then come back.";
  return reason;
}

/**
 * @param {CliRun} run
 * @param {string} action  e.g. "Adding the post"
 * @returns {{status: number, body: Record<string, unknown>}}
 */
export function processResultHttp(run, action) {
  if (run.spawnFailed) return { status: 500, body: { error: `${action} failed: career-ops couldn't run outreach-scan.mjs.` } };
  if (run.timedOut) return { status: 504, body: { error: `${action} took too long and was stopped. Check the inbox before trying again.` } };
  const doc = parseJson(run.stdout);
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || !Array.isArray(doc.added)) {
    const reason = friendlyReason(cliReason(run.stderr));
    return { status: run.code === 1 && reason ? 422 : 500, body: { error: reason || `${action} failed.` } };
  }
  const added = /** @type {any[]} */ (doc.added);
  const invalid = (Array.isArray(doc.invalid) ? doc.invalid : []).map((/** @type {any} */ i) => String(i?.error ?? "invalid lead").slice(0, 200));
  const errors = (Array.isArray(doc.errors) ? doc.errors : []).map((/** @type {any} */ e) => String(e?.error ?? "not queued").slice(0, 300));
  const result = {
    added: added.length,
    queued: added.filter((r) => r && r.action && r.action !== "none").length,
    skipped: Number.isFinite(Number(doc.skipped)) ? Number(doc.skipped) : 0,
    invalid,
    errors,
    leads: added.map((r) => ({
      id: String(r?.id ?? ""),
      name: String(r?.name ?? "").slice(0, 120),
      company: String(r?.company ?? "").slice(0, 100),
      title: String(r?.title ?? "").slice(0, 200),
      score: Number.isFinite(Number(r?.score)) ? Number(r.score) : 0,
      action: String(r?.action ?? "none"),
    })),
  };
  if (!added.length && !result.skipped && invalid.length) {
    return { status: 422, body: { error: `That post couldn't be added: ${invalid[0]}.`, result } };
  }
  return { status: 200, body: { result } };
}

/**
 * @param {CliRun} run
 * @returns {{status: number, body: Record<string, unknown>}}
 */
export function listResultHttp(run) {
  if (run.spawnFailed) return { status: 500, body: { error: "career-ops couldn't run outreach-scan.mjs." } };
  if (run.timedOut) return { status: 504, body: { error: "Reading your leads took too long. Try again." } };
  const doc = parseJson(run.stdout);
  if (run.code !== 0 || !Array.isArray(doc)) {
    return { status: 500, body: { error: friendlyReason(cliReason(run.stderr)) || "Couldn't read your leads." } };
  }
  const warnings = String(run.stderr || "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("warning:"))
    .map((l) => l.replace(/^warning:\s*/, "").slice(0, 300));
  return { status: 200, body: { leads: doc, warnings } };
}
