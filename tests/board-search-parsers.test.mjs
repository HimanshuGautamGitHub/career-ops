// tests/board-search-parsers.test.mjs — the pure half of board-search: HTML
// reading, per-board parsers, URL builders and wall/empty-page detection, run
// on hand-written fixtures under tests/fixtures/board-search/ (synthetic
// markup modelled on each board; no real page was fetched to make them).

import { readFileSync } from 'fs';
import { join } from 'path';
import { pass, fail, ROOT } from './helpers.mjs';
import * as linkedin from '../board-search/linkedin.mjs';
import * as indeed from '../board-search/indeed.mjs';
import * as naukri from '../board-search/naukri.mjs';
import { detectCheckpoint, classifyEmpty, cleanJob, LIMITS } from '../board-search/common.mjs';
import { parseHtml, textOf, findFirst, decodeEntities } from '../board-search/html.mjs';

console.log('\nboard-search — parsers and page checks');

const check = (cond, okMsg, failMsg = okMsg) => (cond ? pass(okMsg) : fail(`${failMsg}`));
const fx = (name) => readFileSync(join(ROOT, 'tests', 'fixtures', 'board-search', name), 'utf-8');
const SEARCH = 'https://www.linkedin.com/jobs/search/?keywords=x';

// ── limits are the contract ───────────────────────────────────────────────
check(LIMITS.maxQueries === 3 && LIMITS.maxItemsPerQuery === 25 && LIMITS.pauseMinMs === 4000 && LIMITS.pauseMaxMs === 8000,
  'volume caps: 3 queries, 25 items/query, 4-8 s pauses', JSON.stringify(LIMITS));
check(Object.isFrozen(LIMITS), 'the caps cannot be raised at runtime');

// ── html reader ────────────────────────────────────────────────────────────
{
  const doc = parseHtml('<div><script>var a="<a href=\'/jobs/view/1234567/\'>x</a>";</script><p>One<p>Two &amp; <b>three</b><span class="visually-hidden">dup</span></div><!-- <a href="/x"> -->');
  check(textOf(doc) === 'One Two & three', 'text skips scripts, comments and screen-reader duplicates', JSON.stringify(textOf(doc)));
  check(findFirst(doc, (n) => n.tag === 'a') === null, 'markup inside <script> or a comment is never parsed as elements');
  check(decodeEntities('&#x41;&#66;&rsquo;&bogus;&#0;') === 'AB’&bogus;', 'entities decode; unknown and NUL references do not', decodeEntities('&#x41;&#66;&rsquo;&bogus;&#0;'));
  const t = Date.now();
  parseHtml(`<a ${'x=1 '.repeat(100000)}`); parseHtml(`<div class="${'a'.repeat(500000)}`); parseHtml(`<a${' '.repeat(100000)}b`);
  check(Date.now() - t < 2000, 'malformed, huge tags parse in linear time', `${Date.now() - t} ms`);
}

// ── LinkedIn jobs ──────────────────────────────────────────────────────────
{
  const jobs = linkedin.parseJobResults(fx('linkedin-jobs.html'));
  check(jobs.length === 3, 'LinkedIn: three rendered cards (occluded placeholders and the detail pane are not extra jobs)', JSON.stringify(jobs));
  check(jobs[0]?.title === 'Head of People' && jobs[0]?.company === 'Acme Robotics' && jobs[0]?.location === 'Bengaluru, Karnataka, India (Hybrid)',
    'LinkedIn: title (no "with verification" or hidden duplicate), company, location', JSON.stringify(jobs[0]));
  check(jobs[0]?.url === 'https://www.linkedin.com/jobs/view/4012345678/', 'LinkedIn: canonical /jobs/view/<id>/ URL, tracking params dropped', jobs[0]?.url);
  check(jobs[1]?.title === 'VP, Human Resources & Culture' && jobs[1]?.company === 'Globex Corporation' && jobs[1]?.location === 'Remote', 'LinkedIn: entities decoded; first metadata item is the location', JSON.stringify(jobs[1]));
  check(jobs[2]?.title === 'People Operations Lead', 'LinkedIn: zero-width and bidi characters stripped from page text', JSON.stringify(jobs[2]?.title));
  check(!jobs.some((j) => j.url.includes('9999999999') || j.url.includes('4019999999')), 'LinkedIn: links in scripts and collection links outside cards are ignored');

  const guest = linkedin.parseJobResults(fx('linkedin-jobs-guest.html'));
  check(guest.length === 1 && guest[0].title === 'Talent Partner' && guest[0].company === 'Umbrella Health' && guest[0].url === 'https://www.linkedin.com/jobs/view/3998877665/',
    'LinkedIn: the guest card markup parses too (regional host, slug-id URL)', JSON.stringify(guest));
  check(linkedin.searchUrl('Head of People & Culture') === 'https://www.linkedin.com/jobs/search/?keywords=Head%20of%20People%20%26%20Culture&sortBy=DD', 'LinkedIn: job search URL encodes the query', linkedin.searchUrl('Head of People & Culture'));
  check(linkedin.postsSearchUrl('hiring vp hr').startsWith('https://www.linkedin.com/search/results/content/?keywords=hiring%20vp%20hr&sortBy=%22date_posted%22'), 'LinkedIn: posts search is content search sorted by date');
  check(linkedin.parseJobResults('<a href="https://www.linkedin.com.evil.example/jobs/view/4012345678/">x</a><a href="javascript:alert(1)">y</a>').length === 0, 'LinkedIn: look-alike hosts and non-https links are not jobs');
}

// ── LinkedIn hiring posts ──────────────────────────────────────────────────
{
  const posts = linkedin.parseHiringPosts(fx('linkedin-posts.html'));
  check(posts.length === 4, 'posts: four top-level posts; a reshared post nested inside one is not a fifth', JSON.stringify(posts.map((p) => p.url)));
  const [asha, globex, ravi, mallory] = posts;
  check(asha?.name === 'Asha Rao' && asha?.company === 'Acme Robotics' && asha?.title.startsWith('Founder & CEO at Acme Robotics'),
    'posts: person name (no degree badge or "View profile"), headline as title, company from "at X"', JSON.stringify(asha));
  check(asha?.url === 'https://www.linkedin.com/feed/update/urn:li:activity:7270000000000000001/' && asha?.text.startsWith("We're hiring a Head of People") && !/see more/i.test(asha?.text || ''),
    'posts: post URL from the activity URN; body text without the "see more" control', JSON.stringify(asha));
  check(globex?.name === '' && globex?.company === 'Globex Corporation', 'posts: a company page post becomes a company lead (no person)', JSON.stringify(globex));
  check(ravi?.company === '', 'posts: no company guessed from prose ("at the intersection") or a past employer ("Ex-Recruiter at Google")', JSON.stringify(ravi?.company));
  check(mallory?.company === 'Initech', 'posts: "@Company" headlines name the company', JSON.stringify(mallory?.company));

  const cases = [
    ['Head of Talent at Acme | ex-Stripe', 'Acme'],
    ['Founder @Hooli • Angel investor', 'Hooli'],
    ['CHRO at Globex Corporation - Building great teams', 'Globex Corporation'],
    ['Helping founders scale at speed', ''],
    ['People leader', ''],
    ['Former VP HR at Initech | Advisor', ''],
  ];
  for (const [headline, want] of cases) {
    const got = linkedin.companyFromHeadline(headline);
    check(got === want, `companyFromHeadline("${headline}") → "${want}"`, `got "${got}"`);
  }
}

// ── Indeed and Naukri ──────────────────────────────────────────────────────
{
  const jobs = indeed.parseJobResults(fx('indeed-jobs.html'));
  check(jobs.length === 2, 'Indeed: two real cards; a sponsored link with no posting key is skipped', JSON.stringify(jobs));
  check(jobs[0]?.title === 'Head of People' && jobs[0]?.company === 'Acme Robotics' && jobs[0]?.location === 'Bengaluru, Karnataka' && jobs[0]?.url === 'https://www.indeed.com/viewjob?jk=0123456789abcdef',
    'Indeed: title, company, location, canonical viewjob URL', JSON.stringify(jobs[0]));
  check(indeed.parseJobResults(fx('indeed-jobs.html'), { host: 'in.indeed.com' })[0]?.url === 'https://in.indeed.com/viewjob?jk=0123456789abcdef', 'Indeed: a regional host is kept in the posting URL');
  check(indeed.resolveHost('in.indeed.com') === 'in.indeed.com' && indeed.resolveHost('') === 'www.indeed.com' && indeed.resolveHost('evil.example') === null && indeed.resolveHost('indeed.com.evil.example') === null,
    'Indeed: only allowlisted regional hosts');
  check(indeed.searchUrl('hr lead', { host: 'uk.indeed.com' }) === 'https://uk.indeed.com/jobs?q=hr%20lead&sort=date', 'Indeed: search URL', indeed.searchUrl('hr lead', { host: 'uk.indeed.com' }));

  const nk = naukri.parseJobResults(fx('naukri-jobs.html'));
  check(nk.length === 2, 'Naukri: current and older card markup both parse', JSON.stringify(nk));
  check(nk[0]?.title === 'Head of People' && nk[0]?.company === 'Acme Robotics' && nk[0]?.location === 'Bengaluru' && !nk[0]?.url.includes('?'),
    'Naukri: title, company, location, URL without tracking query', JSON.stringify(nk[0]));
  check(nk[1]?.company === 'Globex' && nk[1]?.location === 'Mumbai, Navi Mumbai' && nk[1]?.url.startsWith('https://www.naukri.com/job-listings-'),
    'Naukri: older "jobTuple" card resolves relative links', JSON.stringify(nk[1]));
  check(naukri.searchUrl('Head of People') === 'https://www.naukri.com/head-of-people-jobs?k=Head%20of%20People', 'Naukri: search URL', naukri.searchUrl('Head of People'));
}

// ── walls and empty pages ──────────────────────────────────────────────────
{
  const wall = (html, url = SEARCH, loginHosts) => detectCheckpoint({ url, doc: parseHtml(html), loginHosts });
  check(Boolean(wall(fx('linkedin-checkpoint.html'))), 'checkpoint: LinkedIn security-check page');
  check(Boolean(wall('<html><body>ok</body></html>', 'https://www.linkedin.com/authwall?trk=x')), 'checkpoint: redirect to the auth wall');
  check(Boolean(wall('<html><body>ok</body></html>', 'https://www.linkedin.com/login?session_redirect=x')), 'checkpoint: redirect to login');
  check(Boolean(wall('<html><body>ok</body></html>', 'https://secure.indeed.com/account/view', indeed.BOARD.loginHosts)), 'checkpoint: Indeed sign-in host');
  check(Boolean(wall('<html><head><title>Just a moment...</title></head><body></body></html>', 'https://www.indeed.com/jobs?q=x')), 'checkpoint: Cloudflare interstitial');
  check(Boolean(wall('<html><body><div class="h-captcha" data-sitekey="x"></div></body></html>', 'https://www.naukri.com/x-jobs')), 'checkpoint: a CAPTCHA widget');
  check(Boolean(wall('<html><body><iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe></body></html>', 'https://www.naukri.com/x-jobs')), 'checkpoint: a CAPTCHA frame');
  for (const f of ['linkedin-jobs.html', 'linkedin-posts.html', 'indeed-jobs.html', 'naukri-jobs.html', 'linkedin-no-results.html']) {
    check(wall(fx(f)) === null, `no false checkpoint on ${f}`, `${f}: ${wall(fx(f))}`);
  }
  check(wall('<html><head><title>Security Verification Engineer Jobs | LinkedIn</title></head><body></body></html>') === null, 'a job title that mentions security is not a wall');

  check(classifyEmpty(parseHtml(fx('linkedin-no-results.html')), linkedin.BOARD.noResults) === 'no-results', 'an explicit no-results page is an honest zero');
  check(classifyEmpty(parseHtml(fx('linkedin-changed-layout.html')), linkedin.BOARD.noResults) === 'layout-changed', 'content with no recognisable cards is a layout change, never a silent zero');
  check(classifyEmpty(parseHtml('<html><body></body></html>'), linkedin.BOARD.noResults) === 'empty', 'a blank page is "empty" (warned), not a layout change');
  check(linkedin.parseJobResults(fx('linkedin-changed-layout.html')).length === 0, 'the changed-layout fixture really has no parseable cards');
}

// ── cleaning ───────────────────────────────────────────────────────────────
check(cleanJob({ title: 'x', url: 'http://www.linkedin.com/jobs/view/1/' }) === null && cleanJob({ title: '', url: 'https://a/' }) === null, 'a job needs a title and an https URL');
check(cleanJob({ title: 'A'.repeat(500), company: 'B', location: 'C', url: 'https://a/' }).title.length === 160, 'job fields are capped');

// ── parsers accept an already-parsed tree (the runner parses each page once) ─
{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const li = fx('linkedin-jobs.html');
  const nk = fx('naukri-jobs.html');
  const ind = fx('indeed-jobs.html');
  const posts = fx('linkedin-posts.html');
  check(same(linkedin.parseJobResults(parseHtml(li)), linkedin.parseJobResults(li)) && linkedin.parseJobResults(li).length > 0, 'LinkedIn jobs parser: tree and string give the same items');
  check(same(naukri.parseJobResults(parseHtml(nk)), naukri.parseJobResults(nk)) && naukri.parseJobResults(nk).length > 0, 'Naukri parser: tree and string give the same items');
  check(same(indeed.parseJobResults(parseHtml(ind), { host: 'in.indeed.com' }), indeed.parseJobResults(ind, { host: 'in.indeed.com' })), 'Indeed parser: tree and string give the same items');
  check(same(linkedin.parseHiringPosts(parseHtml(posts)), linkedin.parseHiringPosts(posts)) && linkedin.parseHiringPosts(posts).length > 0, 'LinkedIn posts parser: tree and string give the same items');
}
