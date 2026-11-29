/**
 * One named test per rule in ARCHITECTURE §7. Each asserts the exact output markup and the caret.
 */
import { describe, expect, test } from 'vitest';
import {
  deleteBackward,
  deleteForward,
  deleteSelection,
  insertText,
  mergeBlocks,
  pastePlainText,
  splitBlock,
  toggleFormat,
  type NewTags,
} from '../../src/core/index.js';
import { appliedBody, caret, caretAtOffset, caretText, ctxBody, next, select, selectRange } from '../helpers.js';

function type(body: string, needle: string, text: string, bi = 0) {
  const ctx = ctxBody(body);
  const res = insertText(ctx, caret(ctx, bi, needle), text);
  return { body: appliedBody(ctx, res), caret: caretText(ctx, res) };
}

describe('§7.1 insertion point at a boundary', () => {
  test('rule 1: replacing a selection inserts at the start of the first selected run, inside its elements', () => {
    const ctx = ctxBody('<p>Some <i>important</i> words.</p>');
    const res = insertText(ctx, select(ctx, 0, 'important'), 'very important');
    expect(appliedBody(ctx, res)).toBe('<p>Some <i>very important</i> words.</p>');
    expect(caretText(ctx, res)).toBe('Some very important| words.');
  });

  test('rule 1: a selection across a tag boundary keeps the tags and inserts in the first run', () => {
    const ctx = ctxBody('<p>ab<i>cd</i>ef</p>');
    const res = insertText(ctx, select(ctx, 0, 'bcde'), 'X');
    expect(appliedBody(ctx, res)).toBe('<p>aXf</p>');
  });

  test('rule 2: collapsed caret inherits from the left', () => {
    expect(type('<p><i>word</i> next</p>', 'word', 's')).toEqual({ body: '<p><i>words</i> next</p>', caret: 'words| next' });
  });

  test('rule 2: caret before a formatted word stays outside it', () => {
    expect(type('<p>Some <i>important</i></p>', 'Some ', 'x').body).toBe('<p>Some x<i>important</i></p>');
  });

  test('rule 2: at the end of a block, typed text goes before hidden trailing whitespace', () => {
    expect(type('<p>\n  word\n</p>', 'word', 's')).toEqual({ body: '<p>\n  words\n</p>', caret: 'words|' });
    // A space typed at the end is held by the visual editor and sent with the next text.
    expect(type('<p>word</p>', 'word', ' x').body).toBe('<p>word x</p>');
  });

  test('rule 2: after a space made of several collapsed runs, text goes after the last run', () => {
    expect(type('<p>word <i> next</i></p>', 'word ', 'x').body).toBe('<p>word <i> xnext</i></p>');
    expect(type('<p><b>z</b> <sup></sup> w</p>', 'z ', 'x')).toEqual({ body: '<p><b>z</b> <sup></sup> xw</p>', caret: 'z x|w' });
  });

  test('rule 3: typing after a link does not extend it', () => {
    expect(type('<p>see <a href="x.xhtml">link</a> here</p>', 'link', 's').body).toBe('<p>see <a href="x.xhtml">link</a>s here</p>');
  });

  test('rule 3: typing after a link nested in italics stays italic but outside the link', () => {
    expect(type('<p><i><a href="x">link</a></i> y</p>', 'link', 's').body).toBe('<p><i><a href="x">link</a>s</i> y</p>');
  });

  test('rule 3: typing strictly inside a link extends its text', () => {
    expect(type('<p><a href="x">lnk</a></p>', 'l|nk', 'i').body).toBe('<p><a href="x">link</a></p>');
  });

  test('rule 4: caret after a page marker inserts right after the anchor', () => {
    expect(type('<p>wearing <a id="page30"></a>shockingly</p>', 'wearing ￼', 'x')).toEqual({
      body: '<p>wearing <a id="page30"></a>xshockingly</p>',
      caret: 'wearing ￼x|shockingly',
    });
  });

  test('rule 4: caret before a page marker inserts at the end of the run on the left', () => {
    const ctx = ctxBody('<p>wearing<a id="page30"></a>shockingly</p>');
    const res = insertText(ctx, caret(ctx, 0, 'wearing'), 'x');
    expect(appliedBody(ctx, res)).toBe('<p>wearingx<a id="page30"></a>shockingly</p>');
  });

  test('rule 4: after <br/> the text goes after the element, at its level', () => {
    expect(type('<p><i>a<br/></i>b</p>', 'a￼', 'x').body).toBe('<p><i>a<br/>x</i>b</p>');
  });

  test('rule 5: start of block inserts at the start of the first text run, inside its elements', () => {
    expect(type('<p>\n  <i>word</i> next</p>', '|word', 'x').body).toBe('<p>\n  <i>xword</i> next</p>');
  });

  test('rule 5: start of block does not enter a link', () => {
    expect(type('<p><a href="x">link</a> y</p>', '|link', 'x').body).toBe('<p>x<a href="x">link</a> y</p>');
  });

  test('rule 5: start of block before a page anchor inserts before the anchor', () => {
    expect(type('<p><a id="page28"></a>. . .</p>', '|￼', 'x').body).toBe('<p>x<a id="page28"></a>. . .</p>');
  });

  test('rule 5: typing into an empty block', () => {
    expect(type('<p></p>', '', 'x').body).toBe('<p>x</p>');
  });

  test('rule 6: pending italic wraps the next insertion', () => {
    const ctx = ctxBody('<p>a b</p>');
    const res = insertText(ctx, caret(ctx, 0, 'a '), 'new', { marks: { italic: true } });
    expect(appliedBody(ctx, res)).toBe('<p>a <i>new</i>b</p>');
    expect(caretText(ctx, res)).toBe('a new|b');
  });

  test('rule 6: a pending mark uses the configured element (<em>, <strong>)', () => {
    const ctx = ctxBody('<p>a b</p>');
    const tags = { italic: 'em', bold: 'strong' } as const;
    const res = insertText(ctx, caret(ctx, 0, 'a '), 'new', { marks: { italic: true, bold: true }, tags });
    expect(appliedBody(ctx, res)).toBe('<p>a <strong><em>new</em></strong>b</p>');
  });

  test('rule 6: pending "not bold" splits the insertion out of the bold element', () => {
    const ctx = ctxBody('<p><b>bold</b></p>');
    const res = insertText(ctx, caret(ctx, 0, 'bo'), 'X', { marks: { bold: false } });
    expect(appliedBody(ctx, res)).toBe('<p><b>bo</b>X<b>ld</b></p>');
  });

  test('rule 2a: a deletion reports where it happened; text typed there goes between the two runs', () => {
    const ctx = ctxBody('<p>Dear ol Sir</p>');
    const del = deleteBackward(ctx, caret(ctx, 0, 'Dear ol'), 'word');
    expect(appliedBody(ctx, del)).toBe('<p>Dear  Sir</p>');
    if (del.kind !== 'change') throw new Error('no change');
    const after = next(ctx, del);
    expect(del.insertAt).toBe(after.source.indexOf('  Sir') + 1);
    const at = { anchor: del.caret, head: del.caret };
    // Without the hint, rule 2 puts the text after all the whitespace.
    expect(appliedBody(after, insertText(after, at, 'an'))).toBe('<p>Dear  anSir</p>');
    expect(appliedBody(after, insertText(after, at, 'an', { at: del.insertAt! }))).toBe('<p>Dear an Sir</p>');
  });

  test('rule 2a: the start of the run is accepted too (a space typed before a space)', () => {
    const ctx = ctxBody('<p>Dear Sir</p>');
    const sel = caret(ctx, 0, 'Dear ');
    expect(appliedBody(ctx, insertText(ctx, sel, ' old', { at: ctx.source.indexOf(' Sir') }))).toBe('<p>Dear old Sir</p>');
  });

  test('rule 2a: a hint outside the whitespace left of the caret is ignored', () => {
    const ctx = ctxBody('<p>Dear Sir</p>');
    const sel = caret(ctx, 0, 'Dear S');
    expect(appliedBody(ctx, insertText(ctx, sel, 'x', { at: ctx.source.indexOf(' Sir') }))).toBe('<p>Dear Sxir</p>');
  });

  test('typed text is escaped; NBSP becomes &#160;', () => {
    expect(type('<p>a</p>', 'a', ' <&>  ').body).toBe('<p>a &lt;&amp;&gt; &#160;</p>');
  });
});

describe('§7.2 deletion', () => {
  test('deletion inside one run removes the source range of the displayed characters', () => {
    const ctx = ctxBody('<p>abc</p>');
    const res = deleteBackward(ctx, caret(ctx, 0, 'ab'));
    expect(appliedBody(ctx, res)).toBe('<p>ac</p>');
    expect(caretText(ctx, res)).toBe('a|c');
  });

  test('an entity is deleted whole', () => {
    const ctx = ctxBody('<p>a &amp; b</p>');
    expect(appliedBody(ctx, deleteForward(ctx, caret(ctx, 0, 'a ')))).toBe('<p>a  b</p>');
  });

  test('a collapsed whitespace run is deleted whole (with whitespace that collapsed into it)', () => {
    const ctx = ctxBody('<p>a \n  <i> b</i></p>');
    const res = deleteBackward(ctx, caret(ctx, 0, 'a '));
    expect(appliedBody(ctx, res)).toBe('<p>a<i>b</i></p>');
  });

  test('deletion across inline boundaries removes text in each run; tags stay', () => {
    const ctx = ctxBody('<p>ab<i>cd</i><b>ef</b>g</p>');
    const res = deleteSelection(ctx, select(ctx, 0, 'bcde'));
    expect(appliedBody(ctx, res)).toBe('<p>a<b>f</b>g</p>');
    expect(caretText(ctx, res)).toBe('a|fg');
  });

  test('cleanup: an emptied formatting element is removed with its tags', () => {
    const ctx = ctxBody('<p>x <i>word</i> y</p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, 'word')))).toBe('<p>x  y</p>');
  });

  test('cleanup cascades through nested formatting', () => {
    const ctx = ctxBody('<p>x<b><i>w</i></b>y</p>');
    expect(appliedBody(ctx, deleteBackward(ctx, caret(ctx, 0, 'xw')))).toBe('<p>xy</p>');
  });

  test('cleanup: an element left with only whitespace is unwrapped, keeping the space', () => {
    const ctx = ctxBody('<p>a<i>word </i>b</p>');
    const res = deleteSelection(ctx, select(ctx, 0, 'word'));
    expect(appliedBody(ctx, res)).toBe('<p>a b</p>');
  });

  test('cleanup never removes sup, sub or span with a class (they stay empty, lint warns)', () => {
    for (const [el, expected] of [
      ['<sup>1</sup>', '<sup></sup>'],
      ['<sub>1</sub>', '<sub></sub>'],
      ['<span class="errataPage">1</span>', '<span class="errataPage"></span>'],
    ] as const) {
      const ctx = ctxBody(`<p>x${el}y</p>`);
      expect(appliedBody(ctx, deleteForward(ctx, caret(ctx, 0, 'x')))).toBe(`<p>x${expected}y</p>`);
    }
  });

  test('a deletion that would empty a link or an element with an id is refused', () => {
    const link = ctxBody('<p>Bush<a class="footnoteLink" epub:type="noteref" id="b" href="#f">*</a> work</p>');
    expect(deleteForward(link, caret(link, 0, 'Bush'))).toMatchObject({ kind: 'refuse', code: 'edit/empty-link' });
    expect(deleteSelection(link, select(link, 0, 'h* w')).kind).toBe('refuse');
    const withId = ctxBody('<p>x<i id="k">1</i>y</p>');
    expect(deleteForward(withId, caret(withId, 0, 'x'))).toMatchObject({ kind: 'refuse', code: 'edit/empty-id-element', params: { element: 'i' } });
    // Replacing the link text keeps it non-empty: allowed.
    expect(appliedBody(link, insertText(link, select(link, 0, '*'), '†'))).toBe('<p>Bush<a class="footnoteLink" epub:type="noteref" id="b" href="#f">†</a> work</p>');
  });

  test('cleanup removes <i class="x"> and attribute-less <span>', () => {
    const ctx = ctxBody('<p>x<i class="c">1</i><span>2</span>y</p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, '12')))).toBe('<p>xy</p>');
  });

  test('pre-existing empty elements are left alone', () => {
    const ctx = ctxBody('<p>a<i></i>bc</p>');
    expect(appliedBody(ctx, deleteForward(ctx, caret(ctx, 0, 'ab')))).toBe('<p>a<i></i>b</p>');
  });

  test('Backspace next to an atomic marker selects it first; a second press deletes a <br/>', () => {
    const ctx = ctxBody('<p>a<br/>b</p>');
    const first = deleteBackward(ctx, caret(ctx, 0, 'a￼'));
    expect(first.kind).toBe('select');
    if (first.kind !== 'select') return;
    expect([first.selection.anchor.offset, first.selection.head.offset]).toEqual([1, 2]);
    expect(appliedBody(ctx, deleteBackward(ctx, first.selection))).toBe('<p>ab</p>');
  });

  test('page anchors and id anchors cannot be deleted from the visual editor', () => {
    const ctx = ctxBody('<p>a<a id="page30"></a>b<a id="x"/>c</p>');
    expect(deleteSelection(ctx, selectRange(ctx, 0, 1, 2))).toMatchObject({ kind: 'refuse', code: 'edit/anchor' });
    expect(deleteSelection(ctx, selectRange(ctx, 0, 3, 4))).toMatchObject({ kind: 'refuse', code: 'edit/anchor' });
  });

  test('a range deletion keeps the markers inside it', () => {
    const ctx = ctxBody('<p>ab<a id="page30"></a>cd</p>');
    expect(appliedBody(ctx, deleteSelection(ctx, select(ctx, 0, 'b￼c')))).toBe('<p>a<a id="page30"></a>d</p>');
  });

  test('a selection spanning several blocks is refused', () => {
    const ctx = ctxBody('<p>ab</p><p>cd</p>');
    const sel = { anchor: caret(ctx, 0, 'a').anchor, head: caret(ctx, 1, 'c').head };
    expect(deleteSelection(ctx, sel)).toMatchObject({ kind: 'refuse', code: 'edit/cross-block' });
    expect(insertText(ctx, sel, 'x').kind).toBe('refuse');
  });

  test('word deletion backward and forward', () => {
    const ctx = ctxBody('<p>one two three</p>');
    expect(appliedBody(ctx, deleteBackward(ctx, caret(ctx, 0, 'one two '), 'word'))).toBe('<p>one three</p>');
    expect(appliedBody(ctx, deleteForward(ctx, caret(ctx, 0, 'one |two'), 'word'))).toBe('<p>one three</p>');
  });

  test('read-only blocks refuse edits', () => {
    const ctx = ctxBody('<pre>x</pre>');
    expect(deleteBackward(ctx, caret(ctx, 0, 'x'))).toMatchObject({ kind: 'refuse', code: 'readonly/pre' });
  });
});

describe('§7.3 bold / italic toggle on a selection', () => {
  const toggle = (body: string, text: string, mark: 'italic' | 'bold' = 'italic', tags?: NewTags) => {
    const ctx = ctxBody(body);
    return appliedBody(ctx, toggleFormat(ctx, select(ctx, 0, text), mark, tags));
  };
  const EM_STRONG: NewTags = { italic: 'em', bold: 'strong' };

  test('add: wraps the selection in <i>', () => {
    expect(toggle('<p>a word b</p>', 'word')).toBe('<p>a <i>word</i> b</p>');
  });

  test('add: wraps maximal sibling runs separately so no tag crosses another', () => {
    expect(toggle('<p>xy<b>zw</b></p>', 'yz')).toBe('<p>x<i>y</i><b><i>z</i>w</b></p>');
  });

  test('add: a wholly selected element is wrapped as a whole', () => {
    expect(toggle('<p>a <b>bold</b> c</p>', 'a bold c')).toBe('<p><i>a <b>bold</b> c</i></p>');
  });

  test('add: already-italic parts are not wrapped again', () => {
    expect(toggle('<p>a <i>b</i> c</p>', 'a b c')).toBe('<p><i>a</i> <i>b</i> <i>c</i></p>');
  });

  test('add: spaces at the edges of the selection or of a run stay outside the new element', () => {
    expect(toggle('<p>19. TO RHEINHART</p>', ' TO ')).toBe('<p>19. <i>TO</i> RHEINHART</p>');
    expect(toggle('<p>x <em>y</em> <strong>z</strong> w</p>', 'x y z')).toBe('<p><i>x</i> <em>y</em> <i><strong>z</strong></i> w</p>');
  });

  test('remove: a part that holds only whitespace counts as empty (no whitespace-only element is left)', () => {
    expect(toggle('<p>19.<i> T</i>O</p>', 'T')).toBe('<p>19. TO</p>');
  });

  test('add bold uses <b>', () => {
    expect(toggle('<p>a word b</p>', 'word', 'bold')).toBe('<p>a <b>word</b> b</p>');
  });

  test('add: new wrappers use the configured element (project setting <em> / <strong>)', () => {
    expect(toggle('<p>a word b</p>', 'word', 'italic', EM_STRONG)).toBe('<p>a <em>word</em> b</p>');
    expect(toggle('<p>a word b</p>', 'word', 'bold', EM_STRONG)).toBe('<p>a <strong>word</strong> b</p>');
    // Existing <i> still counts as italic: not wrapped again, and removed as before.
    expect(toggle('<p>a <i>b</i> c</p>', 'a b c', 'italic', EM_STRONG)).toBe('<p><em>a</em> <i>b</i> <em>c</em></p>');
    expect(toggle('<p>a <i>word</i> b</p>', 'word', 'italic', EM_STRONG)).toBe('<p>a word b</p>');
  });

  test('remove: whole element content → unwrap', () => {
    expect(toggle('<p>a <i>word</i> b</p>', 'word')).toBe('<p>a word b</p>');
  });

  test('remove: <em> and <strong> count as italic and bold', () => {
    expect(toggle('<p><em>x</em><strong>y</strong></p>', 'x')).toBe('<p>x<strong>y</strong></p>');
    expect(toggle('<p><em>x</em><strong>y</strong></p>', 'y', 'bold')).toBe('<p><em>x</em>y</p>');
  });

  test('remove: partial → split; copies keep attributes except id', () => {
    expect(toggle('<p><i class="c" id="k">abc</i></p>', 'b')).toBe('<p><i class="c" id="k">a</i>b<i class="c">c</i></p>');
  });

  test('remove at the start of the element keeps the original tag (and its id) on the remaining part', () => {
    expect(toggle('<p><i id="k">abc</i></p>', 'a')).toBe('<p>a<i id="k">bc</i></p>');
  });

  test('remove: split through a nested element without leaving empty elements', () => {
    expect(toggle('<p><i>a<b>bc</b></i></p>', 'b')).toBe('<p><i>a</i><b>b</b><i><b>c</b></i></p>');
  });

  test('remove across two italic elements', () => {
    expect(toggle('<p><i>ab</i> <i>cd</i></p>', 'b c')).toBe('<p><i>a</i>b c<i>d</i></p>');
  });

  test('the display text and selection are unchanged', () => {
    const ctx = ctxBody('<p>a word b</p>');
    const res = toggleFormat(ctx, select(ctx, 0, 'word'), 'italic');
    expect(res.kind === 'change' && [res.selection!.anchor.offset, res.selection!.head.offset]).toEqual([2, 6]);
  });

  test('a selection without text, or across blocks, is refused', () => {
    const ctx = ctxBody('<p>a<br/>b</p><p>c</p>');
    expect(toggleFormat(ctx, selectRange(ctx, 0, 1, 2), 'italic').kind).toBe('refuse');
    expect(toggleFormat(ctx, { anchor: caret(ctx, 0, 'a').anchor, head: caret(ctx, 1, 'c').head }, 'italic').kind).toBe('refuse');
  });
});

describe('§7.4 escaping and paste', () => {
  test('paste is plain text; line breaks become spaces', () => {
    const ctx = ctxBody('<p>ab</p>');
    expect(appliedBody(ctx, pastePlainText(ctx, caret(ctx, 0, 'a'), 'x\r\ny & z\n'))).toBe('<p>ax y &amp; z b</p>');
  });

  test('multi-paragraph paste is refused', () => {
    const ctx = ctxBody('<p>ab</p>');
    expect(pastePlainText(ctx, caret(ctx, 0, 'a'), 'one\n\ntwo')).toMatchObject({ kind: 'refuse', code: 'edit/multi-paragraph-paste' });
  });

  test('characters not allowed in XML are dropped', () => {
    const ctx = ctxBody('<p>ab</p>');
    expect(appliedBody(ctx, insertText(ctx, caret(ctx, 0, 'a'), 'x\u0001y'))).toBe('<p>axyb</p>');
  });
});

describe('§7.5 merge blocks', () => {
  test('Backspace at the start of a block merges it into the previous sibling with the same tag', () => {
    const ctx = ctxBody('<p>first</p>\n    <p>second</p>');
    const res = deleteBackward(ctx, caret(ctx, 1, '|second'));
    expect(appliedBody(ctx, res)).toBe('<p>first second</p>');
    expect(caretText(ctx, res)).toBe('first |second');
  });

  test('Delete at the end of a block merges the next one; existing whitespace means no extra space', () => {
    const ctx = ctxBody('<p>first </p><p>second</p>');
    expect(appliedBody(ctx, deleteForward(ctx, caret(ctx, 0, 'first')))).toBe('<p>first second</p>');
  });

  test('whitespace inside a tag is not mistaken for text whitespace', () => {
    const ctx = ctxBody('<p>a</p><p><span class="x">b</span></p>');
    expect(appliedBody(ctx, mergeBlocks(ctx, 0))).toBe('<p>a <span class="x">b</span></p>');
  });

  test('inline elements at the junction are left as they are', () => {
    const ctx = ctxBody('<p><i>a</i></p>\n<p><i>b</i></p>');
    expect(appliedBody(ctx, mergeBlocks(ctx, 0))).toBe('<p><i>a</i> <i>b</i></p>');
  });

  test('different attributes need confirmation listing exactly what is dropped', () => {
    const ctx = ctxBody('<p class="a">x</p><p class="b" id="k">y</p>');
    expect(mergeBlocks(ctx, 0)).toEqual({
      kind: 'confirm',
      code: 'confirm/merge-drops',
      params: { attributes: 'class="b", id="k"' },
      message: 'Merging drops class="b", id="k" from the second paragraph.',
      dropped: [
        { name: 'class', value: 'b' },
        { name: 'id', value: 'k' },
      ],
    });
    expect(appliedBody(ctx, mergeBlocks(ctx, 0, true))).toBe('<p class="a">x y</p>');
  });

  test('same attributes merge without confirmation', () => {
    const ctx = ctxBody('<p class="a">x</p><p class="a">y</p>');
    expect(mergeBlocks(ctx, 0).kind).toBe('change');
  });

  test('different tags or non-sibling blocks are refused', () => {
    expect(mergeBlocks(ctxBody('<h1>x</h1><p>y</p>'), 0).kind).toBe('refuse');
    expect(mergeBlocks(ctxBody('<div><p>x</p></div><p>y</p>'), 0).kind).toBe('refuse');
    expect(mergeBlocks(ctxBody('<p>x</p><!-- c --><p>y</p>'), 0).kind).toBe('refuse');
  });
});

describe('§7.6 split block', () => {
  test('Enter splits the block, copying leading whitespace and attributes minus id', () => {
    const ctx = ctxBody('<div>\n    <p class="c" id="k">one two</p>\n</div>');
    const res = splitBlock(ctx, caret(ctx, 0, 'one|'));
    expect(appliedBody(ctx, res)).toBe('<div>\n    <p class="c" id="k">one</p>\n    <p class="c">two</p>\n</div>');
    expect(res.kind === 'change' && [res.caret.blockIndex, res.caret.offset]).toEqual([1, 0]);
  });

  test('open inline elements are closed and reopened (minus id)', () => {
    const ctx = ctxBody('<p>a <i id="q">bc de</i> f</p>');
    expect(appliedBody(ctx, splitBlock(ctx, caret(ctx, 0, 'bc|')))).toBe('<p>a <i id="q">bc</i></p>\n<p><i>de</i> f</p>');
  });

  test('an inline element is not reopened when the caret is at its end, nor left empty at its start', () => {
    const ctx = ctxBody('<p>a <i>b</i> c</p>');
    expect(appliedBody(ctx, splitBlock(ctx, caret(ctx, 0, 'a b')))).toBe('<p>a <i>b</i></p>\n<p>c</p>');
    const ctx2 = ctxBody('<p>a<i>b</i></p>');
    expect(appliedBody(ctx2, splitBlock(ctx2, caret(ctx2, 0, 'a')))).toBe('<p>a</p>\n<p><i>b</i></p>');
  });

  test('split before a page anchor keeps the anchor at the start of the new paragraph', () => {
    const ctx = ctxBody('<p>wearing <a id="page30"></a>shockingly</p>');
    expect(appliedBody(ctx, splitBlock(ctx, caret(ctx, 0, 'wearing ')))).toBe('<p>wearing</p>\n<p><a id="page30"></a>shockingly</p>');
  });

  test('Enter at the very start or end creates no empty paragraph', () => {
    const ctx = ctxBody('<p>ab</p>');
    expect(splitBlock(ctx, caretAtOffset(ctx, 0, 0))).toMatchObject({ kind: 'refuse', code: 'edit/empty-paragraph' });
    expect(splitBlock(ctx, caretAtOffset(ctx, 0, 2)).kind).toBe('refuse');
  });

  test('table cells and captions are not split', () => {
    const ctx = ctxBody('<table><tr><td>ab</td></tr></table>');
    expect(splitBlock(ctx, caret(ctx, 0, 'a')).kind).toBe('refuse');
  });
});
