/** Model and step function for the property tests (see property.test.ts). */
import fc from 'fast-check';
import { expect } from 'vitest';
import {
  applyChanges,
  deleteBackward,
  deleteSelection,
  insertText,
  makePosition,
  mergeBlocks,
  openDocument,
  splitBlock,
  toggleFormat,
  type Block,
  type EditContext,
  type EditResult,
} from '../../src/core/index.js';
import { ctxBody } from '../helpers.js';

export const BODY = `  <div class="textBody">
    <div class="letterHeadingsBlock">
      <h1 class="letterTitle">19. TO RHEINHART KLEINER</h1>
      <p class="letterHeading">598 Angell St.<br/>Providence, R. I.<br/>December 8, 1914</p>
      <p class="letterSalutation">My dear Kleiner:—</p>
    </div>
    <p>wearing <a id="page30"></a>shockingly on my <i>always</i> sensitive &amp; <b>nervous <i>system</i></b>. My “career” extended</p>
    <p>Just now I am taking a breathing spell before plunging into a fresh sea of Bush<a class="footnoteLink" epub:type="noteref" role="doc-noteref" id="footnote-01-backlink" href="#footnote-01">*</a> work.</p>
    <p>a&#160;b <i>c</i><i>d</i> <span class="errataPage"><a href="Contents.xhtml#pagevii">Page vii</a>: </span><b>Editorpha</b> ⇒ Etidorpha</p>
    <p class="noIndent">x <em>y</em> <strong>z</strong> <sup>1</sup> <span>w</span></p>
    <p>one</p>
    <p>two</p>
  </div>
  <aside id="footnote-01" epub:type="footnote">
    <p><a class="footnoteAnchor" href="#footnote-01-backlink">*</a> Mr. Bush was one of Lovecraft’s most persistent revision clients.</p>
  </aside>`;

export type Op =
  | { op: 'insert'; block: number; a: number; b: number; text: string }
  | { op: 'delete'; block: number; a: number; b: number }
  | { op: 'backspace'; block: number; a: number }
  | { op: 'toggle'; block: number; a: number; b: number; mark: 'italic' | 'bold' }
  | { op: 'split'; block: number; a: number }
  | { op: 'merge'; block: number };

const word = fc.stringMatching(/^[a-zé&<>’]{1,4}$/);
const textArb = fc.oneof(word, fc.tuple(word, word).map(([x, y]) => `${x} ${y}`));
const nat = fc.nat({ max: 1000 });
export const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ op: fc.constant('insert' as const), block: nat, a: nat, b: nat, text: textArb }),
  fc.record({ op: fc.constant('delete' as const), block: nat, a: nat, b: nat }),
  fc.record({ op: fc.constant('backspace' as const), block: nat, a: nat }),
  fc.record({ op: fc.constant('toggle' as const), block: nat, a: nat, b: nat, mark: fc.constantFrom('italic' as const, 'bold' as const) }),
  fc.record({ op: fc.constant('split' as const), block: nat, a: nat }),
  fc.record({ op: fc.constant('merge' as const), block: nat }),
);

/** Display model: one entry per unit. */
type M = { t: 'c'; ch: string } | { t: 's' } | { t: 'atom'; br: boolean };

function model(b: Block): M[] {
  return b.units.map((u) => (u.kind === 'space' ? { t: 's' } : u.kind === 'atom' ? { t: 'atom', br: u.atom.type === 'br' } : { t: 'c', ch: u.text }));
}

/** What the projection does to whitespace: no leading/trailing/double spaces, none after <br/>. */
function normalize(m: M[]): M[] {
  const out: M[] = [];
  for (const x of m) {
    const prev = out[out.length - 1];
    if (x.t === 's' && (!prev || prev.t === 's' || (prev.t === 'atom' && prev.br))) continue;
    out.push(x);
  }
  while (out.length && out[out.length - 1]!.t === 's') out.pop();
  return out;
}

function textModel(text: string): M[] {
  return [...text].map((ch) => (ch === ' ' ? { t: 's' } : { t: 'c', ch }));
}

const REMOVABLE_EMPTY = /<(i|em|b|strong|u|small)( class="[^"]*")?>\s*<\/\1>|<span>\s*<\/span>/g;
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const ids = (s: string) => (s.match(/ id="[^"]*"/g) ?? []).sort();

function editable(ctx: EditContext): Block[] {
  return ctx.projection.blocks.filter((b) => b.editable && b.kind === 'leaf');
}

export function step(ctx: EditContext, op: Op): EditContext {
  const blocks = editable(ctx);
  const block = blocks[op.block % blocks.length]!;
  const n = block.units.length;
  const pos = (o: number) => makePosition(ctx.href, block, o % (n + 1));
  const before = ctx.projection.blocks.map(model);
  let res: EditResult;
  let expectBlocks: ((after: M[][]) => void) | null = null;
  let span = { from: block.range.from, to: block.range.to };

  switch (op.op) {
    case 'insert': {
      const a = Math.min(op.a % (n + 1), op.b % (n + 1));
      const b = Math.max(op.a % (n + 1), op.b % (n + 1));
      res = insertText(ctx, { anchor: pos(a), head: pos(b) }, op.text);
      const m = model(block);
      const kept = m.slice(a, b).filter((x) => x.t === 'atom');
      expectBlocks = (after) => expect(after[block.index]).toEqual(normalize([...m.slice(0, a), ...textModel(op.text), ...kept, ...m.slice(b)]));
      // Rule 1 puts the text before kept markers only when the selection starts with text.
      if (kept.length && block.units[a]?.kind === 'atom') expectBlocks = null;
      break;
    }
    case 'delete': {
      const a = Math.min(op.a % (n + 1), op.b % (n + 1));
      const b = Math.max(op.a % (n + 1), op.b % (n + 1));
      if (b - a === 1 && block.units[a]!.kind === 'atom') return ctx; // explicit marker deletion: not a random op
      res = deleteSelection(ctx, { anchor: pos(a), head: pos(b) });
      const m = model(block);
      expectBlocks = (after) => expect(after[block.index]).toEqual(normalize([...m.slice(0, a), ...m.slice(a, b).filter((x) => x.t === 'atom'), ...m.slice(b)]));
      break;
    }
    case 'backspace': {
      const a = op.a % (n + 1);
      res = deleteBackward(ctx, { anchor: pos(a), head: pos(a) });
      if (res.kind === 'change' && a > 0) {
        const m = model(block);
        expectBlocks = (after) => expect(after[block.index]).toEqual(normalize([...m.slice(0, a - 1), ...m.slice(a)]));
      }
      if (a === 0 && block.index > 0) span = { from: ctx.projection.blocks[block.index - 1]!.range.from, to: block.range.to };
      break;
    }
    case 'toggle': {
      const a = Math.min(op.a % (n + 1), op.b % (n + 1));
      const b = Math.max(op.a % (n + 1), op.b % (n + 1));
      res = toggleFormat(ctx, { anchor: pos(a), head: pos(b) }, op.mark);
      expectBlocks = (after) => expect(after).toEqual(before);
      break;
    }
    case 'split': {
      const a = op.a % (n + 1);
      res = splitBlock(ctx, { anchor: pos(a), head: pos(a) });
      const m = model(block);
      const left = m.slice(0, a);
      const right = m.slice(a);
      expectBlocks = (after) => {
        expect(after[block.index]).toEqual(normalize(left));
        expect(after[block.index + 1]).toEqual(normalize(right.length && right[0]!.t === 's' ? right.slice(1) : right));
      };
      break;
    }
    case 'merge': {
      res = mergeBlocks(ctx, block.index);
      const nextBlock = ctx.projection.blocks[block.index + 1];
      if (nextBlock) span = { from: block.range.from, to: nextBlock.range.to };
      if (res.kind === 'change' && nextBlock) {
        const joined = normalize([...model(block), { t: 's' }, ...model(nextBlock)]);
        expectBlocks = (after) => expect(after[block.index]).toEqual(joined);
      }
      break;
    }
  }
  if (res.kind !== 'change') return ctx;

  for (const c of res.changes) {
    expect(c.from).toBeGreaterThanOrEqual(span.from);
    expect(c.to).toBeLessThanOrEqual(span.to);
  }
  const source = applyChanges(ctx.source, res.changes);
  const d = openDocument(ctx.href, source);
  expect(d.valid).toBe(true);
  if (!d.valid) return ctx;
  expectBlocks?.(d.context.projection.blocks.map(model));
  expect(count(source, REMOVABLE_EMPTY)).toBeLessThanOrEqual(count(ctx.source, REMOVABLE_EMPTY));
  expect(ids(source)).toEqual(ids(ctx.source));
  for (const re of [/<a[\s>]/g, /<img[\s/]/g, /<br[\s/]/g]) expect(count(source, re)).toBeGreaterThanOrEqual(count(ctx.source, re));
  return d.context;
}

