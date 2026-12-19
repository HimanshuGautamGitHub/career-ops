// @ts-check
// board-search/linkedin.mjs — LinkedIn job-search and content-search pages.
//
// Fork-owned (config/local-paths.txt). Pure: URL builders and parsers over a
// saved `page.content()` string. Selectors key on stable signals first (the
// job id in a link, the activity URN on a post) and on class fragments second,
// because LinkedIn renames its utility classes often. When a page has content
// and neither signal matches, the runner reports `layout-changed` rather than
// a silent zero.

import { linkedInJobId } from '../lib/linkedin-url.mjs';
import { cleanText } from '../outreach/leads.mjs';
import { absoluteUrl, cleanJob, uniqueByUrl } from './common.mjs';
import { classHas, closest, contains, findAll, findFirst, textOf, toDoc } from './html.mjs';

export const BOARD = Object.freeze({
  id: 'linkedin',
  source: 'linkedin-signed-in',
  origin: 'https://www.linkedin.com',
  host: /(^|\.)linkedin\.com$/,
  supportsPosts: true,
  // Rendered list or an explicit empty state, whichever comes first.
  readySelector: '[data-job-id], [data-occludable-job-id], .jobs-search-no-results-banner, .job-search-card, [data-urn^="urn:li:activity"], .search-reusable-search-no-results',
  noResults: /no matching jobs found|no results found|we couldn['’]t find a match|try (different|other) keywords/i,
});

/** @param {string} query */
export function searchUrl(query) {
  return `${BOARD.origin}/jobs/search/?keywords=${encodeURIComponent(query)}&sortBy=DD`;
}

/** Content (posts) search, newest first. @param {string} query */
export function postsSearchUrl(query) {
  return `${BOARD.origin}/search/results/content/?keywords=${encodeURIComponent(query)}&sortBy=%22date_posted%22`;
}

const isJobCard = (n) => Boolean(n.attrs['data-job-id'] || n.attrs['data-occludable-job-id'] || /jobPosting:\d+/.test(n.attrs['data-entity-urn'] || ''));

/** @param {import('./html.mjs').Node} a */
function jobIdOf(a) {
  const u = absoluteUrl(a.attrs.href, BOARD.origin, BOARD.host);
  return u ? linkedInJobId(u) : null;
}

/** @param {import('./html.mjs').Node} a @param {import('./html.mjs').Node} card */
function jobTitle(a, card) {
  const strong = findFirst(a, (n) => n.tag === 'strong');
  const heading = findFirst(card, (n) => classHas(n, 'search-card__title', 'lockup__title'));
  const text = textOf(strong) || textOf(a) || a.attrs['aria-label'] || textOf(heading) || '';
  return text.replace(/\s+with verification\s*$/i, '');
}

/** @param {import('./html.mjs').Node} card */
function jobLocation(card) {
  const direct = findFirst(card, (n) => classHas(n, 'job-search-card__location', 'metadata-item', 'job-card-container__metadata-item'));
  if (direct) return textOf(direct);
  const wrapper = findFirst(card, (n) => classHas(n, 'metadata-wrapper', 'lockup__caption'));
  if (!wrapper) return '';
  return textOf(findFirst(wrapper, (n) => n.tag === 'li') || wrapper);
}

/**
 * Job cards from a signed-in (or guest) LinkedIn job-search page.
 * @param {string|import('./html.mjs').Node} html  page HTML, or the tree parseHtml made from it
 * @returns {{title: string, company: string, location: string, url: string}[]}
 */
export function parseJobResults(html) {
  const doc = toDoc(html);
  const anchors = findAll(doc, (n) => n.tag === 'a' && Boolean(jobIdOf(n)));
  const inCards = anchors.filter((a) => closest(a, isJobCard));
  const out = [];
  for (const a of inCards.length ? inCards : anchors) {
    const id = jobIdOf(a);
    const card = closest(a, isJobCard) || closest(a, (n) => n.tag === 'li') || a.parent || a;
    const company = findFirst(card, (n) => classHas(n, 'subtitle', 'primary-description', 'company-name', '__company'));
    out.push(cleanJob({ title: jobTitle(a, card), company: textOf(company), location: jobLocation(card), url: `${BOARD.origin}/jobs/view/${id}/` }));
  }
  return uniqueByUrl(out);
}

const ACTIVITY_URN = /^urn:li:(activity|ugcPost|share):\d+$/;

/**
 * The company named in a poster's headline: "Head of Talent at Acme | ex-X",
 * "Founder @Acme". Empty when the headline names none; a guess is worse than
 * nothing, because the lead's company reaches the draft note.
 * @param {string} headline
 */
export function companyFromHeadline(headline) {
  for (const segment of String(headline || '').split(/\s*[|•·]\s*/)) {
    // "Ex-Recruiter at Google" names a past employer, not the hiring one.
    if (/^\s*(ex[-\s]|former\b|formerly\b)/i.test(segment)) continue;
    const m = segment.match(/(?:(?:^|\s)(at)\s+|@\s*)(.+)$/i);
    if (!m) continue;
    const company = m[2].split(/\s+[-–—/]\s+|[,;()]/)[0].replace(/[.!?:]+$/, '').trim();
    // "working at the intersection of ...", "at scale": lowercase after "at" is prose, not a name.
    if (m[1] && !/^[\p{Lu}\p{N}]/u.test(company)) continue;
    if (!company || company.split(/\s+/).length > 5) continue;
    return cleanText(company, 60);
  }
  return '';
}

/** @param {string} href */
function actorLink(href) {
  const u = absoluteUrl(href, BOARD.origin, BOARD.host);
  if (!u) return null;
  const person = u.pathname.match(/^\/in\/([^/]+)\/?/);
  if (person) return { kind: 'person', url: `${BOARD.origin}/in/${person[1]}/` };
  const company = u.pathname.match(/^\/company\/([^/]+)\/?/);
  if (company) return { kind: 'company', url: `${BOARD.origin}/company/${company[1]}/` };
  return null;
}

/** @param {string} s */
function cleanName(s) {
  return s.replace(/\s*[•·]\s*(1st|2nd|3rd\+?|following|premium|verified|author)\b.*$/i, '').replace(/^view\s+|['’]s\s+profile$/gi, '').trim();
}

/**
 * "We're hiring" posts from a LinkedIn content-search page, as raw outreach
 * leads {name, title, company, url, text}. The poster's headline is the title;
 * the company comes from it when it names one, else stays empty (and the lead
 * is rejected downstream rather than guessed). A company page's own post
 * becomes a company lead (no name).
 * @param {string|import('./html.mjs').Node} html  page HTML, or the tree parseHtml made from it
 */
export function parseHiringPosts(html) {
  const doc = toDoc(html);
  const cards = [];
  for (const n of findAll(doc, (x) => ACTIVITY_URN.test(x.attrs['data-urn'] || x.attrs['data-id'] || ''))) {
    if (!cards.some((c) => contains(c, n))) cards.push(n);
  }
  const out = [];
  const seen = new Set();
  for (const card of cards) {
    const urn = card.attrs['data-urn'] || card.attrs['data-id'];
    if (seen.has(urn)) continue;
    seen.add(urn);
    const actorName = cleanName(textOf(findFirst(card, (n) => classHas(n, 'actor__title', 'actor__name'))));
    const headline = textOf(findFirst(card, (n) => classHas(n, 'actor__description')));
    const link = findAll(card, (n) => n.tag === 'a').map((a) => actorLink(a.attrs.href)).find(Boolean) || null;
    const body = textOf(findFirst(card, (n) => classHas(n, 'update-components-text', 'feed-shared-text', 'commentary', 'break-words')))
      .replace(/\s*…\s*(see )?more\s*$/i, '');
    if (!actorName && !body) continue;
    const isCompany = link?.kind === 'company';
    out.push({
      name: isCompany ? '' : actorName,
      title: isCompany ? '' : headline,
      company: isCompany ? actorName : companyFromHeadline(headline),
      url: `${BOARD.origin}/feed/update/${urn}/`,
      profileUrl: link?.url || '',
      text: body,
    });
  }
  return out;
}
