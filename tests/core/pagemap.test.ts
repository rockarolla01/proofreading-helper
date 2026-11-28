import { describe, expect, test } from 'vitest';
import {
  anchorBefore,
  calibrate,
  parseLabel,
  pdfIndexOf,
  removeSegment,
  romanValue,
  sanitizePageMap,
  toRoman,
  type PageMap,
} from '../../src/core/index.js';

const empty: PageMap = { anchorPattern: '^page(.+)$', segments: [] };

describe('page labels', () => {
  test('arabic and canonical roman numerals; anything else is not placed', () => {
    expect(parseLabel('30')).toEqual({ kind: 'arabic', value: 30 });
    expect(parseLabel('xxviii')).toEqual({ kind: 'roman', value: 28 });
    expect(parseLabel('XIV')).toEqual({ kind: 'roman', value: 14 });
    expect(parseLabel('iiii')).toBeNull();
    expect(parseLabel('vx')).toBeNull();
    expect(parseLabel('12a')).toBeNull();
    expect(parseLabel('')).toBeNull();
  });

  test('roman round trip', () => {
    for (let v = 1; v < 400; v++) expect(romanValue(toRoman(v))).toBe(v);
  });
});

describe('page map', () => {
  test('nothing is placed before a calibration of that sequence', () => {
    expect(pdfIndexOf(empty, '30')).toEqual({ kind: 'not-calibrated', labelKind: 'arabic' });
    const m = calibrate(empty, '1', 20, 1)!;
    expect(pdfIndexOf(m, 'xiv')).toEqual({ kind: 'not-calibrated', labelKind: 'roman' });
    expect(pdfIndexOf(m, 'A-3')).toEqual({ kind: 'unknown-label' });
  });

  test('single pages: one offset per segment; a plate shifts the pages after it', () => {
    let m = calibrate(empty, '1', 20, 1)!;
    expect(m.segments).toEqual([{ fromLabel: '1', pdfIndexOffset: 19 }]);
    expect(pdfIndexOf(m, '1')).toEqual({ kind: 'page', pdfIndex: 20 });
    expect(pdfIndexOf(m, '100')).toEqual({ kind: 'page', pdfIndex: 119 });
    // A plate after page 50: page 51 is two PDF pages further.
    m = calibrate(m, '51', 71, 1)!;
    expect(pdfIndexOf(m, '50')).toEqual({ kind: 'page', pdfIndex: 69 });
    expect(pdfIndexOf(m, '51')).toEqual({ kind: 'page', pdfIndex: 71 });
    expect(pdfIndexOf(m, '100')).toEqual({ kind: 'page', pdfIndex: 120 });
    // Pages before the first segment are not placed.
    m = calibrate(empty, '10', 30, 1)!;
    expect(pdfIndexOf(m, '9')).toEqual({ kind: 'not-calibrated', labelKind: 'arabic' });
  });

  test('two-page spreads: even pages on the left half', () => {
    // The reference scan: PDF page 99 (0-based) shows pages 160 | 161.
    const m = calibrate(empty, '161', 99, 2)!;
    expect(m.segments).toEqual([{ fromLabel: '161', pdfIndexOffset: 19, pagesPerSheet: 2 }]);
    expect(pdfIndexOf(m, '160')).toEqual({ kind: 'not-calibrated', labelKind: 'arabic' });
    expect(pdfIndexOf(m, '161')).toEqual({ kind: 'page', pdfIndex: 99, half: 1 });
    expect(pdfIndexOf(m, '162')).toEqual({ kind: 'page', pdfIndex: 100, half: 0 });
    expect(pdfIndexOf(m, '163')).toEqual({ kind: 'page', pdfIndex: 100, half: 1 });
  });

  test('a single page among spreads: the spreads resume on the next sheet (the reference scan around a plate)', () => {
    // Spreads up to page 98; page 99 scanned alone on sheet 68; 100 | 101 on sheet 69.
    let m = calibrate(empty, '64', 48, 2)!;
    m = calibrate(m, '99', 68, 1)!;
    expect(m.segments).toEqual([
      { fromLabel: '64', pdfIndexOffset: 16, pagesPerSheet: 2 },
      { fromLabel: '99', pdfIndexOffset: -31 },
      { fromLabel: '100', pdfIndexOffset: 19, pagesPerSheet: 2 },
    ]);
    expect(pdfIndexOf(m, '98')).toEqual({ kind: 'page', pdfIndex: 65, half: 0 });
    expect(pdfIndexOf(m, '99')).toEqual({ kind: 'page', pdfIndex: 68 });
    expect(pdfIndexOf(m, '100')).toEqual({ kind: 'page', pdfIndex: 69, half: 0 });
    expect(pdfIndexOf(m, '101')).toEqual({ kind: 'page', pdfIndex: 69, half: 1 });
    // A segment that already starts at the next page is left alone; roman labels continue in roman.
    const kept = calibrate(calibrate(empty, '64', 48, 2)!, '100', 75, 2)!;
    expect(calibrate(kept, '99', 68, 1)!.segments.find((s) => s.fromLabel === '100')).toEqual({ fromLabel: '100', pdfIndexOffset: 25, pagesPerSheet: 2 });
    const roman = calibrate(calibrate(empty, 'iv', 2, 2)!, 'ix', 6, 1)!;
    expect(roman.segments.map((s) => s.fromLabel)).toEqual(['iv', 'ix', 'x']);
    // Among single pages nothing is guessed.
    expect(calibrate(calibrate(empty, '1', 5, 1)!, '50', 60, 1)!.segments).toHaveLength(2);
  });

  test('roman and arabic sequences have their own segments', () => {
    let m = calibrate(empty, 'v', 3, 2)!;
    m = calibrate(m, '1', 12, 2)!;
    expect(pdfIndexOf(m, 'xiv')).toEqual({ kind: 'page', pdfIndex: 8, half: 0 });
    expect(pdfIndexOf(m, '3')).toEqual({ kind: 'page', pdfIndex: 13, half: 1 });
    expect(m.segments.map((s) => s.fromLabel)).toEqual(['v', '1']);
  });

  test('calibrating where the map is already right adds nothing; at a segment start it updates that segment', () => {
    const m = calibrate(empty, '1', 20, 1)!;
    expect(calibrate(m, '40', 59, 1)).toEqual(m);
    // Same place, different sheet layout: a new segment.
    expect(calibrate(m, '40', 39, 2)!.segments).toHaveLength(2);
    const updated = calibrate(m, '1', 22, 1)!;
    expect(updated.segments).toEqual([{ fromLabel: '1', pdfIndexOffset: 21 }]);
    // Updating a later segment back to the earlier offset removes it.
    const two = calibrate(m, '51', 72, 1)!;
    expect(two.segments).toHaveLength(2);
    expect(calibrate(two, '51', 70, 1)).toEqual(m);
  });

  test('refused: labels it cannot place, negative pages', () => {
    expect(calibrate(empty, '12a', 3, 1)).toBeNull();
    expect(calibrate(empty, '12', -1, 1)).toBeNull();
  });

  test('segments are sorted and can be removed', () => {
    let m = calibrate(empty, '200', 210, 1)!;
    m = calibrate(m, 'x', 4, 1)!;
    m = calibrate(m, '7', 15, 1)!;
    expect(m.segments.map((s) => s.fromLabel)).toEqual(['x', '7', '200']);
    expect(removeSegment(m, '7').segments.map((s) => s.fromLabel)).toEqual(['x', '200']);
  });

  test('sanitize: invalid segments and duplicates are dropped, a bad pattern falls back', () => {
    expect(
      sanitizePageMap({
        anchorPattern: '(',
        segments: [
          { fromLabel: '5', pdfIndexOffset: 3 },
          { fromLabel: '05', pdfIndexOffset: 9 },
          { fromLabel: 'q', pdfIndexOffset: 1 },
          { fromLabel: 'ii', pdfIndexOffset: 1.5 },
          { fromLabel: 'ii', pdfIndexOffset: 2, pagesPerSheet: 2 },
          'x',
        ],
      }),
    ).toEqual({ anchorPattern: '^page(.+)$', segments: [{ fromLabel: 'ii', pdfIndexOffset: 2, pagesPerSheet: 2 }, { fromLabel: '5', pdfIndexOffset: 3 }] });
    expect(sanitizePageMap(null)).toEqual(empty);
    expect(sanitizePageMap({ anchorPattern: '^p(\\d+)$', segments: [] }).anchorPattern).toBe('^p(\\d+)$');
  });
});

describe('anchor before a caret', () => {
  const anchors = [
    { label: '1', range: { from: 10, to: 20 } },
    { label: '2', range: { from: 50, to: 60 } },
  ];
  test('the last anchor that ends at or before the offset', () => {
    expect(anchorBefore(anchors, 5)).toBeNull();
    expect(anchorBefore(anchors, 10)).toBeNull();
    expect(anchorBefore(anchors, 20)?.label).toBe('1');
    expect(anchorBefore(anchors, 55)?.label).toBe('1');
    expect(anchorBefore(anchors, 60)?.label).toBe('2');
  });
});
