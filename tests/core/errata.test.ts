import { describe, expect, test } from 'vitest';
import {
  erratumTextAt,
  errataText,
  errataXhtml,
  relativeHref,
  sanitizeErrata,
  sortErrata,
  type Erratum,
  type ErrataWords,
} from '../../src/core/index.js';
import { ctxBody } from '../helpers.js';

const HREF = 'Text/t.xhtml';

/** The errata text of the selection between `[` and `]` in `body` (or at `|` for an empty one). */
function at(body: string) {
  const plain = body.replace(/[[\]|]/g, '');
  const ctx = ctxBody(plain);
  const base = ctx.source.indexOf(plain);
  const strip = (s: string) => s.replace(/[[\]|]/g, '').length;
  const caret = body.indexOf('|');
  const [from, to] = caret >= 0 ? [strip(body.slice(0, caret)), strip(body.slice(0, caret))] : [strip(body.slice(0, body.indexOf('['))), strip(body.slice(0, body.indexOf(']')))];
  const r = erratumTextAt(ctx.projection, HREF, base + from, base + to);
  return { r, ctx, base };
}

describe('errata: the text of a selection', () => {
  test('a selected word, with context on both sides', () => {
    const { r } = at('<p>one two over past [granduer] and the rest of it</p>');
    expect(r).toMatchObject({ original: 'granduer', before: 'two over past ', after: ' and the rest' });
    expect(r!.start).toMatchObject({ blockIndex: 0, offset: 18 });
    expect(r!.end).toMatchObject({ blockIndex: 0, offset: 26 });
  });

  test('an empty selection takes the word at the caret; off a word there is none', () => {
    expect(at('<p>the stately Cast|illian pronunciation</p>').r?.original).toBe('Castillian');
    expect(at('<p>one , |, two</p>').r).toBeNull();
  });

  test('several words across markup; spaces and page markers at the edges are left out', () => {
    const { r } = at('<p>a[ <i>snowy</i>-white, <a id="page30"></a>]ape-lie</p>');
    expect(r?.original).toBe('snowy-white,');
    expect(r?.after).toBe(' ape-lie');
  });

  test('a page marker inside the selection is not text', () => {
    expect(at('<p>[sho<a id="page30"></a>ckingly]</p>').r?.original).toBe('shockingly');
  });

  test('the source offset of the first character is where the page is looked up', () => {
    const { r, ctx, base } = at('<p>x &amp; [<b>y</b>]</p>');
    expect(ctx.source.slice(r!.sourceFrom, r!.sourceFrom + 1)).toBe('y');
    expect(r!.sourceFrom).toBeGreaterThan(base);
  });

  test('a selection across paragraphs joins them with a space', () => {
    const { r } = at('<p>end of [one</p>\n<p>start] of two</p>');
    expect(r).toMatchObject({ original: 'one start', before: 'end of ', after: ' of two' });
    expect(r!.start.blockIndex).toBe(0);
    expect(r!.end.blockIndex).toBe(1);
  });

  test('context keeps the spacing next to the text, and its punctuation', () => {
    expect(at('<p>planet [Venus]! Even the obtuse intellect</p>').r).toMatchObject({ before: 'planet ', after: '! Even the' });
    expect(at('<p>“[Quoted]”</p>').r).toMatchObject({ before: '“', after: '”' });
  });

  test('only spaces selected: nothing', () => {
    expect(at('<p>one[ ]two</p>').r).toBeNull();
  });
});

const entry = (over: Partial<Erratum>): Erratum => ({
  id: 'x',
  href: 'Text/a.xhtml',
  start: { href: 'Text/a.xhtml', blockIndex: 0, offset: 0, affinity: 'before' },
  end: { href: 'Text/a.xhtml', blockIndex: 0, offset: 1, affinity: 'after' },
  page: '',
  original: 'w',
  before: '',
  after: '',
  correction: 'v',
  note: '',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('errata: the stored list', () => {
  test('bad entries and repeated ids are dropped; missing fields get defaults', () => {
    const good = entry({ id: 'a' });
    const list = sanitizeErrata([good, { ...good }, { id: 'b' }, null, { ...good, id: 'c', start: { blockIndex: -1, offset: 0 } }, { ...good, id: 'd', note: 5, pageAnchor: { href: 'x' } }]);
    expect(list.map((e) => e.id)).toEqual(['a', 'd']);
    expect(list[1]!.note).toBe('');
    expect(list[1]!.pageAnchor).toBeUndefined();
    expect(sanitizeErrata('nope')).toEqual([]);
  });

  test('sorted in book order: spine, then position', () => {
    const pos = (blockIndex: number, offset: number) => ({ href: '', blockIndex, offset, affinity: 'before' as const });
    const list = [
      entry({ id: '1', href: 'Text/b.xhtml', start: pos(0, 0) }),
      entry({ id: '2', href: 'Text/a.xhtml', start: pos(2, 5) }),
      entry({ id: '3', href: 'Text/a.xhtml', start: pos(2, 1) }),
      entry({ id: '4', href: 'Text/zz.xhtml', start: pos(0, 0) }),
      entry({ id: '5', href: 'Text/a.xhtml', start: pos(0, 9) }),
    ];
    expect(sortErrata(list, ['Text/a.xhtml', 'Text/b.xhtml']).map((e) => e.id)).toEqual(['5', '3', '2', '1', '4']);
  });
});

describe('errata: export', () => {
  const words: ErrataWords = { page: (l) => `Page ${l}`, group: (h) => (h === 'Text/a.xhtml' ? 'Letter 3' : 'Contents & more') };
  const list = [
    entry({ id: '1', page: '8', pageAnchor: { href: 'Text/a.xhtml', id: 'page8' }, before: 'over past ', original: 'granduer', correction: 'grandeur' }),
    entry({ id: '2', page: '9', original: 'Castillian', after: ' pronunciation', correction: 'Castilian', note: 'as in <b>' }),
    entry({ id: '3', href: 'Text/b.xhtml', original: 'a & b', correction: 'a and b' }),
  ];

  test('plain text, grouped by document', () => {
    expect(errataText(list, words)).toBe(
      ['Letter 3', 'Page 8: over past [granduer] ⇒ grandeur', 'Page 9: [Castillian] pronunciation ⇒ Castilian (as in <b>)', '', 'Contents & more', '[a & b] ⇒ a and b'].join('\n'),
    );
  });

  test('XHTML in the errata pages’ markup, escaped, with relative links', () => {
    const x = errataXhtml(list, words, 'Text/Errata.xhtml');
    expect(x).toContain('<p class="errataHeader">Letter 3</p>');
    expect(x).toContain('<li><span class="errataPage"><a href="a.xhtml#page8">Page 8</a>: </span>over past <b>granduer</b> ⇒ grandeur</li>');
    expect(x).toContain('<li><span class="errataPage">Page 9: </span><b>Castillian</b> pronunciation ⇒ Castilian (<i>as in &lt;b&gt;</i>)</li>');
    expect(x).toContain('<p class="errataHeader">Contents &amp; more</p>');
    expect(x).toContain('<li><b>a &amp; b</b> ⇒ a and b</li>');
    expect(x.match(/<div class="errataGroup">/g)).toHaveLength(2);
    expect(x.match(/<\/div>/g)).toHaveLength(2);
  });

  test('relative hrefs', () => {
    expect(relativeHref('Text/Errata.xhtml', 'Text/a.xhtml')).toBe('a.xhtml');
    expect(relativeHref('Text/Errata.xhtml', 'Other/a.xhtml')).toBe('../Other/a.xhtml');
    expect(relativeHref('Errata.xhtml', 'Text/a.xhtml')).toBe('Text/a.xhtml');
  });
});
