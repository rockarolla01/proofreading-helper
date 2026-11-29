import { EditorView } from '@codemirror/view';
import { useLayoutEffect, useRef } from 'react';
import type { OpenDocument } from '../../core/document.js';
import { contentOf, type Session, type SessionDoc } from '../session/session.js';
import { useI18n } from '../shell/i18n.js';
import { diagnosticsSpec, phrases, phrasesCompartment } from './editor.js';

/** The host element; `epwView` is read by the E2E tests. */
export type EditorHost = HTMLDivElement & { epwView?: EditorView };

/**
 * The bottom pane: one CodeMirror view. Each document has its own `EditorState` in the session (so its undo
 * history and draft survive a document switch); the view shows the current one (§3.1).
 */
export function SourceEditor({
  session,
  doc,
  scale,
  onCaret,
}: {
  session: Session;
  doc: SessionDoc;
  /** Display scale of this pane (`ViewSettings.sourceScale`). */
  scale: number;
  /** The person moved the caret in the source (caret linking source → text, §8). */
  onCaret?: (offset: number) => void;
}) {
  const i18n = useI18n();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const shownHref = useRef(doc.href);
  /** The parse whose diagnostics the view shows. */
  const shownParse = useRef<OpenDocument | null>(null);
  const caretListener = useRef(onCaret);
  useLayoutEffect(() => {
    caretListener.current = onCaret;
  });

  useLayoutEffect(() => {
    const v = new EditorView({
      state: doc.state,
      parent: host.current!,
      dispatchTransactions(trs, v) {
        v.update(trs);
        session.update(shownHref.current, v.state, trs.some((tr) => tr.docChanged));
        // Only the person's own moves in this pane; linking from the text pane arrives without focus here.
        if (v.hasFocus && trs.some((tr) => tr.selection || tr.docChanged)) {
          const head = v.state.selection.main.head;
          queueMicrotask(() => caretListener.current?.(head));
        }
      },
    });
    view.current = v;
    // Visual edits and undo from the text pane go through this view while it shows their document.
    session.attach({
      get href() {
        return shownHref.current;
      },
      get state() {
        return v.state;
      },
      dispatch: (tr) => v.dispatch(tr as Parameters<EditorView['dispatch']>[0]),
    });
    // For the E2E tests, which read the whole text (CodeMirror renders only the visible lines).
    (host.current as EditorHost).epwView = v;
    return () => {
      session.attach(null);
      v.destroy();
      view.current = null;
    };
    // The view is created once per session; documents are swapped in below.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [session]);

  // A language switch: new phrases and messages in every open document, without losing their history.
  // Runs before the effect below, which then shows the diagnostics in the new language.
  useLayoutEffect(() => {
    const ext = phrasesCompartment.reconfigure(phrases(i18n));
    for (const d of session.documents) {
      if (view.current && view.current.state === d.state) view.current.dispatch({ effects: ext });
      else session.update(d.href, d.state.update({ effects: ext }).state, false);
    }
    shownParse.current = null;
  }, [i18n, session]);

  // A size change keeps the caret's line where it is on screen, or else the top line.
  const shownScale = useRef<number | null>(null);
  useLayoutEffect(() => {
    const v = view.current;
    const el = host.current;
    if (!v || !el || shownScale.current === scale) return;
    const first = shownScale.current === null;
    shownScale.current = scale;
    const box = v.scrollDOM.getBoundingClientRect();
    const head = v.state.selection.main.head;
    const caret = first ? null : v.coordsAtPos(head);
    const anchor =
      caret && caret.bottom > box.top && caret.top < box.bottom
        ? { pos: head, offset: caret.top - box.top }
        : { pos: v.lineBlockAtHeight(v.scrollDOM.scrollTop).from, offset: 0 };
    el.style.setProperty('--source-scale', String(scale));
    if (first) return;
    v.requestMeasure();
    v.dispatch({ effects: EditorView.scrollIntoView(anchor.pos, { y: 'start', yMargin: Math.max(0, anchor.offset) }) });
  }, [scale]);

    // Show this document's state: after a switch, a reload, or a restore.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    if (v.state !== doc.state) {
      const switched = shownHref.current !== doc.href;
      shownHref.current = doc.href;
      shownParse.current = null;
      v.setState(doc.state);
      if (switched) v.scrollDOM.scrollTo(0, 0);
    }
    // Diagnostics of the latest parse, if it is of the current text (§7.8).
    if (shownParse.current !== doc.parsed && doc.parsedContent === contentOf(doc) && v.state.sliceDoc() === doc.parsedContent) {
      shownParse.current = doc.parsed;
      v.dispatch(diagnosticsSpec(v.state, doc.parsed.diagnostics, i18n));
    }
  });

  return <div className="source-editor" ref={host} />;
}
