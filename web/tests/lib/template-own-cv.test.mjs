import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cvMarkdownToPayload, readOwnCvPayload, plain } from "../../src/lib/template-own-cv.mjs";
import { previewSourceQuery } from "../../src/lib/template-own-cv-query.mjs";

const CV = `# CV -- Test Person

**Location:** Springfield, USA
**Phone:** 5550100
**Email:** person@example.com
**LinkedIn:** linkedin.com/in/test-person

## Professional Summary

People leader with **ten years** in [talent](https://example.com) work.

## Skills

**Talent**
Succession Planning • Talent Reviews • Coaching

**Tools:** Power BI, SAP SuccessFactors

## Work Experience

### Acme Corp — Springfield

**Head of Talent**
Jan 2022 – Present

- Ran the annual talent review for 3,000 people.
- Built the succession plan for the top 40 roles.

### Globex — Remote

**Talent Partner**
Mar 2018 – Dec 2021

- Led the high-potential program.

**Analyst**
Jan 2016 – Feb 2018

- Reported on attrition.

## Accomplishments

- Acme (2023): Team of the year.

## Certifications & Professional Development

- Certified Assessor | Example Institute | 2019
- Coaching Basics | 2021

## Education

- **MBA, Human Resources** – Example University, Springfield (2013-15) (Full Time)
`;

test("plain strips inline markdown and collapses whitespace", () => {
  assert.equal(plain("**Bold** and [link](https://x.example)  `code`"), "Bold and link code");
});

test("cvMarkdownToPayload reads the header, summary and every experience entry", () => {
  const payload = cvMarkdownToPayload(CV, null);
  assert.deepEqual(payload.candidate, {
    name: "Test Person",
    phone: "5550100",
    email: "person@example.com",
    location: "Springfield, USA",
    linkedin: "linkedin.com/in/test-person",
  });
  assert.equal(payload.summary, "People leader with ten years in talent work.");
  assert.deepEqual(payload.experience.map((e) => [e.company, e.location, e.role, e.dates, e.bullets.length]), [
    ["Acme Corp", "Springfield", "Head of Talent", "Jan 2022 – Present", 2],
    ["Globex", "Remote", "Talent Partner", "Mar 2018 – Dec 2021", 1],
    ["Globex", "Remote", "Analyst", "Jan 2016 – Feb 2018", 1],
  ]);
  assert.equal(payload.experience[0].bullets[0], "Ran the annual talent review for 3,000 people.");
});

test("cvMarkdownToPayload reads skills, education, certifications and awards", () => {
  const payload = cvMarkdownToPayload(CV, null);
  assert.deepEqual(payload.skills, [
    { category: "Talent", items: ["Succession Planning", "Talent Reviews", "Coaching"] },
    { category: "Tools", items: "Power BI, SAP SuccessFactors" },
  ]);
  assert.deepEqual(payload.education, [{ title: "MBA, Human Resources", org: "Example University, Springfield", year: "2013-15" }]);
  assert.deepEqual(payload.certifications, [
    { title: "Certified Assessor", org: "Example Institute", year: "2019" },
    { title: "Coaching Basics", year: "2021" },
  ]);
  assert.deepEqual(payload.awards, [{ title: "Acme (2023): Team of the year." }]);
  assert.equal("projects" in payload, false);
});

test("the profile's candidate block wins over the cv.md header, and sets the language", () => {
  const payload = cvMarkdownToPayload(CV, { candidate: { full_name: "Profile Name", email: "", phone: "999" }, language: { output: "de" } });
  assert.equal(payload.candidate.name, "Profile Name");
  assert.equal(payload.candidate.phone, "999");
  assert.equal(payload.candidate.email, "person@example.com");
  assert.equal(payload.lang, "de");
});

test("a CV with no recognizable shape, or no name, yields null so the sample is used", () => {
  assert.equal(cvMarkdownToPayload("just some notes\n\n- a\n- b\n", null), null);
  assert.equal(cvMarkdownToPayload("", null), null);
  assert.equal(cvMarkdownToPayload("## Summary\n\nHello there.\n", null), null);
});

test("readOwnCvPayload returns null without a cv.md and a payload with one", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "own-cv-"));
  assert.equal(readOwnCvPayload(root), null);
  fs.writeFileSync(path.join(root, "cv.md"), CV);
  assert.equal(readOwnCvPayload(root).candidate.name, "Test Person");
  fs.rmSync(root, { recursive: true, force: true });
});

test("previewSourceQuery only adds the parameter for the candidate's own CV", () => {
  assert.equal(previewSourceQuery("mine"), "&source=mine");
  assert.equal(previewSourceQuery("sample"), "");
  assert.equal(previewSourceQuery(undefined), "");
});
