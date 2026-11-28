import { describe, expect, test } from 'vitest';
import {
  lintEmptyInline,
  lintEntities,
  lintPageAnchors,
  makePosition,
  pageLabelValue,
  parseXml,
  positionToSource,
  resolvePosition,
  sourceCandidates,
  sourceToPosition,
  type XDocument,
} from '../../src/core/index.js';
import { ctxBody, ctxOf, fixture, wrap } from '../helpers.js';

const doc = (body: string): XDocument => {
  const r = parseXml(wrap(body));
  if (!r.ok) throw new Error();
  return r.doc;
};

describe('lint (§7.8)', () => {
  test('empty and whitespace-only inline formatting elements', () => {
    const d = lintEmptyInline(doc('<p>a<i></i><b> </b><span class="x"/><a id="page3"></a><span id="k"></span><sup>1</sup></p>'));
    expect(d.map((x) => [x.code, x.params])).toEqual([
      ['lint/empty-inline', { element: 'i' }],
      ['lint/whitespace-inline', { element: 'b' }],
      ['lint/empty-inline', { element: 'span' }],
    ]);
    expect(d.map((x) => x.message)).toEqual(['Empty <i> element', 'Whitespace-only <b> element', 'Empty <span> element']);
  });

  test('the reference chapters have no empty inline elements', () => {
    for (const f of ['Section0019', 'Section0072', 'ErrataCorrected']) {
      const r = parseXml(fixture(`xhtml/${f}.xhtml`));
      expect(r.ok && lintEmptyInline(r.doc)).toEqual([]);
    }
  });

  test('undefined named entities, all occurrences, with exact positions', () => {
    const src = '<p>a&nbsp;b&amp;c&mdash;<!-- &copy; --></p>';
    const d = lintEntities(src);
    expect(d.map((x) => src.slice(x.from, x.to))).toEqual(['&nbsp;', '&mdash;']);
    expect(d.map((x) => [x.code, x.params])).toEqual([
      ['lint/undefined-entity', { name: 'nbsp' }],
      ['lint/undefined-entity', { name: 'mdash' }],
    ]);
    expect(d[0]!.column).toBe(5);
  });

  test('page anchors out of order or duplicated within the book', () => {
    const anchors = (labels: string[]) => labels.map((label, i) => ({ label, blockIndex: 0, offset: i, range: { from: i, to: i + 1 } }));
    const d = lintPageAnchors([
      { href: 'a.xhtml', source: 'xxxxxxxx', anchors: anchors(['vii', 'viii', '1', '2']) },
      { href: 'b.xhtml', source: 'xxxxxxxx', anchors: anchors(['4', '3', '4', 'ix']) },
    ]);
    expect(d.map((x) => [x.href, x.code, x.params, x.message])).toEqual([
      ['b.xhtml', 'lint/page-order', { label: '3', previous: '4' }, 'Page 3 comes after page 4'],
      ['b.xhtml', 'lint/page-duplicate', { label: '4', otherHref: 'b.xhtml' }, 'Page 4 already has an anchor (in b.xhtml)'],
    ]);
  });

  test('page label values', () => {
    expect(pageLabelValue('xxviii')).toEqual({ kind: 'roman', value: 28 });
    expect(pageLabelValue('xiv')).toEqual({ kind: 'roman', value: 14 });
    expect(pageLabelValue('30')).toEqual({ kind: 'arabic', value: 30 });
    expect(pageLabelValue('A3')).toBeNull();
  });
});

describe('logical positions (§5.5)', () => {
  test('a position maps to the source by affinity and back', () => {
    const ctx = ctxBody('<p>Some <i>important</i> words.</p>');
    const b = ctx.projection.blocks[0]!;
    const after = makePosition(ctx.href, b, 4 + 1 + 9, 'after'); // after "important"
    const before = { ...after, affinity: 'before' as const };
    expect(ctx.source.slice(positionToSource(ctx.projection, after)!).startsWith('</i> words')).toBe(true);
    expect(ctx.source.slice(positionToSource(ctx.projection, before)!).startsWith(' words')).toBe(true);
    const back = sourceToPosition(ctx.projection, ctx.href, positionToSource(ctx.projection, after)!)!;
    expect(back.offset).toBe(14);
  });

  test('candidate source offsets span the tag boundaries at a display position', () => {
    const ctx = ctxBody('<p>Some <i>important</i></p>');
    const r = sourceCandidates(ctx.projection.blocks[0]!, 5);
    expect(ctx.source.slice(r.from, r.to)).toBe('<i>');
  });

  test('positions survive re-parsing: resolved by id first, then by index', () => {
    const a = ctxBody('<p>x</p><p id="k">target</p>');
    const pos = makePosition(a.href, a.projection.blocks[1]!, 3);
    const b = ctxBody('<p>new</p><p>x</p><p id="k">target</p>');
    expect(resolvePosition(b.projection, pos)!.block.index).toBe(2);
    const noId = { ...pos, blockId: undefined };
    delete noId.blockId;
    expect(resolvePosition(b.projection, noId)!.block.index).toBe(1);
    expect(resolvePosition(b.projection, { ...noId, blockIndex: 99, offset: 99 })).toMatchObject({ offset: 6 });
  });

  test('a source offset outside any block maps to the next block', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const head = ctx.source.indexOf('<title>');
    expect(sourceToPosition(ctx.projection, ctx.href, head)).toMatchObject({ blockIndex: 0, offset: 0 });
    const inside = ctx.source.indexOf('shockingly');
    const p = sourceToPosition(ctx.projection, ctx.href, inside)!;
    const block = ctx.projection.blocks[p.blockIndex]!;
    expect([...block.text].slice(p.offset, p.offset + 10).join('')).toBe('shockingly');
  });
});
