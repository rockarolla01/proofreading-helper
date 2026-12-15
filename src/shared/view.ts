import { DEFAULT_PDF_STEP, MAX_STEP, MIN_STEP } from './pdf.js';

/**
 * Global view settings of the text and PDF panes (ARCHITECTURE §6.5, §8, §9). Stored once in `app-state.json`, not per
 * project or bookmark (D9). Main owns them (the View menu shows their state); the renderer asks for changes.
 */

export type LayoutMode = 'multi' | 'single';

export interface ViewSettings {
  /** Display scale of the text pane (CSS `font-size` only; book files are never touched). 1 = 100 %. */
  epubScale: number;
  /** Display scale of the source pane, on its own (a code view and a reading view want different sizes). */
  sourceScale: number;
  /** Multi-line (normal wrapping) or single-line (each paragraph on one line, scrolled horizontally). */
  layout: LayoutMode;
  /** Draw NBSP, soft hyphens and zero-width characters as visible marks. */
  showInvisibles: boolean;
  /** Show each paragraph's element and classes (`p.letterSignature1`) in the margin. */
  blockLabels: boolean;
  /** Text-pane caret → select and scroll to the same place in the source. */
  linkToSource: boolean;
  /** Source caret → highlight and scroll to the paragraph in the text pane. */
  linkToVisual: boolean;
  /** Highlight the word at the caret in both the text and the source pane, whichever pane has the caret. */
  highlightWord: boolean;
  /** PDF: Alt+↑ / Alt+↓ scroll by this much, in page heights (about one printed line once tuned with Alt+[ / ]). */
  pdfStep: number;
  /** PDF: a translucent band at a fixed height of the viewport, one step high. */
  readingGuide: boolean;
  /** PDF: when the text caret crosses a page anchor, show that page. */
  followCaret: boolean;
  /** The vertical toolbar at the right of the panes (View → Toolbar). */
  toolbar: boolean;
}

export const DEFAULT_VIEW: ViewSettings = {
  epubScale: 1,
  sourceScale: 1,
  layout: 'multi',
  showInvisibles: false,
  blockLabels: false,
  linkToSource: true,
  linkToVisual: true,
  highlightWord: true,
  pdfStep: DEFAULT_PDF_STEP,
  readingGuide: false,
  followCaret: false,
  toolbar: true,
};

export const EPUB_SCALES = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2, 2.5, 3] as const;

/** The next scale step up (`1`) or down (`-1`) from any value. */
export function stepScale(current: number, direction: 1 | -1): number {
  if (direction > 0) return EPUB_SCALES.find((s) => s > current + 1e-6) ?? EPUB_SCALES[EPUB_SCALES.length - 1]!;
  return [...EPUB_SCALES].reverse().find((s) => s < current - 1e-6) ?? EPUB_SCALES[0];
}

/** The settings `stepScale` steps: the text pane's and the source pane's. */
export type ScaleKey = 'epubScale' | 'sourceScale';

const clampScale = (s: number) => Math.min(EPUB_SCALES[EPUB_SCALES.length - 1]!, Math.max(EPUB_SCALES[0], s));

/** The change for one Larger (`1`) / Smaller (`-1`) / Actual size (`0`) step of `key`. */
export function scalePatch(v: ViewSettings, key: ScaleKey, step: 1 | -1 | 0): Pick<ViewSettings, ScaleKey> {
  const next = { epubScale: v.epubScale, sourceScale: v.sourceScale };
  next[key] = step === 0 ? DEFAULT_VIEW[key] : stepScale(v[key], step);
  return next;
}

/** Ctrl+wheel: one scale step per this many pixels of wheel movement (a mouse notch is about 100). */
export const WHEEL_STEP_PX = 50;

export type ViewToggle = 'showInvisibles' | 'blockLabels' | 'linkToSource' | 'linkToVisual' | 'highlightWord' | 'readingGuide' | 'followCaret' | 'toolbar';

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Each field checked on its own; an invalid one keeps its value from `base` (§6.5: reading is forgiving). */
export function sanitizeView(raw: unknown, base: ViewSettings = DEFAULT_VIEW): ViewSettings {
  const v = { ...base };
  if (!isObject(raw)) return v;
  for (const k of ['epubScale', 'sourceScale'] as const) {
    const s = raw[k];
    if (typeof s === 'number' && Number.isFinite(s)) v[k] = clampScale(s);
  }
  if (raw.layout === 'multi' || raw.layout === 'single') v.layout = raw.layout;
  const step = raw.pdfStep;
  if (typeof step === 'number' && Number.isFinite(step)) v.pdfStep = Math.min(MAX_STEP, Math.max(MIN_STEP, step));
  for (const k of ['showInvisibles', 'blockLabels', 'linkToSource', 'linkToVisual', 'highlightWord', 'readingGuide', 'followCaret', 'toolbar'] as const) {
    if (typeof raw[k] === 'boolean') v[k] = raw[k];
  }
  return v;
}
