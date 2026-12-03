/**
 * PDF view state (ARCHITECTURE §9, §6.5): independent of the pane size, stored per project. The global PDF
 * settings (step, reading guide, follow mode) are view settings (`view.ts`).
 */

export type PdfZoom = number | 'fit-width' | 'fit-page';

export interface PdfView {
  /** 0-based page at the top edge of the viewport. */
  pageIndex: number;
  /** How far down that page the top edge is, in page heights (can be a little above 1 in the gap below it). */
  topFraction: number;
  /** Horizontal scroll from the page's left edge, in page widths. */
  leftFraction: number;
  /** 1 = 100 % (printed size); or a fit mode, recomputed when the pane changes. */
  zoom: PdfZoom;
}

export const DEFAULT_PDF_VIEW: PdfView = { pageIndex: 0, topFraction: 0, leftFraction: 0, zoom: 'fit-width' };

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;
/** Zoom steps for zoom in / out (1 = 100 %). Between steps, the next one in that direction. */
export const ZOOM_STEPS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8] as const;

export function stepZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((s) => s > current * 1.0001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((s) => s < current / 1.0001) ?? MIN_ZOOM;
}

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Each field checked on its own (§6.5: reading is forgiving). */
export function sanitizePdfView(raw: unknown, base: PdfView = DEFAULT_PDF_VIEW): PdfView {
  const v = { ...base };
  if (!isObject(raw)) return v;
  if (finite(raw.pageIndex) && raw.pageIndex >= 0) v.pageIndex = Math.floor(raw.pageIndex);
  if (finite(raw.topFraction)) v.topFraction = Math.min(2, Math.max(0, raw.topFraction));
  if (finite(raw.leftFraction)) v.leftFraction = Math.min(1, Math.max(0, raw.leftFraction));
  if (raw.zoom === 'fit-width' || raw.zoom === 'fit-page') v.zoom = raw.zoom;
  else if (finite(raw.zoom) && raw.zoom > 0) v.zoom = clampZoom(raw.zoom);
  return v;
}

export const DEFAULT_PDF_STEP = 0.025;
export const MIN_STEP = 0.004;
export const MAX_STEP = 0.5;
/** Alt+[ / Alt+] change the step by this factor. */
export const STEP_FACTOR = 1.1;

export function adjustStep(step: number, direction: 1 | -1): number {
  const next = direction > 0 ? step * STEP_FACTOR : step / STEP_FACTOR;
  return Math.min(MAX_STEP, Math.max(MIN_STEP, Math.round(next * 1e5) / 1e5));
}

/** The reading guide's top, as a fraction of the viewport height. */
export const READING_GUIDE_AT = 0.3;

/** Commands of the PDF pane: from its keys (handled in the renderer, focus stays in the editors), toolbar and menu. */
export type PdfAction =
  | 'stepUp'
  | 'stepDown'
  | 'previousPage'
  | 'nextPage'
  | 'firstPage'
  | 'lastPage'
  | 'stepSmaller'
  | 'stepLarger'
  | 'zoomIn'
  | 'zoomOut'
  | 'fitWidth'
  | 'fitPage'
  | 'goToPage'
  | 'toCaret'
  | 'calibrate'
  | 'pageMap'
  | 'addScan'
  | 'removeScan';
