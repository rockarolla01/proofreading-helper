import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';
// A Vite asset URL (`?url`); the import plugin can't see its default export.
// oxlint-disable-next-line import/default
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { clampZoom, stepZoom, type PdfView, type PdfZoom } from '../../shared/pdf.js';
import { LruBudget } from './cache.js';
import {
  covers,
  CSS_PER_PT,
  keepPoint,
  Layout,
  pointToPage,
  renderRect,
  resolveZoom,
  scrollToView,
  viewToScroll,
  visibleRect,
  type PagePoint,
  type Rect,
  type Size,
} from './layout.js';

/**
 * The PDF pane (ARCHITECTURE §9): pdf.js with its worker, fed by an IPC range transport, so the 590 MB scan is
 * never read whole. Continuous vertical scroll; only pages near the viewport are rendered, one at a time;
 * pages that leave that window get `page.cleanup()`. Canvases come from a small pool and are kept in an LRU
 * cache with a memory budget; at high zoom only the visible tile is rendered. The view state is independent
 * of the pane size and never waits for a render. Imperative DOM, no framework (§2).
 */

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** pdf.js's data files (decoders, fonts, colour profiles), copied next to the page by the build. */
const assets = (dir: string) => new URL(`pdfjs/${dir}/`, document.baseURI).href;

const CHUNK = 1 << 20;
/** Rendered canvases kept in memory (§9). */
const MEMORY_BUDGET = 400 << 20;
/** After a zoom, the CSS-scaled canvases are re-rendered sharp after this pause (§9). */
const SETTLE_MS = 150;
/** Spare canvases kept for reuse. */
const POOL_SIZE = 6;

export interface PdfStatus {
  /** The most visible page (0-based), or -1 before the document is open. */
  page: number;
  count: number;
  /** The numeric zoom (1 = 100 %), also for a fit mode. */
  zoom: number;
  mode: PdfZoom;
  /** Height of the current page in CSS px (the reading guide is one step of it). */
  pageHeight: number;
  /** Size of the current page in points, if known. */
  pageSize: Size | null;
}

export interface PdfViewerHost {
  readRange(begin: number, end: number): Promise<Uint8Array>;
  /** The view moved (scroll, zoom, resize); the host stores it (debounced). */
  viewChanged(view: PdfView): void;
  status(s: PdfStatus): void;
  error(context: string, e: unknown): void;
}

class IpcRangeTransport extends pdfjs.PDFDataRangeTransport {
  private aborted = false;

  constructor(
    size: number,
    initial: Uint8Array,
    private readonly read: (begin: number, end: number) => Promise<Uint8Array>,
    private readonly onError: (e: unknown) => void,
  ) {
    super(size, initial);
  }

  override requestDataRange(begin: number, end: number): void {
    this.read(begin, end).then(
      (chunk) => {
        if (!this.aborted) this.onDataRange(begin, chunk);
      },
      (e: unknown) => {
        if (!this.aborted) this.onError(e);
      },
    );
  }

  override abort(): void {
    this.aborted = true;
  }
}

/** Canvases are reused; a released one gives its memory back at once (width 0), not at the next GC. */
class CanvasPool {
  private readonly spare: HTMLCanvasElement[] = [];

  acquire(): HTMLCanvasElement {
    const c = this.spare.pop() ?? document.createElement('canvas');
    c.className = 'pdf-canvas';
    return c;
  }

  release(c: HTMLCanvasElement): void {
    c.remove();
    c.width = 0;
    c.height = 0;
    if (this.spare.length < POOL_SIZE) this.spare.push(c);
  }
}

interface Rendered {
  canvas: HTMLCanvasElement;
  /** Device pixels per PDF point it was rendered at. */
  scale: number;
  /** The rendered part, in CSS px of the page at `zoom`. */
  rect: Rect;
  zoom: number;
  tile: boolean;
}

export class PdfViewer {
  private task: PDFDocumentLoadingTask | null = null;
  private doc: PDFDocumentProxy | null = null;
  private readonly pages = new Map<number, Promise<PDFPageProxy>>();
  private readonly loaded = new Map<number, PDFPageProxy>();
  private sizes: Size[] = [];
  private known: boolean[] = [];
  private layout: Layout | null = null;
  private view: PdfView;
  private readonly content: HTMLDivElement;
  private pageEls: HTMLDivElement[] = [];
  private readonly pool = new CanvasPool();
  private readonly cache: LruBudget<number, Rendered>;
  /** Pages in the render window (visible ± 1); the others are cleaned up. */
  private window = new Set<number>();
  private rendering: RenderJob | null = null;
  private frame = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private settling = false;
  /** The scroll position the viewer set last: the scroll event it causes is not a move by the user. */
  private expected: { top: number; left: number } | null = null;
  private lastSize = { width: 0, height: 0 };
  private drag: { id: number; x: number; y: number; top: number; left: number } | null = null;
  private disposed = false;
  private readonly cleanups: (() => void)[] = [];

  constructor(
    readonly scroller: HTMLElement,
    private readonly host: PdfViewerHost,
    initialView: PdfView,
  ) {
    this.view = { ...initialView };
    this.cache = new LruBudget(MEMORY_BUDGET, (_k, r) => this.pool.release(r.canvas));
    this.content = document.createElement('div');
    this.content.className = 'pdf-content';
    scroller.replaceChildren(this.content);

    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      scroller.addEventListener(type, fn, opts);
      this.cleanups.push(() => scroller.removeEventListener(type, fn, opts));
    };
    on('scroll', () => this.onScroll(), { passive: true });
    on('wheel', (e) => this.onWheel(e), { passive: false });
    on('pointerdown', (e) => this.onPointerDown(e));
    on('pointermove', (e) => this.onPointerMove(e));
    on('pointerup', (e) => this.onPointerUp(e));
    on('pointercancel', (e) => this.onPointerUp(e));
    // No autoscroll on the middle button: it pans like the left one.
    on('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    on('auxclick', (e) => e.preventDefault());
    const ro = new ResizeObserver(() => this.onResize());
    ro.observe(scroller);
    this.cleanups.push(() => ro.disconnect());
  }

  // ------------------------------------------------------------------ opening

  async open(size: number, initial: Uint8Array): Promise<void> {
    const transport = new IpcRangeTransport(size, initial, (b, e) => this.host.readRange(b, e), (e) => this.host.error('pdf range', e));
    this.task = pdfjs.getDocument({
      range: transport,
      rangeChunkSize: CHUNK,
      disableAutoFetch: true,
      disableStream: true,
      enableXfa: false,
      wasmUrl: assets('wasm'),
      standardFontDataUrl: assets('standard_fonts'),
      cMapUrl: assets('cmaps'),
      cMapPacked: true,
      iccUrl: assets('iccs'),
    });
    const doc = await this.task.promise;
    if (this.disposed) {
      void doc.loadingTask.destroy();
      return;
    }
    this.doc = doc;
    const n = doc.numPages;
    this.view.pageIndex = Math.min(this.view.pageIndex, n - 1);
    // Unknown pages are sized like the page that is shown first, corrected as each page becomes known (§9).
    const first = await this.page(this.view.pageIndex);
    if (this.disposed) return;
    const s = sizeOf(first);
    this.sizes = Array.from({ length: n }, () => ({ ...s }));
    this.known = Array.from({ length: n }, () => false);
    this.known[this.view.pageIndex] = true;
    this.pageEls = Array.from({ length: n }, (_, i) => {
      const el = document.createElement('div');
      el.className = 'pdf-page';
      el.dataset.index = String(i);
      return el;
    });
    this.content.replaceChildren(...this.pageEls);
    this.relayout({ kind: 'view' });
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.settleTimer);
    for (const f of this.cleanups) f();
    if (this.rendering) cancelJob(this.rendering);
    this.cache.clear();
    void this.task?.destroy();
    this.scroller.replaceChildren();
  }

  get pageCount(): number {
    return this.doc?.numPages ?? 0;
  }

  get currentView(): PdfView {
    return { ...this.view };
  }

  /** The most visible page (0-based), or -1. */
  currentPage(): number {
    const l = this.layout;
    if (!l) return -1;
    return l.mostVisible(this.scroller.scrollTop, this.scroller.clientHeight);
  }

  /** Whether page `i` shows a canvas rendered for the current zoom and scroll position (tests, benchmark). */
  isSharp(i: number): boolean {
    return this.layout !== null && this.cache.has(i) && this.wanted(i) === null && !this.settling;
  }

  /** Bytes held by rendered canvases (benchmark). */
  get canvasBytes(): number {
    return this.cache.bytes;
  }

  /** The memory budget of rendered canvases (benchmark). */
  setMemoryBudget(bytes: number): void {
    this.cache.setBudget(bytes, this.window);
  }

  /** A page's size in points, loading the page if needed. */
  async pageSize(i: number): Promise<Size | null> {
    if (!this.doc || i < 0 || i >= this.doc.numPages) return null;
    const p = await this.page(i);
    return sizeOf(p);
  }

  private page(i: number): Promise<PDFPageProxy> {
    let p = this.pages.get(i);
    if (!p) {
      p = this.doc!.getPage(i + 1).then((page) => {
        this.loaded.set(i, page);
        return page;
      });
      this.pages.set(i, p);
      p.catch(() => this.pages.delete(i));
    }
    return p;
  }

  // ------------------------------------------------------------------ layout

  /** The numeric zoom now: a fit mode is measured on the page at the top edge. */
  private zoomValue(): number {
    const ref = this.sizes[this.view.pageIndex] ?? this.sizes[0];
    if (!ref) return 1;
    return resolveZoom(this.view.zoom, ref, { width: this.scroller.clientWidth, height: this.scroller.clientHeight });
  }

  /**
   * Lay the pages out again (zoom, pane size or a page size changed) and scroll so that `keep` stays put: the
   * view state (top edge anchored), or a content point under the cursor / the viewport centre.
   */
  private relayout(keep: { kind: 'view' } | { kind: 'point'; point: PagePoint; vx: number; vy: number }): void {
    if (this.sizes.length === 0) return;
    const zoom = this.zoomValue();
    const l = new Layout(this.sizes, zoom, this.scroller.clientWidth);
    this.layout = l;
    this.content.style.width = `${l.contentWidth}px`;
    this.content.style.height = `${l.contentHeight}px`;
    for (let i = 0; i < l.count; i++) {
      const s = this.pageEls[i]!.style;
      s.left = `${l.lefts[i]}px`;
      s.top = `${l.tops[i]}px`;
      s.width = `${l.widths[i]}px`;
      s.height = `${l.heights[i]}px`;
    }
    this.lastSize = { width: this.scroller.clientWidth, height: this.scroller.clientHeight };
    const to = keep.kind === 'view' ? viewToScroll(l, this.view, this.scroller.clientWidth) : keepPoint(l, keep.point, keep.vx, keep.vy);
    this.scrollTo(to.top, to.left, keep.kind === 'point');
    this.schedule();
  }

  /** Scroll there; `track`: update the view state from where the browser actually put it. */
  private scrollTo(top: number, left: number, track: boolean): void {
    this.scroller.scrollTop = top;
    this.scroller.scrollLeft = left;
    this.expected = { top: this.scroller.scrollTop, left: this.scroller.scrollLeft };
    if (track) this.trackView();
    else this.report();
  }

  private trackView(): void {
    const l = this.layout;
    if (!l) return;
    this.view = scrollToView(l, this.scroller.scrollTop, this.scroller.scrollLeft, this.view.zoom);
    this.host.viewChanged({ ...this.view });
    this.report();
  }

  private onScroll(): void {
    const e = this.expected;
    const top = this.scroller.scrollTop;
    const left = this.scroller.scrollLeft;
    this.expected = null;
    // The scroll the viewer made itself keeps the view state it set (a resize must not move the top edge).
    if (!e || Math.abs(e.top - top) > 1 || Math.abs(e.left - left) > 1) this.trackView();
    this.schedule();
  }

  private onResize(): void {
    const w = this.scroller.clientWidth;
    const h = this.scroller.clientHeight;
    if (!this.layout || (w === this.lastSize.width && h === this.lastSize.height)) return;
    // The top edge stays anchored (§9); a fit zoom is measured again.
    if (typeof this.view.zoom === 'number' && w === this.lastSize.width) {
      this.lastSize = { width: w, height: h };
      this.schedule();
      this.report();
      return;
    }
    this.relayout({ kind: 'view' });
  }

  private report(): void {
    const l = this.layout;
    const page = this.currentPage();
    this.host.status({
      page,
      count: this.pageCount,
      zoom: l?.zoom ?? 1,
      mode: this.view.zoom,
      pageHeight: l && page >= 0 ? l.heights[page]! : 0,
      pageSize: page >= 0 && this.known[page] ? { ...this.sizes[page]! } : null,
    });
  }

  // ------------------------------------------------------------------ commands

  /** Set the zoom; it keeps the point under the cursor (`at`, viewport coordinates) or the viewport centre (§9). */
  setZoom(zoom: PdfZoom, at?: { vx: number; vy: number }): void {
    const l = this.layout;
    if (!l) {
      this.view.zoom = zoom;
      return;
    }
    const vx = at?.vx ?? this.scroller.clientWidth / 2;
    const vy = at?.vy ?? this.scroller.clientHeight / 2;
    const point = pointToPage(l, this.scroller.scrollLeft + vx, this.scroller.scrollTop + vy);
    const before = l.zoom;
    this.view.zoom = typeof zoom === 'number' ? clampZoom(zoom) : zoom;
    if (Math.abs(this.zoomValue() - before) < 1e-4) {
      this.trackView();
      return;
    }
    this.settle();
    if (typeof zoom === 'number') this.relayout({ kind: 'point', point, vx, vy });
    else {
      // A fit mode shows the page from its top, at the left edge.
      this.view = { ...this.view, topFraction: Math.min(this.view.topFraction, 1), leftFraction: 0 };
      this.relayout({ kind: 'view' });
      this.trackView();
    }
  }

  zoomStep(direction: 1 | -1, at?: { vx: number; vy: number }): void {
    if (!this.layout) return;
    this.setZoom(stepZoom(this.layout.zoom, direction), at);
  }

  /** Scroll by a step, in page heights of the current page (Alt+↑ / Alt+↓, §9). */
  step(direction: 1 | -1, step: number): void {
    const l = this.layout;
    if (!l) return;
    const h = l.heights[this.currentPage()] ?? l.heights[0]!;
    this.scrollTo(this.scroller.scrollTop + direction * Math.max(1, Math.round(step * h)), this.scroller.scrollLeft, true);
    this.schedule();
  }

  /**
   * Show a page from its top. `half` (two-page spreads): the left or right half when the page is wider than
   * the pane; otherwise the horizontal position is kept.
   */
  goTo(index: number, half?: 0 | 1): void {
    const l = this.layout;
    if (!l) {
      this.view.pageIndex = index;
      return;
    }
    const i = Math.max(0, Math.min(l.count - 1, index));
    const leftFraction = half === undefined ? this.view.leftFraction : half * 0.5;
    this.view = { ...this.view, pageIndex: i, topFraction: 0, leftFraction };
    const s = viewToScroll(l, this.view, this.scroller.clientWidth);
    this.scrollTo(s.top, s.left, true);
    this.schedule();
  }

  /** Alt+PgDn / Alt+PgUp: the next page's top; back to this page's top first if it starts above the pane. */
  pageStep(direction: 1 | -1): void {
    const l = this.layout;
    if (!l) return;
    const cur = this.currentPage();
    if (direction > 0) return this.goTo(cur + 1);
    const top = this.scroller.scrollTop;
    this.goTo(l.tops[cur]! < top - 2 ? cur : cur - 1);
  }

  first(): void {
    this.goTo(0);
  }

  last(): void {
    this.goTo(this.pageCount - 1);
  }

  // ------------------------------------------------------------------ mouse

  private onWheel(e: WheelEvent): void {
    if (!e.ctrlKey || !this.layout) return;
    // Ctrl+wheel zooms around the cursor (§9); a trackpad pinch arrives the same way.
    e.preventDefault();
    const box = this.scroller.getBoundingClientRect();
    const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    const factor = Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.0025);
    this.setZoom(clampZoom(this.layout.zoom * factor), { vx: e.clientX - box.left, vy: e.clientY - box.top });
  }

  private onPointerDown(e: PointerEvent): void {
    if ((e.button !== 0 && e.button !== 1) || e.pointerType === 'touch') return;
    // Not on a scroll bar.
    const box = this.scroller.getBoundingClientRect();
    if (e.clientX - box.left >= this.scroller.clientWidth || e.clientY - box.top >= this.scroller.clientHeight) return;
    // The editors keep the focus (§9): no focus change, no text selection.
    e.preventDefault();
    this.scroller.setPointerCapture(e.pointerId);
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, top: this.scroller.scrollTop, left: this.scroller.scrollLeft };
    this.scroller.classList.add('dragging');
  }

  private onPointerMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== e.pointerId) return;
    this.scroller.scrollTop = d.top - (e.clientY - d.y);
    this.scroller.scrollLeft = d.left - (e.clientX - d.x);
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.drag || this.drag.id !== e.pointerId) return;
    this.drag = null;
    this.scroller.classList.remove('dragging');
    if (this.scroller.hasPointerCapture(e.pointerId)) this.scroller.releasePointerCapture(e.pointerId);
  }

  // ------------------------------------------------------------------ rendering

  /** During a zoom the canvases are only CSS-scaled; they are re-rendered once it pauses (§9). */
  private settle(): void {
    this.settling = true;
    clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => {
      this.settling = false;
      this.schedule();
    }, SETTLE_MS);
  }

  private schedule(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  /** Bring the render window and the rendered pages up to date; starts at most one render. */
  private update(): void {
    const l = this.layout;
    if (!l || !this.doc || this.disposed) return;
    const top = this.scroller.scrollTop;
    const vh = this.scroller.clientHeight;
    const [a, b] = l.range(top, top + vh);
    const visible: number[] = [];
    for (let i = a; i <= b; i++) visible.push(i);
    if (visible.length === 0) visible.push(Math.max(0, l.pageAt(top)));
    const lo = Math.max(0, visible[0]! - 1);
    const hi = Math.min(l.count - 1, visible.at(-1)! + 1);
    const next = new Set<number>();
    for (let i = lo; i <= hi; i++) next.add(i);

    // Pages that left the window: stop rendering them and free their decoded data (§9).
    for (const i of this.window) {
      if (next.has(i)) continue;
      if (this.rendering?.index === i) cancelJob(this.rendering);
      else this.loaded.get(i)?.cleanup();
    }
    this.window = next;

    // Visible pages first (top to bottom), then the neighbours.
    const order = [...visible, ...[lo, hi].filter((i) => !visible.includes(i))];
    if (this.rendering) {
      // A render of a page that is no longer needed at this size is cancelled; `update` runs again after it.
      if (!next.has(this.rendering.index)) cancelJob(this.rendering);
      return;
    }
    for (const i of order) {
      if (!this.known[i]) {
        // Its real size first: the layout is corrected before the page is drawn.
        void this.page(i).then(
          (p) => this.learnSize(i, p),
          (e: unknown) => this.host.error(`page ${i + 1}`, e),
        );
        continue;
      }
      const want = this.wanted(i);
      if (want) {
        void this.render(i, want.rect, want.tile, want.scale);
        return;
      }
    }
  }

  /** What page `i` needs rendered now, or null if what it shows is good enough. */
  private wanted(i: number): { rect: Rect; tile: boolean; scale: number } | null {
    const l = this.layout!;
    const dpr = window.devicePixelRatio || 1;
    const vp = { width: this.scroller.clientWidth, height: this.scroller.clientHeight };
    const have = this.cache.peek(i);
    const { rect, tile } = renderRect(l, i, this.scroller.scrollTop, this.scroller.scrollLeft, vp, dpr);
    const scale = l.zoom * CSS_PER_PT * dpr;
    if (!have) return { rect, tile, scale };
    if (this.settling) return null; // CSS-scaled until the zoom pauses
    if (Math.abs(have.scale - scale) > 1e-3 * scale) return { rect, tile, scale };
    if (!have.tile) return null;
    const vis = visibleRect(l, i, this.scroller.scrollTop, this.scroller.scrollLeft, vp);
    if (vis.width <= 0 || vis.height <= 0) return null;
    return covers(have.rect, vis) ? null : { rect, tile, scale };
  }

  private learnSize(i: number, p: PDFPageProxy): void {
    if (this.disposed || this.known[i]) return;
    this.known[i] = true;
    const s = sizeOf(p);
    const old = this.sizes[i]!;
    if (Math.abs(old.width - s.width) < 0.5 && Math.abs(old.height - s.height) < 0.5) {
      this.schedule();
      return;
    }
    this.sizes[i] = s;
    // The top edge stays where it is; pages above that grew or shrank don't move the view.
    this.relayout({ kind: 'view' });
  }

  private async render(i: number, rect: Rect, tile: boolean, scale: number): Promise<void> {
    const zoom = this.layout!.zoom;
    const dpr = window.devicePixelRatio || 1;
    const canvas = this.pool.acquire();
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    const job: RenderJob = { index: i, task: null, cancelled: false };
    this.rendering = job;
    const stale = () => job.cancelled || this.disposed || this.layout?.zoom !== zoom;
    try {
      const page = await this.page(i);
      if (stale()) throw new pdfjs.RenderingCancelledException('stale');
      const viewport = page.getViewport({ scale: zoom * CSS_PER_PT });
      job.task = page.render({ canvas, viewport, transform: [dpr, 0, 0, dpr, -rect.x * dpr, -rect.y * dpr], background: '#ffffff' });
      await job.task.promise;
      if (stale()) throw new pdfjs.RenderingCancelledException('stale');
      this.show(i, { canvas, scale, rect, zoom, tile });
    } catch (e) {
      this.pool.release(canvas);
      if (!(e instanceof pdfjs.RenderingCancelledException) && !this.disposed) this.host.error(`render page ${i + 1}`, e);
      if (!this.window.has(i)) this.loaded.get(i)?.cleanup();
    } finally {
      if (this.rendering === job) this.rendering = null;
      this.schedule();
    }
  }

  /** Put a finished canvas on its page, replacing what was there. Positions are fractions, so zoom CSS-scales it. */
  private show(i: number, r: Rendered): void {
    const l = this.layout!;
    const w = l.widths[i]!;
    const h = l.heights[i]!;
    const s = r.canvas.style;
    s.left = `${(r.rect.x / w) * 100}%`;
    s.top = `${(r.rect.y / h) * 100}%`;
    s.width = `${(r.rect.width / w) * 100}%`;
    s.height = `${(r.rect.height / h) * 100}%`;
    this.pageEls[i]!.append(r.canvas);
    this.cache.set(i, r, r.canvas.width * r.canvas.height * 4, this.window);
    if (!this.window.has(i)) this.loaded.get(i)?.cleanup();
  }
}

interface RenderJob {
  index: number;
  task: RenderTask | null;
  cancelled: boolean;
}

function cancelJob(job: RenderJob): void {
  job.cancelled = true;
  job.task?.cancel();
}

function sizeOf(p: PDFPageProxy): Size {
  const v = p.getViewport({ scale: 1 });
  return { width: v.width, height: v.height };
}
