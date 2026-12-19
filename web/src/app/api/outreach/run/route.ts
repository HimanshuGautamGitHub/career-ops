// POST /api/outreach/run (no body)
//   → 200 { result: { added, queued, skipped, invalid[], errors[], leads[] } } | { error }
// `outreach-scan.mjs run --json`: strong-fit Evaluated tracker roles with no
// saved contact become "find the decision-maker" nudges. Reads the tracker,
// never writes it.
import { NextResponse } from "next/server";
import { processResultHttp } from "@/lib/outreach/cli-result.mjs";
import { OUTREACH_SCRIPT, dataRootProblem, runOutreachCli, scriptMissing } from "@/lib/outreach/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const problem = dataRootProblem();
  if (problem) return problem;
  if (scriptMissing(OUTREACH_SCRIPT)) {
    return NextResponse.json({ error: "Outreach needs outreach-scan.mjs in your career-ops checkout.", code: "core-script-missing" }, { status: 503 });
  }
  const mapped = processResultHttp(await runOutreachCli(["run", "--json"]), "Checking tracker roles");
  return NextResponse.json(mapped.body, { status: mapped.status });
}
