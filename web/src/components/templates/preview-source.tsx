"use client";

// Fork addition: lets the template gallery preview with the candidate's own CV
// (cv.md) instead of the bundled sample. Kept out of templates-section.tsx so
// that file carries only the hook call, the toggle and the prop it passes down.

import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";

export type PreviewSource = "mine" | "sample";

export interface PreviewSourceState {
  source: PreviewSource;
  setSource: (source: PreviewSource) => void;
  // Whether cv.md could be read into a preview; false also while still loading.
  available: boolean;
  candidateName: string | null;
}

// Cover letters have no candidate-specific source, so only "cv" asks.
export function usePreviewSource(kind: "cv" | "cover"): PreviewSourceState {
  const [available, setAvailable] = useState(false);
  const [candidateName, setCandidateName] = useState<string | null>(null);
  const [choice, setChoice] = useState<PreviewSource | null>(null);

  useEffect(() => {
    if (kind !== "cv") return;
    let live = true;
    fetch("/api/templates/own-cv")
      .then((r) => (r.ok ? r.json() : { available: false, name: null }))
      .then((data: { available?: boolean; name?: string | null }) => {
        if (!live) return;
        setAvailable(data.available === true);
        setCandidateName(typeof data.name === "string" ? data.name : null);
      })
      .catch(() => live && setAvailable(false));
    return () => {
      live = false;
    };
  }, [kind]);

  // The candidate's own CV is the default once it is known to be readable.
  const source: PreviewSource = available ? (choice ?? "mine") : "sample";
  return { source, setSource: setChoice, available, candidateName };
}

const OPTIONS: { id: PreviewSource; label: string }[] = [
  { id: "mine", label: "My CV" },
  { id: "sample", label: "Sample resume" },
];

export function PreviewSourceToggle({ state }: { state: PreviewSourceState }) {
  if (!state.available) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
      <span className="text-muted">Preview with</span>
      <div role="group" aria-label="Preview content" className="inline-flex rounded-full border border-border p-0.5">
        {OPTIONS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            aria-pressed={state.source === id}
            onClick={() => state.setSource(id)}
            className={cn(
              "rounded-full px-2.5 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-brand",
              state.source === id ? "bg-brand-soft font-medium text-foreground" : "text-muted hover:text-foreground",
            )}
          >
            {id === "mine" && state.candidateName ? `${state.candidateName}'s CV` : label}
          </button>
        ))}
      </div>
      {state.source === "mine" && <span className="text-faint">Read from cv.md as written, not tailored to a job.</span>}
    </div>
  );
}
