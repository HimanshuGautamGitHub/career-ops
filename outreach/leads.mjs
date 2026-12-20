// @ts-check
// outreach/leads.mjs — the one owner of decision-maker lead state.
//
// Fork-owned (declared in config/local-paths.txt; design docs/designs/
// LINKEDIN_OUTREACH_AND_AUTHORIZED_APPLY.md §11). A lead is a person (or, before
// a person is known, a company) hiring for a role like the candidate's. Leads
// come from untrusted text — a pasted LinkedIn post, a tracker row — so every
// field is validated and cleaned here, at the boundary, and nothing downstream
// re-parses raw input.
//
// Storage: append-only JSONL at {DATA_ROOT}/data/leads.jsonl. Each line is one
// lead record, written once; the dedup key keeps a re-run from adding it again.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Per-field length caps. Post bodies are long; names are not. */
export const MAX_LEN = Object.freeze({ name: 80, title: 120, company: 60, url: 500, text: 4000, ref: 40 });

// C0/C1 controls, zero-width characters and bidi overrides. A pasted post can
// carry these to hide text or reorder what the candidate sees.
const UNSAFE_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

/**
 * Clean one untrusted text field: strip unsafe characters, collapse whitespace
 * (keeping paragraph breaks in post bodies when `multiline`), trim, and cap.
 * @param {unknown} value
 * @param {number} max
 * @param {{multiline?: boolean}} [opts]
 */
export function cleanText(value, max, { multiline = false } = {}) {
  if (value == null) return '';
  // Line endings first: \r is also in UNSAFE_CHARS, and stripping it before
  // normalizing would join "line1\rline2" into one word.
  let s = String(value).replace(/\r\n?/g, '\n').replace(UNSAFE_CHARS, '');
  s = multiline
    ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
    : s.replace(/\s+/g, ' ').trim();
  // Cap by code point so an emoji is never split into a lone surrogate.
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('').trim() : s;
}

/**
 * A single-line identity field (name, title, company). Leading dashes and
 * equals signs are stripped: these values are passed to other CLIs, and a
 * value shaped like `--note=...` must never read as a flag.
 * @param {unknown} value @param {number} max
 */
function cleanField(value, max) {
  return cleanText(value, max).replace(/^[-\u2013\u2014=\s]+/, '').trim();
}

// A company is a name. Sentence punctuation followed by more words means the
// field is carrying a claim ("Acme. We met at YC"), which would reach a draft.
const SENTENCE_IN_NAME = /;|[.!?:]\s+\S+\s+\S/;

/** Keep only http(s) URLs; anything else (javascript:, data:, junk) becomes ''. */
function cleanUrl(value) {
  // Cleaned without the length cap: an over-long URL is rejected, never
  // truncated into a different URL.
  const s = cleanText(value, Number.MAX_SAFE_INTEGER);
  if (!s || s.length > MAX_LEN.url) return '';
  try {
    const u = new URL(s);
    if (u.username || u.password) return '';
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : '';
  } catch {
    return '';
  }
}

/** Lowercase, strip punctuation, collapse spaces: the comparison form of a name. */
function keyPart(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * The dedup key. A person is the same lead at the same company whatever title
 * or post text came with it; a company lead is keyed by the role it is about.
 * @param {{kind: string, name?: string, company: string, ref?: string, title?: string}} lead
 */
export function leadKey(lead) {
  return lead.kind === 'person'
    ? `p:${keyPart(lead.name)}|${keyPart(lead.company)}`
    : `c:${keyPart(lead.company)}|${keyPart(lead.ref || lead.title)}`;
}

/**
 * @typedef {object} Lead
 * @property {string} id          Stable short hash of the dedup key.
 * @property {'person'|'company'} kind
 * @property {string} name
 * @property {string} title       The person's title (person) or the role (company).
 * @property {string} company
 * @property {string} url
 * @property {string} text        Post body. UNTRUSTED: scored, never copied into a draft.
 * @property {string} ref         Report number for tracker leads.
 * @property {number|null} evalScore  Full-evaluation score for tracker leads.
 * @property {string} source
 * @property {string} capturedAt
 */

/**
 * Validate and clean a raw lead. Never throws on bad input: it reports why.
 * @param {Record<string, unknown>} raw
 * @param {{source: string, now?: Date}} ctx
 * @returns {{ok: true, lead: Lead} | {ok: false, error: string}}
 */
export function normalizeLead(raw, { source, now = new Date() }) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'lead is not an object' };
  const company = cleanField(raw.company, MAX_LEN.company);
  if (!company) return { ok: false, error: 'lead has no company' };
  if (SENTENCE_IN_NAME.test(company)) return { ok: false, error: 'company must be a name, not a sentence' };
  const name = cleanField(raw.name, MAX_LEN.name);
  const score = Number(raw.evalScore);
  const base = {
    kind: /** @type {'person'|'company'} */ (name ? 'person' : 'company'),
    name,
    title: cleanField(raw.title, MAX_LEN.title),
    company,
    url: cleanUrl(raw.url),
    text: cleanText(raw.text, MAX_LEN.text, { multiline: true }),
    ref: cleanText(raw.ref, MAX_LEN.ref),
    evalScore: raw.evalScore != null && Number.isFinite(score) ? score : null,
    source: cleanText(source, 20) || 'unknown',
    capturedAt: now.toISOString(),
  };
  const id = 'L' + createHash('sha256').update(leadKey(base)).digest('hex').slice(0, 10);
  return { ok: true, lead: { id, ...base } };
}

/**
 * Read the lead store. A missing file is an empty store; a corrupt line is
 * counted and skipped rather than failing the whole read.
 * @param {string} file
 * @returns {{leads: any[], corrupt: number}}
 */
export function readLeads(file) {
  if (!existsSync(file)) return { leads: [], corrupt: 0 };
  const leads = [];
  let corrupt = 0;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec && typeof rec === 'object' && typeof rec.id === 'string') leads.push(rec);
      else corrupt++;
    } catch {
      corrupt++;
    }
  }
  return { leads, corrupt };
}

/**
 * Append lead records, one JSON object per line. Creates the data directory.
 * @param {string} file
 * @param {object[]} records
 */
export function appendLeads(file, records) {
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) appendFileSync(file, '');
  if (!records.length) return;
  appendFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
}
