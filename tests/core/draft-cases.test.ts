/**
 * The 15 markup-preservation cases of plan_draft.md §5.5, on fixtures from the reference book where possible.
 * Every test checks the resulting markup, not only the text.
 */
import { describe, expect, test } from 'vitest';
import {
  applyChanges,
  deleteBackward,
  deleteSelection,
  insertText,
  mergeBlocks,
  openDocument,
  splitBlock,
  toggleFormat,
  type EditContext,
  type EditResult,
} from '../../src/core/index.js';
import { appliedBody, caret, ctxBody, ctxOf, fixture, select } from '../helpers.js';

/** Apply a result to a real document and return the source; also asserts only one local region changed. */
function applyReal(ctx: EditContext, res: EditResult): string {
  if (res.kind !== 'change') throw new Error(JSON.stringify(res));
  const out = applyChanges(ctx.source, res.changes);
  const from = Math.min(...res.changes.map((c) => c.from));
  const to = Math.max(...res.changes.map((c) => c.to));
  const tail = ctx.source.length - to;
  expect(out.slice(0, from)).toBe(ctx.source.slice(0, from));
  expect(out.slice(out.length - tail)).toBe(ctx.source.slice(to));
  return out;
}

function blockWith(ctx: EditContext, text: string): number {
  const b = ctx.projection.blocks.find((x) => x.text.includes(text));
  if (!b) throw new Error(`no block with "${text}"`);
  return b.index;
}

describe('plan_draft §5.5 cases', () => {
  test('1. editing plain text in a paragraph', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const bi = blockWith(ctx, 'On my mother’s side');
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'complete'), 'thorough'));
    expect(out).toContain('<p>On my mother’s side, I am a thorough New-England Yankee, coming from Phillipses, Places, &amp; Rathbones. . . .</p>');
  });

  test('2. replacing text inside an italic element (the draft example)', () => {
    const ctx = ctxBody('<p>Some <i>important</i> words.</p>');
    expect(appliedBody(ctx, insertText(ctx, select(ctx, 0, 'important'), 'very important'))).toBe('<p>Some <i>very important</i> words.</p>');
  });

  test('3. replacing text inside a bold element', () => {
    const ctx = ctxOf(fixture('xhtml/ErrataCorrected.xhtml'));
    const bi = blockWith(ctx, 'Nietzche');
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'Nietzche'), 'Nietzsche'));
    expect(out).toContain('of Kant, Schopenhauer, <b>Nietzsche</b> ⇒ Nietzsche</li>');
  });

  test('4. inserting text next to an existing formatted span', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const bi = blockWith(ctx, 'despite their genius');
    const after = applyReal(ctx, insertText(ctx, caret(ctx, bi, 'despite their'), '!'));
    expect(after).toContain('despite <i>their!</i> genius');
    const before = applyReal(ctx, insertText(ctx, caret(ctx, bi, 'despite |their'), 'all '));
    expect(before).toContain('despite all <i>their</i> genius');
  });

  test('5. deleting all text inside a formatting element leaves no empty element', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const bi = blockWith(ctx, 'despite their genius');
    const out = applyReal(ctx, deleteSelection(ctx, select(ctx, bi, 'their')));
    expect(out).toContain('yet despite  genius, <i>I</i> could not');
    expect(out).not.toMatch(/<i><\/i>/);
  });

  test('6. nested bold and italic', () => {
    const ctx = ctxBody('<p>a <b>bold <i>both</i> bold</b> c</p>');
    expect(appliedBody(ctx, insertText(ctx, select(ctx, 0, 'both'), 'BOTH'))).toBe('<p>a <b>bold <i>BOTH</i> bold</b> c</p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, 'both')))).toBe('<p>a <b>bold  bold</b> c</p>');
    expect(appliedBody(ctx, toggleFormat(ctx, select(ctx, 0, 'both'), 'italic'))).toBe('<p>a <b>bold both bold</b> c</p>');
  });

  test('7. adjacent formatting elements', () => {
    const ctx = ctxBody('<p><i>one</i><b>two</b></p>');
    expect(appliedBody(ctx, insertText(ctx, caret(ctx, 0, 'one'), 'X'))).toBe('<p><i>oneX</i><b>two</b></p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, 'net')))).toBe('<p><i>o</i><b>wo</b></p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, 'onetwo')))).toBe('<p></p>');
  });

  test('8. special XML characters and entities', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const bi = blockWith(ctx, 'whistling & humming');
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'whistling & humming'), 'humming <loudly> & whistling'));
    expect(out).toContain('forever humming &lt;loudly&gt; &amp; whistling in defiance');
    // Entities elsewhere in the paragraph are untouched.
    expect(out).toContain('exact in time &amp; tune, &amp; showed');
  });

  test('9. existing hyperlinks and anchors', () => {
    const ctx = ctxOf(fixture('xhtml/Section0019.xhtml'));
    const bi = blockWith(ctx, 'wearing ￼shockingly');
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'wearing ￼shockingly'), 'weighing heavily'));
    // The page anchor survives a replacement that covered it.
    expect(out).toContain('been weighing heavily<a id="page30"></a> on my');
    const ctx2 = ctxOf(fixture('xhtml/ErrataCorrected.xhtml'));
    const b2 = blockWith(ctx2, 'Page vii: Editorpha');
    const out2 = applyReal(ctx2, insertText(ctx2, caret(ctx2, b2, 'Page vii'), 'i'));
    expect(out2).toContain('<a href="Contents.xhtml#pagevii">Page vii</a>i: </span>');
  });

  test('10. footnote references', () => {
    const ctx = ctxOf(fixture('xhtml/Section0072.xhtml'));
    const bi = blockWith(ctx, 'sea of Bush');
    const before = ctx.source.match(/<a class="footnoteLink"[^>]*>[^<]*<\/a>/)![0];
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'sea of Bush'), 'ocean of Bush'));
    expect(out).toContain('ocean of Bush' + before);
    // The footnote itself and its back-link are unchanged.
    expect(out).toContain('<aside id="footnote-01" epub:type="footnote">\n    <p><a class="footnoteAnchor" href="#footnote-01-backlink">*</a> Mr. Bush');
  });

  test('11. paragraph boundaries: split and merge round-trip', () => {
    const ctx = ctxOf(fixture('xhtml/Section0001.xhtml'));
    const bi = blockWith(ctx, 'Awake me not');
    const split = splitBlock(ctx, caret(ctx, bi, 'Awake me not,'));
    const s1 = applyReal(ctx, split);
    expect(s1).toContain('<p>Awake me not,</p>\n      <p>for I would fain repose,</p>');
    const ctx2 = ctxOf(s1);
    const merged = applyChanges(s1, (mergeBlocks(ctx2, bi) as Extract<EditResult, { kind: 'change' }>).changes);
    expect(merged).toBe(ctx.source);
  });

  test('12. existing attributes and IDs are preserved', () => {
    const ctx = ctxOf(fixture('xhtml/Section0072.xhtml'));
    const bi = blockWith(ctx, 'Mr. Bush was one');
    const out = applyReal(ctx, insertText(ctx, select(ctx, bi, 'persistent'), 'faithful'));
    expect(out).toContain('<p><a class="footnoteAnchor" href="#footnote-01-backlink">*</a> Mr. Bush was one of Lovecraft’s most faithful revision clients.</p>');
    expect(out.match(/ id="/g)!.length).toBe(ctx.source.match(/ id="/g)!.length);
  });

  test('13. invalid XHTML source drafts are reported, not projected', () => {
    const src = fixture('xhtml/Section0002.xhtml').replace('<p class="letterSalutation">', '<p class="letterSalutation"><i>');
    const d = openDocument('x', src);
    expect(d.valid).toBe(false);
    expect(d.diagnostics[0]!.severity).toBe('error');
    expect(d.diagnostics[0]!.line).toBeGreaterThan(1);
  });

  test('14. multiple consecutive edits', () => {
    let ctx = ctxBody('<p>Some <i>important</i> words.</p>');
    const step = (f: (c: EditContext) => EditResult) => {
      const res = f(ctx);
      if (res.kind !== 'change') throw new Error(JSON.stringify(res));
      ctx = ctxOf(applyChanges(ctx.source, res.changes));
      return res;
    };
    let r = step((c) => insertText(c, caret(c, 0, 'important'), 'l'));
    r = step((c) => insertText(c, { anchor: r.caret, head: r.caret }, 'y'));
    r = step((c) => deleteBackward(c, { anchor: r.caret, head: r.caret }));
    r = step((c) => deleteBackward(c, { anchor: r.caret, head: r.caret }));
    step((c) => toggleFormat(c, select(c, 0, 'words'), 'bold'));
    step((c) => insertText(c, select(c, 0, 'Some'), 'Many'));
    expect(appliedBody(ctx, { kind: 'change', changes: [], caret: r.caret })).toBe('<p>Many <i>important</i> <b>words</b>.</p>');
  });

  test('15. opening an unchanged document changes nothing', () => {
    for (const name of ['Section0019', 'Section0072', 'ErrataCorrected', 'cover']) {
      const src = fixture(`xhtml/${name}.xhtml`);
      const d = openDocument(name, src);
      expect(d.valid).toBe(true);
      if (d.valid) expect(d.context.source).toBe(src);
    }
  });
});
