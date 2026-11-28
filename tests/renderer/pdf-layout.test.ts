import { describe, expect, test } from 'vitest';
import { LruBudget } from '../../src/renderer/pdf/cache.js';
import {
  covers,
  CSS_PER_PT,
  GAP,
  isSpread,
  keepPoint,
  Layout,
  MARGIN,
  pointToPage,
  renderRect,
  resolveZoom,
  scrollToView,
  viewToScroll,
  visibleRect,
} from '../../src/renderer/pdf/layout.js';
import { adjustStep, sanitizePdfView, stepZoom } from '../../src/shared/pdf.js';

// 72 pt = 96 CSS px at 100 %.
const portrait = { width: 540, height: 720 };
const spread = { width: 1080, height: 720 };

describe('layout', () => {
  test('pages stacked with gaps and centred; content at least as wide as the viewport', () => {
    const l = new Layout([portrait, spread, portrait], 1, 1000);
    expect(l.widths).toEqual([720, 1440, 720]);
    expect(l.heights).toEqual([960, 960, 960]);
    expect(l.tops).toEqual([MARGIN, MARGIN + 960 + GAP, MARGIN + 2 * (960 + GAP)]);
    expect(l.contentWidth).toBe(1440 + 2 * MARGIN);
    expect(l.lefts).toEqual([370, MARGIN, 370]);
    expect(l.contentHeight).toBe(MARGIN + 3 * 960 + 2 * GAP + MARGIN);
    const narrow = new Layout([portrait], 0.5, 1000);
    expect(narrow.lefts[0]).toBe((1000 - 360) / 2);
  });

  test('page lookup: slots include the gap below; ranges and the most visible page', () => {
    const l = new Layout([portrait, portrait, portrait], 1, 800);
    expect(l.pageAt(0)).toBe(0);
    expect(l.pageAt(l.tops[1]! - 1)).toBe(0);
    expect(l.pageAt(l.tops[1]!)).toBe(1);
    expect(l.pageAt(1e9)).toBe(2);
    expect(l.range(l.tops[0]! + 961, l.tops[0]! + 969)).toEqual([1, 0]); // only the gap: no page
    expect(l.range(500, 1500)).toEqual([0, 1]);
    expect(l.range(0, 1e9)).toEqual([0, 2]);
    // 300 px of page 0 and 400 px of page 1 visible.
    const top = l.tops[1]! - GAP - 300;
    expect(l.mostVisible(top, 300 + GAP + 400)).toBe(1);
    expect(l.mostVisible(top, 300 + GAP + 200)).toBe(0);
  });

  test('view state ↔ scroll round trip, independent of the pane size at fit width', () => {
    const view = { pageIndex: 1, topFraction: 0.25, leftFraction: 0, zoom: 'fit-width' as const };
    for (const width of [600, 900, 1400]) {
      const z = resolveZoom('fit-width', portrait, { width, height: 500 });
      const l = new Layout([portrait, portrait, portrait], z, width);
      const s = viewToScroll(l, view, width);
      expect(s.top).toBe(Math.round(l.tops[1]! + 0.25 * l.heights[1]!));
      const back = scrollToView(l, s.top, s.left, 'fit-width');
      expect(back.pageIndex).toBe(1);
      expect(back.topFraction).toBeCloseTo(0.25, 2);
    }
  });

  test('fit modes centre the page when a wider page makes the content wider than the pane', () => {
    const width = 2 * MARGIN + 720;
    const z = resolveZoom('fit-width', portrait, { width, height: 500 });
    const l = new Layout([portrait, { width: 600, height: 720 }], z, width);
    expect(l.contentWidth).toBe(800 + 2 * MARGIN);
    const s = viewToScroll(l, { pageIndex: 0, topFraction: 0, leftFraction: 0, zoom: 'fit-width' }, width);
    expect(s.left).toBe(40); // the page's margins are equal on both sides
    expect(l.lefts[0]! - s.left).toBe(MARGIN);
  });

  test('left fraction is measured from the page edge', () => {
    const l = new Layout([portrait], 2, 800);
    const s = viewToScroll(l, { pageIndex: 0, topFraction: 0, leftFraction: 0.5, zoom: 2 }, 800);
    expect(s.left).toBe(l.lefts[0]! + l.widths[0]! / 2);
    expect(scrollToView(l, 0, s.left, 2).leftFraction).toBe(0.5);
    expect(scrollToView(l, 0, -50, 2).leftFraction).toBe(0);
  });

  test('fit width and fit page', () => {
    const vp = { width: 2 * MARGIN + 720, height: 2 * MARGIN + 480 };
    expect(resolveZoom('fit-width', portrait, vp)).toBeCloseTo(1);
    expect(resolveZoom('fit-page', portrait, vp)).toBeCloseTo(0.5);
    expect(resolveZoom(1.5, portrait, vp)).toBe(1.5);
    expect(resolveZoom(100, portrait, vp)).toBe(8);
  });

  test('zooming keeps the point under the cursor in place', () => {
    const a = new Layout([portrait, portrait], 1, 800);
    const scroll = { top: 700, left: 0 };
    const cursor = { vx: 300, vy: 200 };
    const p = pointToPage(a, scroll.left + cursor.vx, scroll.top + cursor.vy);
    const b = new Layout([portrait, portrait], 2, 800);
    const s = keepPoint(b, p, cursor.vx, cursor.vy);
    const again = pointToPage(b, s.left + cursor.vx, s.top + cursor.vy);
    expect(again.page).toBe(p.page);
    expect(again.fx).toBeCloseTo(p.fx, 2);
    expect(again.fy).toBeCloseTo(p.fy, 2);
  });

  test('a page over the pixel cap renders only the visible part plus a margin', () => {
    const l = new Layout([portrait], 4, 800); // 2880 × 3840 CSS px
    const vp = { width: 800, height: 600 };
    expect(renderRect(l, 0, 0, 0, vp, 1, 24e6)).toEqual({ rect: { x: 0, y: 0, width: 2880, height: 3840 }, tile: false });
    const r = renderRect(l, 0, l.tops[0]! + 1000, l.lefts[0]! + 1000, vp, 2, 24e6);
    expect(r.tile).toBe(true);
    expect(r.rect).toEqual({ x: 600, y: 700, width: 1600, height: 1200 });
    const vis = visibleRect(l, 0, l.tops[0]! + 1000, l.lefts[0]! + 1000, vp);
    expect(vis).toEqual({ x: 1000, y: 1000, width: 800, height: 600 });
    expect(covers(r.rect, vis)).toBe(true);
    expect(covers(r.rect, visibleRect(l, 0, l.tops[0]! + 2000, l.lefts[0]! + 1000, vp))).toBe(false);
  });

  test('spreads', () => {
    expect(isSpread(spread)).toBe(true);
    expect(isSpread(portrait)).toBe(false);
    expect(isSpread({ width: 738, height: 612 })).toBe(true);
    expect(isSpread({ width: 546, height: 792 })).toBe(false);
    // Tight crops of the reference scan are still spreads.
    expect(isSpread({ width: 624, height: 612 })).toBe(true);
    expect(isSpread({ width: 696, height: 612 })).toBe(true);
  });

  test('CSS px per point', () => {
    expect(CSS_PER_PT * 72).toBe(96);
  });
});

describe('PDF view settings', () => {
  test('zoom steps', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.03, 1)).toBe(1.1);
    expect(stepZoom(1.03, -1)).toBe(1);
    expect(stepZoom(8, 1)).toBe(8);
    expect(stepZoom(0.1, -1)).toBe(0.1);
  });

  test('step adjust stays within bounds', () => {
    expect(adjustStep(0.025, 1)).toBeCloseTo(0.0275);
    expect(adjustStep(0.025, -1)).toBeCloseTo(0.02273, 4);
    expect(adjustStep(0.5, 1)).toBe(0.5);
    expect(adjustStep(0.004, -1)).toBe(0.004);
  });

  test('view state is sanitized field by field', () => {
    expect(sanitizePdfView({ pageIndex: 3.7, topFraction: -1, leftFraction: 3, zoom: 50 })).toEqual({ pageIndex: 3, topFraction: 0, leftFraction: 1, zoom: 8 });
    expect(sanitizePdfView({ zoom: 'fit-page' }).zoom).toBe('fit-page');
    expect(sanitizePdfView({ zoom: 'x', pageIndex: 'y' })).toEqual({ pageIndex: 0, topFraction: 0, leftFraction: 0, zoom: 'fit-width' });
  });
});

describe('LRU memory budget', () => {
  test('evicts the least recently used entries, never the ones on screen', () => {
    const evicted: string[] = [];
    const c = new LruBudget<number, string>(100, (k) => evicted.push(`p${k}`));
    c.set(1, 'a', 40);
    c.set(2, 'b', 40);
    c.get(1);
    c.set(3, 'c', 40);
    expect(evicted).toEqual(['p2']);
    expect(c.bytes).toBe(80);
    c.set(4, 'd', 90, new Set([1, 3]));
    expect(evicted).toEqual(['p2']);
    expect(c.bytes).toBe(170); // over budget: everything else is on screen
    c.set(5, 'e', 10, new Set([4]));
    expect(evicted).toEqual(['p2', 'p1', 'p3']);
    // Replacing an entry evicts the old value.
    c.set(5, 'f', 10);
    expect(evicted.at(-1)).toBe('p5');
    c.clear();
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
  });
});
