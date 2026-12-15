import { undo, redo } from '@codemirror/commands';
import { EditorSelection, Transaction, type EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { OpenDocument } from '../../core/document.js';
import type { NewTags } from '../../core/index.js';
import type { ProjectSettingsPatch } from '../../shared/settings.js';
import type { ViewSettings } from '../../shared/view.js';
import { contentOf, type Session, type SessionDoc } from '../session/session.js';
import { useI18n } from '../shell/i18n.js';
import { setCurrentBlock } from '../source/editor.js';
import { VisualEditor, type EditKind, type VisualHost, type VisualStatus } from './editor.js';
import { dragged, type Side, type TextBox } from './text-box.js';

/**
 * The word around a source offset, so linking scrolls the whole word into view: the source lines don't
 * wrap, and scrolling to the bare caret leaves a word at either end of a long line half behind the edge.
 */
function wordRange(state: EditorState, pos: number) {
  const word = state.wordAt(pos);
  return word ? EditorSelection.range(word.from, word.to) : pos;
}

/** CodeMirror user events: typing and deleting group into one undo step like in any editor; the rest don't. */
const USER_EVENT: Record<EditKind, string> = {
  type: 'input.type',
  delete: 'delete',
  paste: 'input.paste',
  format: 'input.format',
  unmark: 'input.unmark',
  split: 'input.split',
  merge: 'delete.merge',
};

/** The project settings the text column's edges change. */
export type TextBoxPatch = Pick<ProjectSettingsPatch, 'textWidth' | 'textLeft'>;

/** The host element; `epwEditor` is read by the E2E tests. */
export type VisualRoot = HTMLDivElement & { epwEditor?: VisualEditor };

/**
 * The middle pane. React only hosts the container; the editor renders and edits imperatively (§2, §3.3).
 * While the source has errors it keeps showing the last valid projection, read-only, under a banner (§3.2).
 */
export function VisualView({
  session,
  doc,
  view,
  tags,
  textWidth,
  textLeft,
  onTextBox,
  editorRef,
  onNotice,
  onStatus,
  onCaret,
  onShown,
}: {
  session: Session;
  doc: SessionDoc;
  view: ViewSettings;
  /** The elements Ctrl+I / Ctrl+B insert (project setting). */
  tags: NewTags;
  /** Paragraph width at 100 % scale, or `null` for the default (project setting). */
  textWidth: number | null;
  /** Where the text starts, from the pane's left, or `null`: centred (project setting). */
  textLeft: number | null;
  /** The person dragged an edge of the column, or double-clicked one (`null`: back to the default). */
  onTextBox: (patch: TextBoxPatch) => void;
  /** For menu commands and caret linking from the source pane. */
  editorRef: RefObject<VisualEditor | null>;
  onNotice: (text: string) => void;
  onStatus: (s: VisualStatus) => void;
  /** The text caret moved, as a source offset (for the PDF page of the caret). */
  onCaret: (sourceOffset: number) => void;
  /** The text pane shows a new parse (after an edit in the source, a reload, a switch). */
  onShown?: () => void;
}) {
  const i18n = useI18n();
  const box = useRef<VisualRoot>(null);
  const [confirm, setConfirm] = useState<{ message: string; ok: () => void; cancel: () => void } | null>(null);

  // The host reads the latest props through a ref, so the editor is created once.
  const latest = useRef({ session, doc, view, onNotice, onStatus, onCaret, onShown });
  useLayoutEffect(() => {
    latest.current = { session, doc, view, onNotice, onStatus, onCaret, onShown };
  });

  useLayoutEffect(() => {
    const host: VisualHost = {
      parse: () => latest.current.session.parseNow(latest.current.doc.href),
      apply(changes, content, parsed, sourceCaret, kind) {
        const { session: s, doc: d } = latest.current;
        s.dispatch(d.href, { changes, selection: { anchor: sourceCaret }, userEvent: USER_EVENT[kind] });
        s.adoptParse(d.href, content, parsed);
      },
      history(kind) {
        const { session: s, doc: d } = latest.current;
        const cur = s.get(d.href);
        if (!cur) return null;
        const target = { state: cur.state, dispatch: (tr: Transaction) => s.dispatch(d.href, tr) };
        if (!(kind === 'undo' ? undo : redo)(target)) return null;
        return s.get(d.href)!.state.selection.main.head;
      },
      notify: (text) => latest.current.onNotice(text),
      confirm: (message, ok, cancel) => setConfirm({ message, ok, cancel }),
      caretMoved(_pos, block, sourceOffset) {
        const { session: s, doc: d, view: v } = latest.current;
        const spec: TransactionSpec = {
          effects: [setCurrentBlock.of(block.range)],
          // Caret linking is not an edit: it stays out of the undo history.
          annotations: Transaction.addToHistory.of(false),
        };
        if (v.linkToSource) {
          spec.selection = { anchor: sourceOffset };
          const state = s.get(d.href)?.state;
          const target = state ? wordRange(state, sourceOffset) : sourceOffset;
          spec.effects = [setCurrentBlock.of(block.range), EditorView.scrollIntoView(target, { y: 'center', xMargin: 24 })];
        }
        s.dispatch(d.href, spec);
        latest.current.onCaret(sourceOffset);
      },
      status: (st) => latest.current.onStatus(st),
    };
    const editor = new VisualEditor(box.current!, host, i18n);
    editorRef.current = editor;
    box.current!.epwEditor = editor;
    return () => {
      editor.dispose();
      editorRef.current = null;
    };
    // Created once; everything else is passed in below.
    // oxlint-disable-next-line react/exhaustive-deps
  }, []);

  const parsedNow = doc.parsedContent === contentOf(doc) ? doc.parsed : null;
  const invalid = parsedNow && !parsedNow.valid ? parsedNow : null;
  const valid = doc.lastValid;

  useLayoutEffect(() => {
    editorRef.current?.show(doc.href, valid ? valid.context : null, !invalid, i18n);
    latest.current.onShown?.();
  }, [doc.href, valid, invalid, i18n, editorRef]);

  useLayoutEffect(() => {
    editorRef.current?.setView(view);
  }, [view, editorRef]);

  useLayoutEffect(() => {
    editorRef.current?.setTags(tags);
  }, [tags, editorRef]);

  useLayoutEffect(() => {
    editorRef.current?.setTextBox(textWidth, textLeft);
  }, [textWidth, textLeft, editorRef]);

  useLayoutEffect(() => {
    box.current?.parentElement?.scrollTo(0, 0);
  }, [doc.href]);

  return (
    <div className="visual-frame">
      <div className={view.layout === 'single' ? 'visual-scroll single' : 'visual-scroll'}>
        {invalid && <Banner invalid={invalid} />}
        {!valid && invalid && (
          <ul className="diagnostics">
            {invalid.diagnostics.map((d, i) => (
              <li key={i} className={d.severity}>
                {i18n.t('status.diagnostic', { line: d.line, message: i18n.core(d.code, d.params, d.message) })}
              </li>
            ))}
          </ul>
        )}
        {valid && valid.context.projection.blocks.length === 0 && <div className="placeholder">{i18n.t('visual.empty')}</div>}
        <div className={invalid ? 'visual stale' : 'visual'} ref={box} lang="" hidden={!valid} />
        {confirm && (
          <MergeDialog
            message={confirm.message}
            onAnswer={(ok) => {
              setConfirm(null);
              // After the dialog is gone, so the text pane gets the focus back.
              setTimeout(ok ? confirm.ok : confirm.cancel, 0);
            }}
          />
        )}
      </div>
      {valid && view.layout === 'multi' && <EdgeGrips root={box} scale={view.epubScale} editorRef={editorRef} onChange={onTextBox} />}
    </div>
  );
}

/**
 * The left and right edges of the text column in multi-line mode, each dragged on its own: the right one sets the
 * paragraph width (to match the scan's lines), the left one where the text starts; the other edge stays put. Once an
 * edge is dragged the column is no longer centred. A double-click on the left edge centres the column again, on the
 * right edge gives the default width. Stored once the drag ends; while dragging only the text pane reflows.
 */
function EdgeGrips({
  root,
  scale,
  editorRef,
  onChange,
}: {
  root: RefObject<VisualRoot | null>;
  scale: number;
  editorRef: RefObject<VisualEditor | null>;
  onChange: (patch: TextBoxPatch) => void;
}) {
  const i18n = useI18n();
  /** Where the grips are, from the pane's left. */
  const [at, setAt] = useState<Record<Side, number> | null>(null);
  /** The column while dragging, shown next to the edge. */
  const [shown, setShown] = useState<{ side: Side; width: number; left: number } | null>(null);
  const drag = useRef<{ side: Side; x: number; box: TextBox; result: { width: number; left: number } | null } | null>(null);

  // Follow the column's edges: they move with the pane's size, the settings, the scale and the block labels.
  useLayoutEffect(() => {
    const el = root.current;
    const scroller = el?.parentElement;
    if (!el || !scroller) return;
    const place = () => {
      const b = measure(el);
      // Beside the text, not over the label margin or the scroll bar.
      setAt({ left: Math.max(4, b.left - 12), right: Math.min(b.left + b.width + 12, scroller.clientWidth - 4) });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    ro.observe(scroller);
    return () => ro.disconnect();
  }, [root]);

  const finish = () => {
    const d = drag.current;
    drag.current = null;
    setShown(null);
    if (d?.result) onChange({ textWidth: d.result.width, textLeft: d.result.left });
  };

  const grip = (side: Side) => (
    <div
      key={side}
      className={shown?.side === side ? `edge-grip ${side} dragging` : `edge-grip ${side}`}
      style={{ left: at?.[side] ?? 0 }}
      hidden={at === null}
      title={i18n.t(side === 'left' ? 'visual.leftGrip' : 'visual.rightGrip')}
      data-edge-grip={side}
      onPointerDown={(e) => {
        const el = root.current;
        if (e.button !== 0 || !el) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { side, x: e.clientX, box: measure(el), result: null };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const r = dragged(d.box, d.side, e.clientX - d.x, scale);
        if (d.result && r.width === d.result.width && r.left === d.result.left) return;
        d.result = r;
        editorRef.current?.setTextBox(r.width, r.left);
        setShown({ side, ...r });
      }}
      onPointerUp={finish}
      // A cancelled drag (the window lost the pointer): keep what was shown, like a finished one.
      onLostPointerCapture={finish}
      onDoubleClick={() => onChange(side === 'left' ? { textLeft: null } : { textWidth: null })}
    >
      {shown?.side === side && <span className="edge-grip-label">{i18n.t('visual.textBoxValue', { left: String(shown.left), width: String(shown.width) })}</span>}
    </div>
  );

  return (
    <>
      {grip('left')}
      {grip('right')}
    </>
  );
}

/** The column of `el`, the text pane's root, in its scroller. */
function measure(el: HTMLElement): TextBox {
  const scroller = el.parentElement!;
  const style = getComputedStyle(el);
  const padStart = parseFloat(style.paddingLeft);
  const padEnd = parseFloat(style.paddingRight);
  const left = el.getBoundingClientRect().left - scroller.getBoundingClientRect().left - scroller.clientLeft + scroller.scrollLeft + padStart;
  return { left, width: el.clientWidth - padStart - padEnd, minLeft: padStart, maxRight: scroller.clientWidth - padEnd };
}

function Banner({ invalid }: { invalid: Extract<OpenDocument, { valid: false }> }) {
  const i18n = useI18n();
  const first = invalid.diagnostics.find((d) => d.severity === 'error') ?? invalid.diagnostics[0];
  return <div className="banner error">{i18n.t('visual.invalid', { line: first?.line ?? 0 })}</div>;
}

/** Merging drops attributes of the second paragraph: say exactly which, and ask (§7.5). */
function MergeDialog({ message, onAnswer }: { message: string; onAnswer: (ok: boolean) => void }) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    ok.current?.focus();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="dialog merge-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onAnswer(false);
      }}
    >
      <h2 id={`${ids}-title`}>{i18n.t('visual.mergeTitle')}</h2>
      <p>{message}</p>
      <div className="buttons">
        <button type="button" onClick={() => onAnswer(false)} data-choice="cancel">
          {i18n.t('visual.cancel')}
        </button>
        <button type="button" ref={ok} className="primary" onClick={() => onAnswer(true)} data-choice="merge">
          {i18n.t('visual.merge')}
        </button>
      </div>
    </dialog>
  );
}
