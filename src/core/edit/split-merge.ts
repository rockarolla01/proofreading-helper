import { coreMessage } from '../messages.js';
import { diffToChange, type ChangeSpec } from '../types.js';
import type { Block } from '../projection/types.js';
import { isXmlWhitespace, type XText } from '../xhtml/tree.js';
import {
  apply,
  buildChanges,
  caretAt,
  contextAfter,
  deletionRanges,
  endTag,
  insertionPoint,
  isResult,
  positionIn,
  refuse,
  requireEditable,
  resolveSelection,
  splitPath,
  startTagWithoutId,
  type EditContext,
  type EditResult,
  type Selection,
} from './common.js';

const UNSPLITTABLE = new Set(['td', 'th', 'caption', 'figcaption']);

/** Enter (§7.6): split the block at the caret. */
export function splitBlock(ctx: EditContext, sel: Selection): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  if (r.from !== r.to) return refuse('edit/split-selection');
  const { block } = r;
  const ro = requireEditable(block);
  if (ro) return ro;
  if (UNSPLITTABLE.has(block.tag)) return refuse('edit/unsplittable', { tag: block.tag });
  let offset = r.from;
  if (offset === 0 || offset === block.units.length) return refuse('edit/empty-paragraph');

  // A space at the split point is dropped (it would be a hidden leading/trailing space).
  let cur = ctx;
  let b = block;
  const left = b.units[offset - 1]!;
  const right = b.units[offset]!;
  const space = left.kind === 'space' ? left : right.kind === 'space' ? right : null;
  if (space) {
    const ranges = deletionRanges(b, [space], cur.source);
    if (!Array.isArray(ranges)) return refuse(ranges.refusal.code, ranges.refusal.params);
    const changes = buildChanges(ranges);
    cur = contextAfter(cur, apply(cur, changes));
    b = cur.projection.blocks[block.index]!;
    if (space === left) offset--;
    if (offset === 0 || offset === b.units.length) return refuse('edit/empty-paragraph');
  }

  const src = cur.source;
  const el = b.element;
  const p = insertionPoint(b, offset);
  const { at, path } = splitPath(el, p);
  const lead = leadingWhitespace(src, el.range.from);
  const insert =
    [...path].reverse().map(endTag).join('') +
    endTag(el) +
    lead +
    startTagWithoutId(src, el) +
    path.map((e) => startTagWithoutId(src, e)).join('');
  const applied = apply(cur, [{ from: at, to: at, insert }]);
  const changes: ChangeSpec[] = cur === ctx ? [{ from: at, to: at, insert }] : diffToChange(ctx.source, applied.source);
  const next = applied.projection.blocks[block.index + 1]!;
  return { kind: 'change', changes, caret: positionIn(ctx, next, 0) };
}

function leadingWhitespace(src: string, from: number): string {
  let i = from;
  while (i > 0 && isXmlWhitespace(src.charCodeAt(i - 1))) i--;
  return src.slice(i, from);
}

/**
 * Merge block `index` with block `index + 1` (§7.5): Backspace at the start of the second, or Delete at the
 * end of the first. Both must be sibling elements with the same tag.
 */
export function mergeBlocks(ctx: EditContext, index: number, confirmed = false): EditResult {
  const N = ctx.projection.blocks[index];
  const M = ctx.projection.blocks[index + 1];
  if (!N || !M) return refuse('edit/no-merge-target');
  const ro = requireEditable(N) ?? requireEditable(M);
  if (ro) return ro;
  const a = N.element;
  const b = M.element;
  if (N.kind !== 'leaf' || M.kind !== 'leaf' || a.parent !== b.parent || a.name !== b.name || !a.endTag) {
    return refuse('edit/merge-different');
  }
  const siblings = a.parent!.children;
  const between = siblings.slice(siblings.indexOf(a) + 1, siblings.indexOf(b));
  if (!between.every((n) => n.kind === 'text' && n.value.trim() === '' && /^[ \t\r\n]*$/.test(n.value))) {
    return refuse('edit/merge-not-adjacent');
  }

  const dropped = b.attrs.filter((x) => a.attrs.find((y) => y.name === x.name)?.value !== x.value).map((x) => ({ name: x.name, value: x.value }));
  if (dropped.length > 0 && !confirmed) {
    const list = dropped.map((d) => `${d.name}="${d.value}"`).join(', ');
    const params = { attributes: list };
    return { kind: 'confirm', code: 'confirm/merge-drops', params, message: coreMessage('confirm/merge-drops', params), dropped };
  }

  const needsSpace = N.units.length > 0 && M.units.length > 0 && !hasTrailingWs(N, ctx.source) && !hasLeadingWs(M, ctx.source);
  const change: ChangeSpec = { from: a.endTag.from, to: b.startTag.to, insert: needsSpace ? ' ' : '' };
  const applied = apply(ctx, [change]);
  const joinAt = change.from + change.insert.length;
  return { kind: 'change', changes: [change], caret: caretAt(ctx, applied, index, joinAt) };
}

/** Is there source whitespace (in text, not inside tags) after the last displayed unit of a block? */
function hasTrailingWs(block: Block, src: string): boolean {
  const last = block.units[block.units.length - 1]!;
  return wsInText(block, src, last.to, block.content.to);
}

function hasLeadingWs(block: Block, src: string): boolean {
  return wsInText(block, src, block.content.from, block.units[0]!.from);
}

function wsInText(block: Block, src: string, from: number, to: number): boolean {
  if (to <= from) return false;
  let found = false;
  const visit = (n: Block['nodes'][number]): void => {
    if (found || n.range.to <= from || n.range.from >= to) return;
    if (n.kind === 'text') {
      const t = n as XText;
      for (const g of t.segments) {
        if (g.isRef) continue;
        for (let i = Math.max(g.from, from); i < Math.min(g.to, to); i++) {
          if (isXmlWhitespace(src.charCodeAt(i))) found = true;
        }
      }
    } else if (n.kind === 'element') {
      n.children.forEach(visit);
    }
  };
  block.nodes.forEach(visit);
  return found;
}
