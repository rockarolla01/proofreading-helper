import type { Bridge } from '../../shared/ipc.js';

declare global {
  interface Window {
    epw: Bridge;
  }
}

/** The typed bridge exposed by the preload script; the renderer's only way to reach main. */
export const api: Bridge = window.epw;

/** Report to the main log; never throws. */
export function logError(context: string, e: unknown): void {
  const msg = e instanceof Error ? (e.stack ?? e.message) : String(e);
  void api.log('error', `${context}: ${msg}`).catch(() => undefined);
}

/** Glyphs used as icons. Not language text, so they are not in the catalogs. */
export const GLYPH = {
  previous: '◀',
  next: '▶',
  remove: '×',
  add: '+',
  zoomIn: '+',
  zoomOut: '−',
} as const;

