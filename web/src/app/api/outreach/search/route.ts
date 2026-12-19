// Board searches the user starts from the Outreach page.
//
// POST /api/outreach/search  body { board: "linkedin"|"indeed"|"naukri", mode: "jobs"|"posts", queries?: string[], limit?: number }
//   → 202 { job }            the search runs in the background (board-search.mjs)
//   → 409 { error, job }     another search is still running
//   → 400 / 503 { error }
// GET /api/outreach/search?id=<id> → { job } | 404
// GET /api/outreach/search         → { jobs: SearchJob[] } (most recent first)
//
// SearchJob = { id, board, mode, queries, limit, state: "running"|"done"|"error",
//               startedAt, finishedAt, summary, error: { code, message } | null }
// Nothing here logs in, sends, connects or applies: board-search.mjs reads
// results with the session the user saved, and only when the user asks.
import { NextResponse } from "next/server";
import { readJsonObject } from "@/lib/json-body";
import { buildSearchArgs } from "@/lib/outreach/input.mjs";
import { searchErrorMessage } from "@/lib/outreach/search-result.mjs";
import { BOARD_SEARCH_SCRIPT, dataRootProblem, scriptMissing, searchJobs } from "@/lib/outreach/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAFE_ID = /^[a-z0-9]{1,40}$/;

export async function POST(req: Request) {
  const body = await readJsonObject(req);
  if (!body) return NextResponse.json({ error: "Send the search as JSON." }, { status: 400 });
  const built = buildSearchArgs(body);
  if (!built.ok) return NextResponse.json({ error: built.error }, { status: 400 });
  const problem = dataRootProblem();
  if (problem) return problem;
  if (scriptMissing(BOARD_SEARCH_SCRIPT)) {
    return NextResponse.json({ error: searchErrorMessage("missing", built.board), code: "core-script-missing" }, { status: 503 });
  }
  const started = searchJobs().start({ board: built.board, mode: built.mode, queries: built.queries, limit: built.limit, args: built.args });
  if (!started.ok) {
    return NextResponse.json({ error: "A search is already running. Wait for it to finish, then start the next one.", job: started.busy }, { status: 409 });
  }
  return NextResponse.json({ job: started.job }, { status: 202 });
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (id === null) return NextResponse.json({ jobs: searchJobs().list() });
  if (!SAFE_ID.test(id)) return NextResponse.json({ error: "Invalid search id." }, { status: 400 });
  const job = searchJobs().get(id);
  return job ? NextResponse.json({ job }) : NextResponse.json({ error: "That search is no longer tracked." }, { status: 404 });
}
