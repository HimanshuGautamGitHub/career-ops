"use client";

import { useState } from "react";
import { CheckCircle2, Link2, Loader2, LogIn, PlugZap, Unplug } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";
import { formatDay, sessionState, type BoardSession } from "@/lib/outreach/sessions-view.mjs";
import { ConnectDialog } from "./connect-dialog";
import type { BoardSessionRow, BoardSessionsState } from "./use-board-sessions";

/** Something to clear: the board is opted in, or a session file (even an expired one) is saved. */
const canDisconnect = (s: BoardSessionRow) => s.connected || s.enabled || s.hasSessionFile;

/** Section 1: one row per board — connect, finish sign-in, disconnect. */
export function ConnectedAccounts({ sessions }: { sessions: BoardSessionsState }) {
  const t = useT();
  const [dialogBoard, setDialogBoard] = useState<BoardSession | null>(null);
  const [rowError, setRowError] = useState<{ board: string; message: string } | null>(null);

  const run = async (board: string, action: "finish" | "cancel" | "disconnect") => {
    setRowError(null);
    const problem = await sessions.act(board, action);
    if (problem) setRowError({ board, message: problem });
  };

  return (
    <section aria-labelledby="outreach-accounts-heading" className="co-rise">
      <SectionHeading id="outreach-accounts-heading" step="1" title={t("Connected accounts")}>
        {t("Sign in once per job board so career-ops can run the small searches you start. Your session stays on this computer.")}
      </SectionHeading>

      {sessions.phase === "unavailable" ? (
        <div className="mt-4 rounded-2xl border border-dashed border-border bg-surface/30 px-5 py-6 text-sm text-muted">
          {t("Account connections aren't available in this version of career-ops yet. You can still paste hiring posts below.")}
        </div>
      ) : (
        <ul className="mt-4 grid gap-2.5" aria-busy={sessions.phase === "loading"}>
          {sessions.boards.map((s) => {
            const state = sessionState(s);
            const busy = sessions.busy?.startsWith(`${s.board}:`) ?? false;
            return (
              <li key={s.board} className="rounded-xl border border-border bg-surface/40 px-4 py-3.5 transition-colors hover:border-brand/30">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span
                      className={
                        state === "connected"
                          ? "grid size-9 shrink-0 place-items-center rounded-xl bg-emerald-500/15 text-emerald-800 dark:text-emerald-400"
                          : "grid size-9 shrink-0 place-items-center rounded-xl bg-surface-hover text-muted"
                      }
                    >
                      {state === "connected" ? <CheckCircle2 className="size-4" aria-hidden="true" /> : <Link2 className="size-4" aria-hidden="true" />}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{s.label}</span>
                        <StateBadge state={state} verified={s.verified} />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">
                        {state === "connected" && (
                          <>
                            {s.verified
                              ? s.savedAt ? t("Connected since {date}", { date: formatDay(s.savedAt) }) : t("Connected")
                              : s.savedAt
                                ? t("Signed in (confirmed by you) on {date}", { date: formatDay(s.savedAt) })
                                : t("Signed in (confirmed by you)")}
                            {s.expiresAt ? ` · ${t("expires {date}", { date: formatDay(s.expiresAt) })}` : ""}
                          </>
                        )}
                        {state === "expired" && t("The saved session expired on {date}. Connect again to keep searching.", { date: formatDay(s.expiresAt) })}
                        {state === "disconnected" && (s.lastLoginProblem ? t("The last sign-in didn't finish: {why}", { why: s.lastLoginProblem }) : t("Sign in to search it and to apply signed in."))}
                        {state === "signing-in" && (
                          <span className="text-foreground">{t("Sign in in the window that opened, then click I'm signed in.")}</span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {state === "signing-in" ? (
                      <>
                        <Button type="button" size="sm" onClick={() => run(s.board, "finish")} disabled={busy}>
                          {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <LogIn className="size-3.5" aria-hidden="true" />}
                          {t("I'm signed in")}
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => run(s.board, "cancel")} disabled={busy}>
                          {t("Cancel")}
                        </Button>
                      </>
                    ) : (
                      <>
                        {state !== "connected" && (
                          <Button type="button" size="sm" variant="secondary" disabled={busy || sessions.phase === "loading"} onClick={() => setDialogBoard(s)}>
                            <PlugZap className="size-3.5 text-brand-text" aria-hidden="true" />
                            {state === "expired" ? t("Reconnect") : t("Connect")}
                          </Button>
                        )}
                        {canDisconnect(s) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy}
                            onClick={() => {
                              if (window.confirm(t("Disconnect {board}? The saved session is deleted from this computer and the board is switched off.", { board: s.label }))) void run(s.board, "disconnect");
                            }}
                          >
                            <Unplug className="size-3.5" aria-hidden="true" />
                            {t("Disconnect")}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>
                {rowError?.board === s.board && (
                  <p role="alert" className="mt-2.5 text-xs text-rose-700 dark:text-rose-300">
                    {rowError.message}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {sessions.phase === "error" && sessions.error && (
        <p role="alert" className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-600 dark:text-rose-400">
          {sessions.error}
        </p>
      )}

      {dialogBoard && (
        <ConnectDialog
          label={dialogBoard.label}
          onClose={() => setDialogBoard(null)}
          onConfirm={() => sessions.act(dialogBoard.board, "connect")}
        />
      )}
    </section>
  );
}

function StateBadge({ state, verified }: { state: ReturnType<typeof sessionState>; verified: boolean }) {
  const t = useT();
  switch (state) {
    case "connected":
      // Unverified = saved on the candidate's own "I'm signed in" (Indeed, Naukri):
      // no sign-in cookie we know of proves it, so don't claim more than that.
      return <Badge tone={verified ? "good" : "info"}>{verified ? t("Connected") : t("Signed in")}</Badge>;
    case "expired":
      return <Badge tone="warn">{t("Expired")}</Badge>;
    case "signing-in":
      return <Badge tone="info">{t("Signing in…")}</Badge>;
    default:
      return <Badge tone="muted">{t("Not connected")}</Badge>;
  }
}

/** Numbered section heading shared by the three Outreach sections. */
export function SectionHeading({ id, step, title, children }: { id: string; step: string; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border border-brand/30 bg-brand-soft text-[11px] font-bold tabular-nums text-brand-text">
        {step}
      </span>
      <div className="min-w-0">
        <h2 id={id} className="font-display text-xl tracking-tight text-foreground">
          {title}
        </h2>
        {children && <p className="mt-1 max-w-3xl text-sm text-muted">{children}</p>}
      </div>
    </div>
  );
}
