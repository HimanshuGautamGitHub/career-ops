import { isKnownBoard } from "@/lib/board-sessions/boards.mjs";
import { cancelBoard } from "@/lib/board-sessions/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ board: string }> };

// Close this server's own login window for the board, saving nothing.
export async function POST(_req: Request, { params }: RouteContext) {
  const { board } = await params;
  if (!isKnownBoard(board)) return Response.json({ error: "unknown board" }, { status: 404 });
  const r = await cancelBoard(board);
  return r.ok ? Response.json(r.body) : Response.json({ error: r.error }, { status: r.status });
}
