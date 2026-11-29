import { describe, expect, test } from 'vitest';
import { DEFAULT_VIEW, EPUB_SCALES, sanitizeView, scalePatch } from '../../src/shared/view.js';

describe('text and source scale', () => {
  test('each pane steps on its own', () => {
    const v = { ...DEFAULT_VIEW, epubScale: 1.25, sourceScale: 1 };
    expect(scalePatch(v, 'sourceScale', 1)).toEqual({ epubScale: 1.25, sourceScale: 1.1 });
    expect(scalePatch(v, 'epubScale', -1)).toEqual({ epubScale: 1.1, sourceScale: 1 });
    expect(scalePatch(v, 'epubScale', 0)).toEqual({ epubScale: 1, sourceScale: 1 });
  });

  test('steps stop at the ends', () => {
    const top = EPUB_SCALES[EPUB_SCALES.length - 1]!;
    expect(scalePatch({ ...DEFAULT_VIEW, sourceScale: top }, 'sourceScale', 1).sourceScale).toBe(top);
    expect(scalePatch({ ...DEFAULT_VIEW, sourceScale: EPUB_SCALES[0] }, 'sourceScale', -1).sourceScale).toBe(EPUB_SCALES[0]);
  });

  test('sanitizeView checks and clamps sourceScale; an old state file without it gets 1', () => {
    expect(sanitizeView({ epubScale: 1.4 }).sourceScale).toBe(1);
    expect(sanitizeView({ sourceScale: 9 }).sourceScale).toBe(EPUB_SCALES[EPUB_SCALES.length - 1]);
    expect(sanitizeView({ sourceScale: 'big' }, { ...DEFAULT_VIEW, sourceScale: 1.6 }).sourceScale).toBe(1.6);
  });
});
