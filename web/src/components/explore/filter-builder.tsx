"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { X, Ban, Clock, MapPin, ChevronDown, SlidersHorizontal } from "lucide-react";
import { cn } from "@/lib/cn";
import {
  ATS_LABEL,
  ATS_SOURCES,
  ROLE_TYPES,
  ROLE_TYPE_LABEL,
  WORK_SETUPS,
  WORK_SETUP_LABEL,
  cleanChips,
  type AtsSource,
  type ExploreFilters,
  type RoleType,
  type WorkSetup,
} from "@/lib/explore";
import { commitsOnPaste, commitsOnType, splitChipText } from "@/lib/chip-text.mjs";

import { flushDraftsIntoFilters } from "@/lib/draft-flush.mjs";
import { toggleWorkSetupValue } from "@/lib/explore-remote-region.mjs";
import { CHINA_PRESET, CHINA_SOURCES, EMPLOYER_LABEL } from "@/lib/employer-preset.mjs";
import type { EmployerSource } from "@/lib/explore";
import { CITY_SUGGESTIONS } from "@/data/cities.mjs";
import { useT } from "@/components/i18n-provider";
import type { T } from "@/lib/i18n";

function translateRecency(t: T, label: string): string {
  switch (label) {
    case "24h":
      return t("24h");
    case "3d":
      return t("3d");
    case "7d":
      return t("7d");
    case "14d":
      return t("14d");
    case "30d":
      return t("30d");
    default:
      return label;
  }
}

const RECENCY = [
  { label: "24h", days: 1 },
  { label: "3d", days: 3 },
  { label: "7d", days: 7 },
  { label: "14d", days: 14 },
  { label: "30d", days: 30 },
];

const STYLE = `
.co-fb__chip{display:inline-flex;align-items:center;gap:.3rem;border-radius:999px;padding:.2rem .5rem .2rem .6rem;font-size:12.5px;line-height:1.2;border:1px solid transparent}
.co-fb__chip button{display:inline-flex;opacity:.6;transition:opacity .15s}
.co-fb__chip button:hover{opacity:1}
.co-fb__chip.inc{color:hsl(26 78% 42%);background:hsl(26 73% 51% / .11);border-color:hsl(26 73% 51% / .26)}
html.dark .co-fb__chip.inc{color:hsl(26 86% 70%);background:hsl(26 80% 55% / .14);border-color:hsl(26 80% 55% / .28)}
.co-fb__field{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;min-height:2.6rem;padding:.45rem .55rem;border-radius:.7rem}
.co-fb__field input{flex:1;min-width:7rem;background:transparent;border:none;outline:none;font-size:13.5px;color:inherit}
.co-fb__field input::placeholder{color:var(--co-faint,hsl(0 0% 60%))}
@media (max-width:639px){.co-fb__chip button{min-width:44px;min-height:44px;justify-content:center}.co-fb__chip{min-height:44px}.co-fb__field{min-height:44px}.co-fb__field input{min-height:32px}}
`;

function KeywordField({
  values,
  tone,
  placeholder,
  ariaLabel,
  describedBy,
  onChange,
  suggestions,
  draft,
  onDraftChange,
}: {
  values: string[];
  tone: "inc" | "exc";
  placeholder: string;
  ariaLabel?: string;
  describedBy?: string;
  onChange: (v: string[]) => void;
  /** Optional native-datalist typeahead. Used by the location field to offer
   *  disambiguated "City, Country" options (AGEN-254) while staying free-text —
   *  a value absent from the list is still typeable. Read-only: the curated
   *  CITY_SUGGESTIONS list is a frozen `readonly string[]`. */
  suggestions?: readonly string[];
  /** The uncommitted typed text, lifted to FilterBuilder so discover() can flush
   *  a pending draft into the filter arrays before the scan reads them (AGEN-261,
   *  Gap 4). Previously local state here, so a title typed but not committed
   *  (no blur / Enter / separator) never reached filters.positive. */
  draft: string;
  onDraftChange: (text: string) => void;
}) {
  const listId = useId();
  const t = useT();
  // Split only on UNAMBIGUOUS item separators (comma / newline / semicolon) — never
  // bare spaces, which are legitimate inside multi-word entries ("AI platform",
  // "New York", "Costa Rica"). A space-only paste stays one chip on purpose (#1147).
  // An entry in double quotes keeps its separators: "Portland, OR" is one chip (#7424).
  const commit = (text: string) => {
    const next = cleanChips([...values, ...splitChipText(text)]);
    onChange(next);
    onDraftChange("");
  };
  return (
    <div className={cn("co-fb__field border border-border bg-surface/40 focus-within:border-brand/40 transition-colors")}>
      {values.map((v) => (
        <span key={v} className={cn("co-fb__chip", tone === "inc" ? "inc" : "border-border bg-surface-hover text-muted")}>
          {tone === "exc" && <Ban className="size-3 opacity-70" />}
          {v}
          <button type="button" aria-label={t("Remove {value}", { value: v })} onClick={() => onChange(values.filter((x) => x !== v))}>
            <X className="size-3" />
          </button>
        </span>
      ))}
      <input
        aria-label={ariaLabel}
        list={suggestions?.length ? listId : undefined}
        aria-describedby={describedBy}
        value={draft}
        onChange={(e) => {
          const val = e.target.value;
          // A datalist pick fires onChange with the full chosen value but no
          // trailing separator, so commit it straight to a chip.
          if (suggestions?.includes(val)) commit(val);
          else if (commitsOnType(val)) commit(val);
          else onDraftChange(val);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && draft.trim()) {
            e.preventDefault();
            commit(draft);
          } else if (e.key === "Backspace" && !draft && values.length) {
            onChange(values.slice(0, -1));
          }
        }}
        onPaste={(e) => {
          e.preventDefault();
          const text = e.clipboardData.getData("text");
          const merged = draft + text;
          // Only commit to chips when the paste contains item separators
          // outside quotes. A plain-text paste (e.g. pasting "-EMEA" after
          // typing "Remote") stays in the input field so the user can keep editing.
          if (commitsOnPaste(merged)) commit(merged);
          else onDraftChange(merged);
        }}
        onBlur={() => draft.trim() && commit(draft)}
        placeholder={values.length ? "" : placeholder}
      />
      {suggestions?.length ? (
        <datalist id={listId}>
          {suggestions.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      ) : null}
    </div>
  );
}

// A comma ends an entry unless the entry is quoted (#7424). The placeholder shows
// that only while a box is empty, so the rule is also stated under the boxes, and
// each location box names its hint in aria-describedby so a screen reader reads it.
const QUOTE_HINT_CITY = "explore-quote-hint-city";
const QUOTE_HINT_MORE = "explore-quote-hint-more";

function QuoteHint({ id }: { id: string }) {
  const t = useT();
  return <p id={id} className="mt-1 text-[11px] text-faint">{t("An entry with a comma goes in double quotes: \"Portland, OR\".")}</p>;
}

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-4">
      <span className="text-[13px] font-medium text-foreground">{children}</span>
      {hint && <span className="ml-4 text-right text-[11px] text-faint">{hint}</span>}
    </div>
  );
}

export function FilterBuilder({
  filters,
  onChange,
  seededFrom = [],
  disabled = false,
  registerFlush,
}: {
  filters: ExploreFilters;
  onChange: (f: ExploreFilters) => void;
  seededFrom?: string[];
  disabled?: boolean;
  /** Optional. When provided (the Explore view wires it to the provider), the
   *  builder registers a flush that merges any pending KeywordField draft into
   *  the filter arrays. The provider runs it at the start of discover() so a
   *  "Roles to find" title typed but not committed still reaches the scan
   *  (AGEN-261, Gap 4). Callers that don't scan (the scheduled-scans modals)
   *  omit it and keep the commit-on-blur behavior unchanged. */
  registerFlush?: (fn: (() => void) | null) => void;
}) {
  const employer = filters.preset === CHINA_PRESET;
  const [advanced, setAdvanced] = useState(false);
  const t = useT();
  const set = (patch: Partial<ExploreFilters>) => onChange({ ...filters, ...patch });
  // Uncommitted KeywordField text, lifted here so discover() can flush it before
  // the scan reads filters. Keyed by ExploreFilters array field (DRAFT_FIELDS).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftProps = (field: string) => ({
    draft: drafts[field] ?? "",
    onDraftChange: (text: string) => setDrafts((d) => ({ ...d, [field]: text })),
  });
  const flushDrafts = useCallback(() => {
    const next = flushDraftsIntoFilters(filters, drafts);
    if (next !== filters) onChange(next);
    setDrafts({});
  }, [filters, drafts, onChange]);
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(flushDrafts);
    return () => registerFlush(null);
  }, [registerFlush, flushDrafts]);
  const toggleAts = (a: AtsSource) => {
    const has = filters.ats.includes(a);
    const next = has ? filters.ats.filter((x) => x !== a) : [...filters.ats, a];
    set({ ats: next.length ? next : filters.ats });
  };
  // roleType/workSetup toggles — empty collapses to undefined, the codec's
  // "don't filter on this axis" state (AGEN-254).
  const toggleRoleType = (r: RoleType) => {
    const cur = filters.roleType ?? [];
    const next = cur.includes(r) ? cur.filter((x) => x !== r) : [...cur, r];
    set({ roleType: next.length ? next : undefined });
  };
  const toggleWorkSetup = (w: WorkSetup) => {
    const cur = filters.workSetup ?? [];
    const next = toggleWorkSetupValue(cur, w);
    set({ workSetup: next.length ? next : undefined });
  };

  return (
    <fieldset disabled={disabled} className="space-y-4">
      <style>{STYLE}</style>
      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium">{t("Discovery sources")}</legend>
        <div className="flex flex-wrap gap-4 text-sm">
          <label className="inline-flex items-center gap-2"><input type="radio" name="explore-preset" checked={!employer} onChange={() => set({ preset: undefined })} />{t("Public ATS network")}</label>
          <label className="inline-flex items-center gap-2"><input type="radio" name="explore-preset" checked={employer} onChange={() => set({ preset: CHINA_PRESET, employers: [...CHINA_SOURCES] as EmployerSource[] })} />{t("China employer preset")}</label>
        </div>
      </fieldset>
      {employer && <fieldset aria-describedby="employer-scope employer-selection">
        <legend className="mb-2 text-[13px] font-medium">{t("Employers")}</legend>
        <div className="flex flex-wrap gap-4">{CHINA_SOURCES.map(id => <label key={id} className="inline-flex items-center gap-2 text-sm">
          <input type="checkbox" checked={filters.employers?.includes(id as EmployerSource) ?? false} onChange={e => set({ employers: e.target.checked ? [...(filters.employers ?? []), id as EmployerSource] : (filters.employers ?? []).filter(x => x !== id) })} />{EMPLOYER_LABEL[id as keyof typeof EMPLOYER_LABEL]}
        </label>)}</div>
        <p id="employer-selection" className="mt-2 text-xs text-muted">{filters.employers?.length ? t("Only selected employers will be scanned.") : t("Select at least one employer to start a scan.")}</p>
        <p id="employer-scope" className="mt-2 text-xs text-muted">{t("Employer selection does not guarantee mainland-China, technical or experienced-hire eligibility. Check the original JD. Role and location terms are optional; unknown locations may remain, and remote titles may match. Locations are term filters, not eligibility checks. No posting-date cutoff applies. Other ATS filters are inactive for this preset. Coverage is limited to 10 pages per employer; limits or source problems are reported as incomplete.")}</p>
      </fieldset>}

      <div>
        <Label hint={filters.positive.length === 0 ? (employer ? t("empty = all titles") : t("empty = every fresh posting")) : undefined}>{t("Roles to find")}</Label>
        <KeywordField {...draftProps("positive")} ariaLabel={t("Roles to find")} values={filters.positive} tone="inc" placeholder={t("AI platform, ML infrastructure, staff engineer…")} onChange={(v) => set({ positive: v })} />
        {!employer && seededFrom.length > 0 && filters.positive.length > 0 && (
          <p className="mt-1 text-[11px] text-faint">{t("Seeded from your {sources} — edit freely.", { sources: seededFrom.join(" + ") })}</p>
        )}
      </div>

      {!employer && <div>
        <Label>{t("Exclude")}</Label>
        <KeywordField {...draftProps("negative")} ariaLabel={t("Exclude")} values={filters.negative} tone="exc" placeholder={t("manager, sales, contract…")} onChange={(v) => set({ negative: v })} />
      </div>}

      <div>
        <Label hint="pick a City, Country to disambiguate — or type a region or Remote">
          <span className="inline-flex items-center gap-1.5">
            <MapPin className="size-3.5 text-muted" /> {t("City or location")}
          </span>
        </Label>
        <KeywordField
          {...draftProps("allow")}
          values={filters.allow}
          tone="inc"
          placeholder={t("Toronto, \"Portland, OR\", Remote…")}
          ariaLabel={t("City or location")}
          suggestions={CITY_SUGGESTIONS}
          describedBy={QUOTE_HINT_CITY}
          onChange={(v) => set({ allow: v })}
        />
        <QuoteHint id={QUOTE_HINT_CITY} />
      </div>

      {!employer && (
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
          <div>
            <Label hint="narrows titles by seniority">Role type</Label>
            <div className="flex flex-wrap gap-1.5">
              {ROLE_TYPES.map((r) => {
                const on = filters.roleType?.includes(r) ?? false;
                return (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleRoleType(r)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                      on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border text-muted hover:text-foreground",
                    )}
                  >
                    {ROLE_TYPE_LABEL[r]}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <Label hint="maps onto the location allow-list">Work setup</Label>
            <div className="flex flex-wrap gap-1.5">
              {WORK_SETUPS.map((w) => {
                const on = filters.workSetup?.includes(w) ?? false;
                return (
                  <button
                    key={w}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleWorkSetup(w)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                      on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border text-muted hover:text-foreground",
                    )}
                  >
                    {WORK_SETUP_LABEL[w]}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-xs text-muted">
              Remote (anywhere) also surfaces worldwide / remote-anywhere postings, not only the ones tagged “Remote”.
              A regional remote keeps remote roles that name a country in that region, or a label that covers it. A posting
              that says only “Remote” is left out.
            </p>
          </div>
        </div>
      )}

      {!employer && <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
        <div className="min-w-[18rem]">
          <Label hint={t("postings published in this window")}>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 text-muted" /> {t("Posted within")}
            </span>
          </Label>
          <div className="inline-flex rounded-lg border border-border bg-surface/40 p-0.5">
            {RECENCY.map((r) => (
              <button
                key={r.days}
                type="button"
                onClick={() => set({ sinceDays: r.days })}
                className={cn(
                  "rounded-md px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                  filters.sinceDays === r.days ? "bg-brand-soft text-brand-text" : "text-muted hover:text-foreground",
                )}
              >
                {translateRecency(t, r.label)}
              </button>
            ))}
          </div>
        </div>

        <div>
          <Label hint={filters.ats.length === 0 ? t("pick at least one") : undefined}>{t("Sources")}</Label>
          <div className="flex flex-wrap gap-1.5">
            {ATS_SOURCES.map((a) => {
              const on = filters.ats.includes(a);
              return (
                <button
                  key={a}
                  type="button"
                  onClick={() => toggleAts(a)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-sm:min-h-[44px]",
                    on ? "border-brand/40 bg-brand-soft text-brand-text" : "border-border text-muted hover:text-foreground",
                  )}
                >
                  {ATS_LABEL[a]}
                </button>
              );
            })}
          </div>
        </div>
      </div>}

      {!employer && <button
        type="button"
        onClick={() => setAdvanced((v) => !v)}
        className="inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-foreground transition-colors max-sm:min-h-[44px]"
      >
        <SlidersHorizontal className="size-3.5" />
        {t("More location controls & scan depth")}
        <ChevronDown className={cn("size-3.5 transition-transform", advanced && "rotate-180")} />
      </button>}

      {!employer && advanced && (
        <div className="space-y-3 rounded-xl border border-border bg-surface/30 p-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label hint={t("rescues a multi-location posting")}>{t("Always include")}</Label>
              <KeywordField {...draftProps("alwaysAllow")} ariaLabel={t("Always include")} describedBy={QUOTE_HINT_MORE} values={filters.alwaysAllow} tone="inc" placeholder={t("Toronto…")} onChange={(v) => set({ alwaysAllow: v })} />
            </div>
            <div>
              <Label hint={t("unless Always include also matches")}>{t("Exclude locations")}</Label>
              <KeywordField {...draftProps("block")} ariaLabel={t("Exclude locations")} describedBy={QUOTE_HINT_MORE} values={filters.block} tone="exc" placeholder={t("India…")} onChange={(v) => set({ block: v })} />
            </div>
          </div>
          <div>
            <Label hint={t("hard reject — overrides Always include")}>{t("Never include")}</Label>
            <KeywordField {...draftProps("blockHard")} ariaLabel={t("Never include")} describedBy={QUOTE_HINT_MORE} values={filters.blockHard} tone="exc" placeholder={t("USA, Brazil…")} onChange={(v) => set({ blockHard: v })} />
            <QuoteHint id={QUOTE_HINT_MORE} />
          </div>
          <div>
            <Label hint={t("{n} companies / source", { n: filters.limitPerAts })}>{t("Scan depth")}</Label>
            <input
              type="range"
              min={50}
              max={500}
              step={50}
              value={filters.limitPerAts}
              aria-label={t("Scan depth")}
              onChange={(e) => set({ limitPerAts: Number(e.target.value) })}
              className="w-full accent-brand"
            />
          </div>
        </div>
      )}
    </fieldset>
  );
}
