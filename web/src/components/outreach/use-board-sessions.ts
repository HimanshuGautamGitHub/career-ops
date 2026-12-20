"use client";

import { useCallback, useEffect, useState } from "react";
import { requestJson } from "@/lib/outreach/client.mjs";
import { anyLoginInProgress, normalizeBoardSessions, type BoardSession } from "@/lib/outreach/sessions-view.mjs";
import { sessionFlags } from "@/lib/board-sessions/boards.mjs";

const POLL_MS = 2000;

export type SessionsPhase = "loading" | "ready" | "unavailable" | "error";

/**
 * A board row plus whether a sign-in cookie proves the session (`verified`;
 * LinkedIn only) and whether a saved session file exists to clear.
 */
export type BoardSessionRow = BoardSession & { verified: boolean; hasSessionFile: boolean };

function withFlags(body: unknown): BoardSessionRow[] {
  const flags = sessionFlags(body) as Record<string, { verified: boolean; hasSessionFile: boolean }>;
  return normalizeBoardSessions(body).map((s) => ({ ...s, ...(flags[s.board] ?? { verified: false, hasSessionFile: false }) }));
}

export interface BoardSessionsState {
  boards: BoardSessionRow[];
  phase: SessionsPhase;
  error: string | null;
  busy: string | null;
  reload: () => Promise<void>;
  act: (board: string, action: "connect" | "finish" | "cancel" | "disconnect") => Promise<string | null>;
}

/**
 * The board-sessions API (GET /api/board-sessions and its per-board actions).
 * Polls every 2 s while a login window is open, since the window can also
 * finish on its own once the user has signed in.
 */
export function useBoardSessions(): BoardSessionsState {
  const [boards, setBoards] = useState<BoardSessionRow[]>(() => withFlags(null));
  const [phase, setPhase] = useState<SessionsPhase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const res = await requestJson("/api/board-sessions", { method: "GET" });
    if (res.status === 404) {
      setPhase("unavailable");
      return;
    }
    if (!res.ok) {
      setError(res.error);
      setPhase((p) => (p === "loading" ? "error" : p));
      return;
    }
    setBoards(withFlags(res.body));
    setError(null);
    setPhase("ready");
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const polling = anyLoginInProgress(boards);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [polling, reload]);

  const act = useCallback(
    async (board: string, action: "connect" | "finish" | "cancel" | "disconnect") => {
      setBusy(`${board}:${action}`);
      const url = `/api/board-sessions/${encodeURIComponent(board)}${action === "disconnect" ? "" : `/${action}`}`;
      const res = await requestJson(url, {
        method: action === "disconnect" ? "DELETE" : "POST",
        body: action === "connect" ? { acknowledgeRisk: true } : undefined,
      });
      setBusy(null);
      await reload();
      if (res.ok) return null;
      if (action === "connect" && res.status === 409) return "A sign-in window is already open. Finish or cancel it first.";
      return res.error;
    },
    [reload],
  );

  return { boards, phase, error, busy, reload, act };
}
