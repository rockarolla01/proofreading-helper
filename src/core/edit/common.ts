import { applyChanges, type ChangeSpec, type Range } from '../types.js';
import { project } from '../projection/project.js';
import { inlinePath } from '../projection/project.js';
import type { Block, Projection, ProjectionOptions, Unit } from '../projection/types.js';
import { displayOffsetAt, makePosition, resolvePosition, type LogicalPosition } from '../position/position.js';
import { parseXml } from '../xhtml/parse.js';
import { isAllXmlWhitespace, isXmlWhitespace, type XElement, type XNode } from '../xhtml/tree.js';
import { coreMessage, type CoreCode, type CoreParams } from '../messages.js';

/** A refusal or read-only reason: a stable code with params (ARCHITECTURE §4.1). */
export interface Reason {
  code: CoreCode;
  params: CoreParams;
}

export interface EditContext {
  href: string;
  source: string;
  projection: Projection;
  projectionOptions?: ProjectionOptions;
}

export interface Selection {
  anchor: LogicalPosition;
  head: LogicalPosition;
}

export type EditResult =
  | {
      kind: 'change';
      changes: ChangeSpec[];
      caret: LogicalPosition;
      /** Set when the operation keeps a selection (format toggles). */
      selection?: Selection;
      /**
       * Deletions: the new source offset where the text was removed. When it lies inside the whitespace that
       * collapsed into the space left of the caret, text typed next at the same caret goes there, between
       * the two runs (`Dear ol| Sir` → delete `ol` → type `an` → `Dear an Sir`), see `InsertOptions.at`.
       */
      insertAt?: number;
    }
  /** Nothing changes; the editor should select this range (an atomic marker before deleting it, §7.2). */
  | { kind: 'select'; selection: Selection }
  /** The operation needs the user's confirmation; repeat it with `confirmed: true`. */
  | { kind: 'confirm'; code: CoreCode; params: CoreParams; message: string; dropped: { name: string; value: string }[] }
  /** `reason` is the English text, for logs and tests; the UI shows the catalog entry `core.<code>`. */
  | { kind: 'refuse'; code: CoreCode; params: CoreParams; reason: string };

export function refuse(code: CoreCode, params: CoreParams = {}): EditResult {
  return { kind: 'refuse', code, params, reason: coreMessage(code, params) };
}

export interface BlockRange {
  block: Block;
  from: number;
  to: number;
}

/** Resolve a selection to one block and an ordered display range, or a refusal. */
export function resolveSelection(ctx: EditContext, sel: Selection): BlockRange | EditResult {
  const a = resolvePosition(ctx.projection, sel.anchor);
  const h = resolvePosition(ctx.projection, sel.head);
  if (!a || !h) return refuse('edit/no-block');
  if (a.block !== h.block) return refuse('edit/cross-block');
  return { block: a.block, from: Math.min(a.offset, h.offset), to: Math.max(a.offset, h.offset) };
}

export function isResult(x: BlockRange | EditResult): x is EditResult {
  return 'kind' in x;
}

export function requireEditable(block: Block): EditResult | null {
  if (block.editable) return null;
  const r = block.readOnly ?? { code: 'readonly/generic', params: {} };
  return refuse(r.code, r.params);
}

const ITALIC = new Set(['i', 'em']);
const BOLD = new Set(['b', 'strong']);
export type Mark = 'italic' | 'bold';

/** The element a new italic or bold wrapper gets (§7.3); a project setting. Removal recognises both of each pair. */
export interface NewTags {
  italic: 'i' | 'em';
  bold: 'b' | 'strong';
}

export const DEFAULT_NEW_TAGS: NewTags = { italic: 'i', bold: 'b' };

export function markTags(mark: Mark): Set<string> {
  return mark === 'italic' ? ITALIC : BOLD;
}

export function isLink(el: XElement): boolean {
  return el.local === 'a';
}

/**
 * Where text typed at a collapsed caret goes (ARCHITECTURE §7.1, rules 2–5).
 */
export function insertionPoint(block: Block, offset: number): number {
  const L = block.units[offset - 1];
  const R = block.units[offset];
  if (!L) {
    // Rule 5: start of block.
    if (!R) return block.content.from;
    if (R.kind === 'atom') return R.from;
    const link = inlinePath(block, R).find(isLink);
    return link ? link.range.from : R.from;
  }
  // Rule 4: atomic element on the left.
  if (L.kind === 'atom') return L.to;
  // Rule 3: never extend a link from outside.
  const rightPath = R ? inlinePath(block, R) : [];
  const leftLink = inlinePath(block, L).find((e) => isLink(e) && !rightPath.includes(e));
  if (leftLink) return leftLink.range.to;
  // Rule 2: end of the run on the left. For a collapsed space that is the end of the last whitespace run that
  // collapsed into it, otherwise that run would become a visible second space. Hidden trailing whitespace of
  // a block stays after the inserted text (a space typed at the very end of a block is invisible; the visual
  // editor keeps it pending, §7.1).
  if (L.kind === 'space' && L.extra.length > 0) return L.extra[L.extra.length - 1]!.to;
  return L.to;
}

/** Can empty-element cleanup remove this element (§7.2)? */
export function isCleanupRemovable(el: XElement): boolean {
  if (['i', 'em', 'b', 'strong', 'u', 'small'].includes(el.local)) return el.attrs.every((a) => a.name === 'class');
  if (el.local === 'span') return el.attrs.length === 0;
  return false;
}

/**
 * Source ranges to delete for the given units, plus empty-element cleanup (§7.2). Elements that contain
 * `keepAt` (where text will be inserted) are never cleaned up. Returns a refusal when the deletion would
 * empty a link or an element with an id.
 */
export function deletionRanges(block: Block, units: readonly Unit[], source: string, keepAt?: number): Range[] | { refusal: Reason } {
  const ranges: Range[] = [];
  for (const u of units) {
    ranges.push({ from: u.from, to: u.to });
    if (u.kind === 'space') ranges.push(...u.extra);
  }
  if (ranges.length === 0) return [];
  const deleted = mergeRanges(ranges);

  interface State {
    content: boolean; // surviving non-whitespace content
    ws: boolean; // surviving whitespace
    touched: boolean;
  }
  const extra: Range[] = [];
  const emptied: XElement[] = [];
  const visit = (n: XNode): State => {
    if (n.kind === 'text') {
      const survivors = subtract(n.range, deleted);
      const touched = survivors.length !== 1 || survivors[0]!.from !== n.range.from || survivors[0]!.to !== n.range.to;
      let content = false;
      let ws = false;
      for (const r of survivors) {
        const s = source.slice(r.from, r.to);
        if (s.length === 0) continue;
        if (isAllXmlWhitespace(s)) ws = true;
        else content = true;
      }
      return { content, ws, touched };
    }
    if (n.kind !== 'element') return { content: true, ws: false, touched: false };
    if (covered(n.range, deleted)) return { content: false, ws: false, touched: true };
    const st: State = { content: false, ws: false, touched: false };
    for (const c of n.children) {
      const r = visit(c);
      st.content ||= r.content;
      st.ws ||= r.ws;
      st.touched ||= r.touched;
    }
    if (keepAt !== undefined && n.content.from <= keepAt && keepAt <= n.content.to) st.content = true;
    if (st.touched && !st.content && n.endTag !== null && !isCleanupRemovable(n)) {
      // A kept element is left empty. A link would be dead and an element with an id would turn into an
      // anchor marker: refuse those. Others (sup, span class=…) stay and get a lint warning.
      if (n.local === 'a' || n.attrs.some((a) => a.name === 'id')) emptied.push(n);
    }
    if (!st.touched || st.content || !isCleanupRemovable(n) || n.endTag === null) {
      // The element itself stays: it is content for its parent.
      return { content: true, ws: st.ws, touched: st.touched };
    }
    if (st.ws) {
      // Only whitespace is left: unwrap so the displayed space is kept.
      extra.push(n.startTag, n.endTag);
      return { content: false, ws: true, touched: true };
    }
    extra.push(n.range);
    return { content: false, ws: false, touched: true };
  };
  for (const n of block.nodes) visit(n);
  if (emptied.length > 0) {
    const el = emptied[0]!;
    return { refusal: el.local === 'a' ? { code: 'edit/empty-link', params: {} } : { code: 'edit/empty-id-element', params: { element: el.name } } };
  }
  return mergeRanges([...deleted, ...extra]);
}

export function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].filter((r) => r.to > r.from).sort((a, b) => a.from - b.from || b.to - a.to);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else out.push({ ...r });
  }
  return out;
}

function subtract(r: Range, sortedHoles: readonly Range[]): Range[] {
  const out: Range[] = [];
  let pos = r.from;
  for (const h of sortedHoles) {
    if (h.to <= pos || h.from >= r.to) continue;
    if (h.from > pos) out.push({ from: pos, to: h.from });
    pos = Math.max(pos, h.to);
  }
  if (pos < r.to) out.push({ from: pos, to: r.to });
  return out;
}

function covered(r: Range, sorted: readonly Range[]): boolean {
  return sorted.some((h) => h.from <= r.from && r.to <= h.to);
}

/** Combine deletions and one insertion into a ChangeSpec list. */
export function buildChanges(deletions: readonly Range[], insertAt?: number, insert?: string): ChangeSpec[] {
  const changes: ChangeSpec[] = deletions.map((r) => ({ from: r.from, to: r.to, insert: '' }));
  if (insertAt === undefined || !insert) return changes;
  const hit = changes.find((c) => c.from <= insertAt && insertAt <= c.to);
  if (hit) {
    // Insert at the start of the deletion range that touches the insertion point.
    hit.insert = insert;
    return changes;
  }
  changes.push({ from: insertAt, to: insertAt, insert });
  return changes.sort((a, b) => a.from - b.from);
}

/** Map an offset in the old source through changes. `assoc` -1 keeps it before inserted text, 1 after. */
export function mapOffset(changes: readonly ChangeSpec[], pos: number, assoc: -1 | 1): number {
  let delta = 0;
  for (const c of [...changes].sort((a, b) => a.from - b.from)) {
    if (c.to < pos || (c.to === pos && c.from < pos)) {
      delta += c.insert.length - (c.to - c.from);
    } else if (c.from <= pos && pos <= c.to) {
      // pos is inside or at the edge of this change.
      if (c.from === pos && c.to === pos) {
        if (assoc > 0) delta += c.insert.length;
      } else {
        return c.from + delta + (assoc > 0 ? c.insert.length : 0);
      }
      break;
    } else break;
  }
  return pos + delta;
}

export interface Applied {
  source: string;
  projection: Projection;
}

/** Apply changes and re-project. Throws if the result is not well-formed (that would be a bug in an operation). */
export function apply(ctx: EditContext, changes: readonly ChangeSpec[]): Applied {
  const source = applyChanges(ctx.source, changes);
  const parsed = parseXml(source);
  if (!parsed.ok) throw new Error(`edit produced invalid XML: ${parsed.errors[0]?.message}`);
  return { source, projection: project(parsed.doc, ctx.projectionOptions) };
}

export function contextAfter(ctx: EditContext, applied: Applied): EditContext {
  const next: EditContext = { href: ctx.href, source: applied.source, projection: applied.projection };
  if (ctx.projectionOptions) next.projectionOptions = ctx.projectionOptions;
  return next;
}

/** The caret in block `blockIndex` of the new projection, just before the content at new source offset `at`. */
export function caretAt(ctx: EditContext, applied: Applied, blockIndex: number, at: number): LogicalPosition {
  const block = applied.projection.blocks[blockIndex]!;
  return makePosition(ctx.href, block, displayOffsetAt(block, at));
}

export function positionIn(ctx: EditContext, block: Block, offset: number): LogicalPosition {
  return makePosition(ctx.href, block, offset);
}

/** Text of the source of an element's start tag without its `id` attribute (for copies, §7.3, §7.6). */
export function startTagWithoutId(source: string, el: XElement): string {
  const id = el.attrs.find((a) => a.name === 'id');
  const tag = source.slice(el.startTag.from, el.startTag.to);
  if (!id) return tag;
  let cut = id.range.from;
  while (cut > el.startTag.from && isXmlWhitespace(source.charCodeAt(cut - 1))) cut--;
  return source.slice(el.startTag.from, cut) + source.slice(id.range.to, el.startTag.to);
}

export function endTag(el: XElement): string {
  return `</${el.name}>`;
}

/**
 * The inline elements (inside `container`, outermost first) whose content strictly contains `p`, after moving
 * `p` out of elements it sits at the very start or end of. Returns the moved point. Used to split elements
 * without leaving empty halves (§7.3, §7.6).
 */
export function splitPath(container: XElement, p: number): { at: number; path: XElement[] } {
  const path: XElement[] = [];
  let el: XElement | undefined = container;
  for (;;) {
    const child: XElement | undefined = el.children.find(
      (c): c is XElement => c.kind === 'element' && c.endTag !== null && c.content.from <= p && p <= c.content.to,
    );
    if (!child) break;
    path.push(child);
    el = child;
  }
  let at = p;
  while (path.length > 0) {
    const inner = path[path.length - 1]!;
    if (at === inner.content.from) at = inner.range.from;
    else if (at === inner.content.to) at = inner.range.to;
    else break;
    path.pop();
  }
  return { at, path };
}
