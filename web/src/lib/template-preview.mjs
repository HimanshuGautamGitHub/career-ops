// How the full-size CV template preview fits into the modal. Kept out of the
// component so the rule is tested without React. The preview page renders at its
// true letter-page pixel size (PAGE_WIDTH x PAGE_HEIGHT) and is shrunk by a CSS
// transform; this computes that scale.

export const PAGE_WIDTH = 816;
export const PAGE_HEIGHT = 1056;

// A page scaled below this is unreadable, so on a very narrow viewport the modal
// keeps the page at this floor and lets its body scroll rather than shrink more.
export const PREVIEW_MIN_SCALE = 0.4;

/**
 * Scale for the preview iframe so an 816px-wide page fits the width the modal
 * gives it. Never upscales past the page's true size (caps at 1) and never
 * shrinks below PREVIEW_MIN_SCALE, so a phone shows a legible page instead of a
 * sliver. A non-positive or not-yet-measured width yields the full-size cap, so
 * the first paint before measurement shows true size rather than collapsing.
 * @param {number} availableWidth  content-box width in px the page may occupy
 * @param {number} [pageWidth]     true page width (defaults to PAGE_WIDTH)
 * @returns {number} scale in the range [PREVIEW_MIN_SCALE, 1]
 */
export function previewScale(availableWidth, pageWidth = PAGE_WIDTH) {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return 1;
  const raw = availableWidth / pageWidth;
  if (raw >= 1) return 1;
  return Math.max(PREVIEW_MIN_SCALE, raw);
}

/**
 * The box the scaled page occupies in layout. The iframe itself stays at true
 * size with transform-origin at the top-left, so its wrapper must be sized to
 * the scaled footprint or the transform would leave blank overflow around it.
 * @param {number} scale
 * @param {{width?: number, height?: number}} [page]
 * @returns {{width: number, height: number}} rounded px dimensions
 */
export function scaledPageBox(scale, page = {}) {
  const w = page.width ?? PAGE_WIDTH;
  const h = page.height ?? PAGE_HEIGHT;
  return { width: Math.round(w * scale), height: Math.round(h * scale) };
}

// Templates set their page margin only through `@page`, which a browser applies
// when printing, not on screen. Without this the preview shows the text running
// to the paper's edge, which no rendered PDF does. Preview-only: the style is
// added to the copy handed to the preview frame, never to the template.
export const SCREEN_MARGIN_STYLE =
  "<style>@media screen{html{box-sizing:border-box;padding:var(--page-margin,0.6in)}}</style>";

/**
 * @param {string} html a filled template page
 * @returns {string} the same page with on-screen margins matching the print margin
 */
export function withScreenMargins(html) {
  const text = String(html ?? "");
  if (!text || text.includes(SCREEN_MARGIN_STYLE)) return text;
  const headEnd = text.search(/<\/head\s*>/i);
  if (headEnd < 0) return `${SCREEN_MARGIN_STYLE}${text}`;
  return `${text.slice(0, headEnd)}${SCREEN_MARGIN_STYLE}${text.slice(headEnd)}`;
}

// Space the modal spends on things other than the page: its 90vh cap leaves 10%
// of the viewport, and the header plus the body padding take about 100px.
export const MODAL_HEIGHT_SHARE = 0.9;
export const MODAL_CHROME_PX = 100;
export const PREVIEW_MIN_VIEW_HEIGHT = 320;

/**
 * Visible height of the full preview. A CV longer than one page used to be cut
 * at PAGE_HEIGHT; the frame now scrolls inside a window this tall, so every
 * line is reachable. Never taller than one scaled page, never shorter than
 * PREVIEW_MIN_VIEW_HEIGHT, and one full page until the viewport is measured.
 * @param {number} viewportHeight window.innerHeight in px
 * @param {number} scale          from previewScale
 * @returns {{view: number, frame: number}} view: px the wrapper shows; frame: px
 *   height of the unscaled iframe that fills it
 */
export function previewViewHeight(viewportHeight, scale) {
  const page = Math.round(PAGE_HEIGHT * scale);
  if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return { view: page, frame: PAGE_HEIGHT };
  const room = Math.floor(viewportHeight * MODAL_HEIGHT_SHARE) - MODAL_CHROME_PX;
  const view = Math.min(page, Math.max(PREVIEW_MIN_VIEW_HEIGHT, room));
  return { view, frame: Math.round(view / scale) };
}
