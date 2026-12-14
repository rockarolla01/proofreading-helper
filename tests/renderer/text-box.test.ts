/** Dragging the text column's edges (src/renderer/visual/text-box.ts): each edge on its own. */
import { describe, expect, test } from 'vitest';
import { dragged, type TextBox } from '../../src/renderer/visual/text-box.js';

/** Text from 100 to 600 px in a pane 1000 px wide, 24 px padding on both sides. */
const box: TextBox = { left: 100, width: 500, minLeft: 24, maxRight: 976 };

describe('text column edges', () => {
  test('the right edge changes the width only; the text keeps starting where it did', () => {
    expect(dragged(box, 'right', 40, 1)).toEqual({ width: 540, left: 100 });
    expect(dragged(box, 'right', -100, 1)).toEqual({ width: 400, left: 100 });
    // The width is stored at 100 % scale.
    expect(dragged(box, 'right', 50, 1.25)).toEqual({ width: 440, left: 100 });
  });

  test('the left edge moves where the text starts; the right edge stays put', () => {
    expect(dragged(box, 'left', 40, 1)).toEqual({ width: 460, left: 140 });
    expect(dragged(box, 'left', -60, 1)).toEqual({ width: 560, left: 40 });
    const r = dragged(box, 'left', 100, 2);
    expect(r).toEqual({ width: 200, left: 200 });
    expect(r.left + r.width * 2).toBe(600);
  });

  test('limits: not past the padding or the pane, not narrower than 200 px', () => {
    expect(dragged(box, 'left', -500, 1)).toEqual({ width: 576, left: 24 });
    expect(dragged(box, 'right', 2000, 1)).toEqual({ width: 876, left: 100 });
    // Too narrow: the dragged edge stops; the other stays put.
    expect(dragged(box, 'right', -450, 1)).toEqual({ width: 200, left: 100 });
    expect(dragged(box, 'left', 450, 1)).toEqual({ width: 200, left: 400 });
  });
});
