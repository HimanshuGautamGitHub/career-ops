// @ts-check
// Shape `outreach-scan.mjs list --json` rows for the Outreach page. Fork-owned.
//
// The lead store (data/leads.jsonl) is owned by outreach/leads.mjs; this only
// reads what the CLI prints. Names, titles and post text came from pasted or
// scraped pages: they stay plain strings and are rendered as text, never HTML.

/** LinkedIn connection-note limits (outreach/draft.mjs LINKEDIN_LIMIT). */
export const NOTE_LIMIT = Object.freeze({ free: 200, premium: 300 });

const PERSONA_LABELS = Object.freeze({
  founder: "Founder",
  ceo: "CEO",
  "hr-head": "HR head",
  recruiter: "Recruiter",
  "hiring-manager": "Hiring manager",
});

const SOURCE_LABELS = Object.freeze({
  manual: "Pasted post",
  tracker: "Tracker role",
  linkedin: "LinkedIn search",
  "linkedin-posts": "LinkedIn search",
});

/**
 * @typedef {{
 *   id: string, kind: "person"|"company", name: string, title: string, company: string,
 *   url: string, score: number, persona: string, personaLabel: string, source: string,
 *   sourceLabel: string, capturedAt: string, action: string, draft: string, charLimit: number,
 *   reportRef: string, draftNote: string,
 * }} LeadRow
 */

/** @param {unknown} v @param {number} max */
function str(v, max) {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/** http(s) only; anything else becomes ''. @param {unknown} v */
export function safeHttpUrl(v) {
  if (typeof v !== "string" || !v) return "";
  try {
    const u = new URL(v);
    if (u.username || u.password) return "";
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
  } catch {
    return "";
  }
}

/** True for linkedin.com and its subdomains. @param {string} url */
export function isLinkedInUrl(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "linkedin.com" || host.endsWith(".linkedin.com");
  } catch {
    return false;
  }
}

/**
 * Where "Open LinkedIn" goes: the lead's own LinkedIn link when it has one,
 * otherwise a LinkedIn people search for the person (or company).
 * @param {{url: string, name: string, company: string, kind: string}} lead
 */
export function linkedInTarget(lead) {
  if (lead.url && isLinkedInUrl(lead.url)) return lead.url;
  const keywords = [lead.kind === "person" ? lead.name : "", lead.company].filter(Boolean).join(" ").trim();
  if (!keywords) return "https://www.linkedin.com/";
  const path = lead.kind === "person" ? "people" : "companies";
  return `https://www.linkedin.com/search/results/${path}/?keywords=${encodeURIComponent(keywords)}`;
}

/** @param {unknown} v */
function limitOf(v) {
  return v === NOTE_LIMIT.premium ? NOTE_LIMIT.premium : NOTE_LIMIT.free;
}

/**
 * @param {unknown} rows   parsed `list --json` output
 * @returns {LeadRow[]}    best score first
 */
export function toLeadRows(rows) {
  if (!Array.isArray(rows)) return [];
  /** @type {LeadRow[]} */
  const out = [];
  for (const r of rows) {
    if (!r || typeof r !== "object" || typeof r.id !== "string") continue;
    const score = Number(r.score);
    const persona = str(r.persona, 40);
    const source = str(r.source, 40);
    out.push({
      id: r.id.slice(0, 40),
      kind: r.kind === "person" ? "person" : "company",
      name: str(r.name, 120),
      title: str(r.title, 200),
      company: str(r.company, 100),
      url: safeHttpUrl(r.url),
      score: Number.isFinite(score) ? score : 0,
      persona,
      personaLabel: /** @type {Record<string,string>} */ (PERSONA_LABELS)[persona] ?? (persona ? persona : ""),
      source,
      sourceLabel: /** @type {Record<string,string>} */ (SOURCE_LABELS)[source] ?? (source || "Unknown"),
      capturedAt: str(r.capturedAt, 40),
      action: str(r.action, 20),
      draft: typeof r.draft === "string" ? r.draft : "",
      charLimit: limitOf(r.charLimit),
      reportRef: str(r.ref, 40),
      draftNote: r.kind === "person"
        ? "No grounded draft fit the limit. Write one yourself, or run /career-ops contacto for a tailored one."
        : "No person yet. Find the decision-maker, or run /career-ops contacto" + (typeof r.ref === "string" && r.ref ? ` ${r.ref.slice(0, 40)}` : "") + ".",
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * Live character count for a draft. Counted by UTF-16 length, the way
 * LinkedIn's own counter (and outreach/draft.mjs) measures it.
 * @param {string} text @param {number} limit
 */
export function noteCharState(text, limit) {
  const count = String(text ?? "").length;
  return { count, limit, over: count > limit, remaining: limit - count };
}

/** Score tone for the Badge primitive. @param {number} score */
export function scoreTone(score) {
  if (score >= 4) return "good";
  if (score >= 3) return "warn";
  return "muted";
}
