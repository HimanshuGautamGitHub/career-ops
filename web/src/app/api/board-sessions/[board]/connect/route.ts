import { readJsonObject } from "@/lib/json-body";
import { isKnownBoard } from "@/lib/board-sessions/boards.mjs";
import { connectBoard } from "@/lib/board-sessions/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ board: string }> };

// Opt the board in and open a fresh browser window on its login page. The
// candidate signs in there by hand; career-ops never sees the password. The
// body must acknowledge the account risk (automated use of a logged-in board
// account can get it restricted: design §6).
export async function POST(req: Request, { params }: RouteContext) {
  const { board } = await params;
  if (!isKnownBoard(board)) return Response.json({ error: "unknown board" }, { status: 404 });
  const body = await readJsonObject<{ acknowledgeRisk?: unknown }>(req);
  if (body?.acknowledgeRisk !== true) {
    return Response.json({ error: "acknowledgeRisk: true is required" }, { status: 400 });
  }
  const r = await connectBoard(board);
  return r.ok ? Response.json(r.body) : Response.json({ error: r.error }, { status: r.status });
}
