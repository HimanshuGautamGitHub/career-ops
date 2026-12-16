// Fork addition: fill the template gallery previews with the candidate's own CV
// instead of the bundled sample, so templates can be compared on real content.
//
// A deterministic reading of cv.md into the payload build-cv-html.mjs takes
// (lib/cv-payload-schema.mjs, format "html"). It only moves text that is already
// in cv.md and config/profile.yml into fields: nothing is reworded, added or
// tailored, and nothing is written anywhere. It is a preview aid, not the CV
// pipeline; the tailored CV still comes from the agent. When cv.md has no shape
// this reader recognizes, it returns null and the gallery shows the sample.

import fs from "node:fs";
import path from "node:path";
import { loadYaml } from "./core/yaml-document.mjs";
import { getProfilePath } from "./core/profile-path.mjs";

/** @typedef {{ company: string, role: string, location?: string, dates?: string, bullets: string[] }} ExperienceEntry */
/** @typedef {Record<string, unknown> & { candidate: Record<string, string> }} CvPayload */

const SECTION_KINDS = [
  ["summary", /^(professional\s+|executive\s+|career\s+)?(summary|profile|about(\s+me)?|objective)$/i],
  ["experience", /(experience|employment|work\s+history|career\s+history)/i],
  ["education", /education|academic/i],
  ["certifications", /certif|licen[sc]e|professional\s+development|courses|training/i],
  ["awards", /award|accomplishment|achievement|honou?r|recognition/i],
  ["projects", /project/i],
  ["skills", /skill|competenc|expertise|technolog|tools/i],
  ["interests", /interest|hobb/i],
];

const CONTACT_KEYS = {
  location: "location",
  address: "location",
  phone: "phone",
  mobile: "phone",
  email: "email",
  "e-mail": "email",
  linkedin: "linkedin",
  github: "github",
  portfolio: "portfolio",
  website: "portfolio",
};

const DATE_LINE = /\b(19|20)\d{2}\b/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const BOLD_ONLY = /^\*\*(.+?)\*\*:?$/;
const BOLD_LABEL = /^\*\*(.+?):\*\*\s*(.+)$/;
const DASH_SPLIT = /\s+[—–|]\s+|\s+-\s+/;

/** Inline markdown to plain text: the builder escapes HTML itself. */
export function plain(text) {
  return String(text ?? "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function sectionKind(heading) {
  const text = plain(heading);
  for (const [kind, pattern] of SECTION_KINDS) if (pattern.test(text)) return kind;
  return null;
}

/** cv.md split at its `## ` headings: the header block, then each section's lines. */
function splitSections(md) {
  const lines = String(md ?? "").replace(/\r\n/g, "\n").split("\n");
  const header = [];
  const sections = [];
  let current = null;
  for (const line of lines) {
    const heading = /^##\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      current = { kind: sectionKind(heading[1]), lines: [] };
      sections.push(current);
    } else if (current) current.lines.push(line);
    else header.push(line);
  }
  return { header, sections };
}

function bulletsOf(lines) {
  return lines.map((line) => BULLET.exec(line)).filter(Boolean).map((match) => plain(match[1])).filter(Boolean);
}

function paragraphOf(lines) {
  return plain(lines.filter((line) => line.trim() && !/^#/.test(line)).join(" "));
}

function parseHeader(header) {
  const candidate = {};
  for (const line of header) {
    const title = /^#\s+(.+)$/.exec(line);
    if (title) {
      const name = plain(title[1]).replace(/^(cv|resume|résumé|curriculum vitae)\s*[-–—:|]*\s*/i, "");
      if (name) candidate.name = name;
      continue;
    }
    const field = BOLD_LABEL.exec(line.trim());
    if (!field) continue;
    const key = CONTACT_KEYS[plain(field[1]).toLowerCase()];
    if (key && !candidate[key]) candidate[key] = plain(field[2]);
  }
  return candidate;
}

/** `### Company — City` then `**Role**`, a date line, and bullets. A second
 *  bold-only line under the same company starts another role there. */
function parseExperience(lines) {
  /** @type {ExperienceEntry[]} */
  const entries = [];
  let company = null;
  let current = null;
  const open = (role) => {
    current = { company: company.name, role, ...(company.location ? { location: company.location } : {}), bullets: [] };
    entries.push(current);
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^###\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const parts = plain(heading[1]).split(DASH_SPLIT);
      company = { name: parts[0].trim(), location: parts.length > 1 ? parts.slice(1).join(", ").trim() : "" };
      current = null;
      continue;
    }
    if (!company) continue;
    const bullet = BULLET.exec(line);
    if (bullet) {
      if (!current) open("");
      const text = plain(bullet[1]);
      if (text) current.bullets.push(text);
      continue;
    }
    const role = BOLD_ONLY.exec(line);
    if (role) {
      if (current && !current.role && !current.bullets.length) current.role = plain(role[1]);
      else open(plain(role[1]));
      continue;
    }
    if (current && !current.dates && !current.bullets.length && DATE_LINE.test(line)) {
      current.dates = plain(line);
    }
  }
  return entries.filter((entry) => entry.company && entry.role);
}

/** `**Category**` followed by its items, `**Category:** items`, or plain bullets. */
function parseSkills(lines) {
  const skills = [];
  let category = null;
  const push = (name, text) => {
    const items = plain(text).split(/\s*[•·]\s*/).map((item) => item.trim()).filter(Boolean);
    if (!items.length) return;
    skills.push({ ...(name ? { category: name } : {}), items: items.length > 1 ? items : items[0] });
  };
  for (const raw of lines) {
    const line = (BULLET.exec(raw)?.[1] ?? raw).trim();
    if (!line) continue;
    const labelled = BOLD_LABEL.exec(line);
    if (labelled) {
      push(plain(labelled[1]), labelled[2]);
      category = null;
      continue;
    }
    const heading = BOLD_ONLY.exec(line) ?? /^###\s+(.+)$/.exec(line);
    if (heading) {
      category = plain(heading[1]);
      continue;
    }
    push(category, line);
    category = null;
  }
  return skills;
}

/** `- **Degree** – Institution (2013-15)` or `### Degree` with a line beneath. */
function parseEducation(lines) {
  return bulletsOrHeadings(lines).map((text) => {
    const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text.trim());
    const title = plain(bold ? bold[1] : text.split(DASH_SPLIT)[0]);
    const rest = plain(bold ? bold[2] : text.split(DASH_SPLIT).slice(1).join(" – ")).replace(/^[-–—|,:]\s*/, "");
    const year = /\(([^)]*\d{2,4}[^)]*)\)/.exec(rest);
    const org = rest.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim().replace(/[,;]$/, "");
    return { title, ...(org ? { org } : {}), ...(year ? { year: year[1].trim() } : {}) };
  }).filter((entry) => entry.title);
}

/** `- Title | Organisation | Year`; a part that is only a year is the year. */
function parseCertifications(lines) {
  return bulletsOrHeadings(lines).map((text) => {
    const parts = plain(text).split(/\s+\|\s+/).map((part) => part.trim()).filter(Boolean);
    const [title, ...others] = parts;
    const year = others.find((part) => /^\(?(19|20)\d{2}\b/.test(part));
    const org = others.find((part) => part !== year);
    return { title: title ?? "", ...(org ? { org } : {}), ...(year ? { year } : {}) };
  }).filter((entry) => entry.title);
}

function bulletsOrHeadings(lines) {
  const out = [];
  for (const raw of lines) {
    const bullet = BULLET.exec(raw);
    if (bullet) out.push(bullet[1]);
    else if (/^###\s+/.test(raw.trim())) out.push(raw.trim().replace(/^###\s+/, ""));
  }
  return out;
}

function parseProjects(lines) {
  const projects = [];
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^###\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      current = { name: plain(heading[1]), bullets: [] };
      projects.push(current);
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet && !current) {
      projects.push({ name: plain(bullet[1]) });
      continue;
    }
    if (!current) continue;
    if (bullet) current.bullets.push(plain(bullet[1]));
    else if (!current.description) current.description = plain(line);
  }
  return projects
    .filter((project) => project.name)
    .map(({ bullets, ...project }) => (bullets?.length ? { ...project, bullets } : project));
}

/**
 * @param {string} md       cv.md
 * @param {unknown} [profile] parsed config/profile.yml; its candidate block wins over the cv.md header
 * @returns {CvPayload | null} null when cv.md yields neither experience nor a summary
 */
export function cvMarkdownToPayload(md, profile) {
  const { header, sections } = splitSections(md);
  const merged = { summary: [], experience: [], education: [], certifications: [], awards: [], projects: [], skills: [], interests: [] };
  for (const section of sections) {
    if (section.kind && merged[section.kind]) merged[section.kind].push(...section.lines);
  }
  const experience = parseExperience(merged.experience);
  const summary = paragraphOf(merged.summary);
  if (!experience.length && !summary) return null;

  const fromCv = parseHeader(header);
  const doc = profile && typeof profile === "object" ? profile : {};
  const fromProfile = doc.candidate && typeof doc.candidate === "object" ? doc.candidate : {};
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : "");
  const candidate = {};
  const contact = {
    name: text(fromProfile.full_name) || fromCv.name,
    phone: text(fromProfile.phone) || fromCv.phone,
    email: text(fromProfile.email) || fromCv.email,
    location: text(fromProfile.location) || fromCv.location,
    linkedin: text(fromProfile.linkedin) || fromCv.linkedin,
    github: text(fromProfile.github) || fromCv.github,
    portfolio: text(fromProfile.portfolio_url) || fromCv.portfolio,
  };
  for (const [key, value] of Object.entries(contact)) if (value) candidate[key] = value;
  if (!candidate.name) return null;

  const lang = doc.language && typeof doc.language === "object" ? text(doc.language.output) : "";
  /** @type {CvPayload} */
  const payload = { lang: lang || "en", page_format: "letter", candidate };
  if (summary) payload.summary = summary;
  const optional = {
    experience,
    projects: parseProjects(merged.projects),
    education: parseEducation(merged.education),
    certifications: parseCertifications(merged.certifications),
    awards: bulletsOf(merged.awards).map((title) => ({ title })),
    skills: parseSkills(merged.skills),
    interests: bulletsOf(merged.interests),
  };
  for (const [key, value] of Object.entries(optional)) if (value.length) payload[key] = value;
  return payload;
}

/**
 * The candidate's own CV as a preview payload, or null when there is no cv.md
 * or it has no shape this reader recognizes.
 * @param {string} dataRoot
 * @returns {CvPayload | null}
 */
export function readOwnCvPayload(dataRoot) {
  let md;
  try {
    md = fs.readFileSync(path.join(dataRoot, "cv.md"), "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw error;
  }
  let profile = null;
  try {
    profile = loadYaml(fs.readFileSync(getProfilePath(dataRoot), "utf8"));
  } catch {
    // The cv.md header still carries the contact details.
  }
  return cvMarkdownToPayload(md, profile);
}
