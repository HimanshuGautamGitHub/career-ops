// POST /api/outreach/add  body { name?, title?, company, url?, text? }
//   → 200 { result: { added, queued, skipped, invalid[], errors[], leads[] } }
//   → 400/422 { error }
// Scores one pasted hiring post via `outreach-scan.mjs add ... --json`. A strong
// match queues a draft in the user's own inbox; nothing is ever sent.
import { NextResponse } from "next/server";
import { readJsonObject } from "@/lib/json-body";
import { buildAddArgs } from "@/lib/outreach/input.mjs";
import { processResultHttp } from "@/lib/outreach/cli-result.mjs";
import { OUTREACH_SCRIPT, dataRootProblem, runOutreachCli, scriptMissing } from "@/lib/outreach/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 256 * 1024;

export async function POST(req: Request) {
  const body = await readJsonObject(req, { maxBytes: MAX_BODY_BYTES });
  if (!body) return NextResponse.json({ error: "Send the post details as JSON." }, { status: 400 });
  const built = buildAddArgs(body);
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });
  const problem = dataRootProblem();
  if (problem) return problem;
  if (scriptMissing(OUTREACH_SCRIPT)) {
    return NextResponse.json({ error: "Outreach needs outreach-scan.mjs in your career-ops checkout.", code: "core-script-missing" }, { status: 503 });
  }
  const mapped = processResultHttp(await runOutreachCli(built.args), "Adding the post");
  return NextResponse.json(mapped.body, { status: mapped.status });
}
