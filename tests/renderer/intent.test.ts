/**
 * The visual editor's input planning (src/renderer/visual/intent.ts): a person's sequence of keys → source.
 * Simulates typing as the editor does it: each input is planned against the current text, the caret and the
 * pending state carry over to the next one.
 */
import { describe, expect, test } from 'vitest';
import { applyChanges, makePosition, type EditContext, type NewTags, type Selection } from '../../src/core/index.js';
import { plan, type Intent, type Pending } from '../../src/renderer/visual/intent.js';
import { matchPdfKey, matchShortcut, shortcutKey } from '../../src/renderer/visual/keys.js';
import { caret, ctxBody, ctxOf, select, unwrap } from '../helpers.js';

interface Typist {
  ctx: EditContext;
  sel: Selection;
  pending: Pending | null;
  notes: string[];
}

function start(body: string, needle: string, bi = 0): Typist {
  const ctx = ctxBody(body);
  return { ctx, sel: caret(ctx, bi, needle), pending: null, notes: [] };
}

function input(t: Typist, intent: Intent, confirmed = false, tags?: NewTags): Typist {
  const out = plan(t.ctx, t.sel, intent, t.pending, confirmed, tags);
  if (out.kind === 'pending') {
    const c = out.caret ?? (out.pending?.space ? out.pending.at : null);
    return { ...t, pending: out.pending, sel: c ? { anchor: c, head: c } : t.sel };
  }
  const r = out.result;
  switch (r.kind) {
    case 'change': {
      const ctx = ctxOf(applyChanges(t.ctx.source, r.changes), t.ctx.href);
      let sel = r.selection ?? { anchor: r.caret, head: r.caret };
      if (out.pending?.space) sel = { anchor: out.pending.at, head: out.pending.at };
      return { ctx, sel, pending: out.pending, notes: t.notes };
    }
    case 'select':
      return { ...t, sel: r.selection };
    case 'confirm':
      return { ...t, notes: [...t.notes, `confirm ${r.code}`] };
    case 'refuse':
      return { ...t, notes: [...t.notes, `refuse ${r.code}`] };
  }
}

/** Type characters one by one, like the keyboard does. */
function type(t: Typist, text: string): Typist {
  for (const ch of text) t = input(t, { type: 'insert', text: ch });
  return t;
}

const body = (t: Typist) => unwrap(t.ctx.source);

/** The person moved the caret away and to `needle` (the editor drops pending state on a move). */
function moveTo(t: Typist, needle: string, bi = 0): Typist {
  return { ...t, sel: caret(t.ctx, bi, needle), pending: null };
}

describe('typing next to spaces never writes invisible whitespace', () => {
  test('a space typed before a space steps over it; the next word goes between', () => {
    const t = type(start('<p>Dear Sir:</p>', 'Dear'), ' old');
    expect(body(t)).toBe('<p>Dear old Sir:</p>');
  });

  test('a space typed after a space changes nothing', () => {
    const t = type(start('<p>Dear Sir:</p>', 'Dear '), '  ');
    expect(body(t)).toBe('<p>Dear Sir:</p>');
  });

  test('a word deleted between two spaces is retyped between them', () => {
    let t = start('<p>Dear ol Sir:</p>', 'Dear ol');
    t = input(t, { type: 'deleteBackward', granularity: 'word' });
    expect(body(t)).toBe('<p>Dear  Sir:</p>');
    t = type(t, 'dear');
    expect(body(t)).toBe('<p>Dear dear Sir:</p>');
  });

  test('a one-letter word deleted with Backspace and retyped', () => {
    let t = start('<p>word a next</p>', 'word a');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    t = type(t, 'an');
    expect(body(t)).toBe('<p>word an next</p>');
  });

  test('after the caret moves away, the deletion point is forgotten (rule 2 again)', () => {
    let t = start('<p>Dear ol Sir:</p>', 'Dear ol');
    t = input(t, { type: 'deleteBackward', granularity: 'word' });
    t = moveTo(t, 'Dear ');
    t = type(t, 'x');
    expect(body(t)).toBe('<p>Dear  xSir:</p>');
  });

  test('Backspace after a stepped-over space steps back', () => {
    let t = type(start('<p>Dear Sir:</p>', 'Dear'), ' ');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    t = type(t, 's');
    expect(body(t)).toBe('<p>Dears Sir:</p>');
  });

  test('a leading space at the start of a block is not written', () => {
    const t = type(start('<p>word</p>', '|word'), ' x');
    expect(body(t)).toBe('<p>xword</p>');
  });
});

describe('the space held at the end of a block (§7.1, D16)', () => {
  test('is sent with the next text', () => {
    const t = type(start('<p>\n  word\n</p>', 'word'), ' x');
    expect(body(t)).toBe('<p>\n  word x\n</p>');
  });

  test('Backspace takes it back without touching the source', () => {
    let t = type(start('<p>word</p>', 'word'), ' ');
    expect(t.pending?.space).toBe(true);
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    t = type(t, 's');
    expect(body(t)).toBe('<p>words</p>');
  });

  test('pasted text with a trailing space holds the space', () => {
    let t = input(start('<p>word</p>', 'word'), { type: 'paste', text: ' and ' });
    expect(body(t)).toBe('<p>word and</p>');
    t = type(t, 'x');
    expect(body(t)).toBe('<p>word and x</p>');
  });
});

describe('pending marks (§7.1 rule 6)', () => {
  test('Ctrl+I at a collapsed caret: the next text is italic', () => {
    let t = input(start('<p>plain text</p>', 'plain'), { type: 'toggle', mark: 'italic' });
    expect(t.pending?.marks).toEqual({ italic: true });
    t = type(t, 'ly');
    expect(body(t)).toBe('<p>plain<i>ly</i> text</p>');
  });

  test('Ctrl+I at the end of italic: the next text is not italic', () => {
    let t = input(start('<p><i>italic</i> text</p>', 'italic'), { type: 'toggle', mark: 'italic' });
    expect(t.pending?.marks).toEqual({ italic: false });
    t = type(t, 'x');
    expect(body(t)).toBe('<p><i>italic</i>x text</p>');
  });

  test('Ctrl+I / Ctrl+B with the caret inside italic / bold removes that markup', () => {
    let t = input(start('<p>a <i>very good</i> <strong>day</strong></p>', 'a ve'), { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p>a very good <strong>day</strong></p>');
    expect(t.pending).toBeNull();
    t = moveTo(t, 'good d');
    t = input(t, { type: 'toggle', mark: 'bold' });
    expect(body(t)).toBe('<p>a very good day</p>');
    // The caret stayed put: text typed next goes there, unformatted.
    t = type(t, 'x');
    expect(body(t)).toBe('<p>a very good dxay</p>');
  });

  test('inside italic within a bold: only the italic goes', () => {
    const t = input(start('<p><b>one <i>two</i> three</b></p>', 'one t'), { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p><b>one two three</b></p>');
  });

  test('Ctrl+I / Ctrl+B with the caret inside a word formats that word', () => {
    let t = input(start('<p>the ship Beagle sailed</p>', 'the ship Bea'), { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p>the ship <i>Beagle</i> sailed</p>');
    expect(t.pending).toBeNull();
    // The caret stayed put, now inside the italic: pressing it again takes the italic away.
    t = input(t, { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p>the ship Beagle sailed</p>');
    t = input(t, { type: 'toggle', mark: 'bold' }, false, { italic: 'i', bold: 'strong' });
    expect(body(t)).toBe('<p>the ship <strong>Beagle</strong> sailed</p>');
  });

  test('a word ends at a hyphen; apostrophes are part of it', () => {
    let t = input(start('<p>a well-known fact</p>', 'a well-kn'), { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p>a well-<i>known</i> fact</p>');
    t = input(start("<p>we don't know</p>", 'we do'), { type: 'toggle', mark: 'bold' });
    expect(body(t)).toBe("<p>we <b>don't</b> know</p>");
  });

  test('a partly italic word: its plain parts become italic too', () => {
    const t = input(start('<p>un<i>believ</i>able</p>', 'u'), { type: 'toggle', mark: 'italic' });
    expect(body(t)).toBe('<p><i>un</i><i>believ</i><i>able</i></p>');
  });

  test('at the edge of a word the next text is formatted, as before', () => {
    let t = input(start('<p>plain text</p>', 'plain '), { type: 'toggle', mark: 'italic' });
    expect(t.pending?.marks).toEqual({ italic: true });
    t = type(t, 'x');
    expect(body(t)).toBe('<p>plain <i>x</i>text</p>');
  });

  test('pressing it twice cancels it; a caret move drops it', () => {
    let t = input(start('<p>plain text</p>', 'plain'), { type: 'toggle', mark: 'bold' });
    t = input(t, { type: 'toggle', mark: 'bold' });
    expect(t.pending?.marks).toEqual({});
    t = input(t, { type: 'toggle', mark: 'bold' });
    t = moveTo(t, 'plain ');
    t = type(t, 'x');
    expect(body(t)).toBe('<p>plain xtext</p>');
  });

  test('Ctrl+B on a selection wraps it', () => {
    const ctx = ctxBody('<p>plain text</p>');
    const t = input({ ctx, sel: select(ctx, 0, 'text'), pending: null, notes: [] }, { type: 'toggle', mark: 'bold' });
    expect(body(t)).toBe('<p>plain <b>text</b></p>');
  });

  test('the project setting <em> / <strong> is used on a selection and for the pending mark', () => {
    const tags: NewTags = { italic: 'em', bold: 'strong' };
    const ctx = ctxBody('<p>plain text</p>');
    let t = input({ ctx, sel: select(ctx, 0, 'text'), pending: null, notes: [] }, { type: 'toggle', mark: 'bold' }, false, tags);
    expect(body(t)).toBe('<p>plain <strong>text</strong></p>');
    t = moveTo(t, 'plain');
    t = input(t, { type: 'toggle', mark: 'italic' }, false, tags);
    for (const ch of 'ly') t = input(t, { type: 'insert', text: ch }, false, tags);
    expect(body(t)).toBe('<p>plain<em>ly</em> <strong>text</strong></p>');
  });
});

describe('structure', () => {
  test('Enter splits, Backspace at the start merges back to the same bytes', () => {
    const source = '<p>one two</p>';
    let t = input(start(source, 'one '), { type: 'split' });
    expect(body(t)).toBe('<p>one</p>\n<p>two</p>');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    expect(body(t)).toBe(source);
  });

  test('a merge that drops attributes asks first', () => {
    let t = start('<p>one</p>\n<p class="x">two</p>', 'one');
    t = input(t, { type: 'deleteForward', granularity: 'char' });
    expect(t.notes).toEqual(['confirm confirm/merge-drops']);
    t = input(t, { type: 'deleteForward', granularity: 'char' }, true);
    expect(body(t)).toBe('<p>one two</p>');
  });

  test('multi-paragraph paste is refused before line breaks become spaces', () => {
    const t = input(start('<p>word</p>', 'word'), { type: 'paste', text: 'a\n\nb' });
    expect(t.notes).toEqual(['refuse edit/multi-paragraph-paste']);
    expect(input(start('<p>word</p>', '|word'), { type: 'paste', text: 'a\nb ' }).ctx.source).toContain('<p>a b word</p>');
  });

  test('a page marker is selected first, then refused', () => {
    let t = start('<p>wearing <a id="page30"></a>shockingly</p>', '￼');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    expect([t.sel.anchor.offset, t.sel.head.offset]).toEqual([8, 9]);
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    expect(t.notes).toEqual(['refuse edit/anchor']);
  });

  test('read-only blocks refuse typing', () => {
    const ctx = ctxBody('<pre>code</pre>');
    const p = makePosition(ctx.href, ctx.projection.blocks[0]!, 1);
    const t = input({ ctx, sel: { anchor: p, head: p }, pending: null, notes: [] }, { type: 'insert', text: 'x' });
    expect(t.notes).toEqual(['refuse readonly/pre']);
  });
});

describe('shortcuts are layout-independent (§3.3, D12)', () => {
  const key = (k: string, code: string, mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({
    key: k,
    code,
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...mods,
  });

  test('Latin layouts use the typed letter; others the physical key', () => {
    expect(shortcutKey({ key: 'z', code: 'KeyY' })).toBe('z'); // German QWERTZ: Ctrl+Z is the Y key
    expect(shortcutKey({ key: 'я', code: 'KeyZ' })).toBe('z'); // Russian
    expect(matchShortcut(key('я', 'KeyZ'))).toBe('undo');
    expect(matchShortcut(key('н', 'KeyY'))).toBe('redo');
    expect(matchShortcut(key('Я', 'KeyZ', { shiftKey: true }))).toBe('redo');
    expect(matchShortcut(key('ш', 'KeyI'))).toBe('italic');
    expect(matchShortcut(key('и', 'KeyB'))).toBe('bold');
    expect(matchShortcut(key('д', 'KeyL'))).toBe('toggleLayout');
    expect(matchShortcut(key('ы', 'KeyS'))).toBe('save');
    expect(matchShortcut(key('Ы', 'KeyS', { shiftKey: true }))).toBe('saveAll');
    expect(matchShortcut(key('у', 'KeyE'))).toBe('addErratum');
    expect(matchShortcut(key('ь', 'KeyM'))).toBe('unmarkMisprint');
    expect(matchShortcut(key(',', 'Comma'))).toBe('projectSettings');
    expect(matchShortcut(key('б', 'Comma'))).toBe('projectSettings');
    expect(matchShortcut(key('E', 'KeyE', { shiftKey: true }))).toBe('errataList');
  });

  test('view and navigation keys', () => {
    expect(matchShortcut(key('ArrowUp', 'ArrowUp'))).toBe('previousParagraph');
    expect(matchShortcut(key('ArrowDown', 'ArrowDown'))).toBe('nextParagraph');
    expect(matchShortcut(key('=', 'Equal'))).toBe('scaleUp');
    expect(matchShortcut(key('+', 'Equal', { shiftKey: true }))).toBe('scaleUp');
    expect(matchShortcut(key('-', 'Minus'))).toBe('scaleDown');
    expect(matchShortcut(key('0', 'Digit0'))).toBe('scaleReset');
    expect(matchShortcut(key('*', 'Digit8', { shiftKey: true }))).toBe('toggleInvisibles');
    expect(matchShortcut(key('8', 'Digit8', { shiftKey: true }))).toBe('toggleInvisibles');
  });

  test('not shortcuts: no Ctrl, or with Alt (AltGr on Windows is Ctrl+Alt)', () => {
    expect(matchShortcut(key('z', 'KeyZ', { ctrlKey: false }))).toBeNull();
    expect(matchShortcut(key('z', 'KeyZ', { altKey: true }))).toBeNull();
    expect(matchShortcut(key('x', 'KeyX'))).toBeNull();
  });
});

describe('PDF keys work from the editors, with any layout (§9)', () => {
  const k = (key: string, code: string, mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; altGraph: boolean }> = {}) => ({
    key,
    code,
    ctrlKey: false,
    shiftKey: false,
    altKey: true,
    metaKey: false,
    ...mods,
  });

  test('Alt keys scroll, page and adjust the step', () => {
    expect(matchPdfKey(k('ArrowUp', 'ArrowUp'))).toBe('stepUp');
    expect(matchPdfKey(k('ArrowDown', 'ArrowDown'))).toBe('stepDown');
    expect(matchPdfKey(k('PageUp', 'PageUp'))).toBe('previousPage');
    expect(matchPdfKey(k('PageDown', 'PageDown'))).toBe('nextPage');
    expect(matchPdfKey(k('Home', 'Home'))).toBe('firstPage');
    expect(matchPdfKey(k('End', 'End'))).toBe('lastPage');
    // Russian layout: the bracket keys type х and ъ.
    expect(matchPdfKey(k('х', 'BracketLeft'))).toBe('stepSmaller');
    expect(matchPdfKey(k('ъ', 'BracketRight'))).toBe('stepLarger');
    expect(matchPdfKey(k('ArrowUp', 'ArrowUp', { shiftKey: true }))).toBeNull();
    expect(matchPdfKey(k('ArrowUp', 'ArrowUp', { altKey: false }))).toBeNull();
  });

  test('Ctrl+Alt zoom keys; not with AltGr, which types a character', () => {
    expect(matchPdfKey(k('=', 'Equal', { ctrlKey: true }))).toBe('zoomIn');
    expect(matchPdfKey(k('-', 'Minus', { ctrlKey: true }))).toBe('zoomOut');
    expect(matchPdfKey(k('0', 'Digit0', { ctrlKey: true }))).toBe('fitWidth');
    expect(matchPdfKey(k('}', 'Digit0', { ctrlKey: true, altGraph: true }))).toBeNull();
  });

  test('Ctrl+J, also on the Russian layout; editor shortcuts are not PDF keys', () => {
    expect(matchPdfKey(k('j', 'KeyJ', { ctrlKey: true, altKey: false }))).toBe('toCaret');
    expect(matchPdfKey(k('о', 'KeyJ', { ctrlKey: true, altKey: false }))).toBe('toCaret');
    expect(matchPdfKey(k('z', 'KeyZ', { ctrlKey: true, altKey: false }))).toBeNull();
    expect(matchShortcut(k('j', 'KeyJ', { ctrlKey: true, altKey: false }))).toBeNull();
  });
});

describe('deletions never leave hidden whitespace at the edge of a block', () => {
  test('deleting the last word after a space takes the space and holds it', () => {
    let t = start('<p>Lovecraft. x</p>', 'x');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    expect(body(t)).toBe('<p>Lovecraft.</p>');
    expect(t.pending?.space).toBe(true);
    // Typing goes on after the held space; Backspace removes it.
    expect(body(type(t, 'y'))).toBe('<p>Lovecraft. y</p>');
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    t = input(t, { type: 'deleteBackward', granularity: 'char' });
    expect(body(t)).toBe('<p>Lovecraft</p>');
  });

  test('deleting the first word before a space takes the space', () => {
    const t = input(start('<p>x word</p>', '|x'), { type: 'deleteForward', granularity: 'char' });
    expect(body(t)).toBe('<p>word</p>');
  });

  test('pretty-printed source whitespace is left alone', () => {
    const t = input(start('<p>\n  a b\n</p>', 'a b'), { type: 'deleteBackward', granularity: 'char' });
    expect(body(t)).toBe('<p>\n  a\n</p>');
  });
});
