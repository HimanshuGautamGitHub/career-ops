// @ts-check
// board-search/indeed.mjs — Indeed job-search result pages.
//
// Fork-owned (config/local-paths.txt). Pure: a URL builder and a parser over a
// saved `page.content()` string. Cards are found by the posting key (`jk`, 16
// hex characters) Indeed puts on every result link, then fields by
// data-testid / class fragments inside the card.

import { absoluteUrl, cleanJob, uniqueByUrl } from './common.mjs';
import { classHas, closest, findAll, findFirst, textOf, toDoc } from './html.mjs';

/** Regional Indeed hosts the candidate may pick (config/outreach.yml board_search.indeed_host). */
export const HOST_PATTERN = /^(www|[a-z]{2})\.indeed\.com$|^www\.indeed\.(co\.uk|ca|de|fr|com\.au|co\.in|ie|nl)$/;
const DEFAULT_HOST = 'www.indeed.com';

export const BOARD = Object.freeze({
  id: 'indeed',
  source: 'indeed-signed-in',
  origin: `https://${DEFAULT_HOST}`,
  host: /(^|\.)indeed\.(com|co\.uk|ca|de|fr|com\.au|co\.in|ie|nl)$/,
  supportsPosts: false,
  loginHosts: /^secure\.indeed\./,
  readySelector: '[data-jk], .job_seen_beacon, .jobsearch-NoResult-messageContainer, [data-testid="no-results"]',
  noResults: /did not match any jobs|no jobs found|no results for|we couldn['’]t find/i,
});

/**
 * The Indeed host to search: the default, or an allowlisted regional one.
 * Anything else returns null (the CLI reports it as a usage error).
 * @param {string} [host]
 */
export function resolveHost(host) {
  if (host == null || host === '') return DEFAULT_HOST;
  const h = String(host).trim().toLowerCase();
  return HOST_PATTERN.test(h) ? h : null;
}

/** @param {string} query @param {{host?: string}} [opts] */
export function searchUrl(query, { host } = {}) {
  return `https://${resolveHost(host) || DEFAULT_HOST}/jobs?q=${encodeURIComponent(query)}&sort=date`;
}

const JK = /^[0-9a-f]{16}$/i;

/** @param {import('./html.mjs').Node} n @param {string} origin */
function jkOf(n, origin) {
  if (JK.test(n.attrs['data-jk'] || '')) return n.attrs['data-jk'].toLowerCase();
  if (n.tag !== 'a') return null;
  const u = absoluteUrl(n.attrs.href, origin, BOARD.host);
  const jk = u?.searchParams.get('jk') || u?.searchParams.get('vjk');
  return jk && JK.test(jk) ? jk.toLowerCase() : null;
}

const isCard = (n) => classHas(n, 'job_seen_beacon', 'cardOutline', 'resultContent', 'tapItem') || n.tag === 'li';

/**
 * Job cards from an Indeed search page.
 * @param {string|import('./html.mjs').Node} html  page HTML, or the tree parseHtml made from it
 * @param {{host?: string}} [opts]
 * @returns {{title: string, company: string, location: string, url: string}[]}
 */
export function parseJobResults(html, { host } = {}) {
  const origin = `https://${resolveHost(host) || DEFAULT_HOST}`;
  const doc = toDoc(html);
  const out = [];
  for (const node of findAll(doc, (n) => Boolean(jkOf(n, origin)))) {
    const jk = jkOf(node, origin);
    const card = closest(node, isCard) || node.parent || node;
    const titleEl = findFirst(node, (n) => n.tag === 'span' && Boolean(n.attrs.title)) || findFirst(card, (n) => classHas(n, 'jobTitle'));
    const title = titleEl?.attrs.title || textOf(titleEl) || textOf(node);
    const company = findFirst(card, (n) => n.attrs['data-testid'] === 'company-name' || classHas(n, 'companyName'));
    const location = findFirst(card, (n) => n.attrs['data-testid'] === 'text-location' || classHas(n, 'companyLocation'));
    out.push(cleanJob({ title, company: textOf(company), location: textOf(location), url: `${origin}/viewjob?jk=${jk}` }));
  }
  return uniqueByUrl(out);
}
