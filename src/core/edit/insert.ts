import { diffToChange, type Range } from '../types.js';
import type { Unit } from '../projection/types.js';
import { escapeText } from '../xhtml/escape.js';
import {
  DEFAULT_NEW_TAGS,
  apply,
  buildChanges,
  caretAt,
  contextAfter,
  deletionRanges,
  insertionPoint,
  isResult,
  mapOffset,
  positionIn,
  refuse,
  requireEditable,
  resolveSelection,
  type EditContext,
  type EditResult,
  type Mark,
  type NewTags,
  type Selection,
} from './common.js';
import { isMarked, toggleFormatRange } from './format.js';

export interface InsertOptions {
  /** Pending marks (§7.1 rule 6): true wraps the inserted text in the mark, false takes it out of the mark. */
  marks?: Partial<Record<Mark, boolean>>;
  /** The element a pending mark wraps new text in (§7.3); default `i` / `b`. */
  tags?: NewTags;
  /**
   * Where text typed at a collapsed caret right after a displayed space goes, when the caller knows better
   * than rule 2: a source offset within the whitespace collapsed into that space (§7.1 rule 2a). The visual
   * editor passes the point of the last deletion there (`insertAt` of its result), so a word deleted between
   * two spaces is retyped between them, or the start of the run when a space was typed just before it. Ignored
   * anywhere else.
   */
  at?: number;
}

/**
 * Type text at the caret, or replace the selection with it (§7.1). Line breaks become spaces.
 */
export function insertText(ctx: EditContext, sel: Selection, text: string, options: InsertOptions = {}): EditResult {
  const r = resolveSelection(ctx, sel);
  if (isResult(r)) return r;
  const { block, from, to } = r;
  const ro = requireEditable(block);
  if (ro) return ro;
  const escaped = escapeText(text.replace(/\r\n|[\r\n]/g, ' '));
  if (escaped.length === 0) return refuse('edit/nothing-to-insert');

  let at: number;
  let deletions: Range[] = [];
  if (from === to) {
    at = hintInsideSpace(block.units[from - 1], options.at) ?? insertionPoint(block, from);
  } else {
    const selected = block.units.slice(from, to).filter((u) => u.kind !== 'atom');
    const firstText = selected[0];
    // Rule 1: at the start of the first selected text run, inside its elements.
    at = firstText ? firstText.from : insertionPoint(block, from);
    const d = deletionRanges(block, selected, ctx.source, at);
    if (!Array.isArray(d)) return refuse(d.refusal.code, d.refusal.params);
    deletions = d;
  }
  const changes = buildChanges(deletions, at, escaped);
  const applied = apply(ctx, changes);
  const start = mapOffset(changes, at, -1);
  const end = start + escaped.length;
  const caret = caretAt(ctx, applied, block.index, end);
  const startOffset = caretAt(ctx, applied, block.index, start).offset;

  const marks = options.marks ?? {};
  const wanted = (Object.keys(marks) as Mark[]).filter((m) => marks[m] !== undefined);
  if (wanted.length === 0) return { kind: 'change', changes, caret };

  // Pending marks: format the inserted text, then report the whole edit as one splice.
  let cur = contextAfter(ctx, applied);
  for (const mark of wanted) {
    const b = cur.projection.blocks[block.index]!;
    const inserted = b.units.slice(startOffset, caret.offset);
    if (!inserted.some((u: Unit) => u.kind === 'char')) continue;
    const now = inserted.filter((u) => u.kind === 'char').every((u) => isMarked(b, u, mark));
    if (now === marks[mark]) continue;
    const res = toggleFormatRange(cur, b, startOffset, caret.offset, mark, options.tags ?? DEFAULT_NEW_TAGS);
    if (res.kind !== 'change') return res;
    cur = contextAfter(cur, apply(cur, res.changes));
  }
  return {
    kind: 'change',
    changes: diffToChange(ctx.source, cur.source),
    caret: positionIn(cur, cur.projection.blocks[block.index]!, caret.offset),
  };
}

/** The hint, if it lies within the whitespace of a space unit (its run and the runs collapsed into it). */
function hintInsideSpace(left: Unit | undefined, hint: number | undefined): number | undefined {
  if (hint === undefined || left?.kind !== 'space') return undefined;
  const runs = [{ from: left.from, to: left.to }, ...left.extra];
  return runs.some((r) => r.from <= hint && hint <= r.to) ? hint : undefined;
}

/** Paste plain text (§7.4). Multi-paragraph text is refused. */
export function pastePlainText(ctx: EditContext, sel: Selection, text: string): EditResult {
  if (/\n[ \t]*\n/.test(text.replace(/\r\n?/g, '\n').trim())) {
    return refuse('edit/multi-paragraph-paste');
  }
  return insertText(ctx, sel, text);
}
