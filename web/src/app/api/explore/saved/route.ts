import { clearSavedExploreFilters, readSavedExploreFilters, writeSavedExploreFilters } from "@/lib/core/explore-saved";
import { readJsonObject } from "@/lib/json-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Explore's saved filters (data/explore-filters.json in the data root). FREE:
// no scanner, no LLM. Never touches portals.yml.

function failure(error: unknown): Response {
  return Response.json({ error: error instanceof Error ? error.message : "saved filters unavailable" }, { status: 500 });
}

export function GET() {
  try {
    return Response.json({ filters: readSavedExploreFilters() });
  } catch (error) {
    return failure(error);
  }
}

export async function PUT(req: Request) {
  const body = await readJsonObject<{ filters?: unknown }>(req);
  if (!body || !body.filters || typeof body.filters !== "object" || Array.isArray(body.filters)) {
    return Response.json({ error: "filters must be an object" }, { status: 400 });
  }
  try {
    return Response.json({ filters: writeSavedExploreFilters(body.filters) });
  } catch (error) {
    return failure(error);
  }
}

export function DELETE() {
  try {
    return Response.json({ cleared: clearSavedExploreFilters() });
  } catch (error) {
    return failure(error);
  }
}
