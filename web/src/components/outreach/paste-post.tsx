"use client";

import { useId, useState } from "react";
import { ClipboardPaste, ListChecks, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n-provider";
import { cn } from "@/lib/cn";
import { requestJson } from "@/lib/outreach/client.mjs";
import { inputCls } from "./board-search";

interface ProcessResult {
  added: number;
  queued: number;
  skipped: number;
  invalid: string[];
  errors: string[];
  leads: { id: string; name: string; company: string; title: string; score: number; action: string }[];
}

const EMPTY = { name: "", title: "", company: "", url: "", text: "" };

function addOutcome(r: ProcessResult): string {
  if (r.skipped && !r.added) return "Already in your leads: nothing new to add.";
  const lead = r.leads[0];
  if (!lead) return r.errors[0] ? `Not queued: ${r.errors[0]}` : "Nothing was added.";
  const score = `${lead.score.toFixed(1)}/5`;
  if (lead.action === "message") return `Added (${score}). A draft connection note is ready below and in your inbox.`;
  if (lead.action === "nudge") return `Added (${score}). Strong match, but no grounded draft fit, so a "find the decision-maker" reminder is in your inbox.`;
  return `Added (${score}). Below your outreach threshold, so no draft was queued.`;
}

/** "Paste a hiring post" → POST /api/outreach/add (outreach-scan.mjs add). */
export function PastePost({ onAdded }: { onAdded: () => void }) {
  const t = useT();
  const id = useId();
  const [form, setForm] = useState(EMPTY);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    const res = await requestJson("/api/outreach/add", { body: form });
    setSaving(false);
    if (!res.ok) {
      setMessage({ tone: "error", text: res.error ?? t("Could not add the post.") });
      return;
    }
    setMessage({ tone: "ok", text: addOutcome(res.body.result as ProcessResult) });
    setForm(EMPTY);
    onAdded();
  };

  const field = (k: keyof typeof EMPTY, label: string, opts: { required?: boolean; type?: string; placeholder?: string; maxLength?: number } = {}) => (
    <label className="block text-xs font-medium text-muted" htmlFor={`${id}-${k}`}>
      {label}
      {opts.required && <span className="text-rose-600 dark:text-rose-400"> *</span>}
      <input
        id={`${id}-${k}`}
        type={opts.type ?? "text"}
        required={opts.required}
        value={form[k]}
        onChange={set(k)}
        placeholder={opts.placeholder}
        maxLength={opts.maxLength}
        className={cn(inputCls, "mt-1")}
      />
    </label>
  );

  return (
    <form onSubmit={submit} className="rounded-2xl border border-border bg-surface/40 p-4" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <ClipboardPaste className="size-4 text-brand-text" aria-hidden="true" />
        {t("Paste a hiring post")}
      </h3>
      <p className="mt-1 text-xs text-muted">
        {t("Saw a \"we're hiring\" post? Paste it here. career-ops scores it against your profile and, for a strong match, drafts a connection note from your own profile, never from the post.")}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {field("name", t("Person's name"), { placeholder: t("Who posted it"), maxLength: 120 })}
        {field("title", t("Their title"), { placeholder: t("e.g. Head of Engineering"), maxLength: 200 })}
        {field("company", t("Company"), { required: true, maxLength: 100 })}
        {field("url", t("Link to the post or profile"), { type: "url", placeholder: "https://www.linkedin.com/posts/…", maxLength: 600 })}
      </div>
      <label className="mt-3 block text-xs font-medium text-muted" htmlFor={`${id}-text`}>
        {t("Post text")}
        <textarea
          id={`${id}-text`}
          value={form.text}
          onChange={set("text")}
          rows={5}
          maxLength={20000}
          placeholder={t("Paste the post here")}
          className={cn(inputCls, "mt-1 resize-y leading-relaxed")}
        />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={saving || !form.company.trim()}>
          {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {t("Score and add")}
        </Button>
        {message && (
          <p role={message.tone === "error" ? "alert" : "status"} className={cn("text-sm", message.tone === "error" ? "text-rose-700 dark:text-rose-300" : "text-emerald-800 dark:text-emerald-400")}>
            {message.text}
          </p>
        )}
      </div>
    </form>
  );
}

/** "Check strong-fit tracker roles" → POST /api/outreach/run (outreach-scan.mjs run). */
export function TrackerCheck({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [running, setRunning] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const run = async () => {
    setRunning(true);
    setMessage(null);
    const res = await requestJson("/api/outreach/run");
    setRunning(false);
    if (!res.ok) {
      setMessage({ tone: "error", text: res.error ?? t("Could not check tracker roles.") });
      return;
    }
    const r = res.body.result as ProcessResult;
    const text = r.added
      ? t("{added} new strong-fit roles without a contact. {queued} reminders to find the decision-maker are in your inbox.", { added: r.added, queued: r.queued })
      : t("No new strong-fit roles need a contact right now.");
    setMessage({ tone: r.errors.length ? "error" : "ok", text: r.errors.length ? `${text} ${r.errors[0]}` : text });
    onDone();
  };

  return (
    <div className="rounded-2xl border border-border bg-surface/40 p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <ListChecks className="size-4 text-brand-text" aria-hidden="true" />
        {t("Strong-fit tracker roles")}
      </h3>
      <p className="mt-1 text-xs text-muted">
        {t("Roles you already evaluated as a strong fit, still at Evaluated, at a company where you have no saved contact. Reads your tracker; changes nothing in it.")}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" onClick={run} disabled={running}>
          {running && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {t("Check strong-fit tracker roles")}
        </Button>
        {message && (
          <p role={message.tone === "error" ? "alert" : "status"} className={cn("text-sm", message.tone === "error" ? "text-rose-700 dark:text-rose-300" : "text-muted")}>
            {message.text}
          </p>
        )}
      </div>
    </div>
  );
}
