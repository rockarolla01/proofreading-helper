import {
  applyChanges,
  deleteBackward,
  insertText,
  makePosition,
  openDocument,
  type EditContext,
  type Selection,
} from '../../src/core/index.js';
import { plan, type Intent, type Pending } from '../../src/renderer/visual/intent.js';

export interface CorpusFailure {
  file: string;
  block: number;
  offset: number;
  problem: string;
}

/**
 * For one document: open → unchanged source, unit maps consistent, and in every editable block
 * "insert one character then delete it" gives back the identical source (at start, middle and end), and
 * deleting a word with Ctrl+Backspace then retyping it does too (in every `retypeEvery`-th block).
 */
export function checkDocument(file: string, source: string, retypeEvery = 1): { failures: CorpusFailure[]; blocks: number; edits: number } {
  const failures: CorpusFailure[] = [];
  const d = openDocument(file, source);
  if (!d.valid) {
    return { failures: [{ file, block: -1, offset: -1, problem: `not well-formed: ${d.diagnostics[0]?.message}` }], blocks: 0, edits: 0 };
  }
  const ctx = d.context;
  if (ctx.source !== source) failures.push({ file, block: -1, offset: -1, problem: 'source changed on open' });
  let edits = 0;
  for (const b of ctx.projection.blocks) {
    let prev = -1;
    for (const u of b.units) {
      if (u.from < prev || u.to <= u.from) failures.push({ file, block: b.index, offset: -1, problem: `unit map out of order at ${u.from}` });
      prev = u.to;
    }
    if (!b.editable) continue;
    const n = b.units.length;
    for (const offset of new Set([0, Math.floor(n / 2), n])) {
      edits++;
      const problem = insertThenDelete(ctx, b.index, offset);
      if (problem) failures.push({ file, block: b.index, offset, problem });
    }
    const word = b.index % retypeEvery === 0 ? middleWord(ctx, b.index) : null;
    if (word) {
      edits++;
      const problem = deleteWordThenRetype(ctx, b.index, word);
      if (problem) failures.push({ file, block: b.index, offset: word.end, problem });
    }
  }
  return { failures, blocks: ctx.projection.blocks.length, edits };
}

function insertThenDelete(ctx: EditContext, blockIndex: number, offset: number): string | null {
  const block = ctx.projection.blocks[blockIndex]!;
  const p = makePosition(ctx.href, block, offset);
  const ins = insertText(ctx, { anchor: p, head: p }, 'x');
  if (ins.kind !== 'change') return `insert: ${JSON.stringify(ins)}`;
  const s1 = applyChanges(ctx.source, ins.changes);
  const d1 = openDocument(ctx.href, s1);
  if (!d1.valid) return 'insert produced invalid XML';
  const shown = [...d1.context.projection.blocks[blockIndex]!.text];
  const expected = [...block.text];
  expected.splice(offset, 0, 'x');
  if (shown.join('') !== expected.join('')) return `display after insert: ${JSON.stringify(shown.join('').slice(0, 80))}`;
  const del = deleteBackward(d1.context, { anchor: ins.caret, head: ins.caret });
  if (del.kind !== 'change') return `delete: ${JSON.stringify(del)}`;
  const s2 = applyChanges(s1, del.changes);
  if (s2 !== ctx.source) return 'insert + delete is not byte-identical';
  if (del.caret.offset !== offset) return `caret after delete ${del.caret.offset}, expected ${offset}`;
  return null;
}

/** A plain word between two displayed spaces near the middle of a block, directly in the block element. */
function middleWord(ctx: EditContext, blockIndex: number): { start: number; end: number; text: string } | null {
  const block = ctx.projection.blocks[blockIndex]!;
  const u = block.units;
  const plainChar = (i: number) => {
    const x = u[i];
    return x?.kind === 'char' && !x.isRef && /\p{L}/u.test(x.text) && x.node.parent === block.element;
  };
  for (let i = Math.floor(u.length / 2); i < u.length; i++) {
    if (u[i]?.kind !== 'space' || !plainChar(i + 1)) continue;
    let end = i + 1;
    while (plainChar(end)) end++;
    if (u[end]?.kind !== 'space') continue;
    return { start: i + 1, end, text: u.slice(i + 1, end).map((x) => x.text).join('') };
  }
  return null;
}

/**
 * The visual editor's typing (src/renderer/visual/intent.ts): Ctrl+Backspace after a word, then type it again
 * key by key. A word deleted between two spaces is retyped between them, byte for byte.
 */
function deleteWordThenRetype(ctx0: EditContext, blockIndex: number, word: { end: number; text: string }): string | null {
  let ctx = ctx0;
  const p = makePosition(ctx.href, ctx.projection.blocks[blockIndex]!, word.end);
  let sel: Selection = { anchor: p, head: p };
  let pending: Pending | null = null;
  const step = (intent: Intent): string | null => {
    const out = plan(ctx, sel, intent, pending);
    if (out.kind === 'pending') {
      pending = out.pending;
      return null;
    }
    if (out.result.kind !== 'change') return `${intent.type}: ${JSON.stringify(out.result).slice(0, 120)}`;
    const d = openDocument(ctx.href, applyChanges(ctx.source, out.result.changes));
    if (!d.valid) return `${intent.type} produced invalid XML`;
    ctx = d.context;
    sel = { anchor: out.result.caret, head: out.result.caret };
    pending = out.pending;
    return null;
  };
  const e = step({ type: 'deleteBackward', granularity: 'word' });
  if (e) return e;
  for (const ch of word.text) {
    const err = step({ type: 'insert', text: ch });
    if (err) return err;
  }
  return ctx.source === ctx0.source ? null : `retyping "${word.text}" is not byte-identical`;
}
