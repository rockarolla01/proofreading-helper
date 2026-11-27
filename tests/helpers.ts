import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import {
  applyChanges,
  makePosition,
  openDocument,
  type EditContext,
  type EditResult,
  type Selection,
} from '../src/core/index.js';

export const HEAD = `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>

<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head>
  <title>t</title>
</head>
<body>
`;
export const TAIL = `
</body>
</html>
`;

/** A full document around a body fragment. */
export function wrap(body: string): string {
  return HEAD + body + TAIL;
}

export function unwrap(source: string): string {
  expect(source.startsWith(HEAD)).toBe(true);
  expect(source.endsWith(TAIL)).toBe(true);
  return source.slice(HEAD.length, source.length - TAIL.length);
}

export function ctxOf(source: string, href = 'Text/t.xhtml'): EditContext {
  const d = openDocument(href, source);
  if (!d.valid) throw new Error(`invalid fixture: ${d.diagnostics[0]?.message}`);
  return d.context;
}

export function ctxBody(body: string): EditContext {
  return ctxOf(wrap(body));
}

/** Display offset after the n-th occurrence of `needle` in block `bi` (marker `|` in needle marks the caret). */
export function offsetIn(ctx: EditContext, bi: number, needle: string): number {
  const block = ctx.projection.blocks[bi]!;
  const bar = needle.indexOf('|');
  const plain = needle.replace('|', '');
  const text = [...block.text].join('');
  const at = text.indexOf(plain);
  if (at < 0) throw new Error(`"${plain}" not in block ${bi}: "${text}"`);
  // Convert UTF-16 index to code-point offset.
  const cpBefore = [...text.slice(0, at)].length;
  return cpBefore + [...plain.slice(0, bar < 0 ? plain.length : bar)].length;
}

/** Collapsed selection at `needle` (`|` marks the caret; default: after the needle). */
export function caret(ctx: EditContext, bi: number, needle: string): Selection {
  const block = ctx.projection.blocks[bi]!;
  const p = makePosition(ctx.href, block, offsetIn(ctx, bi, needle));
  return { anchor: p, head: p };
}

export function caretAtOffset(ctx: EditContext, bi: number, offset: number): Selection {
  const p = makePosition(ctx.href, ctx.projection.blocks[bi]!, offset);
  return { anchor: p, head: p };
}

/** Select the first occurrence of `text` in block `bi`. */
export function select(ctx: EditContext, bi: number, text: string): Selection {
  const block = ctx.projection.blocks[bi]!;
  const from = offsetIn(ctx, bi, '|' + text);
  const to = from + [...text].length;
  return { anchor: makePosition(ctx.href, block, from), head: makePosition(ctx.href, block, to) };
}

export function selectRange(ctx: EditContext, bi: number, from: number, to: number): Selection {
  const block = ctx.projection.blocks[bi]!;
  return { anchor: makePosition(ctx.href, block, from), head: makePosition(ctx.href, block, to) };
}

/** Apply a change result and return the new source; fails the test on anything else. */
export function applied(ctx: EditContext, res: EditResult): string {
  if (res.kind !== 'change') throw new Error(`expected a change, got ${JSON.stringify(res)}`);
  return applyChanges(ctx.source, res.changes);
}

export function appliedBody(ctx: EditContext, res: EditResult): string {
  return unwrap(applied(ctx, res));
}

/** The caret of a change result as "text before|text after" within its block of the new document. */
export function caretText(ctx: EditContext, res: EditResult): string {
  if (res.kind !== 'change') throw new Error(`expected a change, got ${JSON.stringify(res)}`);
  const next = ctxOf(applyChanges(ctx.source, res.changes), ctx.href);
  const block = next.projection.blocks[res.caret.blockIndex]!;
  const chars = [...block.text];
  return chars.slice(0, res.caret.offset).join('') + '|' + chars.slice(res.caret.offset).join('');
}

export function next(ctx: EditContext, res: EditResult): EditContext {
  return ctxOf(applied(ctx, res), ctx.href);
}

const fixtureDir = fileURLToPath(new URL('./fixtures/', import.meta.url));

export function fixture(name: string): string {
  return readFileSync(fixtureDir + name, 'utf8');
}

export const FIXTURE_DIR = fixtureDir;
