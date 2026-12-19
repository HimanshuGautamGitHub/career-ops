"use client";

import { useId, useState } from "react";
import { Check, Copy, ExternalLink, RotateCcw, UserRound, Building2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";
import { cn } from "@/lib/cn";
import { linkedInTarget, noteCharState, scoreTone, type LeadRow } from "@/lib/outreach/leads-view.mjs";
import { formatDay } from "@/lib/outreach/sessions-view.mjs";

interface LeadsListProps {
  leads: LeadRow[];
  phase: "loading" | "ready" | "error";
  error: string | null;
}

/** Section 3: scored leads with an editable draft. There is no send button. */
export function LeadsList({ leads, phase, error }: LeadsListProps) {
  const t = useT();
  if (phase === "error") {
    return (
      <p role="alert" className="mt-4 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-600 dark:text-rose-400">
        {error ?? t("Couldn't read your leads.")}
      </p>
    );
  }
  if (phase === "loading") {
    return <p className="mt-4 text-sm text-muted">{t("Loading leads…")}</p>;
  }
  if (!leads.length) {
    return (
      <div className="mt-4 rounded-2xl border border-dashed border-border bg-surface/30 px-6 py-12 text-center">
        <p className="font-display text-lg">{t("No leads yet")}</p>
        <p className="mx-auto mt-1 max-w-md text-sm text-muted">
          {t("Paste a hiring post above, search LinkedIn hiring posts on a connected account, or check your strong-fit tracker roles. Matches show up here with a draft to review.")}
        </p>
      </div>
    );
  }
  return (
    <ul className="mt-4 grid gap-3">
      {leads.map((lead) => (
        <LeadCard key={lead.id} lead={lead} />
      ))}
    </ul>
  );
}

function LeadCard({ lead }: { lead: LeadRow }) {
  const t = useT();
  const id = useId();
  const [draft, setDraft] = useState(lead.draft);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const chars = noteCharState(draft, lead.charLimit);
  const isPerson = lead.kind === "person";
  const who = isPerson ? lead.name : lead.company;

  const copy = async () => {
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopyError(true);
    }
  };

  return (
    <li id={`lead-${lead.id}`} className="scroll-mt-24 rounded-xl border border-border bg-surface/40 p-4 transition-colors hover:border-brand/30 target:border-brand/60 target:ring-2 target:ring-brand/30">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-hover text-muted">
          {isPerson ? <UserRound className="size-4" aria-hidden="true" /> : <Building2 className="size-4" aria-hidden="true" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">{who}</h3>
            <Badge tone={scoreTone(lead.score)}>{lead.score.toFixed(1)}/5</Badge>
            {lead.personaLabel && <Badge tone="info">{lead.personaLabel}</Badge>}
          </div>
          <p className="mt-0.5 text-sm text-muted">
            {[lead.title, isPerson ? lead.company : ""].filter(Boolean).join(" · ") || t("No title")}
          </p>
          <p className="mt-1 text-xs text-faint">
            {lead.sourceLabel}
            {lead.capturedAt ? ` · ${t("captured {date}", { date: formatDay(lead.capturedAt) })}` : ""}
            {lead.reportRef ? ` · ${t("report #{n}", { n: lead.reportRef })}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-xs font-medium">
          {lead.url && (
            <a href={lead.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-text hover:underline">
              {t("Open post")} <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          )}
          <a href={linkedInTarget(lead)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-text hover:underline">
            {t("Open LinkedIn")} <ExternalLink className="size-3" aria-hidden="true" />
          </a>
        </div>
      </div>

      {isPerson ? (
        <div className="mt-3">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${id}-draft`} className="text-xs font-medium text-muted">
              {t("Connection note (edit before you send it yourself)")}
            </label>
            <span
              id={`${id}-count`}
              aria-live="polite"
              className={cn("text-xs tabular-nums", chars.over ? "font-semibold text-amber-800 dark:text-amber-400" : "text-faint")}
            >
              {chars.over
                ? t("{count}/{limit}: {over} over LinkedIn's limit", { count: chars.count, limit: chars.limit, over: -chars.remaining })
                : `${chars.count}/${chars.limit}`}
            </span>
          </div>
          <textarea
            id={`${id}-draft`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={3}
            aria-describedby={`${id}-count`}
            aria-invalid={chars.over}
            placeholder={lead.draft ? undefined : lead.draftNote}
            className={cn(
              "mt-1 w-full resize-y rounded-md border bg-surface/60 px-3 py-2 text-sm leading-relaxed outline-none transition-colors placeholder:text-faint focus-visible:ring-2",
              chars.over ? "border-amber-500/60 focus-visible:ring-amber-500/40" : "border-border focus:border-brand/50 focus-visible:ring-brand/40",
            )}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="secondary" onClick={copy} disabled={!draft.trim()}>
              {copied ? <Check className="size-3.5 text-emerald-800 dark:text-emerald-400" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
              {copied ? t("Copied") : t("Copy note")}
            </Button>
            {draft !== lead.draft && (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDraft(lead.draft)}>
                <RotateCcw className="size-3.5" aria-hidden="true" />
                {t("Reset")}
              </Button>
            )}
            {copyError && (
              <span role="alert" className="text-xs text-rose-700 dark:text-rose-300">
                {t("Couldn't copy. Select the text and copy it yourself.")}
              </span>
            )}
            {!lead.draft && <span className="text-xs text-muted">{lead.draftNote}</span>}
          </div>
        </div>
      ) : (
        <p className="mt-3 rounded-lg bg-surface-hover/60 px-3 py-2 text-xs text-muted">{lead.draftNote}</p>
      )}
    </li>
  );
}
