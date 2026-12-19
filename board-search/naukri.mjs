// @ts-check
// board-search/naukri.mjs — Naukri job-search result pages.
//
// Fork-owned (config/local-paths.txt). Pure: a URL builder and a parser over a
// saved `page.content()` string. Every Naukri posting links to
// /job-listings-<slug>-<id>; cards are found by that link, fields by class
// fragments inside the card (both the current "srp-jobtuple" and the older
// "jobTuple" markup).

import { absoluteUrl, cleanJob, uniqueByUrl } from './common.mjs';
import { classHas, classIs, closest, findAll, findFirst, textOf, toDoc } from './html.mjs';

export const BOARD = Object.freeze({
  id: 'naukri',
  source: 'naukri-signed-in',
  origin: 'https://www.naukri.com',
  host: /(^|\.)naukri\.com$/,
  supportsPosts: false,
  readySelector: '.srp-jobtuple-wrapper, article.jobTuple, [data-job-id], .no-result-container, .noResultContainer',
  noResults: /no results found|no jobs found|we could not find any jobs|\b0 jobs\b/i,
});

/** "Senior Data Engineer" → "senior-data-engineer". @param {string} query */
function slug(query) {
  return query.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'all';
}

/** @param {string} query */
export function searchUrl(query) {
  return `${BOARD.origin}/${slug(query)}-jobs?k=${encodeURIComponent(query)}`;
}

const LISTING = /^\/job-listings-[^/]+$/;

/** @param {import('./html.mjs').Node} a */
function listingUrl(a) {
  const u = absoluteUrl(a.attrs.href, BOARD.origin, BOARD.host);
  return u && LISTING.test(u.pathname) ? `${BOARD.origin}${u.pathname}` : null;
}

const isCard = (n) => Boolean(n.attrs['data-job-id']) || classIs(n, 'srp-jobtuple-wrapper', 'jobTuple', 'cust-job-tuple');

/**
 * Job cards from a Naukri search page.
 * @param {string|import('./html.mjs').Node} html  page HTML, or the tree parseHtml made from it
 * @returns {{title: string, company: string, location: string, url: string}[]}
 */
export function parseJobResults(html) {
  const doc = toDoc(html);
  const anchors = findAll(doc, (n) => n.tag === 'a' && Boolean(listingUrl(n)));
  // A card's title link carries the class "title"; the company and logo links
  // go elsewhere. Prefer title links so the title is never a company name.
  const titled = anchors.filter((a) => classHas(a, 'title'));
  const out = [];
  for (const a of titled.length ? titled : anchors) {
    const card = closest(a, isCard) || a.parent || a;
    const company = findFirst(card, (n) => classHas(n, 'comp-name', 'subTitle', 'companyInfo'));
    const location = findFirst(card, (n) => classHas(n, 'locWdth', 'loc-wrap', 'location'));
    out.push(cleanJob({
      title: a.attrs.title || textOf(a),
      company: company?.attrs.title || textOf(company),
      location: location?.attrs.title || textOf(location),
      url: listingUrl(a),
    }));
  }
  return uniqueByUrl(out);
}
