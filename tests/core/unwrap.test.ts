import { describe, expect, test } from 'vitest';
import { makePosition, unwrapClass } from '../../src/core/index.js';
import { appliedBody, caret, caretText, ctxBody, select } from '../helpers.js';

const C = 'ocrCheck';

describe('remove the mark of a possible misprint', () => {
  test('caret inside the word: the bare span is unwrapped, the caret stays', () => {
    const ctx = ctxBody(`<p>a <span class="${C}">wrod</span> b</p>`);
    const res = unwrapClass(ctx, caret(ctx, 0, 'wr'), C);
    expect(appliedBody(ctx, res)).toBe('<p>a wrod b</p>');
    expect(caretText(ctx, res)).toBe('a wr|od b');
  });

  test('caret at either edge of the word counts', () => {
    const body = `<p>a <span class="${C}">wrod</span> b</p>`;
    const ctx = ctxBody(body);
    expect(appliedBody(ctx, unwrapClass(ctx, caret(ctx, 0, 'a '), C))).toBe('<p>a wrod b</p>');
    expect(appliedBody(ctx, unwrapClass(ctx, caret(ctx, 0, 'wrod'), C))).toBe('<p>a wrod b</p>');
  });

  test('a selection touching part of a mark removes the whole mark, and every mark it touches', () => {
    const ctx = ctxBody(`<p><span class="${C}">one</span> two <span class="${C}">three</span> four</p>`);
    const res = unwrapClass(ctx, select(ctx, 0, 'ne two th'), C);
    expect(appliedBody(ctx, res)).toBe('<p>one two three four</p>');
    expect(res.kind === 'change' && res.selection).toBeTruthy();
  });

  test('a selection across paragraphs', () => {
    const ctx = ctxBody(`<p>x <span class="${C}">one</span></p><p><span class="${C}">two</span> y <span class="${C}">three</span></p>`);
    const sel = { anchor: makePosition(ctx.href, ctx.projection.blocks[0]!, 0), head: makePosition(ctx.href, ctx.projection.blocks[1]!, 5) };
    expect(appliedBody(ctx, unwrapClass(ctx, sel, C))).toBe(`<p>x one</p><p>two y <span class="${C}">three</span></p>`);
  });

  test('other elements keep their tags and other classes; an id is kept', () => {
    const ctx = ctxBody(`<p><i class="${C}">a</i> <span class="x ${C} y">b</span> <span id="n" class="${C}">c</span></p>`);
    const sel = select(ctx, 0, 'a b c');
    expect(appliedBody(ctx, unwrapClass(ctx, sel, C))).toBe('<p><i>a</i> <span class="x y">b</span> <span id="n">c</span></p>');
  });

  test('nested marks and formatting inside the mark', () => {
    const ctx = ctxBody(`<p><span class="${C}">a <i>b</i> <span class="${C}">c</span></span></p>`);
    expect(appliedBody(ctx, unwrapClass(ctx, caret(ctx, 0, 'a b c'), C))).toBe('<p>a <i>b</i> c</p>');
  });

  test('another class is not touched; nothing marked is refused', () => {
    const ctx = ctxBody('<p>a <span class="other">b</span></p>');
    const res = unwrapClass(ctx, select(ctx, 0, 'a b'), C);
    expect(res).toMatchObject({ kind: 'refuse', code: 'edit/no-misprint', params: { className: C } });
  });
});
