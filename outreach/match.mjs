// @ts-check
// outreach/match.mjs — how close is a lead to what the candidate is targeting?
//
// Deterministic and explainable on purpose: the candidate sees WHY a lead
// scored, and the same lead always scores the same. Targeting comes from the
// candidate's own config/profile.yml (target_roles.primary + archetype names);
// nothing here is hardcoded to one candidate.
//
// Score (0–5): 3.5 × best phrase coverage + 1.0 decision-maker persona + 0.5
// hiring signal. Coverage under 0.5 caps the score at 2.5, so a founder who is
// "hiring" for an unrelated role can never cross the alert threshold.

const STOPWORDS = new Set(['a', 'an', 'the', 'of', 'and', 'for', 'in', 'to', 'at', 'or', 'with', 'our', 'we', 'are', 're', 'is', 'be', 's', 'my', 'on']);

// Abbreviations expanded to their spelled-out tokens, on BOTH sides of the
// comparison, so "VP HR" and "Vice President, Human Resources" match.
const EXPAND = new Map([
  ['hr', ['human', 'resources']],
  ['resource', ['resources']],
  ['vp', ['vice', 'president']],
  ['svp', ['senior', 'vice', 'president']],
  ['evp', ['executive', 'vice', 'president']],
  ['avp', ['associate', 'vice', 'president']],
  ['chro', ['chief', 'human', 'resources', 'officer']],
  ['sr', ['senior']],
]);

/** Decision-maker personas, in classification precedence order. */
export const PERSONAS = Object.freeze(['founder', 'ceo', 'hr-head', 'recruiter', 'hiring-manager']);

const PERSONA_RULES = [
  ['founder', /\bco-?\s?founder\b|\bfounder\b/i],
  ['ceo', /\bceo\b|\bchief executive\b|\bmanaging director\b/i],
  ['hr-head', /\bchro\b|\bchief (people|human resources?) officer\b|\b(vp|vice president|director|head|chief)\W+(of\W+)?(hr|people|human resources?|talent)\b/i],
  ['recruiter', /\brecruit\w*|\btalent acquisition\b|\bsourcer\b|\bheadhunter\b/i],
  ['hiring-manager', /\b(head|director|vp|vice president|manager|lead|chief|president)\b/i],
];

const HIRING_SIGNAL = /\b(hiring|we('|\s+a)?re looking for|looking to hire|open (role|position)s?|join (our|my|the) team|recruiting|apply)\b/i;

/**
 * Tokenize for matching: lowercase words, stopwords dropped, abbreviations expanded.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const out = [];
  for (const word of String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!word || STOPWORDS.has(word)) continue;
    out.push(...(EXPAND.get(word) || [word]));
  }
  return out;
}

/** @param {string} title */
export function classifyPersona(title) {
  const t = String(title || '');
  for (const [persona, re] of PERSONA_RULES) if (re.test(t)) return persona;
  return 'unknown';
}

/**
 * Build the candidate's targeting from their profile.
 * @param {any} profile  Parsed config/profile.yml.
 * @param {{personas?: string[]}} [config]
 */
export function buildTargeting(profile, config = {}) {
  const roles = profile?.target_roles || {};
  const texts = [
    ...(Array.isArray(roles.primary) ? roles.primary : []),
    ...(Array.isArray(roles.archetypes) ? roles.archetypes.map((a) => (typeof a === 'string' ? a : a?.name)) : []),
  ].filter((t) => typeof t === 'string' && t.trim());
  const seen = new Set();
  const phrases = [];
  for (const text of texts) {
    const tokens = [...new Set(tokenize(text))];
    const key = tokens.join(' ');
    if (!tokens.length || seen.has(key)) continue;
    seen.add(key);
    phrases.push({ text: text.trim(), tokens });
  }
  const personas = new Set(Array.isArray(config.personas) && config.personas.length ? config.personas : PERSONAS);
  return { phrases, personas };
}

/**
 * Score one lead. For a person, only the post text is matched: the poster's
 * own title describes them, not the role they are hiring for.
 * @param {{kind: string, title: string, text: string}} lead
 * @param {{phrases: {text: string, tokens: string[]}[], personas: Set<string>}} targeting
 */
export function scoreLead(lead, targeting) {
  const haystack = lead.kind === 'person' ? lead.text : `${lead.title}\n${lead.text}`;
  const have = new Set(tokenize(haystack));
  let best = { coverage: 0, phrase: /** @type {string|null} */ (null), size: 0 };
  for (const p of targeting.phrases) {
    const hit = p.tokens.filter((t) => have.has(t)).length;
    const coverage = hit / p.tokens.length;
    if (coverage > best.coverage || (coverage === best.coverage && p.tokens.length > best.size)) {
      best = { coverage, phrase: p.text, size: p.tokens.length };
    }
  }
  const persona = classifyPersona(lead.title);
  const signals = [];
  let score = 3.5 * best.coverage;
  if (lead.kind === 'person' && targeting.personas.has(persona)) { score += 1.0; signals.push(`persona:${persona}`); }
  if (HIRING_SIGNAL.test(lead.text)) { score += 0.5; signals.push('hiring-signal'); }
  if (best.coverage < 0.5) score = Math.min(score, 2.5);
  return {
    score: Math.round(Math.min(5, score) * 10) / 10,
    coverage: Math.round(best.coverage * 100) / 100,
    // Only a FULL match is named: a draft says "hiring for {phrase}", which
    // must be true of the post, not a partial guess.
    matchedPhrase: best.coverage === 1 ? best.phrase : null,
    persona,
    signals,
  };
}
