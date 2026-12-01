import { careerOpsRoot } from "@/lib/career-ops";
import { readOwnCvPayload } from "@/lib/template-own-cv.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Fork addition: whether the template gallery can preview with the candidate's
// own CV, and whose it is. Reads cv.md; writes nothing.
export async function GET() {
  try {
    const payload = readOwnCvPayload(careerOpsRoot());
    return Response.json(
      { available: payload !== null, name: payload?.candidate.name ?? null },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return Response.json({ available: false, name: null, error: error instanceof Error ? error.message : "could not read cv.md" }, { status: 500 });
  }
}
