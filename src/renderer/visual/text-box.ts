import { clampTextLeft, clampTextWidth } from '../../shared/settings.js';

/**
 * The text column's edges in multi-line mode (ARCHITECTURE §8): each is dragged on its own. The right edge sets the
 * paragraph width (scaled with the text), the left edge where the text starts (not scaled); the other edge stays put.
 */

/** The text column's edges a person can drag. */
export type Side = 'left' | 'right';

/** The text column as laid out, in CSS pixels from the pane's left: where the text starts, how wide it is, and its limits. */
export interface TextBox {
  left: number;
  width: number;
  /** The text can't start further left than its padding (the label margin with block labels). */
  minLeft: number;
  /** Nor end further right than the pane, less the padding. */
  maxRight: number;
}

/** The settings for `box` with one edge moved by `dx`; the other edge stays where it is. */
export function dragged(box: TextBox, side: Side, dx: number, scale: number): { width: number; left: number } {
  if (side === 'right') {
    const width = clampTextWidth(Math.min(box.width + dx, box.maxRight - box.left) / scale)!;
    return { width, left: clampTextLeft(box.left)! };
  }
  const move = Math.max(dx, box.minLeft - box.left);
  const width = clampTextWidth((box.width - move) / scale)!;
  // From the width as stored, so the right edge stays put.
  return { width, left: clampTextLeft(box.left + box.width - width * scale)! };
}
