"use client";

// Fork addition: the scheduled-scan run history. Replaces the flat card list of
// run-history-drawer.tsx (left untouched, so upstream changes to it merge
// cleanly) with runs grouped by day, filter chips, one-line summaries, and the
// evaluated roles of each run with matches first. The shaping lives in
// @/lib/scheduled-run-history.mjs; this file only renders it.

import { Ban, CheckCircle2, ChevronRight, Clock, ExternalLink, History, Loader2, X, XCircle } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import type { JobRun, ScheduledJob } from "@/lib/scheduled-jobs";
import { cn } from "@/lib/cn";
import { Modal } from "@/components/ui/modal";
import { formatRunRoles } from "@/lib/scheduled-run-roles.mjs";
import {
  RUN_FILTERS,
  formatRunDuration,
  groupRunsByDay,
  runFilterCounts,
  runHeadline,
  runHistoryTotals,
  runOpensByDefault,
  runPassesFilter,
} from "@/lib/scheduled-run-history.mjs";
import { RunRoleScore } from "./run-role-score";

type RunFilterId = (typeof RUN_FILTERS)[number]["id"];

interface RunHistoryPanelProps {
  isOpen: boolean;
  onClose: () => void;
  runs: JobRun[];
  jobs: ScheduledJob[];
}

interface RunRowProps {
  run: JobRun;
  jobName: string | undefined;
}

const PANEL_CLASS =
  "!my-0 !mr-0 flex !h-full !max-h-none max-w-xl flex-col rounded-none rounded-l-2xl border-y-0 border-r-0 p-0";

function StateIcon({ state }: { state: JobRun["state"] }) {
  if (state === "success") return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-hidden />;
  if (state === "running") return <Loader2 className="size-4 shrink-0 animate-spin text-brand-text" aria-hidden />;
  if (state === "queued") return <Clock className="size-4 shrink-0 text-faint" aria-hidden />;
  if (state === "cancelled") return <Ban className="size-4 shrink-0 text-faint" aria-hidden />;
  return <XCircle className="size-4 shrink-0 text-rose-500" aria-hidden />;
}

function Total({ value, label, strong }: { value: number; label: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <dd className={cn("text-xl font-semibold tabular-nums", strong ? "text-emerald-800 dark:text-emerald-400" : "text-foreground")}>
        {value}
      </dd>
      <dt className="text-[11px] uppercase tracking-wide text-faint">{label}</dt>
    </div>
  );
}

function RunRow({ run, jobName }: RunRowProps) {
  const roles = formatRunRoles(run);
  const failed = run.state === "failed";
  const expandable = roles.length > 0 || Boolean(run.message);
  const [open, setOpen] = useState(() => runOpensByDefault(run));
  const duration = formatRunDuration(run.durationMs);
  const hasMatch = roles.some((role) => role.isMatch);
  const time = new Date(run.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <li
      className={cn(
        "rounded-xl border bg-surface/50 transition-colors",
        hasMatch ? "border-emerald-500/40" : failed ? "border-rose-500/30" : "border-border",
      )}
    >
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-default disabled:hover:bg-transparent"
      >
        <StateIcon state={run.state} />
        <span className="w-12 shrink-0 font-mono text-xs tabular-nums text-muted">{time}</span>
        <span className="min-w-0 flex-1">
          <span className={cn("block truncate text-sm", hasMatch || failed ? "font-semibold text-foreground" : "text-foreground")}>
            {runHeadline(run)}
          </span>
          {jobName && <span className="block truncate text-[11px] text-faint">{jobName}</span>}
        </span>
        {duration && <span className="shrink-0 text-[11px] tabular-nums text-faint">{duration}</span>}
        {expandable && (
          <ChevronRight className={cn("size-4 shrink-0 text-faint transition-transform", open && "rotate-90")} aria-hidden />
        )}
      </button>

      {open && expandable && (
        <div className="space-y-2 border-t border-border/50 px-3 py-2.5">
          {run.message && (
            <p className={cn("text-xs leading-relaxed", failed ? "text-rose-600 dark:text-rose-400" : "text-muted")}>{run.message}</p>
          )}
          {roles.length > 0 && (
            <ul className="space-y-1.5">
              {roles.map((role, index) => (
                <li key={`${run.id || "run"}-role-${index}`} className="flex items-start gap-2 text-xs">
                  <span className="mt-0.5 w-[4.75rem] shrink-0">
                    <RunRoleScore role={role} />
                  </span>
                  <span className="min-w-0 flex-1">
                    {role.url ? (
                      <a
                        href={role.url}
                        target="_blank"
                        rel="noreferrer"
                        className={cn("inline-flex max-w-full items-center gap-1 hover:underline", role.isMatch ? "font-medium text-foreground" : "text-brand-text")}
                      >
                        <span className="truncate">{role.label}</span>
                        <ExternalLink className="size-3 shrink-0" aria-hidden />
                      </a>
                    ) : (
                      <span className="block truncate text-foreground">{role.label}</span>
                    )}
                    {role.reason && <span className="block text-[11px] leading-snug text-faint">{role.reason}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {typeof run.rolesFound === "number" && run.rolesFound > roles.length && roles.length > 0 && (
            <p className="text-[11px] text-faint">Showing {roles.length} of {run.rolesFound}. The rest are in the pipeline inbox.</p>
          )}
        </div>
      )}
    </li>
  );
}

export function RunHistoryPanel({ isOpen, onClose, runs, jobs }: RunHistoryPanelProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const [filter, setFilter] = useState<RunFilterId>("all");
  const jobNames = useMemo(() => new Map(jobs.map((job) => [job.id, job.name])), [jobs]);
  const counts = useMemo(() => runFilterCounts(runs), [runs]);
  const totals = useMemo(() => runHistoryTotals(runs), [runs]);
  const groups = useMemo(() => groupRunsByDay(runs.filter((run) => runPassesFilter(run, filter))), [runs, filter]);
  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} labelledBy="run-history-title" initialFocusRef={closeRef} overlayClassName="justify-end" panelClassName={PANEL_CLASS}>
      <header className="border-b border-border p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="size-5 text-brand-text" aria-hidden />
            <h2 id="run-history-title" className="text-base font-semibold text-foreground">Run history</h2>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close run history"
            className="rounded-lg p-1.5 text-faint hover:bg-surface-hover hover:text-foreground"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <dl className="mt-3 grid grid-cols-4 gap-3">
          <Total value={totals.runs} label="Runs" />
          <Total value={totals.roles} label="Roles found" />
          <Total value={totals.matches} label="Matches" strong={totals.matches > 0} />
          <Total value={totals.failed} label="Failed" />
        </dl>

        <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Filter runs">
          {RUN_FILTERS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
              className={cn(
                "rounded-full border px-2.5 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-brand",
                filter === id
                  ? "border-brand bg-brand-soft font-medium text-foreground"
                  : "border-border text-muted hover:bg-surface-hover hover:text-foreground",
              )}
            >
              {label} <span className="tabular-nums text-faint">{counts[id]}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-4 pb-4">
        {groups.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted">
            {runs.length === 0 ? "No scans have run yet." : "No runs match this filter."}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h3 className="sticky top-0 z-10 -mx-4 bg-surface px-4 pb-1.5 pt-4 text-[11px] font-semibold uppercase tracking-wide text-faint">
                {group.label} <span className="font-normal normal-case tracking-normal">· {group.runs.length} run{group.runs.length === 1 ? "" : "s"}</span>
              </h3>
              <ul className="space-y-1.5">
                {group.runs.map((run, index) => (
                  <RunRow key={`${run.id || "run"}-${index}`} run={run} jobName={jobNames.get(run.jobId)} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </Modal>
  );
}
