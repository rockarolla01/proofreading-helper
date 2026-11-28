/**
 * Geometry of the PDF pane (ARCHITECTURE §9), without the DOM so it is unit-tested: pages stacked vertically,
 * centred, with gaps; the view state `(pageIndex, topFraction, leftFraction, zoom)` ↔ scroll offsets; fit
 * modes; zoom around a point; the tile to render at high zoom.
 */
import { clampZoom, type PdfView, type PdfZoom } from '../../shared/pdf.js';

export interface Size {
  width: number;
  height: number;
}

/** CSS pixels per PDF point at 100 % (printed size on a 96 dpi screen). */
export const CSS_PER_PT = 96 / 72;
/** Space between pages and around them, CSS px. */
export const GAP = 10;
export const MARGIN = 10;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class Layout {
  readonly tops: number[] = [];
  readonly lefts: number[] = [];
  readonly widths: number[] = [];
  readonly heights: number[] = [];
  readonly contentWidth: number;
  readonly contentHeight: number;

  /**
   * @param sizes page sizes in PDF points (the scale-1 viewport, rotation applied)
   * @param zoom 1 = 100 %
   * @param viewportWidth the scroll container's client width
   */
  constructor(
    readonly sizes: readonly Size[],
    readonly zoom: number,
    viewportWidth: number,
  ) {
    const k = zoom * CSS_PER_PT;
    let y = MARGIN;
    let maxW = 0;
    for (const s of sizes) {
      const w = Math.max(1, Math.round(s.width * k));
      const h = Math.max(1, Math.round(s.height * k));
      this.tops.push(y);
      this.widths.push(w);
      this.heights.push(h);
      maxW = Math.max(maxW, w);
      y += h + GAP;
    }
    this.contentHeight = sizes.length ? y - GAP + MARGIN : 0;
    this.contentWidth = Math.max(viewportWidth, maxW + 2 * MARGIN);
    for (const w of this.widths) this.lefts.push(Math.max(MARGIN, Math.floor((this.contentWidth - w) / 2)));
  }

  get count(): number {
    return this.sizes.length;
  }

  /** The page whose slot (the page and the gap below it) contains `y`. */
  pageAt(y: number): number {
    const n = this.count;
    if (n === 0) return -1;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid]! <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Pages that intersect `[y0, y1)`, as an inclusive index range (empty: `[0, -1]`). */
  range(y0: number, y1: number): [number, number] {
    if (this.count === 0 || y1 <= y0) return [0, -1];
    let first = this.pageAt(y0);
    if (this.tops[first]! + this.heights[first]! <= y0 && first < this.count - 1) first++;
    let last = this.pageAt(Math.max(y0, y1 - 1e-6));
    if (this.tops[last]! >= y1) last--;
    return [first, Math.max(first - 1, last)];
  }

  /** The page with the largest visible height in `[top, top + height)`; ties go to the earlier one. */
  mostVisible(top: number, height: number): number {
    const [a, b] = this.range(top, top + height);
    let best = -1;
    let bestH = -1;
    for (let i = a; i <= b; i++) {
      const h = Math.min(top + height, this.tops[i]! + this.heights[i]!) - Math.max(top, this.tops[i]!);
      if (h > bestH + 0.5) {
        best = i;
        bestH = h;
      }
    }
    return best >= 0 ? best : Math.max(0, this.pageAt(top));
  }

  pageRect(i: number): Rect {
    return { x: this.lefts[i]!, y: this.tops[i]!, width: this.widths[i]!, height: this.heights[i]! };
  }
}

/**
 * Scroll offsets that show a view state. The browser clamps them to the scroll range. In a fit mode the page
 * is centred horizontally (`viewportWidth`): other pages of a scan can be a little wider than the one the zoom
 * was fitted to, and the fitted page should not sit against one edge.
 */
export function viewToScroll(layout: Layout, view: Pick<PdfView, 'pageIndex' | 'topFraction' | 'leftFraction' | 'zoom'>, viewportWidth: number): { top: number; left: number } {
  if (layout.count === 0) return { top: 0, left: 0 };
  const i = Math.min(Math.max(0, view.pageIndex), layout.count - 1);
  const left =
    typeof view.zoom === 'number' ? layout.lefts[i]! + view.leftFraction * layout.widths[i]! : layout.lefts[i]! + layout.widths[i]! / 2 - viewportWidth / 2;
  return { top: Math.round(layout.tops[i]! + view.topFraction * layout.heights[i]!), left: Math.round(Math.max(0, left)) };
}

/** The view state at the given scroll offsets. */
export function scrollToView(layout: Layout, top: number, left: number, zoom: PdfZoom): PdfView {
  if (layout.count === 0) return { pageIndex: 0, topFraction: 0, leftFraction: 0, zoom };
  const i = layout.pageAt(top);
  const r = (x: number) => Math.round(x * 1e5) / 1e5;
  return {
    pageIndex: i,
    topFraction: r(Math.max(0, (top - layout.tops[i]!) / layout.heights[i]!)),
    leftFraction: r(Math.min(1, Math.max(0, (left - layout.lefts[i]!) / layout.widths[i]!))),
    zoom,
  };
}

/** The numeric zoom of a zoom setting for a page (in points) and a viewport (client size, CSS px). */
export function resolveZoom(zoom: PdfZoom, page: Size, viewport: Size): number {
  if (typeof zoom === 'number') return clampZoom(zoom);
  const w = Math.max(1, viewport.width - 2 * MARGIN) / (page.width * CSS_PER_PT);
  if (zoom === 'fit-width') return clampZoom(w);
  const h = Math.max(1, viewport.height - 2 * MARGIN) / (page.height * CSS_PER_PT);
  return clampZoom(Math.min(w, h));
}

/** A point of the content as page-relative fractions, so it can be found again after a re-layout. */
export interface PagePoint {
  page: number;
  fx: number;
  fy: number;
}

export function pointToPage(layout: Layout, x: number, y: number): PagePoint {
  const page = Math.max(0, layout.pageAt(y));
  return { page, fx: (x - layout.lefts[page]!) / layout.widths[page]!, fy: (y - layout.tops[page]!) / layout.heights[page]! };
}

export function pageToPoint(layout: Layout, p: PagePoint): { x: number; y: number } {
  const i = Math.min(p.page, layout.count - 1);
  return { x: layout.lefts[i]! + p.fx * layout.widths[i]!, y: layout.tops[i]! + p.fy * layout.heights[i]! };
}

/**
 * Scroll offsets after a re-layout that keep a content point at the same place in the viewport (zoom around
 * the mouse cursor or the viewport centre, §9). `vx`, `vy`: where the point is in the viewport.
 */
export function keepPoint(next: Layout, p: PagePoint, vx: number, vy: number): { top: number; left: number } {
  const pt = pageToPoint(next, p);
  return { top: Math.round(pt.y - vy), left: Math.round(pt.x - vx) };
}

/** Canvases above this many device pixels render only the visible part of the page (§9). */
export const MAX_CANVAS_PIXELS = 24e6;

/**
 * The part of page `i` to render, in CSS px relative to the page: the whole page when its canvas stays under
 * the pixel cap at `dpr`, else the visible part plus a margin of half a viewport on each side (a tile).
 */
export function renderRect(layout: Layout, i: number, scrollTop: number, scrollLeft: number, viewport: Size, dpr: number, maxPixels = MAX_CANVAS_PIXELS): { rect: Rect; tile: boolean } {
  const w = layout.widths[i]!;
  const h = layout.heights[i]!;
  const full = { x: 0, y: 0, width: w, height: h };
  if (w * h * dpr * dpr <= maxPixels) return { rect: full, tile: false };
  const mx = viewport.width / 2;
  const my = viewport.height / 2;
  const x0 = Math.max(0, Math.floor(scrollLeft - layout.lefts[i]! - mx));
  const y0 = Math.max(0, Math.floor(scrollTop - layout.tops[i]! - my));
  const x1 = Math.min(w, Math.ceil(scrollLeft - layout.lefts[i]! + viewport.width + mx));
  const y1 = Math.min(h, Math.ceil(scrollTop - layout.tops[i]! + viewport.height + my));
  return { rect: { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }, tile: true };
}

/** Whether `inner` (the visible part of a page) lies inside `outer` (what was rendered). */
export function covers(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
}

/** The visible part of page `i`, in CSS px relative to the page (may be empty: width or height ≤ 0). */
export function visibleRect(layout: Layout, i: number, scrollTop: number, scrollLeft: number, viewport: Size): Rect {
  const x0 = Math.max(0, scrollLeft - layout.lefts[i]!);
  const y0 = Math.max(0, scrollTop - layout.tops[i]!);
  const x1 = Math.min(layout.widths[i]!, scrollLeft + viewport.width - layout.lefts[i]!);
  const y1 = Math.min(layout.heights[i]!, scrollTop + viewport.height - layout.tops[i]!);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Two-page spreads: a sheet wider than tall holds two printed pages. The reference scan's spreads are cropped
 * anywhere from 1.02 to 1.37 times as wide as tall; its single pages (plates, a page scanned alone) are
 * portrait. A landscape plate counts as a spread, which does no harm: it has no page number to calibrate.
 */
export const isSpread = (s: Size): boolean => s.width > s.height;
