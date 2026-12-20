"use client";

import { useCallback, useEffect, useState } from "react";
import { Handshake, RefreshCw, ShieldCheck } from "lucide-react";
import { pageFrameWidthClass } from "@/components/page-frame";
import { useT } from "@/components/i18n-provider";
import { requestJson } from "@/lib/outreach/client.mjs";
import { toLeadRows, type LeadRow } from "@/lib/outreach/leads-view.mjs";
import { ConnectedAccounts, SectionHeading } from "./connected-accounts";
import { BoardSearch } from "./board-search";
import { LeadsList } from "./leads-list";
import { PastePost, TrackerCheck } from "./paste-post";
import { useBoardSessions } from "./use-board-sessions";

/**
 * Outreach: connect boards, find hiring managers, review drafted notes.
 * Nothing on this page sends, connects or applies — the user copies a note and
 * sends it on LinkedIn themselves.
 */
export function OutreachView() {
  const t = useT();
  const sessions = useBoardSessions();
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [leadsPhase, setLeadsPhase] = useState<"loading" | "ready" | "error">("loading");
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadLeads = useCallback(async () => {
    setRefreshing(true);
    const res = await requestJson("/api/outreach/leads", { method: "GET" });
    setRefreshing(false);
    if (!res.ok) {
      setLeadsError(res.error);
      setLeadsPhase((p) => (p === "loading" ? "error" : p));
      return;
    }
    setLeads(toLeadRows(res.body.leads));
    setWarnings(Array.isArray(res.body.warnings) ? res.body.warnings.filter((w: unknown) => typeof w === "string") : []);
    setLeadsError(null);
    setLeadsPhase("ready");
  }, []);

  useEffect(() => {
    void loadLeads();
  }, [loadLeads]);

  return (
    <div className={`mx-auto space-y-10 px-5 py-8 max-sm:pb-24 md:px-8 ${pageFrameWidthClass.default}`}>
      <header className="border-b border-border pb-6">
        <div className="flex items-center gap-2.5">
          <Handshake className="size-6 text-brand-text" aria-hidden="true" />
          <h1 className="font-display text-3xl tracking-tight text-landing">{t("Outreach")}</h1>
        </div>
        <p className="mt-1.5 max-w-2xl text-sm text-muted">
          {t("Find the people hiring for roles like yours and get a short connection note drafted from your own profile.")}
        </p>
        <p className="mt-3 inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-300">
          <ShieldCheck className="size-3.5" aria-hidden="true" />
          {t("Nothing is ever sent from here. You copy a note and send it on LinkedIn yourself.")}
        </p>
      </header>

      <ConnectedAccounts sessions={sessions} />

      <section aria-labelledby="outreach-find-heading">
        <SectionHeading id="outreach-find-heading" step="2" title={t("Find")}>
          {t("Search a connected board, paste a post you saw, or check roles you already rated as a strong fit.")}
        </SectionHeading>
        <div className="mt-4 grid gap-3">
          <BoardSearch boards={sessions.boards} sessionsAvailable={sessions.phase !== "unavailable"} onPostsQueued={loadLeads} />
          <div className="grid gap-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <PastePost onAdded={loadLeads} />
            <TrackerCheck onDone={loadLeads} />
          </div>
        </div>
      </section>

      <section aria-labelledby="outreach-leads-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <SectionHeading id="outreach-leads-heading" step="3" title={t("Leads & drafts")}>
            {t("Best match first. Edit a note, copy it, open LinkedIn and send it yourself.")}
          </SectionHeading>
          <button
            type="button"
            onClick={() => void loadLeads()}
            disabled={refreshing}
            aria-label={t("Refresh leads")}
            title={t("Refresh leads")}
            className="inline-flex size-9 items-center justify-center rounded-full border border-border bg-surface/60 text-muted transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
          >
            <RefreshCw className={`size-4 ${refreshing ? "animate-spin text-brand-text" : ""}`} aria-hidden="true" />
          </button>
        </div>
        {warnings.length > 0 && (
          <ul className="mt-3 space-y-1 text-xs text-amber-800 dark:text-amber-300">
            {warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
        {leadsPhase === "ready" && leadsError && (
          <p role="alert" className="mt-3 text-sm text-rose-700 dark:text-rose-300">{leadsError}</p>
        )}
        <LeadsList leads={leads} phase={leadsPhase} error={leadsError} />
      </section>
    </div>
  );
}
