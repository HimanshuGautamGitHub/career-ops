// GET /api/outreach/leads → { leads: LeadRecord[], warnings: string[] }
// Reads data/leads.jsonl through `outreach-scan.mjs list --json` (the store's
// only owner). Read-only.
import { NextResponse } from "next/server";
import { listResultHttp } from "@/lib/outreach/cli-result.mjs";
import { OUTREACH_SCRIPT, dataRootProblem, runOutreachCli, scriptMissing } from "@/lib/outreach/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const problem = dataRootProblem();
  if (problem) return problem;
  if (scriptMissing(OUTREACH_SCRIPT)) {
    return NextResponse.json({ error: "Outreach needs outreach-scan.mjs in your career-ops checkout.", code: "core-script-missing" }, { status: 503 });
  }
  const mapped = listResultHttp(await runOutreachCli(["list", "--json"]));
  return NextResponse.json(mapped.body, { status: mapped.status });
}
