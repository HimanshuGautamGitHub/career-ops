// @ts-check
// outreach/sources.mjs — where leads come from. Each source returns raw leads;
// outreach/leads.mjs validates them, outreach/run.mjs processes them.
//
// Zero-network by design (design §11, F2): a scheduled node process cannot run
// an agent's WebSearch, and scraping a search engine or a logged-in board is
// what this feature refuses to do. The two sources here read only what the
// candidate already has:
//   manual   a "we're hiring" post the candidate pasted
//   tracker  roles career-ops already evaluated as a strong fit, still at
//            Evaluated, at a company with no saved contact — "who should I
//            reach out to?" is the open question for exactly these rows
//
// Upstream parsers are reused by import (never copied): tracker-parse.mjs for
// applications.md rows, contact-lookup.mjs for the saved-contact match.

import { resolveColumns, parseTrackerRow, parseScore, extractTrackerReportNumbers } from '../tracker-parse.mjs';
import { findContactsByCompany } from '../contact-lookup.mjs';

const HEADER = /^(name|title|company|url|role)\s*:\s*(.*)$/i;

/**
 * Parse a pasted hiring post. Optional `Name:`/`Title:`/`Company:`/`URL:`/
 * `Role:` lines at the top; everything after them is the post body. Explicit
 * values in `overrides` (CLI flags) win over parsed headers.
 * @param {string} pasted
 * @param {Partial<Record<'name'|'title'|'company'|'url'|'role'|'text', string>>} [overrides]
 */
export function parsePostedLead(pasted, overrides = {}) {
  const lines = String(pasted || '').replace(/\r\n?/g, '\n').split('\n');
  /** @type {Record<string, string>} */
  const fields = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = lines[i].match(HEADER);
    if (!m) break;
    fields[m[1].toLowerCase()] = m[2].trim();
  }
  const body = lines.slice(i).join('\n').trim();
  /** @param {string} k */
  const pick = (k) => (overrides[k] != null && String(overrides[k]).trim() ? String(overrides[k]).trim() : fields[k] || '');
  const role = pick('role');
  const text = pick('text') || body;
  return {
    name: pick('name'),
    title: pick('title'),
    company: pick('company'),
    url: pick('url'),
    // A role given explicitly is matched with the post body. Labelled "Role:",
    // not "Hiring for:", so it never fabricates the hiring signal by itself.
    text: role ? `Role: ${role}${text ? `\n${text}` : ''}` : text,
  };
}

/**
 * Leads from the tracker: Evaluated rows at or above `minScore` whose company
 * has no saved contact.
 * @param {{trackerText: string, contacts: any[], minScore: number}} input
 */
export function trackerLeads({ trackerText, contacts, minScore }) {
  const lines = String(trackerText || '').split('\n');
  const colmap = resolveColumns(lines);
  const out = [];
  for (const line of lines) {
    const row = parseTrackerRow(line, colmap);
    if (!row || !row.company) continue;
    if (row.status.replace(/\*/g, '').trim().toLowerCase() !== 'evaluated') continue;
    const score = parseScore(row.score);
    if (!(score >= minScore)) continue;
    if (findContactsByCompany(contacts, row.company).length) continue;
    const [report] = extractTrackerReportNumbers(row.report, row.notes);
    out.push({ company: row.company, title: row.role, ref: report != null ? String(report) : '', evalScore: score, url: row.url });
  }
  return out;
}
