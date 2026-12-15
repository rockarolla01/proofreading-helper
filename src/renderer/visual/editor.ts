import {
  applyChanges,
  makePosition,
  openDocument,
  positionToSource,
  resolvePosition,
  sourceToPosition,
  type Block,
  type ChangeSpec,
  type CoreCode,
  type CoreParams,
  type EditContext,
  type EditResult,
  type LogicalPosition,
  type NewTags,
  type OpenDocument,
  type Projection,
  type Selection,
  unwrapClass,
} from '../../core/index.js';
import type { MessageKey, Translator } from '../../shared/i18n/index.js';
import type { ViewSettings } from '../../shared/view.js';
import { blockElementOf, domToOffset, offsetToDom } from './dom.js';
import { hasPending, pendingAt, plan, type Intent, type Pending } from './intent.js';
import { matchShortcut } from './keys.js';
import { decoration, syncBlocks } from './render.js';

/**
 * The visual editor (ARCHITECTURE §3.3, §8): a `contenteditable` root whose every input is intercepted.
 * `beforeinput` → core edit operation → splices on the CodeMirror document (through the host) → re-render
 * of the changed blocks → caret restored from the logical position. The browser never changes the DOM,
 * except during composition (IME, dead keys), which is reverted and applied as one insertion at its end.
 * Imperative DOM, no framework (§2).
 */

export type EditKind = 'type' | 'delete' | 'paste' | 'format' | 'unmark' | 'split' | 'merge';

/** The CSS highlight (`::highlight(caret-word)`) of the word at the caret. */
const WORD_HIGHLIGHT = 'caret-word';

const highlights = (): HighlightRegistry | null => (typeof CSS !== 'undefined' && CSS.highlights ? CSS.highlights : null);

export interface VisualStatus {
  /** Index of the current block, or -1. */
  blockIndex: number;
  blockCount: number;
  pending: Pending | null;
}

export interface VisualHost {
  /** The parse of the document's current text, made now. */
  parse(): OpenDocument | null;
  /** Apply the splices of an edit as one transaction; `content` and `parsed` are its result. */
  apply(changes: ChangeSpec[], content: string, parsed: OpenDocument, sourceCaret: number, kind: EditKind): void;
  /** Undo or redo in the shared history (§3.1). Returns the source caret after it, or null if nothing happened. */
  history(kind: 'undo' | 'redo'): number | null;
  /** A refusal or another message for the status bar. */
  notify(message: string): void;
  /** The operation needs confirmation (merge drops attributes, §7.5). */
  confirm(message: string, onConfirm: () => void, onCancel: () => void): void;
  /** The caret moved in the text pane (for caret linking and the current-block highlight). */
  caretMoved(position: LogicalPosition, block: Block, sourceOffset: number): void;
  status(s: VisualStatus): void;
}

export class VisualEditor {
  private href = '';
  private ctx: EditContext | null = null;
  private t: Translator;
  private editable = false;
  private pending: Pending | null = null;
  /** The selection the editor set last; a `selectionchange` to it is not a caret move by the user. */
  private expected: Selection | null = null;
  private composing: { sel: Selection | null } | null = null;
  private current = -1;
  private ghost: HTMLElement | null = null;
  private selectedAtom: HTMLElement | null = null;
  private view: ViewSettings | null = null;
  private tags: NewTags | undefined;
  private readonly cleanup: (() => void)[] = [];

  constructor(
    readonly root: HTMLElement,
    private readonly host: VisualHost,
    t: Translator,
  ) {
    this.t = t;
    root.spellcheck = false;
    root.translate = false;
    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      root.addEventListener(type, fn);
      this.cleanup.push(() => root.removeEventListener(type, fn));
    };
    on('beforeinput', (e) => this.onBeforeInput(e));
    on('keydown', (e) => this.onKeyDown(e));
    on('compositionstart', () => this.onCompositionStart());
    on('compositionend', (e) => this.onCompositionEnd(e));
    on('paste', (e) => this.onPaste(e));
    on('copy', (e) => this.onCopy(e, false));
    on('cut', (e) => this.onCopy(e, true));
    on('drop', (e) => e.preventDefault());
    on('dragstart', (e) => e.preventDefault());
    const sel = () => this.onSelectionChange();
    document.addEventListener('selectionchange', sel);
    this.cleanup.push(() => document.removeEventListener('selectionchange', sel));
  }

  dispose(): void {
    for (const f of this.cleanup) f();
    this.showWord(null);
  }

  get projection(): Projection | null {
    return this.ctx?.projection ?? null;
  }

  /** The source text the projection shown was made from; it lags behind the source while a parse is pending. */
  get source(): string | null {
    return this.ctx?.source ?? null;
  }

  // ------------------------------------------------------------------ showing

  /**
   * Show a document: its last valid parse, and whether it can be edited (not while the source has errors,
   * §3.2). Renders only what changed; keeps the caret by logical position.
   */
  show(href: string, ctx: EditContext | null, editable: boolean, t: Translator): void {
    const switched = href !== this.href;
    const force = t !== this.t || switched;
    this.t = t;
    if (switched) {
      this.href = href;
      this.pending = null;
      this.expected = null;
      this.current = -1;
    }
    if (ctx !== this.ctx || force) {
      const keep = !switched && this.hasFocus() ? this.readSelection() : null;
      this.ctx = ctx;
      this.render(force);
      if (keep) this.select(keep);
      else this.highlight(this.current);
    }
    this.setEditable(editable && ctx !== null);
    this.report();
  }

  private render(force: boolean): void {
    this.ghost = null;
    this.selectedAtom = null;
    // The word's DOM range may be gone; the caller shows the word again for the new rendering.
    this.showWord(null);
    if (!this.ctx) {
      this.root.replaceChildren();
      return;
    }
    syncBlocks(this.root, this.ctx.projection, this.ctx.source, this.t, force);
    if (this.current >= this.ctx.projection.blocks.length) this.current = -1;
    this.highlight(this.current);
  }

  private setEditable(on: boolean): void {
    this.editable = on;
    this.root.contentEditable = on ? 'true' : 'false';
  }

  hasFocus(): boolean {
    const s = document.getSelection();
    return !!s && s.rangeCount > 0 && this.root.contains(s.anchorNode);
  }

  focus(): void {
    this.root.focus({ preventScroll: true });
  }

  /**
   * View settings (§8): layout mode, display scale, invisibles, block labels. On a mode or scale change the
   * current block stays at the same height in the viewport.
   */
  /** The elements Ctrl+I / Ctrl+B wrap new text in (the project's setting, §7.3). */
  setTags(tags: NewTags): void {
    this.tags = tags;
  }

  setView(v: ViewSettings): void {
    const prev = this.view;
    this.view = v;
    const scroller = this.scroller();
    const anchor = prev && (prev.layout !== v.layout || prev.epubScale !== v.epubScale) ? this.anchorBlock() : null;
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    this.root.classList.toggle('single', v.layout === 'single');
    this.root.classList.toggle('show-invisibles', v.showInvisibles);
    this.root.classList.toggle('show-labels', v.blockLabels);
    this.root.style.setProperty('--epub-scale', String(v.epubScale));
    if (anchor && scroller) {
      scroller.scrollTop += anchor.getBoundingClientRect().top - before;
      if (this.hasFocus()) this.revealCaret();
    }
  }

  /**
   * The paragraph column (the project's settings): its width in CSS pixels at 100 % scale, or `null` for the default;
   * the text's left edge in pixels from the pane's left, or `null` to centre the column. The current block stays at
   * the same height in the viewport while the text reflows.
   */
  setTextBox(width: number | null, left: number | null): void {
    // Style properties, not classes: React owns the root's class list.
    const max = width === null ? '' : `calc(${width}px * var(--epub-scale, 1))`;
    // The margin puts the text (not the label margin) at `left`; at least 200px of text stays in a narrow pane.
    const start = left === null ? '' : `max(0px, min(${left}px - var(--pad-start), 100% - 200px - var(--pad-start) - var(--pad-end)))`;
    const style = this.root.style;
    if (style.getPropertyValue('--text-max') === max && style.getPropertyValue('--text-start') === start) return;
    const anchor = this.anchorBlock();
    const before = anchor ? anchor.getBoundingClientRect().top : 0;
    for (const [prop, value] of [['--text-max', max], ['--text-start', start]] as const) {
      if (value) style.setProperty(prop, value);
      else style.removeProperty(prop);
    }
    const scroller = this.scroller();
    if (anchor && scroller) scroller.scrollTop += anchor.getBoundingClientRect().top - before;
  }

  private scroller(): HTMLElement | null {
    return this.root.parentElement;
  }

  /** The current block if it is on screen, else the first block on screen. */
  private anchorBlock(): HTMLElement | null {
    const sc = this.scroller();
    if (!sc) return null;
    const box = sc.getBoundingClientRect();
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      return r.bottom > box.top && r.top < box.bottom;
    };
    const cur = this.blockEl(this.current);
    if (cur && visible(cur)) return cur;
    return [...this.root.children].find((c): c is HTMLElement => c instanceof HTMLElement && visible(c)) ?? null;
  }

  private blockEl(index: number): HTMLElement | null {
    if (index < 0) return null;
    const el = this.root.children[index];
    return el instanceof HTMLElement && el.dataset.index === String(index) ? el : null;
  }

  // ------------------------------------------------------------------ positions

  private point(node: Node | null, offset: number): LogicalPosition | null {
    const proj = this.projection;
    if (!node || !proj || proj.blocks.length === 0) return null;
    if (node === this.root) {
      // Between blocks: the start of the next one, or the end of the last.
      const b = proj.blocks[Math.min(offset, proj.blocks.length - 1)]!;
      return makePosition(this.href, b, offset >= proj.blocks.length ? b.units.length : 0);
    }
    const el = blockElementOf(node, this.root);
    if (!el) return null;
    const block = proj.blocks[Number(el.dataset.index)];
    if (!block) return null;
    return makePosition(this.href, block, domToOffset(el, node, offset, block.units.length));
  }

  private readSelection(): Selection | null {
    const s = document.getSelection();
    if (!s || s.rangeCount === 0 || !this.root.contains(s.anchorNode) || !this.root.contains(s.focusNode)) return null;
    const anchor = this.point(s.anchorNode, s.anchorOffset);
    const head = this.point(s.focusNode, s.focusOffset);
    return anchor && head ? { anchor, head } : null;
  }

  private domPoint(pos: LogicalPosition): { node: Node; offset: number } | null {
    const proj = this.projection;
    const r = proj ? resolvePosition(proj, pos) : null;
    if (!r) return null;
    const el = this.blockEl(r.block.index);
    if (!el) return null;
    if (this.ghost && this.ghost.parentNode === el && r.offset === r.block.units.length) return { node: el, offset: el.childNodes.length };
    return offsetToDom(el, r.offset, pos.affinity);
  }

  /** Put the DOM selection at a logical selection. */
  private select(sel: Selection): void {
    const a = this.domPoint(sel.anchor);
    const h = this.domPoint(sel.head);
    const s = document.getSelection();
    if (!a || !h || !s) return;
    this.expected = sel;
    s.setBaseAndExtent(a.node, a.offset, h.node, h.offset);
    this.markAtom(sel);
    this.caretChanged(sel, true);
  }

  // ------------------------------------------------------------------ caret

  private onSelectionChange(): void {
    if (this.composing) return;
    const sel = this.readSelection();
    if (!sel) return;
    const ours = this.expected !== null && sameSelection(sel, this.expected);
    if (!ours) {
      this.expected = null;
      // A caret move drops pending marks and a held space (§7.1).
      if (this.pending && !pendingAt(this.pending, sel)) this.setPending(null);
      this.markAtom(null);
    }
    this.caretChanged(sel, ours);
  }

  private caretChanged(sel: Selection, ours: boolean): void {
    const proj = this.projection;
    const r = proj ? resolvePosition(proj, sel.head) : null;
    if (!proj || !r) return;
    this.highlight(r.block.index);
    const src = positionToSource(proj, sel.head);
    if (src !== null) this.host.caretMoved(sel.head, r.block, src);
    if (!ours) this.report();
  }

  private highlight(index: number): void {
    if (index !== this.current) this.blockEl(this.current)?.classList.remove('current');
    this.current = index;
    this.blockEl(index)?.classList.add('current');
    this.report();
  }

  private report(): void {
    this.host.status({ blockIndex: this.current, blockCount: this.projection?.blocks.length ?? 0, pending: hasPending(this.pending) ? this.pending : null });
  }

  /** Keep the caret on screen, with some context on both sides in single-line mode (§8). */
  private revealCaret(): void {
    const sc = this.scroller();
    const s = document.getSelection();
    if (!sc || !s || s.rangeCount === 0) return;
    const range = s.getRangeAt(0).cloneRange();
    range.collapse(false);
    let rect = range.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) {
      const el = this.blockEl(this.current);
      if (!el) return;
      rect = el.getBoundingClientRect();
    }
    const box = sc.getBoundingClientRect();
    const marginY = Math.min(40, box.height / 4);
    if (rect.top < box.top + marginY) sc.scrollTop -= box.top + marginY - rect.top;
    else if (rect.bottom > box.bottom - marginY) sc.scrollTop += rect.bottom - (box.bottom - marginY);
    const marginX = box.width * 0.15;
    if (rect.left < box.left + marginX) sc.scrollLeft -= box.left + marginX - rect.left;
    else if (rect.right > box.right - marginX) sc.scrollLeft += rect.right - (box.right - marginX);
  }

  /** Highlight an atomic marker the core selected before deleting it (§7.2). */
  private markAtom(sel: Selection | null): void {
    this.selectedAtom?.classList.remove('atom-selected');
    this.selectedAtom = null;
    const proj = this.projection;
    if (!sel || !proj || sel.anchor.blockIndex !== sel.head.blockIndex || Math.abs(sel.anchor.offset - sel.head.offset) !== 1) return;
    const r = resolvePosition(proj, sel.anchor);
    const i = Math.min(sel.anchor.offset, sel.head.offset);
    if (!r || r.block.units[i]?.kind !== 'atom') return;
    const el = this.blockEl(r.block.index)?.querySelector<HTMLElement>(`[data-unit="${i}"]`);
    if (el) {
      el.classList.add('atom-selected');
      this.selectedAtom = el;
    }
  }

  private setPending(p: Pending | null): void {
    this.pending = hasPending(p) ? p : null;
    this.ghost?.remove();
    this.ghost = null;
    // A space held at the end of a block is drawn there; one held by stepping over a space needs no mark.
    const at = this.pending?.space && this.pending.insertAt === undefined ? this.pending.at : null;
    const proj = this.projection;
    const r = at && proj ? resolvePosition(proj, at) : null;
    const el = r ? this.blockEl(r.block.index) : null;
    if (el) {
      // The held space is drawn after the block's text; it is not in the source yet.
      this.ghost = decoration(document.createElement('span'));
      this.ghost.className = 'pending-space';
      this.ghost.contentEditable = 'false';
      this.ghost.textContent = ' ';
      el.append(this.ghost);
    }
    this.report();
  }

  /**
   * Highlight the word at the caret (§8), display offsets `[start, end)` in a block, or nothing. Drawn with the
   * CSS Custom Highlight API, so the rendered DOM (and the selection in it) is not touched.
   */
  showWord(w: { blockIndex: number; start: number; end: number } | null): void {
    const reg = highlights();
    if (!reg) return;
    const el = w ? this.blockEl(w.blockIndex) : null;
    if (!w || !el || w.end <= w.start) {
      reg.delete(WORD_HIGHLIGHT);
      return;
    }
    const a = offsetToDom(el, w.start, 'before');
    const b = offsetToDom(el, w.end, 'after');
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    reg.set(WORD_HIGHLIGHT, new Highlight(range));
  }

  /** The selection as source offsets `[anchor, head]`, while the text pane has it; else `null`. */
  sourceSelection(): { anchor: number; head: number } | null {
    const proj = this.projection;
    const sel = this.readSelection();
    if (!proj || !sel) return null;
    const anchor = positionToSource(proj, sel.anchor);
    const head = positionToSource(proj, sel.head);
    return anchor === null || head === null ? null : { anchor, head };
  }

  /** Select a range (going to an errata entry, §8.1): focus, select, and scroll it into view. */
  selectRange(sel: Selection): void {
    if (!this.ctx) return;
    this.focus();
    this.select(sel);
    this.revealCaret();
  }

  /**
   * The source caret moved (caret linking source → text, §8): highlight the block and scroll it into view.
   * The text pane's own selection is left alone; focus stays in the source.
   */
  revealSource(offset: number): Block | null {
    const proj = this.projection;
    if (!proj) return null;
    const pos = sourceToPosition(proj, this.href, offset);
    const r = pos ? resolvePosition(proj, pos) : null;
    if (!r) return null;
    this.highlight(r.block.index);
    this.blockEl(r.block.index)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return r.block;
  }

  // ------------------------------------------------------------------ commands

  /** Menu and keyboard commands. */
  command(c: 'undo' | 'redo' | 'italic' | 'bold' | 'previousParagraph' | 'nextParagraph'): void {
    switch (c) {
      case 'undo':
      case 'redo':
        return this.history(c);
      case 'italic':
      case 'bold':
        return this.input({ type: 'toggle', mark: c });
      case 'previousParagraph':
      case 'nextParagraph':
        return this.moveParagraph(c === 'nextParagraph' ? 1 : -1);
    }
  }

  /**
   * Remove the mark of a possible misprint (elements with the project's class `className`) at the caret or in the
   * selection. One step in the shared history, so Undo puts the mark back.
   */
  unmarkMisprint(className: string): void {
    if (!this.editable) return;
    const ctx = this.refresh();
    const sel = ctx ? this.readSelection() : null;
    if (!ctx || !sel) return;
    this.setPending(null);
    const noop = () => {};
    this.result(ctx, unwrapClass(ctx, sel, className), 'unmark', noop, noop);
  }

  private moveParagraph(dir: 1 | -1): void {
    const proj = this.projection;
    if (!proj || proj.blocks.length === 0) return;
    const sel = this.readSelection();
    const from = sel ? sel.head.blockIndex : this.current;
    const to = from < 0 ? (dir > 0 ? 0 : proj.blocks.length - 1) : Math.max(0, Math.min(proj.blocks.length - 1, from + dir));
    this.focus();
    this.select({ anchor: makePosition(this.href, proj.blocks[to]!, 0), head: makePosition(this.href, proj.blocks[to]!, 0) });
    this.blockEl(to)?.scrollIntoView({ block: 'nearest' });
    this.revealCaret();
  }

  private history(kind: 'undo' | 'redo'): void {
    const head = this.host.history(kind);
    if (head === null) return;
    const parsed = this.host.parse();
    if (!parsed?.valid) return; // the source is invalid now; the view shows the banner
    this.setPending(null);
    this.ctx = parsed.context;
    this.render(false);
    const pos = sourceToPosition(parsed.context.projection, this.href, head);
    if (pos && this.hasFocusOrRoot()) {
      this.select({ anchor: pos, head: pos });
      this.revealCaret();
    }
    this.setEditable(true);
  }

  private hasFocusOrRoot(): boolean {
    return this.hasFocus() || document.activeElement === this.root;
  }

  // ------------------------------------------------------------------ input

  /** Bring the rendering up to date with the current text before an edit (the source may have just changed). */
  private refresh(): EditContext | null {
    const parsed = this.host.parse();
    if (!parsed?.valid) {
      this.setEditable(false);
      return null;
    }
    if (parsed.context !== this.ctx) {
      const keep = this.readSelection();
      this.ctx = parsed.context;
      this.render(false);
      if (keep) this.select(keep);
    }
    return this.ctx;
  }

  private input(intent: Intent, at?: Selection | null, confirmed = false): void {
    if (!this.editable) return;
    const ctx = this.refresh();
    if (!ctx) return;
    const sel = at ?? this.readSelection();
    if (!sel) return;
    const out = plan(ctx, sel, intent, this.pending, confirmed, this.tags);
    if (out.kind === 'pending') {
      this.setPending(out.pending);
      const caret = out.caret ?? (out.pending?.space ? out.pending.at : null);
      if (caret) this.select({ anchor: caret, head: caret });
      return;
    }
    const back = () => {
      this.focus();
      this.select(sel);
    };
    const retry = () => {
      back();
      this.input(intent, sel, true);
    };
    this.result(ctx, out.result, kindOf(intent), retry, back);
    if (out.result.kind === 'change') this.setPending(out.pending);
    if (out.pending?.space && out.result.kind === 'change') this.select({ anchor: out.pending.at, head: out.pending.at });
  }

  private result(ctx: EditContext, res: EditResult, kind: EditKind, retry: () => void, cancel: () => void): void {
    switch (res.kind) {
      case 'change': {
        const content = applyChanges(ctx.source, res.changes);
        const parsed = openDocument(ctx.href, content, ctx.projectionOptions);
        if (!parsed.valid) {
          // An operation produced invalid XML: a bug in the core. Nothing is applied.
          this.notify(this.t.t('visual.unsupported'));
          return;
        }
        const proj = parsed.context.projection;
        // Backspace/Delete at a block edge merged two blocks (§7.5).
        const k = kind === 'delete' && proj.blocks.length < ctx.projection.blocks.length ? 'merge' : kind;
        this.host.apply(res.changes, content, parsed, positionToSource(proj, res.caret) ?? 0, k);
        this.ctx = parsed.context;
        this.render(false);
        this.select(res.selection ?? { anchor: res.caret, head: res.caret });
        this.revealCaret();
        return;
      }
      case 'select':
        this.select(res.selection);
        return;
      case 'confirm':
        this.host.confirm(this.t.core(res.code, res.params, res.message), retry, cancel);
        return;
      case 'refuse':
        this.refuse(res.code, res.params, res.reason);
        return;
    }
  }

  private refuse(code: CoreCode, params: CoreParams, english: string): void {
    this.notify(this.t.core(code, params, english));
  }

  private notify(message: string): void {
    this.host.notify(message);
  }

  private unsupported(key: MessageKey = 'visual.unsupported'): void {
    this.notify(this.t.t(key));
  }

  private onBeforeInput(e: InputEvent): void {
    // Composition changes the DOM; it is reverted and applied at its end (§3.3).
    if (this.composing || e.isComposing || e.inputType === 'insertCompositionText') return;
    e.preventDefault();
    const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
    switch (e.inputType) {
      case 'insertText':
        return this.input({ type: 'insert', text });
      case 'insertReplacementText': {
        // Spellcheck or autocorrect: the range to replace is the event's target range.
        const r = e.getTargetRanges()[0];
        const anchor = r ? this.point(r.startContainer, r.startOffset) : null;
        const head = r ? this.point(r.endContainer, r.endOffset) : null;
        return this.input({ type: 'insert', text }, anchor && head ? { anchor, head } : null);
      }
      case 'insertFromPaste':
        return this.input({ type: 'paste', text });
      case 'insertParagraph':
        return this.input({ type: 'split' });
      case 'insertLineBreak':
        return this.unsupported('visual.lineBreakUnsupported');
      case 'deleteContentBackward':
        return this.input({ type: 'deleteBackward', granularity: 'char' });
      case 'deleteWordBackward':
        return this.input({ type: 'deleteBackward', granularity: 'word' });
      case 'deleteContentForward':
        return this.input({ type: 'deleteForward', granularity: 'char' });
      case 'deleteWordForward':
        return this.input({ type: 'deleteForward', granularity: 'word' });
      case 'deleteContent':
      case 'deleteByCut':
        return this.input({ type: 'deleteSelection' });
      case 'historyUndo':
        return this.history('undo');
      case 'historyRedo':
        return this.history('redo');
      case 'formatItalic':
        return this.input({ type: 'toggle', mark: 'italic' });
      case 'formatBold':
        return this.input({ type: 'toggle', mark: 'bold' });
      default:
        // Anything else is refused, never passed through (§3.3).
        return this.unsupported();
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const s = matchShortcut(e);
    switch (s) {
      case 'undo':
      case 'redo':
      case 'italic':
      case 'bold':
      case 'previousParagraph':
      case 'nextParagraph':
        e.preventDefault();
        this.command(s);
        return;
    }
    // Ctrl+Backspace etc. arrive as beforeinput. Shift+Enter: insertLineBreak (refused there).
  }

  private onCompositionStart(): void {
    this.composing = { sel: this.readSelection() };
  }

  private onCompositionEnd(e: CompositionEvent): void {
    const sel = this.composing?.sel ?? null;
    this.composing = null;
    // The browser changed the DOM during composition: render the projection again, then apply the text.
    this.render(true);
    if (sel) this.select(sel);
    if (e.data && sel) this.input({ type: 'insert', text: e.data }, sel);
  }

  private onPaste(e: ClipboardEvent): void {
    e.preventDefault();
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text) this.input({ type: 'paste', text });
  }

  /** Copy plain text: the displayed characters without markers; paragraphs separated by line breaks. */
  private onCopy(e: ClipboardEvent, cut: boolean): void {
    const proj = this.projection;
    const sel = this.readSelection();
    if (!proj || !sel || !e.clipboardData) return;
    e.preventDefault();
    const [a, b] = order(sel);
    const parts: string[] = [];
    for (let i = a.blockIndex; i <= b.blockIndex; i++) {
      const block = proj.blocks[i];
      if (!block) continue;
      const units = block.units.slice(i === a.blockIndex ? a.offset : 0, i === b.blockIndex ? b.offset : block.units.length);
      parts.push(units.map((u) => (u.kind === 'atom' ? (u.atom.type === 'br' ? '\n' : '') : u.text)).join(''));
    }
    e.clipboardData.setData('text/plain', parts.join('\n'));
    if (cut) this.input({ type: 'deleteSelection' });
  }
}

function kindOf(intent: Intent): EditKind {
  switch (intent.type) {
    case 'insert':
      return 'type';
    case 'paste':
      return 'paste';
    case 'toggle':
      return 'format';
    case 'split':
      return 'split';
    case 'deleteSelection':
    case 'deleteBackward':
    case 'deleteForward':
      return 'delete';
  }
}

function order(sel: Selection): [LogicalPosition, LogicalPosition] {
  const { anchor: a, head: h } = sel;
  return a.blockIndex < h.blockIndex || (a.blockIndex === h.blockIndex && a.offset <= h.offset) ? [a, h] : [h, a];
}

function sameSelection(a: Selection, b: Selection): boolean {
  const eq = (x: LogicalPosition, y: LogicalPosition) => x.blockIndex === y.blockIndex && x.offset === y.offset;
  return eq(a.anchor, b.anchor) && eq(a.head, b.head);
}
