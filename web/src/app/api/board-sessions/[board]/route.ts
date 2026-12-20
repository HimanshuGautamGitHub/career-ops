import { isKnownBoard } from "@/lib/board-sessions/boards.mjs";
import { disconnectBoard } from "@/lib/board-sessions/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ board: string }> };

// Disconnect: stop any login window, delete the saved session, opt the board out.
export async function DELETE(_req: Request, { params }: RouteContext) {
  const { board } = await params;
  if (!isKnownBoard(board)) return Response.json({ error: "unknown board" }, { status: 404 });
  const r = await disconnectBoard(board);
  return r.ok ? Response.json(r.body) : Response.json({ error: r.error }, { status: r.status });
}
