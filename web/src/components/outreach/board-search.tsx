"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BriefcaseBusiness, ExternalLink, Loader2, Megaphone, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";
import { cn } from "@/lib/cn";
import type { T } from "@/lib/i18n";
import { requestJson } from "@/lib/outreach/client.mjs";
import { POST_SEARCH_BOARDS, boardLabel } from "@/lib/outreach/input.mjs";
import { sessionState, type BoardSession } from "@/lib/outreach/sessions-view.mjs";
import type { SearchJob } from "@/lib/outreach/search-jobs.mjs";
import type { JobItem } from "@/lib/outreach/search-result.mjs";

const POLL_MS = 2000;

/** Why a found job was or wasn't added to the pipeline (board-search.mjs `reason`). */
const JOB_REASON_LABEL: Record<JobItem["reason"], (t: T) => string> = {
  added: (t) => t("New"),
  duplicate: (t) => t("Already tracked"),
  filtered: (t) => t("Filtered out by your portals settings"),
};

export const inputCls =
  "w-full rounded-md border border-border bg-surface/60 px-3 py-2 text-sm outline-none transition-colors placeholder:text-faint focus:border-brand/50 focus-visible:ring-2 focus-visible:ring-brand/40";

interface BoardSearchProps {
  boards: BoardSession[];
  sessionsAvailable: boolean;
  onPostsQueued: () => void;
}

/**
 * Searches the user starts on a connected board. One runs at a time; the
 * page polls the job until board-search.mjs finishes (it pauses between pages,
 * so a search takes a minute or two).
 */
export function BoardSearch({ boards, sessionsAvailable, onPostsQueued }: BoardSearchProps) {
  const t = useT();
  const [queries, setQueries] = useState<Record<string, string>>({});
  const [job, setJob] = useState<SearchJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const notified = useRef<string | null>(null);

  // Pick up a search still running from before a reload.
  useEffect(() => {
    void (async () => {
      const res = await requestJson("/api/outreach/search", { method: "GET" });
      const latest = Array.isArray(res.body.jobs) ? (res.body.jobs[0] as SearchJob | undefined) : undefined;
      if (latest) {
        notified.current = latest.state === "running" ? null : latest.id;
        setJob(latest);
      }
    })();
  }, []);

  const poll = useCallback(async (id: string) => {
    const res = await requestJson(`/api/outreach/search?id=${encodeURIComponent(id)}`, { method: "GET" });
    if (res.ok && res.body.job) setJob(res.body.job as SearchJob);
    else if (res.status === 404) setJob(null);
  }, []);

  const running = job?.state === "running";
  useEffect(() => {
    if (!running || !job) return;
    const timer = setInterval(() => void poll(job.id), POLL_MS);
    return () => clearInterval(timer);
  }, [running, job, poll]);

  // A finished posts search may have queued new leads: refresh the list once.
  useEffect(() => {
    if (job && job.state === "done" && job.mode === "posts" && notified.current !== job.id) {
      notified.current = job.id;
      onPostsQueued();
    }
  }, [job, onPostsQueued]);

  const start = async (board: string, mode: "jobs" | "posts") => {
    setError(null);
    setStarting(true);
    const query = (queries[board] ?? "").trim();
    const res = await requestJson("/api/outreach/search", {
      body: { board, mode, queries: query ? query.split(/[\n,;]+/).map((q) => q.trim()).filter(Boolean) : [] },
    });
    setStarting(false);
    if (res.body.job) setJob(res.body.job as SearchJob);
    if (!res.ok) setError(res.error);
  };

  const connected = boards.filter((b) => sessionState(b) === "connected");

  return (
    <div className="rounded-2xl border border-border bg-surface/40 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Search className="size-4 text-brand-text" aria-hidden="true" />
        {t("Search a connected board")}
      </h3>
      {!sessionsAvailable || connected.length === 0 ? (
        <p className="mt-2 text-sm text-muted">
          {sessionsAvailable
            ? t("Connect an account above to search it. You can always paste a hiring post by hand.")
            : t("Board search needs a connected account, which this version doesn't support yet. Paste a hiring post instead.")}
        </p>
      ) : (
        <ul className="mt-3 grid gap-3">
          {connected.map((b) => {
            const fieldId = `outreach-query-${b.board}`;
            return (
              <li key={b.board} className="rounded-xl border border-border/70 bg-surface/50 p-3">
                <label htmlFor={fieldId} className="block text-xs font-medium text-muted">
                  {t("{board} search terms (optional)", { board: b.label })}
                </label>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <input
                    id={fieldId}
                    value={queries[b.board] ?? ""}
                    onChange={(e) => setQueries((q) => ({ ...q, [b.board]: e.target.value }))}
                    placeholder={t("Defaults to your target roles. Up to 3 terms, separated by commas.")}
                    maxLength={400}
                    className={cn(inputCls, "min-w-0 flex-1 basis-64")}
                  />
                  <Button type="button" size="sm" variant="secondary" disabled={running || starting} onClick={() => start(b.board, "jobs")}>
                    <BriefcaseBusiness className="size-3.5 text-brand-text" aria-hidden="true" />
                    {t("Search jobs")}
                  </Button>
                  {POST_SEARCH_BOARDS.includes(b.board) && (
                    <Button type="button" size="sm" variant="secondary" disabled={running || starting} onClick={() => start(b.board, "posts")}>
                      <Megaphone className="size-3.5 text-brand-text" aria-hidden="true" />
                      {t("Search hiring posts")}
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}
      {job && <SearchJobStatus job={job} />}
    </div>
  );
}

function SearchJobStatus({ job }: { job: SearchJob }) {
  const t = useT();
  const what = job.mode === "posts" ? t("hiring posts") : t("jobs");
  return (
    <div className="mt-4 border-t border-border pt-4" aria-live="polite">
      {job.state === "running" && (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Loader2 className="size-4 animate-spin text-brand-text" aria-hidden="true" />
          {t("Searching {board} for {what}… This takes a minute or two: career-ops pauses between pages.", { board: boardLabel(job.board), what })}
        </p>
      )}
      {job.state === "error" && job.error && (
        <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
          {job.error.message}
        </p>
      )}
      {job.state === "done" && job.summary && (
        <div>
          <p className="text-sm text-foreground">
            {job.summary.mode === "jobs"
              ? t("{board} jobs: {found} found · {added} new · {duplicates} already tracked", {
                  board: boardLabel(job.board),
                  found: job.summary.found,
                  added: job.summary.added,
                  duplicates: job.summary.duplicates,
                }) + (job.summary.filtered > 0 ? ` · ${t("{filtered} filtered out", { filtered: job.summary.filtered })}` : "")
              : t("{board} hiring posts: {found} found · {queued} drafts queued · {skipped} already seen", {
                  board: boardLabel(job.board),
                  found: job.summary.found,
                  queued: job.summary.queued,
                  skipped: job.summary.skipped,
                })}
          </p>
          {job.summary.warnings.length > 0 && (
            <ul className="mt-2 space-y-1 text-xs text-amber-800 dark:text-amber-300">
              {job.summary.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {job.summary.mode === "jobs" ? (
            <>
              {job.summary.items.length > 0 && (
                <ul className="mt-3 divide-y divide-border/60 rounded-xl border border-border/70">
                  {job.summary.items.map((it, i) => (
                    <li key={`${it.url}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1">
                        <span className="font-medium text-foreground">{it.title || t("Untitled role")}</span>
                        <span className="text-muted"> · {it.company}{it.location ? ` · ${it.location}` : ""}</span>
                      </span>
                      <Badge tone={it.reason === "added" ? "good" : it.reason === "filtered" ? "warn" : "muted"}>{JOB_REASON_LABEL[it.reason](t)}</Badge>
                      {it.url && (
                        <a href={it.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand-text hover:underline">
                          {t("Open")} <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {job.summary.added > 0 && (
                <p className="mt-2 text-xs text-muted">
                  <Link href="/pipeline" className="font-medium text-brand-text hover:underline">
                    {t("Review the new roles in Pipeline")}
                  </Link>
                </p>
              )}
            </>
          ) : (
            job.summary.leads.length > 0 && (
              <ul className="mt-3 divide-y divide-border/60 rounded-xl border border-border/70">
                {job.summary.leads.map((l) => (
                  <li key={l.id || `${l.name}-${l.company}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{l.name || l.company}</span>
                      <span className="text-muted"> · {[l.title, l.company].filter(Boolean).join(" · ")}</span>
                    </span>
                    {l.score != null && <Badge tone={l.score >= 4 ? "good" : l.score >= 3 ? "warn" : "muted"}>{l.score.toFixed(1)}/5</Badge>}
                    {l.queued && l.id && (
                      <a href={`#lead-${l.id}`} className="text-xs font-medium text-brand-text hover:underline">
                        {t("See draft")}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            )
          )}
        </div>
      )}
    </div>
  );
}
