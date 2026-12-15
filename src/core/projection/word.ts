import type { Range } from '../types.js';
import type { Block, Projection, Unit } from './types.js';

/**
 * The word at the caret (ARCHITECTURE §8, "word at the caret"): a run of letters, digits and combining marks in
 * one block, display offsets `[start, end)`. Apostrophes, soft hyphens and zero-width joiners count when they sit
 * between word characters (`don’t`, `сло&shy;во`); hyphens, spaces and atomic markers end a word. A word may span
 * inline markup (`w<i>or</i>d`); its source is then several ranges.
 */
export interface WordSpan {
  block: Block;
  start: number;
  end: number;
}

const LETTER = /^[\p{L}\p{N}\p{M}]$/u;
/** Apostrophes, soft hyphen, ZWNJ, ZWJ, word joiner. */
const JOINER = new Set(["'", '’', '­', '‌', '‍', '⁠']);
const isLetter = (u: Unit | undefined) => u?.kind === 'char' && LETTER.test(u.text);

function isWordChar(units: readonly Unit[], i: number): boolean {
  const u = units[i];
  if (isLetter(u)) return true;
  return u?.kind === 'char' && JOINER.has(u.text) && isLetter(units[i - 1]) && isLetter(units[i + 1]);
}

/** The word that contains unit `i`, or null if that unit is not a word character. */
function expand(block: Block, i: number): WordSpan | null {
  const units = block.units;
  if (!isWordChar(units, i)) return null;
  let start = i;
  let end = i + 1;
  while (start > 0 && isWordChar(units, start - 1)) start--;
  while (end < units.length && isWordChar(units, end)) end++;
  return { block, start, end };
}

/** The word a caret at display offset `offset` is strictly inside of (word characters on both sides), or null. */
export function wordAround(block: Block, offset: number): WordSpan | null {
  if (offset <= 0 || !isWordChar(block.units, offset - 1) || !isWordChar(block.units, offset)) return null;
  return expand(block, offset);
}

/**
 * The word at a source offset (the caret of either pane, as a source offset): inside one of its characters
 * (`&amp;`) or at an edge, also next to a tag (`<i>|word`); the word on the right first, then the one on the
 * left. An offset inside a tag, or between blocks, has no word.
 */
export function wordAtSource(proj: Projection, offset: number): WordSpan | null {
  let best: Block | undefined;
  for (const b of proj.blocks) {
    if (b.range.from <= offset && offset <= b.range.to && (!best || b.range.to - b.range.from < best.range.to - best.range.from)) best = b;
  }
  if (!best) return null;
  const units = best.units;
  let left = -1;
  let right = -1;
  for (let i = 0; i < units.length; i++) {
    const u = units[i]!;
    if (u.from < offset && offset < u.to) return expand(best, i);
    if (u.to === offset) left = i;
    if (u.from === offset && right < 0) right = i;
    if (u.from > offset) break;
  }
  return (right >= 0 ? expand(best, right) : null) ?? (left >= 0 ? expand(best, left) : null);
}

/** The source of a word: its characters' ranges, adjacent ones joined (the tags inside a word are left out). */
export function wordSourceRanges(w: WordSpan): Range[] {
  const out: Range[] = [];
  for (let i = w.start; i < w.end; i++) {
    const u = w.block.units[i]!;
    const last = out[out.length - 1];
    if (last && last.to === u.from) last.to = u.to;
    else out.push({ from: u.from, to: u.to });
  }
  return out;
}
