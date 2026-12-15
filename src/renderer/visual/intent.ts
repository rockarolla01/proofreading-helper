import {
  DEFAULT_NEW_TAGS,
  applyChanges,
  deleteBackward,
  deleteForward,
  deleteSelection,
  insertText,
  isMarked,
  makePosition,
  openDocument,
  pastePlainText,
  resolvePosition,
  splitBlock,
  toggleFormat,
  unmarkAround,
  formatWordAround,
  type Block,
  type EditContext,
  type EditResult,
  type Granularity,
  type LogicalPosition,
  type Mark,
  type NewTags,
  type Selection,
  type Unit,
} from '../../core/index.js';

/**
 * What the visual editor does with one user input (ARCHITECTURE §3.3, §7). Pure: no DOM, so the editor's
 * decisions — pending marks, the pending trailing space, which core operation — are unit-tested. The editor
 * turns DOM events into intents and applies the result.
 */

export type Intent =
  | { type: 'insert'; text: string }
  | { type: 'paste'; text: string }
  | { type: 'deleteBackward'; granularity: Granularity }
  | { type: 'deleteForward'; granularity: Granularity }
  | { type: 'deleteSelection' }
  | { type: 'split' }
  | { type: 'toggle'; mark: Mark };

/**
 * State the editor holds between inputs at one caret position (§7.1), dropped when the caret moves:
 * - pending marks (Ctrl+I / Ctrl+B with a collapsed caret, rule 6);
 * - a space typed at the very end of a block, invisible in the source until more text follows (rule 2, D16);
 * - where the last deletion happened, so a word deleted between two spaces is retyped between them.
 */
export interface Pending {
  at: LogicalPosition;
  marks: Partial<Record<Mark, boolean>>;
  space: boolean;
  /** The source offset where the last deletion at this caret happened (`insertAt` of its result). */
  insertAt?: number;
}

export type Outcome =
  /** A core result: a change, a selection, a confirmation or a refusal. */
  | { kind: 'edit'; result: EditResult; pending: Pending | null }
  /** Only the pending state changed; the caret moves to `caret`, if given. */
  | { kind: 'pending'; pending: Pending | null; caret?: LogicalPosition };

const samePlace = (a: LogicalPosition, b: LogicalPosition) => a.href === b.href && a.blockIndex === b.blockIndex && a.offset === b.offset;
const collapsed = (s: Selection) => samePlace(s.anchor, s.head);

/** The pending state if it still applies at this selection, else `null`. */
export function pendingAt(pending: Pending | null, sel: Selection): Pending | null {
  return pending && collapsed(sel) && samePlace(pending.at, sel.head) ? pending : null;
}

export function hasPending(p: Pending | null): boolean {
  return !!p && (p.space || p.insertAt !== undefined || Object.values(p.marks).some((v) => v !== undefined));
}

/** Is text typed at this caret inside the mark (it inherits from the left, §7.1 rule 2)? */
export function markedAt(ctx: EditContext, pos: LogicalPosition, mark: Mark): boolean {
  const r = resolvePosition(ctx.projection, pos);
  if (!r) return false;
  const { block, offset } = r;
  const left = block.units[offset - 1];
  const unit = left && left.kind !== 'atom' ? left : block.units[offset];
  return unit !== undefined && unit.kind !== 'atom' && isMarked(block, unit, mark);
}

/** The units around a caret in an editable block. */
function neighbours(ctx: EditContext, pos: LogicalPosition): { block: Block; offset: number; left?: Unit; right?: Unit; atEnd: boolean } | null {
  const r = resolvePosition(ctx.projection, pos);
  if (!r || !r.block.editable) return null;
  const { block, offset } = r;
  const out: { block: Block; offset: number; left?: Unit; right?: Unit; atEnd: boolean } = { block, offset, atEnd: offset === block.units.length };
  const left = block.units[offset - 1];
  const right = block.units[offset];
  if (left) out.left = left;
  if (right) out.right = right;
  return out;
}

/** `tags`: the elements new italic / bold wrappers get (a project setting, §7.3). */
export function plan(ctx: EditContext, sel: Selection, intent: Intent, pendingIn: Pending | null, confirmed = false, tags: NewTags = DEFAULT_NEW_TAGS): Outcome {
  const pending = pendingAt(pendingIn, sel);
  switch (intent.type) {
    case 'insert':
    case 'paste': {
      // Multi-paragraph text is refused by the core (§7.4) before its line breaks become spaces.
      if (intent.type === 'paste' && isMultiParagraph(intent.text)) return { kind: 'edit', result: pastePlainText(ctx, sel, intent.text), pending };
      let text = intent.text.replace(/\r\n|[\r\n]/g, ' ');
      const marks = pending?.marks ?? {};
      const insertAt = pending?.insertAt;
      const around = collapsed(sel) ? neighbours(ctx, sel.head) : null;
      // Whitespace that would only merge into a displayed space, or be hidden at the edge of a block, is never
      // written: the source would get spaces nobody can see (§5.3, §7.1).
      if (pending?.space) text = ' ' + text;
      else if (around && (around.left?.kind === 'space' || around.offset === 0)) text = text.replace(/^[ \t]+/, '');
      if (text.length === 0) return { kind: 'pending', pending };
      const head = text.replace(/[ \t]+$/, '');
      if (around && head.length < text.length) {
        if (around.atEnd) {
          // A trailing space at the end of a block: hold it until text follows.
          if (head.length === 0) return { kind: 'pending', pending: { at: sel.head, marks, space: true } };
          const result = run(ctx, sel, head, marks, insertAt, tags);
          return { kind: 'edit', result, pending: result.kind === 'change' ? { at: result.caret, marks: {}, space: true } : pending };
        }
        if (around.right?.kind === 'space') {
          // A space typed just before a space: step over it, and put the next text before that run, after a
          // space of its own (`Dear| Sir` + ` old` → `Dear old Sir`).
          if (head.length === 0) {
            const at = makePosition(ctx.href, around.block, around.offset + 1);
            return { kind: 'pending', pending: { at, marks, space: true, insertAt: around.right.from } };
          }
          text = head;
        }
      }
      const result = run(ctx, sel, text, marks, insertAt, tags);
      return { kind: 'edit', result, pending: result.kind === 'change' ? null : pending };
    }
    case 'deleteBackward':
      // Backspace right after a held space takes back just that space.
      if (pending?.space && pending.insertAt !== undefined) {
        // It was held by stepping over a space: step back.
        return { kind: 'pending', pending: null, caret: { ...pending.at, offset: pending.at.offset - 1, affinity: 'after' } };
      }
      if (pending?.space) return { kind: 'pending', pending: { ...pending, space: false } };
      return deletion(ctx, deleteBackward(ctx, sel, intent.granularity, confirmed));
    case 'deleteForward':
      return deletion(ctx, deleteForward(ctx, sel, intent.granularity, confirmed));
    case 'deleteSelection':
      return deletion(ctx, deleteSelection(ctx, sel));
    case 'split':
      return { kind: 'edit', result: splitBlock(ctx, sel), pending: null };
    case 'toggle': {
      if (!collapsed(sel)) return { kind: 'edit', result: toggleFormat(ctx, sel, intent.mark, tags), pending: null };
      // Inside italic / bold: take the markup away (the whole element around the caret).
      const unmark = unmarkAround(ctx, sel.head, intent.mark);
      if (unmark) return { kind: 'edit', result: unmark, pending: null };
      // Inside a word: format the whole word.
      const word = formatWordAround(ctx, sel.head, intent.mark, tags);
      if (word) return { kind: 'edit', result: word, pending: null };
      const base: Pending = pending ?? { at: sel.head, marks: {}, space: false };
      const marks = { ...base.marks };
      if (marks[intent.mark] === undefined) marks[intent.mark] = !markedAt(ctx, sel.head, intent.mark);
      else delete marks[intent.mark];
      return { kind: 'pending', pending: { ...base, marks } };
    }
  }
}

const isMultiParagraph = (text: string) => /\n[ \t]*\n/.test(text.replace(/\r\n?/g, '\n').trim());

/** Typed or pasted text (plain text, §7.4; its line breaks are spaces by now). */
function run(ctx: EditContext, sel: Selection, text: string, marks: Partial<Record<Mark, boolean>>, at: number | undefined, tags: NewTags): EditResult {
  return insertText(ctx, sel, text, at === undefined ? { marks, tags } : { marks, tags, at });
}

/**
 * A deletion remembers where it happened, so text typed next at the caret goes there (§7.1). A deletion that
 * leaves a displayed space at the very end or start of its block, where it would turn into hidden whitespace,
 * takes the space too; at the end it is held, so the next Backspace removes it as expected.
 */
function deletion(ctx: EditContext, result: EditResult): Outcome {
  if (result.kind !== 'change') return { kind: 'edit', result, pending: null };
  const before = ctx.projection.blocks[result.caret.blockIndex];
  const after = project(ctx, result);
  const now = after?.projection.blocks[result.caret.blockIndex];
  if (before && now && after && after.projection.blocks.length === ctx.projection.blocks.length) {
    const c = result.caret.offset;
    const removed = before.units.length - now.units.length;
    if (c === now.units.length && c > 0 && before.units[c]?.kind === 'space') {
      // Trailing: delete from the space to the end of the block, hold the space.
      const wider = deleteSelection(ctx, rangeIn(ctx, before, c, before.units.length));
      if (wider.kind === 'change') return { kind: 'edit', result: wider, pending: { at: wider.caret, marks: {}, space: true } };
    } else if (c === 0 && now.units.length > 0 && before.units[removed - 1]?.kind === 'space') {
      // Leading: delete from the start through the space.
      const wider = deleteSelection(ctx, rangeIn(ctx, before, 0, removed));
      if (wider.kind === 'change') return { kind: 'edit', result: wider, pending: null };
    }
  }
  const pending = result.insertAt !== undefined ? { at: result.caret, marks: {}, space: false, insertAt: result.insertAt } : null;
  return { kind: 'edit', result, pending };
}

function rangeIn(ctx: EditContext, block: Block, from: number, to: number): Selection {
  return { anchor: makePosition(ctx.href, block, from), head: makePosition(ctx.href, block, to) };
}

/** The context after a change. */
function project(ctx: EditContext, result: Extract<EditResult, { kind: 'change' }>): EditContext | null {
  const d = openDocument(ctx.href, applyChanges(ctx.source, result.changes), ctx.projectionOptions);
  return d.valid ? d.context : null;
}
