import type { ChangeSpec } from '../types.js';
import { inlinePath } from '../projection/project.js';
import type { Block, Unit } from '../projection/types.js';
import { resolvePosition, type LogicalPosition } from '../position/position.js';
import { wordAround } from '../projection/word.js';
import { isAllXmlWhitespace, isXmlWhitespace, type XElement, type XNode } from '../xhtml/tree.js';
import {
  DEFAULT_NEW_TAGS,
  endTag,
  isResult,
  markTags,
  positionIn,
  refuse,
  requireEditable,
  resolveSelection,
  splitPath,
  startTagWithoutId,
  type EditContext,
  type EditResult,
  type Mark,
  type NewTags,
  type Selection,
} from './common.js';

export function markElements(block: Block, u: Unit, mark: Mark): XElement[] {
  const tags = markTags(mark);
  return inlinePath(block, u).filter((e) => tags.has(e.local));
}

export function isMarked(block: Block, u: Unit, mark: Mark): boolean {
  return markElements(block, u, mark).length > 0;
}

/**
 * Ctrl+I / Ctrl+B on a selection (§7.3). A collapsed selection is the editor's pending mark, not this.
 * `tags`: the element new wrappers get.
 */
export function toggleFormat(ctx: EditContext, sel: Selection, mark: Mark, tags: NewTags = DEFAULT_NEW_TAGS): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  const ro = requireEditable(r.block);
  if (ro) return ro;
  if (r.from === r.to) return refuse('edit/nothing-selected');
  const res = toggleFormatRange(ctx, r.block, r.from, r.to, mark, tags);
  if (res.kind !== 'change') return res;
  const anchor = positionIn(ctx, r.block, sel.anchor.offset <= sel.head.offset ? r.from : r.to);
  const head = positionIn(ctx, r.block, sel.anchor.offset <= sel.head.offset ? r.to : r.from);
  return { ...res, caret: head, selection: { anchor, head } };
}

/**
 * Ctrl+I / Ctrl+B with a collapsed caret strictly inside a mark element (marked text on both sides of the caret):
 * remove that element, keeping the caret where it is. `null` when the caret is not inside one (at its edge, or
 * in unmarked text): then the editor's pending mark applies instead (§7.1 rule 6).
 */
export function unmarkAround(ctx: EditContext, pos: LogicalPosition, mark: Mark): EditResult | null {
  const r = resolvePosition(ctx.projection, pos);
  if (!r) return null;
  const { block, offset } = r;
  const left = block.units[offset - 1];
  const right = block.units[offset];
  if (!left || !right || left.kind === 'atom' || right.kind === 'atom') return null;
  const onRight = markElements(block, right, mark);
  const E = markElements(block, left, mark)
    .filter((e) => onRight.includes(e))
    .pop();
  if (!E) return null;
  const ro = requireEditable(block);
  if (ro) return ro;
  const idx = block.units.flatMap((u, i) => (u.kind !== 'space' && inlinePath(block, u).includes(E) ? [i] : []));
  const res = toggleFormatRange(ctx, block, idx[0]!, idx[idx.length - 1]! + 1, mark);
  if (res.kind !== 'change') return res;
  return { ...res, caret: positionIn(ctx, block, offset) };
}

/**
 * Ctrl+I / Ctrl+B with a collapsed caret strictly inside a word (word characters on both sides, §7.1 rule 6):
 * format that word, as if it were selected, keeping the caret where it is. `null` when the caret is not inside
 * a word. Called after `unmarkAround`, so a caret inside the mark removes it first.
 */
export function formatWordAround(ctx: EditContext, pos: LogicalPosition, mark: Mark, tags: NewTags = DEFAULT_NEW_TAGS): EditResult | null {
  const r = resolvePosition(ctx.projection, pos);
  if (!r) return null;
  const w = wordAround(r.block, r.offset);
  if (!w) return null;
  const ro = requireEditable(r.block);
  if (ro) return ro;
  const res = toggleFormatRange(ctx, r.block, w.start, w.end, mark, tags);
  if (res.kind !== 'change') return res;
  return { ...res, caret: positionIn(ctx, r.block, r.offset) };
}

/** Toggle a mark on display range [a, b) of a block. The display text does not change. */
export function toggleFormatRange(ctx: EditContext, block: Block, a: number, b: number, mark: Mark, tags: NewTags = DEFAULT_NEW_TAGS): EditResult {
  const units = block.units.slice(a, b);
  const chars = units.filter((u) => u.kind === 'char');
  if (chars.length === 0) return refuse('edit/nothing-to-format');
  const allMarked = chars.every((u) => isMarked(block, u, mark));
  const changes = allMarked ? removeMark(ctx, block, a, b, mark) : addMark(ctx, block, a, b, mark, tags[mark]);
  if (!Array.isArray(changes)) return changes;
  const caret = positionIn(ctx, block, b);
  return { kind: 'change', changes, caret };
}

function removeMark(ctx: EditContext, block: Block, a: number, b: number, mark: Mark): ChangeSpec[] | EditResult {
  const src = ctx.source;
  const elements: XElement[] = [];
  for (const u of block.units.slice(a, b)) {
    if (u.kind !== 'char') continue;
    const els = markElements(block, u, mark);
    if (els.length > 1) return refuse('edit/nested-mark', { mark });
    if (!elements.includes(els[0]!)) elements.push(els[0]!);
  }
  const changes: ChangeSpec[] = [];
  for (const E of elements) {
    // A part holding only whitespace counts as empty, so no whitespace-only element is left behind.
    const idx = block.units.flatMap((u, i) => (u.kind !== 'space' && inlinePath(block, u).includes(E) ? [i] : []));
    const first = idx[0]!;
    const last = idx[idx.length - 1]!;
    const leftEmpty = a <= first;
    const rightEmpty = b - 1 >= last;
    const hasId = E.attrs.some((x) => x.name === 'id');
    if (leftEmpty && rightEmpty) {
      if (hasId) return refuse('edit/mark-has-id', { mark });
      changes.push({ from: E.startTag.from, to: E.startTag.to, insert: '' }, { from: E.endTag!.from, to: E.endTag!.to, insert: '' });
      continue;
    }
    if (leftEmpty) {
      changes.push({ from: E.startTag.from, to: E.startTag.to, insert: '' });
    } else {
      const { at, path } = splitPath(E, block.units[Math.max(a, first)]!.from);
      changes.push({ from: at, to: at, insert: closeAll(path) + endTag(E) + openAll(src, path) });
    }
    if (rightEmpty) {
      changes.push({ from: E.endTag!.from, to: E.endTag!.to, insert: '' });
    } else {
      const { at, path } = splitPath(E, block.units[Math.min(b - 1, last)]!.to);
      // When the start tag was dropped, the right part keeps the original tag (with its id).
      const reopen = leftEmpty ? src.slice(E.startTag.from, E.startTag.to) : startTagWithoutId(src, E);
      changes.push({ from: at, to: at, insert: closeAll(path) + reopen + openAll(src, path) });
    }
  }
  return changes.sort((x, y) => x.from - y.from);
}

function closeAll(path: readonly XElement[]): string {
  return [...path].reverse().map(endTag).join('');
}

function openAll(src: string, path: readonly XElement[]): string {
  return path.map((e) => startTagWithoutId(src, e)).join('');
}

/** Wrap each maximal run of selected sibling nodes that is not yet marked (§7.3, "add"). */
function addMark(ctx: EditContext, block: Block, a: number, b: number, mark: Mark, tag: string): ChangeSpec[] {
  const tags = markTags(mark);
  // Spaces at the edges of the selection are not wrapped.
  while (a < b && block.units[a]!.kind === 'space') a++;
  while (b > a && block.units[b - 1]!.kind === 'space') b--;
  const S = block.units[a]!.from;
  const T = block.units[b - 1]!.to;
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const src = ctx.source;
  const changes: ChangeSpec[] = [];

  // Display units per element, to decide whether an element is wholly selected.
  const unitSpan = (el: XElement): { from: number; to: number } | null => {
    let from = Infinity;
    let to = -Infinity;
    for (const u of block.units) {
      if (u.from >= el.range.from && u.to <= el.range.to) {
        from = Math.min(from, u.from);
        to = Math.max(to, u.to);
      }
    }
    return from === Infinity ? null : { from, to };
  };
  const hasMarkedDescendant = (el: XElement): boolean =>
    el.children.some((c) => c.kind === 'element' && (tags.has(c.local) || hasMarkedDescendant(c)));

  const visit = (nodes: readonly XNode[]): void => {
    let run: { from: number; to: number; text: boolean } | null = null;
    const flush = () => {
      if (run && run.text) {
        // Leave whitespace at the edges of the run outside the new element.
        let { from, to } = run;
        while (from < to && isXmlWhitespace(src.charCodeAt(from))) from++;
        while (to > from && isXmlWhitespace(src.charCodeAt(to - 1))) to--;
        changes.push({ from, to: from, insert: open }, { from: to, to, insert: close });
      }
      run = null;
    };
    const add = (from: number, to: number, text: boolean) => {
      if (run) {
        run.to = to;
        run.text ||= text;
      } else run = { from, to, text };
    };
    for (const n of nodes) {
      if (n.range.to <= S || n.range.from >= T) {
        flush();
        continue;
      }
      if (n.kind === 'text') {
        const from = Math.max(S, n.range.from);
        const to = Math.min(T, n.range.to);
        add(from, to, !isAllXmlWhitespace(src.slice(from, to)));
        if (to < n.range.to) flush();
        continue;
      }
      if (n.kind !== 'element') {
        if (n.range.from >= S && n.range.to <= T) add(n.range.from, n.range.to, false);
        else flush();
        continue;
      }
      if (tags.has(n.local)) {
        flush(); // already marked
        continue;
      }
      const span = unitSpan(n);
      const whole = span ? span.from >= S && span.to <= T : n.range.from >= S && n.range.to <= T;
      if (whole && !hasMarkedDescendant(n)) {
        add(n.range.from, n.range.to, block.units.some((u) => u.kind === 'char' && u.from >= n.range.from && u.to <= n.range.to && u.text.trim() !== ''));
        continue;
      }
      flush();
      visit(n.children);
    }
    flush();
  };
  visit(block.nodes);
  return changes.sort((x, y) => x.from - y.from || (x.insert === close ? -1 : 1));
}
