import type { Block, Unit } from '../projection/types.js';
import {
  apply,
  buildChanges,
  caretAt,
  deletionRanges,
  isResult,
  mapOffset,
  positionIn,
  refuse,
  requireEditable,
  resolveSelection,
  type EditContext,
  type EditResult,
  type Selection,
} from './common.js';
import { mergeBlocks } from './split-merge.js';

export type Granularity = 'char' | 'word';

/** Backspace (§7.2). At the start of a block it merges with the previous block (§7.5). */
export function deleteBackward(ctx: EditContext, sel: Selection, granularity: Granularity = 'char', confirmed = false): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  const { block, from, to } = r;
  const ro = requireEditable(block);
  if (ro) return ro;
  if (from !== to) return deleteDisplayRange(ctx, block, from, to);
  if (from === 0) {
    if (block.index === 0) return refuse('edit/start-of-document');
    return mergeBlocks(ctx, block.index - 1, confirmed);
  }
  const left = block.units[from - 1]!;
  if (left.kind === 'atom') return selectAtom(ctx, block, from - 1);
  const start = granularity === 'word' ? wordStartBefore(block.units, from) : from - 1;
  return deleteDisplayRange(ctx, block, start, from);
}

/** Delete (§7.2). At the end of a block it merges with the next block (§7.5). */
export function deleteForward(ctx: EditContext, sel: Selection, granularity: Granularity = 'char', confirmed = false): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  const { block, from, to } = r;
  const ro = requireEditable(block);
  if (ro) return ro;
  if (from !== to) return deleteDisplayRange(ctx, block, from, to);
  if (from === block.units.length) {
    if (block.index === ctx.projection.blocks.length - 1) return refuse('edit/end-of-document');
    return mergeBlocks(ctx, block.index, confirmed);
  }
  const right = block.units[from]!;
  if (right.kind === 'atom') return selectAtom(ctx, block, from);
  const end = granularity === 'word' ? wordEndAfter(block.units, from) : from + 1;
  return deleteDisplayRange(ctx, block, from, end);
}

/** Delete a selection inside one block. */
export function deleteSelection(ctx: EditContext, sel: Selection): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  const ro = requireEditable(r.block);
  if (ro) return ro;
  if (r.from === r.to) return refuse('edit/nothing-selected');
  return deleteDisplayRange(ctx, r.block, r.from, r.to);
}

function selectAtom(ctx: EditContext, block: Block, index: number): EditResult {
  return { kind: 'select', selection: { anchor: positionIn(ctx, block, index), head: positionIn(ctx, block, index + 1) } };
}

/**
 * Delete display range [a, b). Text is removed, tags stay; atomic markers are kept unless the range is
 * exactly one marker (the second keypress after it was selected). Page and id anchors are never deleted.
 */
export function deleteDisplayRange(ctx: EditContext, block: Block, a: number, b: number): EditResult {
  const slice = block.units.slice(a, b);
  let units: Unit[];
  const only = slice.length === 1 ? slice[0] : undefined;
  if (only?.kind === 'atom') {
    const atom = only;
    if (atom.atom.type === 'page' || atom.atom.type === 'anchor') return refuse('edit/anchor');
    units = [atom];
  } else {
    units = slice.filter((u) => u.kind !== 'atom');
  }
  if (units.length === 0) return refuse('edit/nothing-to-delete');
  const ranges = deletionRanges(block, units, ctx.source);
  if (!Array.isArray(ranges)) return refuse(ranges.refusal.code, ranges.refusal.params);
  const changes = buildChanges(ranges);
  const applied = apply(ctx, changes);
  const at = mapOffset(changes, units[0]!.from, -1);
  return { kind: 'change', changes, caret: caretAt(ctx, applied, block.index, at), insertAt: at };
}

function isWordChar(u: Unit | undefined): boolean {
  return u !== undefined && u.kind === 'char' && !/[\s  -​]/u.test(u.text);
}

function isSpaceLike(u: Unit | undefined): boolean {
  return u !== undefined && (u.kind === 'space' || (u.kind === 'char' && /[\s  -​]/u.test(u.text)));
}

function wordStartBefore(units: readonly Unit[], from: number): number {
  let i = from;
  while (i > 0 && isSpaceLike(units[i - 1])) i--;
  while (i > 0 && isWordChar(units[i - 1])) i--;
  return i === from ? from - 1 : i;
}

function wordEndAfter(units: readonly Unit[], from: number): number {
  let i = from;
  while (i < units.length && isWordChar(units[i])) i++;
  while (i < units.length && isSpaceLike(units[i])) i++;
  return i === from ? from + 1 : i;
}
