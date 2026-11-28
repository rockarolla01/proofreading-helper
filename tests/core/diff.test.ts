import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { diffHunks, lineDiff, type DiffLine } from '../../src/core/diff.js';

const join = (lines: DiffLine[], drop: DiffLine['kind']) =>
  lines
    .filter((l) => l.kind !== drop)
    .map((l) => l.text)
    .join('\n');

describe('lineDiff', () => {
  test('marks added and removed lines; CR stays part of the line', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(lineDiff('a\r\nb', 'a\nb').map((l) => l.kind)).toEqual(['removed', 'added', 'same']);
    expect(lineDiff('x', 'x')).toEqual([{ kind: 'same', text: 'x' }]);
  });

  test('property: both sides can be rebuilt from the diff', () => {
    const lines = fc.array(fc.constantFrom('a', 'b', 'c', '', 'd\r'), { maxLength: 12 }).map((l) => l.join('\n'));
    fc.assert(
      fc.property(lines, lines, (a, b) => {
        const d = lineDiff(a, b);
        expect(join(d, 'added')).toBe(a);
        expect(join(d, 'removed')).toBe(b);
      }),
    );
  });
});

describe('diffHunks', () => {
  test('keeps context lines around changes and counts the skipped ones', () => {
    const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const b = a.replace('l3', 'L3').replace('l15', 'L15');
    const h = diffHunks(lineDiff(a, b), 1);
    expect(h.map((x) => [x.skipped, x.lines.map((l) => (l.kind === 'same' ? ' ' : l.kind === 'added' ? '+' : '-') + l.text)])).toEqual([
      [2, [' l2', '-l3', '+L3', ' l4']],
      [9, [' l14', '-l15', '+L15', ' l16']],
    ]);
    expect(diffHunks(lineDiff(a, a))).toEqual([]);
  });
});
