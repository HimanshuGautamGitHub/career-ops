"use client";

import { useEffect, useState } from "react";
import { Bookmark, BookmarkCheck } from "lucide-react";
import type { ExploreFilters } from "@/lib/explore";
import { Button } from "@/components/ui/button";

const ENDPOINT = "/api/explore/saved";

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    return typeof body.error === "string" && body.error ? body.error : fallback;
  } catch {
    return fallback;
  }
}

/** Save the current Explore filters so they load on the next visit, or clear
 *  the saved set to go back to the portals.yml / profile.yml defaults. */
export function SaveFiltersAction({ filters }: { filters: ExploreFilters }) {
  const [hasSaved, setHasSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetch(ENDPOINT)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { filters?: unknown } | null) => {
        if (!cancelled && body?.filters) setHasSaved(true);
      })
      .catch(() => {
        /* the button still works; only the "Clear saved" link stays hidden */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async () => {
    setBusy(true);
    setState("Saving…");
    try {
      const res = await fetch(ENDPOINT, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ filters }),
      });
      if (!res.ok) throw new Error(await errorMessage(res, "Could not save the filters."));
      setHasSaved(true);
      setState("Saved. Explore opens with these filters next time.");
    } catch (error) {
      setState(error instanceof Error ? error.message : "Could not save the filters.");
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      const res = await fetch(ENDPOINT, { method: "DELETE" });
      if (!res.ok) throw new Error(await errorMessage(res, "Could not clear the saved filters."));
      setHasSaved(false);
      setState("Saved filters cleared. Explore opens with your defaults next time.");
    } catch (error) {
      setState(error instanceof Error ? error.message : "Could not clear the saved filters.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" disabled={busy} onClick={() => void save()}>
        {hasSaved ? <BookmarkCheck className="size-4" /> : <Bookmark className="size-4" />}
        Save filters
      </Button>
      {hasSaved && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void clear()}
          className="text-xs text-muted underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50"
        >
          Clear saved
        </button>
      )}
      {state && <span role="status" className="text-xs text-muted">{state}</span>}
    </div>
  );
}
