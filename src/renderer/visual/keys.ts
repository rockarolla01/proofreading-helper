/**
 * Keyboard shortcuts of the editors, matched layout-independently (ARCHITECTURE §3.3, D12): the typed letter
 * on Latin layouts (AZERTY's Ctrl+Z still means "z"), otherwise the physical key (Russian Ctrl+Z gives
 * `e.key === "я"`, `e.code === "KeyZ"`). No DOM types, so it is unit-tested.
 */

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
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
  | 'toggleInvisibles';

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
  if (e.code === 'Equal' || e.code === 'NumpadAdd' || k === '=' || k === '+') return 'scaleUp';
  if (e.code === 'Minus' || e.code === 'NumpadSubtract' || k === '-') return 'scaleDown';
  if (e.code === 'Digit0' || e.code === 'Numpad0') return 'scaleReset';
  return null;
}
