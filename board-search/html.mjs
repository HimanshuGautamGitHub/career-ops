// @ts-check
// board-search/html.mjs — a small, tolerant HTML reader for saved result pages.
//
// Fork-owned (config/local-paths.txt). The board parsers read `page.content()`
// as a string, so they stay pure functions tested on fixtures: no DOM library,
// no page.evaluate (which would run code in the board's page). The output is a
// plain tree; nothing here executes, fetches or follows anything in the markup.
//
// Every string read through here is UNTRUSTED page text. Callers clean it with
// outreach/leads.mjs cleanText before it goes anywhere.

/** Elements with no closing tag. */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose content is raw text, never markup. Only <title>'s is kept. */
const RAW = new Set(['script', 'style', 'template', 'noscript', 'textarea', 'title', 'svg']);
/** Opening one of these closes an open sibling of the same tag. */
const SELF_CLOSING_SIBLING = new Set(['li', 'p', 'option', 'tr', 'td', 'th', 'dt', 'dd']);
/** Text inside these is for screen readers only and duplicates visible text. */
const HIDDEN_CLASS = /(^|\s)(visually-hidden|sr-only|a11y-text|screen-reader-text)(\s|$)/;

/** A cap so a hostile or runaway page cannot make the parse unbounded. */
export const MAX_HTML_CHARS = 8_000_000;

const NAMED = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', bull: '•', middot: '·', copy: '©', reg: '®', trade: '™',
});

/** @param {string} s */
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    }
    return Object.hasOwn(NAMED, body.toLowerCase()) ? NAMED[body.toLowerCase()] : whole;
  });
}

/**
 * @typedef {{tag: string, attrs: Record<string, string>, children: Node[], parent: Node|null, text?: string}} Node
 * A text node has tag '#text' and `text`.
 */

const ATTR = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** @param {string} src */
function parseAttrs(src) {
  /** @type {Record<string, string>} */
  const attrs = {};
  for (const m of src.matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    if (Object.hasOwn(attrs, name)) continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  }
  return attrs;
}

/**
 * Parse HTML into a tree. Never throws on malformed markup: unmatched end tags
 * are ignored and unclosed elements close at the end.
 * @param {string} html
 * @returns {Node}
 */
export function parseHtml(html) {
  const src = String(html ?? '').slice(0, MAX_HTML_CHARS);
  // Raw-text closers are found in an ASCII-lowercased copy, made once and only
  // if needed. ASCII-only keeps every index identical to `src` (full Unicode
  // lowercasing can change the length), and doing it per <script>/<svg> made a
  // large page quadratic.
  /** @type {string|null} */
  let lower = null;
  /** @type {Node} */
  const root = { tag: '#root', attrs: {}, children: [], parent: null };
  /** @type {Node[]} */
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const addText = (text) => {
    if (text) top().children.push({ tag: '#text', attrs: {}, children: [], parent: top(), text: decodeEntities(text) });
  };
  const TAG = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  let last = 0;
  let m;
  while ((m = TAG.exec(src))) {
    addText(src.slice(last, m.index));
    last = TAG.lastIndex;
    if (m[1]) {
      const name = m[1].toLowerCase();
      let at = stack.length - 1;
      while (at > 0 && stack[at].tag !== name) at--;
      if (at > 0) stack.length = at;
      continue;
    }
    if (!m[2]) continue; // comment or doctype
    const tag = m[2].toLowerCase();
    if (SELF_CLOSING_SIBLING.has(tag) && top().tag === tag) stack.pop();
    /** @type {Node} */
    const node = { tag, attrs: parseAttrs(m[3] || ''), children: [], parent: top() };
    top().children.push(node);
    if (VOID.has(tag) || m[4] === '/') continue;
    if (RAW.has(tag)) {
      if (lower === null) lower = src.replace(/[A-Z]+/g, (s) => s.toLowerCase());
      const close = lower.indexOf(`</${tag}`, last);
      const end = close === -1 ? src.length : close;
      if (tag === 'title') node.children.push({ tag: '#text', attrs: {}, children: [], parent: node, text: decodeEntities(src.slice(last, end)) });
      const gt = close === -1 ? src.length : src.indexOf('>', close);
      last = gt === -1 ? src.length : gt + 1;
      TAG.lastIndex = last;
      continue;
    }
    stack.push(node);
  }
  addText(src.slice(last));
  return root;
}

/**
 * Depth-first, document order.
 * @param {Node} node @param {(n: Node) => boolean} pred
 * @returns {Node[]}
 */
export function findAll(node, pred) {
  const out = [];
  const visit = (n) => {
    for (const c of n.children) {
      if (c.tag === '#text') continue;
      if (pred(c)) out.push(c);
      visit(c);
    }
  };
  visit(node);
  return out;
}

/** @param {Node} node @param {(n: Node) => boolean} pred @returns {Node|null} */
export function findFirst(node, pred) {
  for (const c of node.children) {
    if (c.tag === '#text') continue;
    if (pred(c)) return c;
    const hit = findFirst(c, pred);
    if (hit) return hit;
  }
  return null;
}

/** Nearest ancestor (not the node itself) matching, at most `maxUp` levels up. */
export function closest(node, pred, maxUp = 12) {
  let n = node.parent;
  for (let i = 0; n && i < maxUp; i++, n = n.parent) if (n.tag !== '#root' && pred(n)) return n;
  return null;
}

/** @param {Node} a @param {Node} b Whether `b` is `a` or inside it. */
export function contains(a, b) {
  for (let n = b; n; n = n.parent) if (n === a) return true;
  return false;
}

/** Whether any class token on the node contains one of the fragments. */
export function classHas(node, ...fragments) {
  const cls = node.attrs.class;
  if (!cls) return false;
  const tokens = cls.split(/\s+/);
  return fragments.some((f) => tokens.some((t) => t.includes(f)));
}

/** Whether the node carries one of these exact class tokens. */
export function classIs(node, ...tokens) {
  const cls = node.attrs.class;
  return Boolean(cls) && cls.split(/\s+/).some((t) => tokens.includes(t));
}

/**
 * The node's visible text: screen-reader-only duplicates and the `hidden`
 * attribute are skipped, element boundaries become spaces, whitespace collapses.
 * @param {Node|null} node
 */
export function textOf(node) {
  if (!node) return '';
  const parts = [];
  const visit = (n) => {
    if (n.tag === '#text') { parts.push(n.text || ''); return; }
    if (n.attrs.hidden !== undefined || HIDDEN_CLASS.test(n.attrs.class || '')) return;
    parts.push(' ');
    for (const c of n.children) visit(c);
    parts.push(' ');
  };
  if (node.tag === '#text') return (node.text || '').replace(/\s+/g, ' ').trim();
  for (const c of node.children) visit(c);
  return parts.join('').replace(/\s+/g, ' ').trim();
}

/**
 * A parsed tree as-is, or a string parsed into one. Lets the runner parse a
 * page once and hand the same tree to the checks and the board parser.
 * @param {string|Node} input
 * @returns {Node}
 */
export function toDoc(input) {
  return input && typeof input === 'object' && input.tag === '#root' ? input : parseHtml(/** @type {string} */ (input));
}

/** The document's <title> text. */
export function titleOf(doc) {
  return textOf(findFirst(doc, (n) => n.tag === 'title'));
}

/** The body's visible text (the whole document when there is no <body>). */
export function bodyText(doc) {
  return textOf(findFirst(doc, (n) => n.tag === 'body') || doc);
}
