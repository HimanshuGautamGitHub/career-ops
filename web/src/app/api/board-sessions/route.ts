import { listBoards } from "@/lib/board-sessions/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every board's session state: enabled, connected, verified (a sign-in cookie
// proves it; LinkedIn only), hasSessionFile, savedAt, expiresAt, and whether a
// login window is open. Counts and dates only, never cookie values.
export async function GET() {
  const r = await listBoards();
  return r.ok ? Response.json(r.body) : Response.json({ error: r.error }, { status: r.status });
}
