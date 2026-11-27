import type { Range } from '../types.js';
import type { Block, Projection } from '../projection/types.js';

/**
 * A caret position that survives re-parsing (ARCHITECTURE §5.5). `offset` counts displayed characters
 * (code points and atomic markers) from the start of the block. `affinity` says which side the caret sticks
 * to when the display position has several source candidates: `after` the character on the left, or
 * `before` the character on the right.
 */
export interface LogicalPosition {
  href: string;
  blockIndex: number;
  blockId?: string;
  offset: number;
  affinity: 'before' | 'after';
}

export function makePosition(href: string, block: Block, offset: number, affinity?: 'before' | 'after'): LogicalPosition {
  const o = clamp(offset, 0, block.units.length);
  const pos: LogicalPosition = { href, blockIndex: block.index, offset: o, affinity: affinity ?? (o > 0 ? 'after' : 'before') };
  if (block.id !== undefined) pos.blockId = block.id;
  return pos;
}

/**
 * Find the block a stored position refers to: by element `id` when it has one and that id still exists,
 * otherwise by index (clamped). Returns the position re-based on that block.
 */
export function resolvePosition(proj: Projection, pos: LogicalPosition): { block: Block; offset: number } | null {
  if (proj.blocks.length === 0) return null;
  let block: Block | undefined;
  if (pos.blockId !== undefined) block = proj.blocks.find((b) => b.id === pos.blockId);
  block ??= proj.blocks[clamp(pos.blockIndex, 0, proj.blocks.length - 1)]!;
  return { block, offset: clamp(pos.offset, 0, block.units.length) };
}

/** All source offsets that sit at a display position: from the end of the left unit to the start of the right one. */
export function sourceCandidates(block: Block, offset: number): Range {
  const left = block.units[offset - 1];
  const right = block.units[offset];
  const from = left ? left.to : block.content.from;
  const to = right ? right.from : block.content.to;
  return { from, to };
}

/** The source offset of a position, honouring its affinity. Used for caret linking (visual → source). */
export function positionToSource(proj: Projection, pos: LogicalPosition): number | null {
  const r = resolvePosition(proj, pos);
  if (!r) return null;
  const { block, offset } = r;
  const left = block.units[offset - 1];
  const right = block.units[offset];
  if (pos.affinity === 'after' && left) return left.to;
  if (right) return right.from;
  return left ? left.to : block.content.from;
}

/**
 * The display position of a source offset (caret linking source → visual). An offset inside a block maps into
 * it; an offset between blocks maps to the start of the next block (or the end of the last one).
 */
export function sourceToPosition(proj: Projection, href: string, offset: number): LogicalPosition | null {
  const blocks = proj.blocks;
  if (blocks.length === 0) return null;
  let best: Block | undefined;
  for (const b of blocks) {
    if (b.range.from <= offset && offset <= b.range.to) {
      if (!best || b.range.to - b.range.from < best.range.to - best.range.from) best = b;
    }
  }
  if (!best) {
    const next = blocks.find((b) => b.range.from >= offset);
    if (next) return makePosition(href, next, 0, 'before');
    const last = blocks[blocks.length - 1]!;
    return makePosition(href, last, last.units.length, 'after');
  }
  return makePosition(href, best, displayOffsetAt(best, offset));
}

/** Number of displayed characters that start before a source offset. */
export function displayOffsetAt(block: Block, offset: number): number {
  let n = 0;
  for (const u of block.units) {
    if (u.from < offset) n++;
    else break;
  }
  return n;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
