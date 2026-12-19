"use client";

import { useId, useRef, useState } from "react";
import { Loader2, ShieldAlert, X } from "lucide-react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";

interface ConnectDialogProps {
  label: string;
  onClose: () => void;
  onConfirm: () => Promise<string | null>;
}

/**
 * Plain-words consent before a board login window opens. The checkbox is
 * required: the user should know what a saved session is and what career-ops
 * will (and will never) do with it.
 */
export function ConnectDialog({ label, onClose, onConfirm }: ConnectDialogProps) {
  const t = useT();
  const id = useId();
  const [understood, setUnderstood] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checkboxRef = useRef<HTMLInputElement>(null);

  const confirm = async () => {
    setWorking(true);
    setError(null);
    const problem = await onConfirm();
    setWorking(false);
    if (problem) setError(problem);
    else onClose();
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      labelledBy={`${id}-title`}
      initialFocusRef={checkboxRef}
      overlayClassName="bg-black/50 backdrop-blur-none"
      panelClassName="max-w-lg p-5 shadow-xl"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-lg bg-amber-500/15 text-amber-800 dark:text-amber-400">
            <ShieldAlert className="size-4" aria-hidden="true" />
          </span>
          <h2 id={`${id}-title`} className="font-display text-lg">
            {t("Connect {board}", { board: label })}
          </h2>
        </div>
        <button type="button" onClick={onClose} aria-label={t("Close")} className="rounded p-1 text-faint transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50">
          <X className="size-4" />
        </button>
      </div>

      <ul className="mt-4 space-y-2.5 text-sm leading-relaxed text-muted">
        <li>{t("A browser window will open at {board}'s own login page.", { board: label })}</li>
        <li>{t("You sign in yourself. career-ops never sees or types your password.")}</li>
        <li>{t("The session is stored only on this computer, inside your career-ops data folder. Disconnect deletes it.")}</li>
        <li>{t("Once connected, Apply opens {board} postings already signed in. It fills the form in; you review it and press submit yourself.", { board: label })}</li>
        <li className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
          {t("Automated use of a logged-in account can get it restricted by {board}. So career-ops only runs small searches you start, and never sends messages, sends connection requests or applies for you.", { board: label })}
        </li>
      </ul>

      <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-sm text-foreground">
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={understood}
          onChange={(e) => setUnderstood(e.target.checked)}
          className="mt-0.5 size-4 accent-brand focus-visible:ring-2 focus-visible:ring-brand/50"
        />
        <span>{t("I understand")}</span>
      </label>

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </p>
      )}

      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button type="button" onClick={confirm} disabled={!understood || working}>
          {working && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {t("Open {board} login", { board: label })}
        </Button>
      </div>
    </Modal>
  );
}
