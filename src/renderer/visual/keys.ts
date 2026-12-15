/**
 * Keyboard shortcuts of the editors, matched layout-independently (ARCHITECTURE §3.3, D12): the typed letter
 * on Latin layouts (AZERTY's Ctrl+Z still means "z"), otherwise the physical key (Russian Ctrl+Z gives
 * `e.key === "я"`, `e.code === "KeyZ"`). No DOM types, so it is unit-tested.
 */
import type { PdfAction } from '../../shared/pdf.js';

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  /** AltGr held (Windows reports it as Ctrl+Alt): the key types a character, it is not a shortcut. */
  altGraph?: boolean;
}

export type Shortcut =
  | 'undo'
  | 'redo'
  | 'italic'
  | 'bold'
  | 'previousParagraph'
  | 'nextParagraph'
  | 'toggleLayout'
  | 'scaleUp'
  | 'scaleDown'
  | 'scaleReset'
  | 'toggleInvisibles'
  | 'save'
  | 'saveAll'
  | 'addErratum'
  | 'unmarkMisprint'
  | 'projectSettings'
  | 'errataList';

/** The shortcut letter or digit: `e.key` when it is Latin, else the physical key from `e.code`. */
export function shortcutKey(e: Pick<KeyLike, 'key' | 'code'>): string {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase();
  const letter = /^Key([A-Z])$/.exec(e.code);
  if (letter) return letter[1]!.toLowerCase();
  const digit = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
  if (digit) return digit[1]!;
  return e.key;
}

/** The editor shortcut of a key event, if it is one. */
export function matchShortcut(e: KeyLike): Shortcut | null {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  const k = shortcutKey(e);
  if (e.shiftKey) {
    if (k === 'z') return 'redo';
    if (k === 's') return 'saveAll';
    if (k === 'e') return 'errataList';
    // Ctrl+Shift+8 (Ctrl+* on US layouts): the physical key, whatever the layout puts on it.
    if (e.code === 'Digit8' || k === '*') return 'toggleInvisibles';
    // Ctrl+Shift+= is Ctrl++ on many layouts.
    if (e.code === 'Equal' || k === '+') return 'scaleUp';
    return null;
  }
  switch (k) {
    case 'z':
      return 'undo';
    case 'y':
      return 'redo';
    case 's':
      return 'save';
    case 'e':
      return 'addErratum';
    case 'm':
      return 'unmarkMisprint';
    case 'i':
      return 'italic';
    case 'b':
      return 'bold';
    case 'l':
      return 'toggleLayout';
    case 'ArrowUp':
      return 'previousParagraph';
    case 'ArrowDown':
      return 'nextParagraph';
  }
  // Ctrl+, : the physical key, so it works where the layout puts another letter there (Russian: б).
  if (e.code === 'Comma' || k === ',') return 'projectSettings';
  if (e.code === 'Equal' || e.code === 'NumpadAdd' || k === '=' || k === '+') return 'scaleUp';
  if (e.code === 'Minus' || e.code === 'NumpadSubtract' || k === '-') return 'scaleDown';
  if (e.code === 'Digit0' || e.code === 'Numpad0') return 'scaleReset';
  return null;
}

/**
 * PDF keys (ARCHITECTURE §9, PLAN keyboard map). They work while the focus stays in an editor, so they are
 * matched before the editors see them. Physical keys for the brackets and digits, so every layout works.
 */
export function matchPdfKey(e: KeyLike): PdfAction | null {
  if (e.metaKey || e.altGraph) return null;
  if (e.altKey && !e.ctrlKey && !e.shiftKey) {
    switch (e.code) {
      case 'ArrowUp':
        return 'stepUp';
      case 'ArrowDown':
        return 'stepDown';
      case 'PageUp':
        return 'previousPage';
      case 'PageDown':
        return 'nextPage';
      case 'Home':
        return 'firstPage';
      case 'End':
        return 'lastPage';
      case 'BracketLeft':
        return 'stepSmaller';
      case 'BracketRight':
        return 'stepLarger';
    }
    return null;
  }
  if (e.altKey && e.ctrlKey && !e.shiftKey) {
    if (e.code === 'Equal' || e.code === 'NumpadAdd') return 'zoomIn';
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') return 'zoomOut';
    if (e.code === 'Digit0' || e.code === 'Numpad0') return 'fitWidth';
    return null;
  }
  if (e.ctrlKey && !e.altKey && !e.shiftKey && shortcutKey(e) === 'j') return 'toCaret';
  return null;
}
