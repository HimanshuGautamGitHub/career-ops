import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_BROWSER_JD_CHARS, TEXT_CAP, browserReadAllowed, closedEvidence, usableRead } from '../fetch-jd-browser.mjs';

const URL_IN = 'https://jobs.example.com/j/director-people-1724678';
const BODY = 'Lead the people strategy for the India capability centre. '.repeat(20);
const read = (over = {}) => ({ url: URL_IN, title: 'Director, People', text: BODY, status: 200, pageTitle: 'Director, People | Example', ...over });

test('accepts a rendered posting with a title and a real body', () => {
  assert.equal(usableRead(URL_IN, read()), `Director, People\n\n${BODY.trim()}`);
});

test('does not repeat a title the body already starts with', () => {
  const text = `Director, People\nExample Corp\n${BODY}`.trim();
  assert.equal(usableRead(URL_IN, read({ text })), text);
});

test('refuses a page shell: no title, or a body below the floor', () => {
  assert.equal(usableRead(URL_IN, read({ title: '' })), null);
  assert.equal(usableRead(URL_IN, read({ text: 'x'.repeat(MIN_BROWSER_JD_CHARS - 1) })), null);
});

test('refuses an error status, a bot challenge and a page that left the posting', () => {
  assert.equal(usableRead(URL_IN, read({ status: 404 })), null);
  assert.equal(usableRead(URL_IN, read({ status: 403, pageTitle: 'Just a moment...' })), null);
  assert.equal(usableRead(URL_IN, read({ url: 'https://jobs.example.com/search' })), null);
});

test('refuses a page that says the posting is closed', () => {
  assert.equal(usableRead(URL_IN, read({ bodyText: 'Sorry, this job was removed. Browse similar jobs.' })), null);
  assert.equal(usableRead(URL_IN, read({ text: `This job is no longer available.\n${BODY}` })), null);
});

test('reports a closed posting as closed, with the page\'s own words', () => {
  const closed = closedEvidence(URL_IN, read({ text: `This job is no longer accepting applications.\n${BODY}` }));
  assert.match(closed, /no longer accepting applications/);
  assert.ok(closed.length <= 180 && !closed.includes('\n'));
  assert.match(closedEvidence(URL_IN, read({ status: 404, text: 'Not found', title: '' })), /closed|404/);
});

test('says so when the link now leads somewhere else', () => {
  const moved = closedEvidence(URL_IN, read({ url: 'https://jobs.example.com/j/another-role-9999999', text: `This job is no longer accepting applications.\n${BODY}` }));
  assert.match(moved, /different page/);
});

test('a live posting, a bot challenge and a plain shell are not reported closed', () => {
  assert.equal(closedEvidence(URL_IN, read()), null);
  assert.equal(closedEvidence(URL_IN, read({ status: 403, pageTitle: 'Just a moment...', text: 'Checking your browser' })), null);
  assert.equal(closedEvidence(URL_IN, read({ title: '', text: 'Loading chat...' })), null);
});

test('refuses a posting too long to hand over whole', () => {
  assert.equal(usableRead(URL_IN, read({ text: 'y'.repeat(TEXT_CAP + 1) })), null);
});

test('only public http(s) pages are opened, and never LinkedIn', () => {
  assert.equal(browserReadAllowed(URL_IN), true);
  for (const url of [
    'https://www.linkedin.com/jobs/view/123456',
    'https://in.linkedin.com/jobs/view/123456',
    'http://127.0.0.1:3000/explore',
    'http://localhost/job/1',
    'file:///etc/passwd',
    'not a url',
    '',
    undefined,
  ]) assert.equal(browserReadAllowed(url), false, String(url));
});
