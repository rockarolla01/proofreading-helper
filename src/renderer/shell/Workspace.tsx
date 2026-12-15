import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { redoDepth, undoDepth } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import {
  calibrate,
  DEFAULT_ANCHOR_PATTERN,
  erratumTextAt,
  MAX_ERRATUM_TEXT,
  openDocument,
  pdfIndexOf,
  wordAtSource,
  wordSourceRanges,
  type Erratum,
  type ErratumText,
  type PageAnchor,
  type PageMap,
} from '../../core/index.js';
import { ErrataDialog } from '../errata/ErrataDialog.js';
import { ErratumDialog, type ErratumFields } from '../errata/ErratumDialog.js';
import type { PdfAction, PdfView } from '../../shared/pdf.js';
import type { OcrCheck, ProjectSettings } from '../../shared/settings.js';
import { scalePatch, WHEEL_STEP_PX, type ScaleKey, type ViewSettings } from '../../shared/view.js';
import { pageAnchorAt } from '../pdf/anchors.js';
import { isSpread } from '../pdf/layout.js';
import { PageMapDialog } from '../pdf/PageMapDialog.js';
import { PdfPane, scanName, type PdfController } from '../pdf/PdfPane.js';
import { RemoveScanDialog } from '../pdf/RemoveScanDialog.js';
import { setCaretWord, setCurrentBlock } from '../source/editor.js';
import type { VisualEditor, VisualStatus } from '../visual/editor.js';
import { matchPdfKey, matchShortcut } from '../visual/keys.js';
import type { Diagnostic } from '../../core/types.js';
import type { AppError, DocumentEntry, OpenedProject, PaneSizes, PdfSource } from '../../shared/ipc.js';
import { contentOf, isDirty, saveStatus, type ConflictChoice, type Session, type SessionDoc } from '../session/session.js';
import { SourceEditor } from '../source/SourceEditor.js';
import { VisualView } from '../visual/VisualView.js';
import { api, GLYPH, logError } from './api.js';
import { ConflictDialog } from './ConflictDialog.js';
import { errorText, useI18n } from './i18n.js';
import { PaneLayout } from './PaneLayout.js';
import { ProjectSettingsDialog } from './ProjectSettingsDialog.js';
import { SideToolbar, type ToolCommand, type ToolToggle } from './SideToolbar.js';

type Load = { href: string; error?: AppError };

const NO_PAGE_MAP: PageMap = { anchorPattern: DEFAULT_ANCHOR_PATTERN, segments: [] };

export function Workspace({
  opened,
  session,
  href,
  onNavigate,
  paneSizes,
  onPaneSizes,
  view,
  autosave,
  projectSettings,
}: {
  view: ViewSettings;
  /** Autosave on (global setting); off: documents with changes are marked `*` until saved. */
  autosave: boolean;
  /** The open project's settings: the elements Ctrl+I / Ctrl+B insert, the misprint highlight. */
  projectSettings: ProjectSettings;
  opened: OpenedProject;
  session: Session;
  href: string;
  onNavigate: (href: string) => void;
  paneSizes: PaneSizes;
  onPaneSizes: (s: PaneSizes) => void;
}) {
  const i18n = useI18n();
  const tags = projectSettings.newTags;
  useSyncExternalStore(session.subscribe, () => session.version);
  const [load, setLoad] = useState<Load | null>(null);
  /** A message about this document (a copy was saved, a reload failed). */
  const [notice, setNotice] = useState<{ href: string; text: string; transient?: boolean } | null>(null);
  const [visual, setVisual] = useState<VisualStatus | null>(null);
  const editor = useRef<VisualEditor | null>(null);
  const pdf = useRef<PdfController | null>(null);
  /** The bar at the top of the window the PDF pane draws its toolbar in. */
  const [pdfToolbarHost, setPdfToolbarHost] = useState<HTMLDivElement | null>(null);
  /** The book's scans; each has its own page map. The one shown is `scan`. */
  const [scans, setScans] = useState<PdfSource[]>(opened.pdfs);
  const [scanId, setScanId] = useState<string | null>(opened.currentPdfId);
  const scan = scans.find((s) => s.id === scanId) ?? null;
  /** Where each scan was left in this session (a switch back opens it there). */
  const scanViews = useRef(new Map<string, PdfView>());
  /** The scan the person is asked about removing. */
  const [removing, setRemoving] = useState<PdfSource | null>(null);
  const pageMap = scan?.pageMap ?? NO_PAGE_MAP;
  const [pageMapOpen, setPageMapOpen] = useState(false);
  /** Settings → Project settings… is open. */
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** The text caret as a source offset, from whichever pane moved it last (for Ctrl+J, Calibrate, follow). */
  const caret = useRef<{ href: string; offset: number } | null>(null);
  /** Follow mode: the page anchor the caret was on last. */
  const followed = useRef<{ href: string; label: string | null } | null>(null);
  /** Page anchors of documents read only to find the page of a caret before the first anchor of its chapter. */
  const anchorCache = useRef(new Map<string, readonly PageAnchor[] | null>());
  const docs = opened.documents;
  const index = docs.findIndex((d) => d.href === href);
  const [errata, setErrata] = useState<Erratum[]>(opened.errata);
  const [errataOpen, setErrataOpen] = useState(false);
  /** The entry being added: its text, and the page found for it. */
  const [adding, setAdding] = useState<{ href: string; text: ErratumText; page: string } | null>(null);
  /** Where the focus was before a dialog took it, to give it back. */
  const focusBefore = useRef<HTMLElement | null>(null);
  /** An errata entry to select once its document is shown (Go to, §8.1). */
  const goToPending = useRef<Erratum | null>(null);

  useEffect(() => {
    let alive = true;
    session.load(href).then(
      (r) => {
        if (alive) setLoad(r.ok ? { href } : { href, error: r.error });
      },
      (e: unknown) => {
        logError(`load ${href}`, e);
        if (alive) setLoad({ href, error: { code: 'unknown', params: { detail: String(e) } } });
      },
    );
    return () => {
      alive = false;
      // Leaving a document saves it if autosave is on (§6.2); its draft stays in memory either way.
      void session.leave(href);
    };
  }, [session, href]);

  // A refusal is shown for a while; other notices stay until the document changes.
  useEffect(() => {
    if (!notice?.transient) return;
    const timer = setTimeout(() => setNotice((n) => (n === notice ? null : n)), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  const notify = (text: string) => setNotice({ href, text, transient: true });

  // ---------------------------------------------------------------- PDF (§9)

  const anchorsOf = async (h: string): Promise<readonly PageAnchor[] | null> => {
    const open = session.get(h);
    if (open) return open.lastValid?.context.projection.pageAnchors ?? null;
    const cache = anchorCache.current;
    if (cache.has(h)) return cache.get(h)!;
    const r = await api.readDocument(h);
    const parsed = r.ok ? openDocument(h, r.value.content) : null;
    const anchors = parsed?.valid ? parsed.context.projection.pageAnchors : null;
    cache.set(h, anchors);
    return anchors;
  };

  /** The page anchor of the text caret: the last one before it, in this document or an earlier one. */
  const caretAnchor = () => {
    const c = caret.current;
    return pageAnchorAt(docs, href, c?.href === href ? c.offset : 0, anchorsOf);
  };

  /** Show a printed page in the PDF; `quiet` (follow mode): no message when it can't. */
  const showLabel = (label: string, quiet = false) => {
    const target = pdfIndexOf(pageMap, label);
    const p = pdf.current;
    const say = (text: string) => {
      if (!quiet) notify(text);
    };
    if (!p || p.pageCount() === 0) return say(i18n.t('pdf.notice.notOpen'));
    switch (target.kind) {
      case 'unknown-label':
        return say(i18n.t('pdf.notice.unknownLabel', { label }));
      case 'not-calibrated':
        return say(i18n.t('pdf.notice.notCalibrated', { label }));
      case 'page':
        if (target.pdfIndex >= p.pageCount()) return say(i18n.t('pdf.notice.beyond', { label, page: target.pdfIndex + 1, count: p.pageCount() }));
        p.goTo(target.pdfIndex, target.half);
    }
  };

  const toCaret = async () => {
    const a = await caretAnchor();
    if (!a) return notify(i18n.t('pdf.notice.noAnchor'));
    showLabel(a.label);
  };

  /** Store the page map of the scan shown. */
  const storePageMap = async (next: PageMap) => {
    if (!scan) return;
    const id = scan.id;
    const put = (m: PageMap) => setScans((list) => list.map((s) => (s.id === id ? { ...s, pageMap: m } : s)));
    put(next);
    try {
      put(await api.setPageMap(opened.id, id, next));
    } catch (e) {
      logError('store page map', e);
    }
  };

  // ---------------------------------------------------------------- scans (§9)

  const selectScan = (id: string) => {
    if (id === scanId || !scans.some((s) => s.id === id)) return;
    setScanId(id);
    void api.selectPdf(opened.id, id).catch((e: unknown) => logError('select scan', e));
  };

  const addScan = async () => {
    const file = await api.choosePdf();
    if (!file) return;
    const r = await api.addPdf(opened.id, file);
    if (!r.ok) return notify(errorText(i18n, r.error));
    const added = r.value;
    const known = scans.some((s) => s.id === added.id);
    if (!known) setScans((list) => [...list, added]);
    setScanId(added.id);
    notify(i18n.t(known ? 'pdf.notice.scanAlready' : 'pdf.notice.scanAdded', { name: scanName(added) }));
  };

  /** `restore`: give the focus back to where it was (not when the project settings dialog stays open). */
  const removeScan = async (s: PdfSource, restore = true) => {
    setRemoving(null);
    if (restore) restoreFocus();
    // The viewer closes first (the next scan, else the previous one, is shown), then main closes the file.
    const i = scans.findIndex((x) => x.id === s.id);
    const rest = scans.filter((x) => x.id !== s.id);
    setScans(rest);
    if (scanId === s.id) setScanId((rest[i] ?? rest[i - 1])?.id ?? null);
    scanViews.current.delete(s.id);
    try {
      const r = await api.removePdf(opened.id, s.id);
      if (r) setScanId(r.currentPdfId);
      notify(i18n.t('pdf.notice.scanRemoved', { name: scanName(s) }));
    } catch (e) {
      logError('remove scan', e);
    }
  };

  /** "Calibrate here": the PDF page shown now is the printed page of the caret's anchor (§9). */
  const calibrateHere = async () => {
    const p = pdf.current;
    const page = p?.currentPage() ?? -1;
    if (!p || page < 0) return notify(i18n.t('pdf.notice.notOpen'));
    const a = await caretAnchor();
    if (!a) return notify(i18n.t('pdf.notice.noAnchor'));
    const size = await p.pageSize(page);
    const perSheet = size && isSpread(size) ? 2 : 1;
    const next = calibrate(pageMap, a.label, page, perSheet);
    if (!next) return notify(i18n.t('pdf.notice.unknownLabel', { label: a.label }));
    if (JSON.stringify(next) === JSON.stringify(pageMap)) return notify(i18n.t('pdf.notice.alreadyCalibrated', { label: a.label, page: page + 1 }));
    await storePageMap(next);
    notify(i18n.t(perSheet === 2 ? 'pdf.notice.calibratedSpread' : 'pdf.notice.calibrated', { label: a.label, page: page + 1 }));
  };

  /** A word is highlighted in the document shown. */
  const wordShown = useRef(false);
  /** Some document's source may still hold a word highlight (the setting was on). */
  const wordsLeft = useRef(false);

  /**
   * Highlight the word at a source offset (the caret of either pane) in both panes, or nothing (§8). While the
   * text pane's parse lags behind the source, the highlights stay as they are (the source's is mapped through
   * the edits) until the new parse is shown.
   */
  const showWord = (offset: number | null) => {
    const ed = editor.current;
    const d = session.get(href);
    if (!ed || !d) return;
    const on = viewRef.current.highlightWord && offset !== null;
    if (!on && !wordShown.current) return; // nothing to clear: no transaction on every caret move while off
    const proj = ed.projection;
    const source = ed.source;
    if (on && (!proj || source === null || source.length !== d.state.doc.length || source !== contentOf(d))) return;
    const w = on && proj ? wordAtSource(proj, offset) : null;
    wordShown.current = w !== null;
    ed.showWord(w && { blockIndex: w.block.index, start: w.start, end: w.end });
    session.dispatch(href, { effects: setCaretWord.of(w ? wordSourceRanges(w) : []), annotations: Transaction.addToHistory.of(false) });
  };

  /** The caret moved in either pane: remember it; in follow mode, show its page when it crosses an anchor. */
  const onCaret = (offset: number) => {
    caret.current = { href, offset };
    showWord(offset);
    if (!view.followCaret) {
      followed.current = null;
      return;
    }
    void caretAnchor().then((a) => {
      if (caret.current?.href !== href || caret.current.offset !== offset) return; // moved on meanwhile
      const label = a?.label ?? null;
      const prev = followed.current;
      followed.current = { href, label };
      if (prev && prev.href === href && prev.label !== label && label !== null) showLabel(label, true);
    });
  };

  // ---------------------------------------------------------------- errata list (§8.1)

  const storeErrata = async (next: Erratum[]) => {
    setErrata(next);
    try {
      const stored = await api.setErrata(opened.id, next);
      if (stored) setErrata(stored);
    } catch (e) {
      logError('store errata', e);
    }
  };

  /**
   * The text an errata entry would be about: the selection of the pane (`source`, or else the text pane), or the
   * word at the caret. A message instead when there is none or the text pane is behind the source.
   */
  const findErratumText = (pane: 'visual' | 'source'): { ok: true; text: ErratumText } | { ok: false; message: string } => {
    const ed = editor.current;
    const d = session.get(href);
    const proj = ed?.projection;
    if (!ed || !d || !proj) return { ok: false, message: i18n.t('erratum.noText') };
    if (ed.source !== contentOf(d)) return { ok: false, message: i18n.t('erratum.notReady') };
    let range: { anchor: number; head: number } | null;
    if (pane === 'source') range = d.state.selection.main;
    else {
      const c = caret.current;
      range = ed.sourceSelection() ?? (c?.href === href ? { anchor: c.offset, head: c.offset } : null);
    }
    const text = range ? erratumTextAt(proj, href, range.anchor, range.head) : null;
    if (!text) return { ok: false, message: i18n.t('erratum.noText') };
    if ([...text.original].length > MAX_ERRATUM_TEXT) return { ok: false, message: i18n.t('erratum.tooLong', { count: MAX_ERRATUM_TEXT }) };
    return { ok: true, text };
  };

  const rememberFocus = () => {
    const el = document.activeElement;
    focusBefore.current = el instanceof HTMLElement && el !== document.body ? el : null;
  };
  const restoreFocus = () => {
    const el = focusBefore.current;
    focusBefore.current = null;
    // After the dialog is gone.
    if (el) setTimeout(() => el.focus({ preventScroll: true }), 0);
  };

  /** Open the Add dialog for a text, with the page of the anchor before it. */
  const startErratum = async (text: ErratumText) => {
    const at = href;
    const a = await pageAnchorAt(docs, at, text.sourceFrom, anchorsOf);
    if (document.querySelector('dialog[open]')) return;
    rememberFocus();
    setAdding({ href: at, text, page: a?.label ?? '' });
  };

  const addErratum = (pane: 'visual' | 'source') => {
    const found = findErratumText(pane);
    if (!found.ok) return notify(found.message);
    void startErratum(found.text);
  };

  const saveErratum = (f: ErratumFields) => {
    const a = adding;
    setAdding(null);
    restoreFocus();
    if (!a) return;
    const now = new Date().toISOString();
    const e: Erratum = {
      id: crypto.randomUUID(),
      href: a.href,
      start: a.text.start,
      end: a.text.end,
      page: f.page,
      original: a.text.original,
      before: a.text.before,
      after: a.text.after,
      correction: f.correction,
      note: f.note,
      createdAt: now,
      updatedAt: now,
    };
    void storeErrata([...errata, e]);
    notify(i18n.t('erratum.added', { original: e.original, correction: e.correction }));
  };

  /** Show an entry's text, selected in the text pane (and, with caret linking, in the source). */
  const goToErratum = (e: Erratum) => {
    setErrataOpen(false);
    focusBefore.current = null;
    if (!docs.some((d) => d.href === e.href)) return notify(i18n.t('errata.missingDocument'));
    if (e.href === href) {
      setTimeout(() => editor.current?.selectRange({ anchor: e.start, head: e.end }), 0);
      return;
    }
    goToPending.current = e;
    onNavigate(e.href);
  };

  const openErrata = () => {
    rememberFocus();
    setErrataOpen(true);
  };

  /** The pane a command applies to: the source while it has the focus, else the text pane. */
  const focusedPane = (): 'visual' | 'source' => (document.activeElement?.closest('.source-pane') ? 'source' : 'visual');

  const errataRef = useRef({ addErratum, openErrata, findErratumText, startErratum, focusedPane });
  useLayoutEffect(() => {
    errataRef.current = { addErratum, openErrata, findErratumText, startErratum, focusedPane };
  });

  // Ctrl+E adds the selection (or the word at the caret) to the list; Ctrl+Shift+E shows the list. Menu items too.
  useEffect(() => {
    const run = (c: 'addErratum' | 'errataList') => {
      const r = errataRef.current;
      if (c === 'addErratum') r.addErratum(r.focusedPane());
      else r.openErrata();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const s = matchShortcut(e);
      if (s !== 'addErratum' && s !== 'errataList') return;
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) run(s);
    };
    window.addEventListener('keydown', onKey);
    const off = api.on('command', (c) => {
      if ((c.type === 'addErratum' || c.type === 'errataList') && !document.querySelector('dialog[open]')) run(c.type);
    });
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, []);

  // The context menu of the text and source panes: Cut, Copy, Paste, Add to errata list.
  useEffect(() => {
    const onMenu = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || document.querySelector('dialog[open]')) return;
      const pane = e.target.closest('.source-pane') ? 'source' : e.target.closest('.visual-pane') ? 'visual' : null;
      if (!pane) return;
      e.preventDefault();
      // After the editors have taken in the selection the click may have made.
      setTimeout(() => {
        const found = errataRef.current.findErratumText(pane);
        api.showEditMenu({ errata: found.ok }).then(
          (choice) => {
            if (choice === 'addErratum' && found.ok) void errataRef.current.startErratum(found.text);
          },
          (err: unknown) => logError('context menu', err),
        );
      }, 0);
    };
    window.addEventListener('contextmenu', onMenu);
    return () => window.removeEventListener('contextmenu', onMenu);
  }, []);

  const pdfAction = (a: PdfAction) => {
    if (a === 'toCaret') void toCaret();
    else if (a === 'calibrate') void calibrateHere();
    else if (a === 'pageMap') {
      if (scan) setPageMapOpen(true);
      else notify(i18n.t('pdf.notice.notOpen'));
    } else if (a === 'addScan') void addScan().catch((e: unknown) => logError('add scan', e));
    else if (a === 'removeScan') {
      if (!scan) return;
      rememberFocus();
      setRemoving(scan);
    } else pdf.current?.run(a);
  };
  // The key and menu listeners are subscribed once and call the latest handler.
  const pdfActionRef = useRef(pdfAction);
  const selectScanRef = useRef(selectScan);
  useLayoutEffect(() => {
    pdfActionRef.current = pdfAction;
    selectScanRef.current = selectScan;
  });

  // PDF keys work while the focus stays in an editor (§9). Capture phase, so the editors never see them (in
  // the source editor Alt+↑ would move a line).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      const action = matchPdfKey({
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        altGraph: e.getModifierState('AltGraph'),
      });
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      pdfActionRef.current(action);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  /** Settings → Project settings… (menu, toolbar and Ctrl+,). */
  const openSettings = () => {
    if (document.querySelector('dialog[open]')) return;
    rememberFocus();
    setSettingsOpen(true);
  };
  const openSettingsRef = useRef(openSettings);
  useLayoutEffect(() => {
    openSettingsRef.current = openSettings;
  });
  // Ctrl+, in every pane; not while a dialog is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || matchShortcut(e) !== 'projectSettings') return;
      e.preventDefault();
      openSettingsRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** Edit → Remove misprint mark (menu and toolbar): in the text pane, with the project's misprint class. */
  const unmarkMisprint = () => editor.current?.unmarkMisprint(projectSettings.ocrCheck.className);
  const unmarkMisprintRef = useRef(unmarkMisprint);
  useLayoutEffect(() => {
    unmarkMisprintRef.current = unmarkMisprint;
  });
  // Ctrl+M: in the text pane only (the editor ignores it when it hasn't the selection).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || matchShortcut(e) !== 'unmarkMisprint') return;
      e.preventDefault();
      if (!document.querySelector('dialog[open]')) unmarkMisprintRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Editing commands from the Edit and Go menus; PDF commands from the PDF menu.
  useEffect(
    () =>
      api.on('command', (c) => {
        if (c.type === 'undo' || c.type === 'redo' || c.type === 'italic' || c.type === 'bold' || c.type === 'previousParagraph' || c.type === 'nextParagraph') {
          editor.current?.command(c.type);
        } else if (c.type === 'pdf') pdfActionRef.current(c.action);
        else if (c.type === 'selectScan') selectScanRef.current(c.id);
        else if (c.type === 'projectSettings') openSettingsRef.current();
        else if (c.type === 'unmarkMisprint') unmarkMisprintRef.current();
      }),
    [],
  );

  /** A button of the vertical toolbar: the same as its menu item. */
  const runTool = (c: ToolCommand) => {
    switch (c) {
      case 'save':
        void session.save(href);
        return;
      case 'undo':
      case 'redo':
      case 'italic':
      case 'bold':
        editor.current?.command(c);
        return;
      case 'unmarkMisprint':
        unmarkMisprint();
        return;
      case 'addErratum':
        addErratum(focusedPane());
        return;
      case 'errataList':
        openErrata();
        return;
      case 'projectSettings':
        openSettings();
    }
  };
  const toggleTool = (t: ToolToggle) => {
    void api.setViewSettings(t === 'singleLine' ? { layout: view.layout === 'single' ? 'multi' : 'single' } : { [t]: !view[t] });
  };

  // View shortcuts work in every pane (layout-independent, §3.3); main stores the setting and updates the menu.
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const v = viewRef.current;
      let patch: Partial<ViewSettings> | null = null;
      switch (matchShortcut(e)) {
        case 'toggleLayout':
          patch = { layout: v.layout === 'single' ? 'multi' : 'single' };
          break;
        case 'scaleUp':
          patch = scalePatch(v, focusedScale(), 1);
          break;
        case 'scaleDown':
          patch = scalePatch(v, focusedScale(), -1);
          break;
        case 'scaleReset':
          patch = scalePatch(v, focusedScale(), 0);
          break;
        case 'toggleInvisibles':
          patch = { showInvisibles: !v.showInvisibles };
          break;
      }
      if (!patch) return;
      e.preventDefault();
      void api.setViewSettings(patch);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // View → Larger / Smaller / Actual text size: the menu keeps the focus where it was.
  useEffect(
    () =>
      api.on('command', (c) => {
        if (c.type === 'scale') void api.setViewSettings(scalePatch(viewRef.current, focusedScale(), c.step));
      }),
    [],
  );

  // Ctrl+wheel over the text or the source pane changes that pane's size (the PDF pane zooms on its own, §9).
  // Small trackpad deltas add up to whole steps; a pause or a turn of direction starts over.
  useEffect(() => {
    let acc = 0;
    let last = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
      const key = wheelScale(e.target);
      if (!key) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      if (e.timeStamp - last > 400 || Math.sign(dy) !== Math.sign(acc)) acc = 0;
      last = e.timeStamp;
      acc += dy;
      if (Math.abs(acc) < WHEEL_STEP_PX) return;
      acc = 0;
      void api.setViewSettings(scalePatch(viewRef.current, key, dy < 0 ? 1 : -1));
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, []);

  /** Caret linking source → text (§8): highlight the paragraph in both panes, scroll the text pane to it. */
  const onSourceCaret = (offset: number) => {
    onCaret(offset);
    const ed = editor.current;
    if (!ed || !viewRef.current.linkToVisual) return;
    const block = ed.revealSource(offset);
    if (block) session.dispatch(href, { effects: setCurrentBlock.of(block.range), annotations: Transaction.addToHistory.of(false) });
  };

  // View → Highlight the word at the caret switched: show or clear the word at the last caret.
  const showWordRef = useRef(showWord);
  useLayoutEffect(() => {
    showWordRef.current = showWord;
  });
  const highlightWord = view.highlightWord;
  useEffect(() => {
    if (highlightWord) {
      wordsLeft.current = true;
      const c = caret.current;
      showWordRef.current(c?.href === href ? c.offset : null);
      return;
    }
    if (!wordsLeft.current) return;
    // Off: every open document's source loses its word, not only the one shown.
    wordsLeft.current = false;
    editor.current?.showWord(null);
    wordShown.current = false;
    for (const d of session.documents) session.dispatch(d.href, { effects: setCaretWord.of([]), annotations: Transaction.addToHistory.of(false) });
  }, [highlightWord, href, session]);

  const doc = load?.href === href && !load.error ? session.get(href) : undefined;
  const error = load?.href === href ? load.error : undefined;

  const resolve = async (choice: ConflictChoice) => {
    const r = await session.resolveConflict(href, choice);
    if (!r.ok) setNotice({ href, text: errorText(i18n, r.error) });
    else if (r.value.copyPath) setNotice({ href, text: i18n.t('notice.copySaved', { path: r.value.copyPath }) });
  };

  const pane = (render: (d: SessionDoc) => ReactNode) =>
    doc ? render(doc) : <div className={error ? 'placeholder error' : 'placeholder'}>{error ? errorText(i18n, error) : i18n.t('pane.loading')}</div>;

  const conflict = doc && saveStatus(doc).kind === 'conflict';

  // Autosave off: documents with changes not yet saved are marked `*` (document list, window title).
  const unsaved = new Set(autosave ? [] : session.documents.filter(isDirty).map((d) => d.href));
  const currentUnsaved = unsaved.has(href);
  useEffect(() => {
    void api.setUnsaved(currentUnsaved);
  }, [currentUnsaved, href]);

  return (
    <div className="workspace">
      <OcrCheckStyle settings={projectSettings.ocrCheck} />
      {/* The PDF pane's toolbar, first; then the EPUB documents. */}
      <div className="pdf-toolbar-host" ref={setPdfToolbarHost} />
      <DocumentBar documents={docs} index={index} unsaved={unsaved} onNavigate={onNavigate} />
      <div className="workspace-main">
      <PaneLayout sizes={paneSizes} onCommit={onPaneSizes}>
        <section className="pane-body pdf-pane" aria-label={i18n.t('pane.pdf')}>
          <PdfPane
            projectId={opened.id}
            scans={scans}
            scan={scan}
            viewOf={(s) => scanViews.current.get(s.id) ?? s.view}
            view={view}
            controllerRef={pdf}
            onAction={(a) => pdfAction(a)}
            onSelectScan={selectScan}
            onViewStored={(id, v) => scanViews.current.set(id, v)}
            onNotice={notify}
            toolbarHost={pdfToolbarHost}
          />
        </section>
        <section className="pane-body visual-pane" aria-label={i18n.t('pane.visual')}>
          {pane((d) => (
            <VisualView
              session={session}
              doc={d}
              view={view}
              tags={tags}
              textWidth={projectSettings.textWidth}
              textLeft={projectSettings.textLeft}
              onTextBox={(patch) => void api.setProjectSettings(patch).catch((e: unknown) => logError('text column', e))}
              editorRef={editor}
              onNotice={notify}
              onStatus={setVisual}
              onCaret={(offset) => onCaret(offset)}
              onShown={() => {
                const g = goToPending.current;
                if (g && g.href === href) {
                  goToPending.current = null;
                  editor.current?.selectRange({ anchor: g.start, head: g.end });
                  return;
                }
                const c = caret.current;
                showWord(c?.href === href ? c.offset : null);
              }}
            />
          ))}
        </section>
        <section className="pane-body source-pane" aria-label={i18n.t('pane.source')}>
          {pane((d) => (
            <SourceEditor session={session} doc={d} scale={view.sourceScale} onCaret={onSourceCaret} />
          ))}
        </section>
      </PaneLayout>
      {view.toolbar && (
        <SideToolbar
          view={view}
          canSave={doc !== undefined && isDirty(doc)}
          canUndo={doc !== undefined && undoDepth(doc.state) > 0}
          canRedo={doc !== undefined && redoDepth(doc.state) > 0}
          onCommand={runTool}
          onToggle={toggleTool}
        />
      )}
      </div>
      <StatusBar href={href} doc={doc} visual={doc ? visual : null} view={view} notice={notice?.href === href ? notice.text : null} />
      {conflict && <ConflictDialog document={documentName(docs, href)} onChoose={resolve} />}
      {removing && (
        <RemoveScanDialog
          name={scanName(removing)}
          onRemove={() => void removeScan(removing)}
          onCancel={() => {
            setRemoving(null);
            restoreFocus();
          }}
        />
      )}
      {settingsOpen && (
        <ProjectSettingsDialog
          opened={opened}
          scans={scans}
          currentScanId={scanId}
          settings={projectSettings}
          onAddScan={() => void addScan().catch((e: unknown) => logError('add scan', e))}
          onRemoveScan={(s) => void removeScan(s, false)}
          onSettings={(patch) => void api.setProjectSettings(patch).catch((e: unknown) => logError('project settings', e))}
          onClose={() => {
            setSettingsOpen(false);
            restoreFocus();
          }}
        />
      )}
      {pageMapOpen && scan && <PageMapDialog map={pageMap} onChange={(m) => void storePageMap(m)} onClose={() => setPageMapOpen(false)} />}
      {adding && (
        <ErratumDialog
          mode="add"
          document={documentName(docs, adding.href)}
          original={adding.text.original}
          before={adding.text.before}
          after={adding.text.after}
          initial={{ page: adding.page, correction: adding.text.original, note: '' }}
          onSave={saveErratum}
          onCancel={() => {
            setAdding(null);
            restoreFocus();
          }}
        />
      )}
      {errataOpen && (
        <ErrataDialog
          errata={errata}
          documents={docs}
          documentName={(h) => documentName(docs, h)}
          onChange={(next) => void storeErrata(next)}
          onGoTo={goToErratum}
          onClose={() => {
            setErrataOpen(false);
            restoreFocus();
          }}
        />
      )}
    </div>
  );
}

/**
 * The misprint highlight (a project setting): elements of the text pane whose source has the chosen class get the
 * chosen background. A style rule, so turning it on or off re-renders nothing.
 */
function OcrCheckStyle({ settings }: { settings: OcrCheck }) {
  const { enabled, className, color } = settings;
  useLayoutEffect(() => {
    if (!enabled) return;
    const style = document.createElement('style');
    style.dataset.ocrCheck = '';
    // The colour is #rrggbb (sanitized in main); the class name is escaped.
    style.textContent = `.visual [data-classes~="${CSS.escape(className)}"] { background-color: ${color}; border-radius: 2px; }`;
    document.head.append(style);
    return () => style.remove();
  }, [enabled, className, color]);
  return null;
}

const documentName = (docs: DocumentEntry[], href: string) => {
  const d = docs.find((x) => x.href === href);
  return d ? (d.title ?? d.fileName) : href;
};

export function documentLabel(t: ReturnType<typeof useI18n>, d: DocumentEntry): string {
  const entry = d.title ? t.t('documentList.entry', { title: d.title, file: d.fileName }) : d.fileName;
  return d.linear ? entry : t.t('documentList.nonLinear', { entry });
}

function DocumentBar({
  documents,
  index,
  unsaved,
  onNavigate,
}: {
  documents: DocumentEntry[];
  index: number;
  /** Documents marked `*`. */
  unsaved: ReadonlySet<string>;
  onNavigate: (href: string) => void;
}) {
  const i18n = useI18n();
  const go = (i: number) => {
    const d = documents[i];
    if (d) onNavigate(d.href);
  };
  return (
    <div className="toolbar epub-toolbar" role="toolbar" aria-label={i18n.t('toolbar.epub')}>
      <span className="bar-prefix" aria-hidden="true">
        {i18n.t('toolbar.epub')}
      </span>
      <button type="button" className="icon" onClick={() => go(index - 1)} disabled={index <= 0} title={i18n.t('toolbar.previousDocument')} aria-label={i18n.t('toolbar.previousDocument')}>
        {GLYPH.previous}
      </button>
      <select className="document-select" value={documents[index]?.href ?? ''} onChange={(e) => onNavigate(e.target.value)} aria-label={i18n.t('toolbar.document')}>
        {documents.map((d) => (
          <option key={d.href} value={d.href}>
            {unsaved.has(d.href) ? i18n.t('documentList.unsaved', { entry: documentLabel(i18n, d) }) : documentLabel(i18n, d)}
          </option>
        ))}
      </select>
      <button type="button" className="icon" onClick={() => go(index + 1)} disabled={index < 0 || index >= documents.length - 1} title={i18n.t('toolbar.nextDocument')} aria-label={i18n.t('toolbar.nextDocument')}>
        {GLYPH.next}
      </button>
      <span className="position">{i18n.t('toolbar.documentPosition', { index: index + 1, count: documents.length })}</span>
    </div>
  );
}

function SaveState({ doc }: { doc: SessionDoc }) {
  const i18n = useI18n();
  const s = saveStatus(doc);
  switch (s.kind) {
    case 'clean':
      return null;
    case 'saved':
      return <span className="save-state saved">{i18n.t('status.save.saved')}</span>;
    case 'unsaved':
      return <span className="save-state unsaved">{i18n.t('status.save.unsaved')}</span>;
    case 'saving':
      return <span className="save-state saving">{i18n.t('status.save.saving')}</span>;
    case 'invalid':
      return <span className="save-state invalid">{i18n.t('status.save.invalid')}</span>;
    case 'conflict':
      return <span className="save-state error">{i18n.t('status.save.conflict')}</span>;
    case 'error':
      return <span className="save-state error">{i18n.t('status.save.error', { message: errorText(i18n, s.error) })}</span>;
  }
}

/** The size Ctrl+= / − / 0 and the View menu change: the source pane's while it has the focus, else the text pane's. */
function focusedScale(): ScaleKey {
  return document.activeElement?.closest('.source-pane') ? 'sourceScale' : 'epubScale';
}

/** The size Ctrl+wheel over `target` changes, or `null` outside the text and source panes. */
function wheelScale(target: EventTarget | null): ScaleKey | null {
  if (!(target instanceof Element)) return null;
  if (target.closest('.source-pane')) return 'sourceScale';
  if (target.closest('.visual-pane')) return 'epubScale';
  return null;
}

function StatusBar({
  href,
  doc,
  visual,
  view,
  notice,
}: {
  href: string;
  doc: SessionDoc | undefined;
  visual: VisualStatus | null;
  view: ViewSettings;
  notice: string | null;
}) {
  const i18n = useI18n();
  const items: string[] = [];
  if (visual && visual.blockIndex >= 0) items.push(i18n.t('status.paragraph', { index: visual.blockIndex + 1, count: visual.blockCount }));
  const marks = visual?.pending?.marks;
  if (marks?.italic !== undefined) items.push(i18n.t(marks.italic ? 'status.pending.italicOn' : 'status.pending.italicOff'));
  if (marks?.bold !== undefined) items.push(i18n.t(marks.bold ? 'status.pending.boldOn' : 'status.pending.boldOff'));
  if (view.layout === 'single') items.push(i18n.t('status.singleLine'));
  if (view.epubScale !== 1) items.push(i18n.t('status.scale', { percent: Math.round(view.epubScale * 100) }));
  if (view.sourceScale !== 1) items.push(i18n.t('status.sourceScale', { percent: Math.round(view.sourceScale * 100) }));
  let first: Diagnostic | undefined;
  if (doc) {
    const p = doc.parsed;
    const errors = p.diagnostics.filter((x) => x.severity === 'error');
    const warnings = p.diagnostics.filter((x) => x.severity === 'warning');
    if (p.valid) {
      items.push(i18n.t('status.blocks', { count: p.context.projection.blocks.length }));
      items.push(i18n.t('status.pageAnchors', { count: p.context.projection.pageAnchors.length }));
    }
    if (errors.length) items.push(i18n.t('status.errors', { count: errors.length }));
    if (warnings.length) items.push(i18n.t('status.warnings', { count: warnings.length }));
    first = errors[0] ?? warnings[0];
  }
  return (
    <footer className="status-bar">
      <span className="status-path" data-content>
        {href}
      </span>
      {doc && <SaveState doc={doc} />}
      {items.map((s) => (
        <span key={s}>{s}</span>
      ))}
      {first && (
        <span className={`status-diagnostic ${first.severity}`}>
          {i18n.t('status.diagnostic', { line: first.line, message: i18n.core(first.code, first.params, first.message) })}
        </span>
      )}
      {notice && <span className="status-notice">{notice}</span>}
    </footer>
  );
}
