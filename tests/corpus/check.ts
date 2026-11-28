import {
  applyChanges,
  deleteBackward,
  insertText,
  makePosition,
  openDocument,
  type EditContext,
} from '../../src/core/index.js';

export interface CorpusFailure {
  file: string;
  block: number;
  offset: number;
  problem: string;
}

/**
 * For one document: open → unchanged source, unit maps consistent, and in every editable block
 * "insert one character then delete it" gives back the identical source (at start, middle and end).
 */
export function checkDocument(file: string, source: string): { failures: CorpusFailure[]; blocks: number; edits: number } {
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
