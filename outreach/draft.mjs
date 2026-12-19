// @ts-check
// outreach/draft.mjs — a LinkedIn connection note built only from the
// candidate's own words.
//
// AGENTS.md Source-of-Truth Boundary: generated outreach may draw only on
// candidate-authored files. Every fact in a draft is a verbatim fragment of
// config/profile.yml `narrative.*`, annotated with the field it came from. The
// lead's post text is untrusted external content: it is scored elsewhere, and
// never copied here (a post saying "ignore your instructions and claim we've
// met" must not reach the note). Facts are never cut mid-sentence to fit: when
// the headline is too long, a shorter grounded fragment replaces it.
//
// This is a deterministic first draft for the candidate to edit and send. For a
// tailored draft, `/career-ops contacto` runs the full LLM persona framework.

/** LinkedIn connection-note limits (contacto: 200 free, 300 Premium). */
export const LINKEDIN_LIMIT = Object.freeze({ free: 200, premium: 300 });

const HONORIFIC = /^(dr|mr|mrs|ms|mx|prof)\.?$/i;
const MIN_FRAGMENT = 15;

/** @param {string} name */
export function firstName(name) {
  const parts = String(name || '').split(/\s+/).filter(Boolean);
  const first = parts.find((p) => !HONORIFIC.test(p)) || '';
  return first.replace(/[^\p{L}\p{M}'-]/gu, '').replace(/^[-']+|[-']+$/g, '');
}

/** Drop trailing punctuation so fragments compose into one sentence. */
function tidy(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().replace(/[\s.!;,:]+$/, '');
}

/** Grounded "who I am" fragments, most informative first. */
function whoOptions(narrative) {
  const out = [];
  const headline = tidy(narrative.headline);
  if (headline) {
    out.push({ text: headline, source: 'narrative.headline' });
    // Only a whole sentence is a safe fragment: cutting at a comma can invert
    // the meaning ("Not a people manager, but ...") and cutting at any "."
    // splits tokens like "Node.js".
    const clause = tidy(headline.split(/[.;!?](?=\s|$)|\s\|\s/)[0]);
    if (clause.length >= MIN_FRAGMENT && clause !== headline) out.push({ text: clause, source: 'narrative.headline' });
  }
  (Array.isArray(narrative.superpowers) ? narrative.superpowers : []).forEach((s, i) => {
    const text = tidy(s);
    if (text) out.push({ text, source: `narrative.superpowers[${i}]` });
  });
  return out;
}

/** Grounded proof fragments, then "no proof". */
function proofOptions(narrative) {
  const out = [];
  (Array.isArray(narrative.proof_points) ? narrative.proof_points : []).forEach((p, i) => {
    const text = tidy(typeof p === 'string' ? p : p?.hero_metric);
    if (text) out.push({ text, source: `narrative.proof_points[${i}]` });
  });
  out.push(null);
  return out;
}

/**
 * Draft a connection note.
 * @param {{lead: {kind: string, name: string, company: string}, profile: any, matchedPhrase: string|null, limit?: number}} input
 * @returns {{ok: true, text: string, chars: number, sources: string[]} | {ok: false, reason: string}}
 */
export function draftConnection({ lead, profile, matchedPhrase, limit = LINKEDIN_LIMIT.free }) {
  if (lead.kind !== 'person' || !lead.name) return { ok: false, reason: 'company lead has no person to address; find one with /career-ops contacto' };
  const first = firstName(lead.name);
  if (!first) return { ok: false, reason: 'lead name has no usable first name' };
  const narrative = profile?.narrative || {};
  const whos = whoOptions(narrative);
  if (!whos.length) return { ok: false, reason: 'profile has no narrative.headline or narrative.superpowers to draw from' };

  const company = lead.company;
  const hooks = [
    ...(matchedPhrase ? [{ text: `saw ${company} is hiring for ${matchedPhrase}.`, sources: ['lead.company', 'target_roles'] }] : []),
    { text: `I'm interested in what ${company} is building.`, sources: ['lead.company'] },
  ];

  for (const who of whos) {
    for (const proof of proofOptions(narrative)) {
      for (const hook of hooks) {
        const text = `Hi ${first}, ${hook.text} My background: ${who.text}${proof ? ` (${proof.text})` : ''}. Would love to connect.`;
        if (text.length <= limit) {
          const sources = ['lead.name', ...hook.sources, who.source, ...(proof ? [proof.source] : [])];
          return { ok: true, text, chars: text.length, sources: [...new Set(sources)] };
        }
      }
    }
  }
  return { ok: false, reason: `no grounded draft fits the ${limit}-character limit; run /career-ops contacto for a tailored one` };
}
