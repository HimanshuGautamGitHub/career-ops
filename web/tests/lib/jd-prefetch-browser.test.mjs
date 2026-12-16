// Tests for the fork-only browser fallback of the server-side JD prefetch.
//
// Run:  node --test tests/lib/jd-prefetch-browser.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { isMenuText, withBrowserRead } from "../../src/lib/jd-prefetch-browser.mjs";
import { prefetchJd } from "../../src/lib/jd-prefetch.mjs";

const prefetchJdWithBrowser = withBrowserRead(prefetchJd);

const URL_IN = "https://jobs.example.com/j/director-people-1724678";
const JD = "Lead the people strategy for the India capability centre. ".repeat(20);
const miss = { code: 1, stdout: "", timedOut: false, spawnFailed: false };

/** A fake script runner that records calls and answers per script name. */
function runner(answers) {
  const calls = [];
  const run = async (script, args) => {
    calls.push([script, args]);
    return answers[script] ?? miss;
  };
  return { run, calls };
}

/** Calls to the fork's own reader; which readers upstream tries first is upstream's business. */
const forkReads = (calls) => calls.filter(([script]) => script === "fetch-jd-browser");

// What a script-rendered job board serves before its script runs: the site menu.
// Some boards join a whole category group into one long line.
const MENU = Array.from({ length: 30 }, (_, i) => [
  `Category ${i}`,
  "Corporate Sales",
  "Wealth Management",
  "Finance & Accounts Banking Corporate Banking Learning and Development Private Equity Equity Research",
].join("\n")).join("\n");

test("does not open a browser when fetch-jd already read the posting", async () => {
  const { run, calls } = runner({ "fetch-jd": { code: 0, stdout: JD } });
  const jd = await prefetchJdWithBrowser(URL_IN, run);
  assert.equal(jd.text, JD.trim());
  assert.equal(forkReads(calls).length, 0);
});

test("does not open a browser for a posting fetch-jd reports as closed", async () => {
  const { run, calls } = runner({ "fetch-jd": { code: 3, stdout: "CLOSED_POSTING validThrough passed" } });
  const jd = await prefetchJdWithBrowser(URL_IN, run);
  assert.equal(jd.text, null);
  assert.equal(jd.closedEvidence, "validThrough passed");
  assert.equal(forkReads(calls).length, 0);
});

test("reads the posting in the browser when fetch-jd misses", async () => {
  const { run, calls } = runner({ "fetch-jd-browser": { code: 0, stdout: `${JD}\n` } });
  const jd = await prefetchJdWithBrowser(URL_IN, run);
  assert.equal(jd.text, JD.trim());
  assert.equal(jd.closedEvidence, null);
  assert.deepEqual(forkReads(calls), [["fetch-jd-browser", [URL_IN]]]);
  assert.equal(calls.at(-1)[0], "fetch-jd-browser", "the fork's read is the last resort");
});

test("a site menu is not a posting: the page is rendered instead", async () => {
  const { run, calls } = runner({ "fetch-jd": { code: 0, stdout: MENU }, "fetch-jd-browser": { code: 0, stdout: JD } });
  assert.equal((await prefetchJdWithBrowser(URL_IN, run)).text, JD.trim());
  assert.equal(forkReads(calls).length, 1);
});

test("a site menu is never handed over, even when the browser read misses", async () => {
  const { run } = runner({ "fetch-jd": { code: 0, stdout: MENU } });
  assert.deepEqual(await prefetchJdWithBrowser(URL_IN, run), { text: null, closedEvidence: null });
});

test("a posting written as bullets under a menu is still a posting", () => {
  const bullets = Array.from({ length: 12 }, (_, i) => `- Own the HR roadmap for region ${i} and report on it monthly`).join("\n");
  assert.equal(isMenuText(`${MENU.slice(0, 600)}\n${bullets}`), false);
  assert.equal(isMenuText(JD), false);
  assert.equal(isMenuText(MENU), true);
});

test("passes on closure evidence from the rendered page", async () => {
  const { run } = runner({ "fetch-jd-browser": { code: 3, stdout: 'CLOSED_POSTING the posting page says: "no longer accepting applications".' } });
  assert.deepEqual(await prefetchJdWithBrowser(URL_IN, run), { text: null, closedEvidence: 'the posting page says: "no longer accepting applications".' });
  const malformed = runner({ "fetch-jd-browser": { code: 3, stdout: "something else" } });
  assert.deepEqual(await prefetchJdWithBrowser(URL_IN, malformed.run), { text: null, closedEvidence: null });
});

test("stays a miss when the browser read fails, times out or returns a stub", async () => {
  for (const answer of [
    miss,
    { code: 0, stdout: JD, timedOut: true },
    { code: -1, stdout: "", spawnFailed: true },
    { code: 0, stdout: "Apply now" },
  ]) {
    const { run } = runner({ "fetch-jd-browser": answer });
    assert.deepEqual(await prefetchJdWithBrowser(URL_IN, run), { text: null, closedEvidence: null });
  }
});

test("a throwing runner is a miss, not an error", async () => {
  const run = async (script) => {
    if (script === "fetch-jd-browser") throw new Error("spawn EACCES");
    return miss;
  };
  assert.deepEqual(await prefetchJdWithBrowser(URL_IN, run), { text: null, closedEvidence: null });
});

test("a prefetch that returns no miss object is passed through untouched", async () => {
  const { run, calls } = runner({ "fetch-jd-browser": { code: 0, stdout: JD } });
  assert.equal(await withBrowserRead(async () => null)(URL_IN, run), null);
  assert.deepEqual(calls, []);
});

test("runs nothing for a non-URL input or an aborted request", async () => {
  const first = runner({});
  assert.equal((await prefetchJdWithBrowser("018", first.run)).text, null);
  assert.deepEqual(first.calls, []);

  const aborted = runner({});
  const controller = new AbortController();
  controller.abort();
  assert.equal((await prefetchJdWithBrowser(URL_IN, aborted.run, controller.signal)).text, null);
  assert.deepEqual(aborted.calls, []);
});
