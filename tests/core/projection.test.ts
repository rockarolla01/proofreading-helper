import { describe, expect, test } from 'vitest';
import { openDocument, project, parseXml, type Block, type EditContext } from '../../src/core/index.js';
import { ctxBody, ctxOf, fixture } from '../helpers.js';

const texts = (ctx: EditContext) => ctx.projection.blocks.map((b) => b.text);
const src = (ctx: EditContext, b: Block, i: number) => ctx.source.slice(b.units[i]!.from, b.units[i]!.to);

describe('blocks (§5.1)', () => {
  test('paragraph-like elements and leaf containers are blocks; containers with blocks are not', () => {
    const ctx = ctxBody('<div class="a"><h1>T</h1><p>one</p><div>leaf div</div><ul><li>item</li></ul></div><blockquote>q</blockquote>');
    expect(texts(ctx)).toEqual(['T', 'one', 'leaf div', 'item', 'q']);
    expect(ctx.projection.blocks.map((b) => b.tag)).toEqual(['h1', 'p', 'div', 'li', 'blockquote']);
  });

  test('text mixed with block children is a read-only fragment', () => {
    const ctx = ctxBody('<li><b>Reinhardt</b> Kleiner ⇒ Rheinhart\n  <p class="errataNote">Note.</p>\n</li>');
    const [frag, p] = ctx.projection.blocks;
    expect(frag!.kind).toBe('fragment');
    expect(frag!.editable).toBe(false);
    expect(frag!.readOnly).toEqual({ code: 'readonly/mixed', params: {} });
    expect(frag!.text).toBe('Reinhardt Kleiner ⇒ Rheinhart');
    expect(p!.editable).toBe(true);
  });

  test('a page anchor directly in <body> is a read-only fragment, not text', () => {
    const ctx = ctxOf(fixture('xhtml/Section0009.xhtml'));
    const b0 = ctx.projection.blocks[0]!;
    expect(b0.kind).toBe('fragment');
    expect(b0.readOnly).toEqual({ code: 'readonly/outside-paragraph', params: {} });
    expect(ctx.projection.pageAnchors[0]!.label).toBe('17');
  });

  test('<head> is ignored; block identity carries the id', () => {
    const ctx = ctxBody('<p id="x1">a</p><p>b</p>');
    expect(ctx.projection.blocks[0]!.id).toBe('x1');
    expect(ctx.projection.blocks[1]!.id).toBeUndefined();
    expect(texts(ctx)).not.toContain('t'); // the <title>
  });

  test('pre and CDATA are read-only', () => {
    const ctx = ctxBody('<pre>  a  b</pre><p><![CDATA[x]]></p>');
    expect(ctx.projection.blocks.map((b) => b.editable)).toEqual([false, false]);
  });
});

describe('inline runs and atomic elements (§5.2)', () => {
  test('page anchor in a paragraph is one atomic marker', () => {
    const ctx = ctxBody('<p>wearing <a id="page30"></a>shockingly</p>');
    const b = ctx.projection.blocks[0]!;
    expect(b.text).toBe('wearing ￼shockingly');
    const atom = b.units[8]!;
    expect(atom.kind).toBe('atom');
    if (atom.kind === 'atom') expect(atom.atom).toEqual({ type: 'page', label: '30', id: 'page30' });
    expect(ctx.projection.pageAnchors).toEqual([{ label: '30', id: 'page30', blockIndex: 0, offset: 8, range: { from: atom.from, to: atom.to } }]);
  });

  test('roman page anchors, epub:type pagebreak, plain anchors, br, images', () => {
    const ctx = ctxBody(
      '<p><a id="pagexxviii"></a>a<span epub:type="pagebreak" id="pg5" title="5"/>b<a id="note1"/>c<br/>d<img src="../Images/x.jpg" alt=""/></p>',
    );
    const atoms = ctx.projection.blocks[0]!.units.flatMap((u) => (u.kind === 'atom' ? [u.atom] : []));
    expect(atoms).toEqual([
      { type: 'page', label: 'xxviii', id: 'pagexxviii' },
      { type: 'page', label: '5', id: 'pg5' },
      { type: 'anchor', label: 'note1', id: 'note1' },
      { type: 'br', label: 'br' },
      { type: 'image', label: 'x.jpg' },
    ]);
  });

  test('configurable page-anchor pattern', () => {
    const r = parseXml('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>a<a id="p12"/>b</p></body></html>');
    if (!r.ok) throw new Error();
    expect(project(r.doc).pageAnchors).toEqual([]);
    expect(project(r.doc, { pageAnchorPattern: /^p(\d+)$/ }).pageAnchors[0]!.label).toBe('12');
  });

  test('links, formatting and footnote references keep their text editable', () => {
    const ctx = ctxOf(fixture('xhtml/Section0072.xhtml'));
    const b = ctx.projection.blocks.find((x) => x.text.includes('fresh sea of Bush'))!;
    expect(b.editable).toBe(true);
    expect(b.text).toMatch(/Bush\*/); // the noteref link text
  });

  test('comments and processing instructions are hidden', () => {
    const ctx = ctxBody('<p>a<!-- x -->b<?pi y?>c</p>');
    expect(texts(ctx)).toEqual(['abc']);
  });

  test('svg in the cover page is an atomic image', () => {
    const ctx = ctxOf(fixture('xhtml/cover.xhtml'));
    const atoms = ctx.projection.blocks.flatMap((b) => b.units.filter((u) => u.kind === 'atom'));
    expect(atoms.length).toBe(1);
  });
});

describe('whitespace (§5.3) and offset maps (§5.4)', () => {
  test('whitespace runs collapse to one space mapped to the whole run', () => {
    const ctx = ctxBody('<p>\n  a  \n\t b \n</p>');
    const b = ctx.projection.blocks[0]!;
    expect(b.text).toBe('a b');
    expect(src(ctx, b, 1)).toBe('  \n\t ');
  });

  test('whitespace across inline tags collapses into the first run', () => {
    const ctx = ctxBody('<p>word <i> next</i></p>');
    const b = ctx.projection.blocks[0]!;
    expect(b.text).toBe('word next');
    const sp = b.units[4]!;
    expect(sp.kind).toBe('space');
    if (sp.kind === 'space') expect(sp.extra).toHaveLength(1);
  });

  test('NBSP, soft hyphen and zero-width space are not collapsed', () => {
    const ctx = ctxBody('<p>a&#160;&#160;b­​c</p>');
    expect(texts(ctx)).toEqual(['a  b­​c']);
  });

  test('an entity maps one displayed character to the whole reference', () => {
    const ctx = ctxBody('<p>a &amp; b</p>');
    const b = ctx.projection.blocks[0]!;
    expect(b.text).toBe('a & b');
    expect(src(ctx, b, 2)).toBe('&amp;');
  });

  test('astral characters are one displayed character', () => {
    const ctx = ctxBody('<p>a\u{1F600}b</p>');
    const b = ctx.projection.blocks[0]!;
    expect(b.units).toHaveLength(3);
    expect(src(ctx, b, 1)).toBe('\u{1F600}');
  });

  test('whitespace after <br/> is not displayed', () => {
    const ctx = ctxBody('<p>a<br/>\n  b</p>');
    expect(texts(ctx)).toEqual(['a￼b']);
  });

  test('every unit maps back to source that decodes to its display text (real chapter)', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    for (const b of ctx.projection.blocks) {
      for (const u of b.units) {
        const s = ctx.source.slice(u.from, u.to);
        if (u.kind === 'space') expect(s.trim()).toBe('');
        else if (u.kind === 'char') expect(u.isRef ? s.startsWith('&') : s === u.text).toBe(true);
      }
    }
    expect(ctx.projection.pageAnchors.map((a) => a.label)).toEqual(['30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47'].slice(0, ctx.projection.pageAnchors.length));
  });
});

describe('documents', () => {
  test('invalid source returns diagnostics only', () => {
    const d = openDocument('x', '<p>a&nbsp;b</p>');
    expect(d.valid).toBe(false);
    expect(d.diagnostics).toHaveLength(1);
    expect(d.diagnostics[0]!.code).toBe('lint/undefined-entity');
  });
});
