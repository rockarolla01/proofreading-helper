import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { adjustStep, READING_GUIDE_AT, type PdfAction, type PdfView } from '../../shared/pdf.js';
import type { ViewSettings } from '../../shared/view.js';
import { api, GLYPH, logError } from '../shell/api.js';
import { errorText, useI18n } from '../shell/i18n.js';
import type { Size } from './layout.js';
import { PdfViewer, type PdfStatus } from './viewer.js';

/** What the workspace asks of the PDF pane (Ctrl+J, Calibrate, follow mode). */
export interface PdfController {
  run(action: PdfAction): void;
  goTo(index: number, half?: 0 | 1): void;
  /** The most visible page, or -1 while the PDF is not open. */
  currentPage(): number;
  pageCount(): number;
  pageSize(index: number): Promise<Size | null>;
}

/** The host element; `epwViewer` is read by the E2E tests and the benchmark. */
export type PdfRoot = HTMLDivElement & { epwViewer?: PdfViewer };

/** How long the view has to rest before it is stored in the project. */
const STORE_DELAY_MS = 400;

type Load = { state: 'loading' } | { state: 'open' } | { state: 'error'; message: string };

/**
 * The top pane (ARCHITECTURE §9): a toolbar and the viewer. React only hosts the scroll container; the viewer
 * draws imperatively. Actions that need the text caret (Ctrl+J, Calibrate, the page map) go to the workspace.
 */
export function PdfPane({
  projectId,
  initialView,
  view,
  controllerRef,
  onAction,
  onNotice,
}: {
  projectId: string;
  initialView: PdfView;
  view: ViewSettings;
  controllerRef: RefObject<PdfController | null>;
  /** Toolbar buttons that the workspace handles. */
  onAction: (action: 'toCaret' | 'calibrate' | 'pageMap') => void;
  onNotice: (text: string) => void;
}) {
  const i18n = useI18n();
  const scroller = useRef<PdfRoot>(null);
  const viewer = useRef<PdfViewer | null>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  /** Where the focus was before the page box got it (Go to page…): it goes back there after Enter or Escape. */
  const returnFocus = useRef<HTMLElement | null>(null);
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [status, setStatus] = useState<PdfStatus | null>(null);
  const [pageText, setPageText] = useState<string | null>(null);
  const latest = useRef({ view, onNotice, i18n });
  useLayoutEffect(() => {
    latest.current = { view, onNotice, i18n };
  });

  // One viewer per project; the initial view is read once.
  const initial = useRef(initialView);
  useLayoutEffect(() => {
    let pending: PdfView | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const store = () => {
      clearTimeout(timer);
      timer = undefined;
      if (pending) void api.setPdfView(projectId, pending).catch((e: unknown) => logError('store pdf view', e));
      pending = null;
    };
    const v = new PdfViewer(
      scroller.current!,
      {
        readRange: (b, e) => api.readPdf(projectId, b, e),
        viewChanged(next) {
          pending = next;
          clearTimeout(timer);
          timer = setTimeout(store, STORE_DELAY_MS);
        },
        status: (s) => setStatus((old) => (old && sameStatus(old, s) ? old : s)),
        error: (context, e) => logError(context, e),
      },
      initial.current,
    );
    viewer.current = v;
    scroller.current!.epwViewer = v;
    // Closing the window does not unmount the pane: send a view that is still waiting now, before the
    // workspace answers main with `closeWindow()` (IPC keeps the order). If the close is cancelled, nothing is lost.
    const offClose = api.on('closeRequested', store);
    let alive = true;
    api
      .openPdf(projectId)
      .then(async (r) => {
        if (!alive) return;
        if (!r.ok) {
          setLoad({ state: 'error', message: errorText(latest.current.i18n, r.error) });
          return;
        }
        await v.open(r.value.size, r.value.initial);
        if (alive) setLoad({ state: 'open' });
      })
      .catch((e: unknown) => {
        logError('open pdf', e);
        if (alive) setLoad({ state: 'error', message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      alive = false;
      offClose();
      store();
      v.dispose();
      viewer.current = null;
    };
  }, [projectId]);

  const run = (action: PdfAction) => {
    const v = viewer.current;
    const { view: settings, onNotice: notice, i18n: t } = latest.current;
    switch (action) {
      case 'stepUp':
      case 'stepDown':
        return v?.step(action === 'stepDown' ? 1 : -1, settings.pdfStep);
      case 'previousPage':
      case 'nextPage':
        return v?.pageStep(action === 'nextPage' ? 1 : -1);
      case 'firstPage':
        return v?.first();
      case 'lastPage':
        return v?.last();
      case 'zoomIn':
      case 'zoomOut':
        return v?.zoomStep(action === 'zoomIn' ? 1 : -1);
      case 'fitWidth':
        return v?.setZoom('fit-width');
      case 'fitPage':
        return v?.setZoom('fit-page');
      case 'goToPage':
        pageInput.current?.focus();
        pageInput.current?.select();
        return;
      case 'stepSmaller':
      case 'stepLarger': {
        const step = adjustStep(settings.pdfStep, action === 'stepLarger' ? 1 : -1);
        void api.setViewSettings({ pdfStep: step });
        notice(t.t('pdf.notice.step', { percent: t.number(Math.round(step * 1000) / 10) }));
        return;
      }
      case 'toCaret':
      case 'calibrate':
      case 'pageMap':
        return onAction(action);
    }
  };
  const runRef = useRef(run);
  useLayoutEffect(() => {
    runRef.current = run;
  });

  useLayoutEffect(() => {
    controllerRef.current = {
      run: (a) => runRef.current(a),
      goTo: (i, half) => viewer.current?.goTo(i, half),
      currentPage: () => viewer.current?.currentPage() ?? -1,
      pageCount: () => viewer.current?.pageCount ?? 0,
      pageSize: (i) => viewer.current?.pageSize(i) ?? Promise.resolve(null),
    };
    return () => {
      controllerRef.current = null;
    };
  }, [controllerRef]);

  const open = load.state === 'open' && status !== null && status.count > 0;
  const page = status && status.page >= 0 ? status.page + 1 : 0;
  const goToTyped = () => {
    const n = Number(pageText);
    if (pageText !== null && Number.isInteger(n) && status) viewer.current?.goTo(Math.max(1, Math.min(status.count, n)) - 1);
    setPageText(null);
  };
  const guide = view.readingGuide && open && status ? Math.max(2, Math.round(view.pdfStep * status.pageHeight)) : 0;

  return (
    <div className="pdf-pane-inner">
      <div className="toolbar pdf-toolbar" role="toolbar" aria-label={i18n.t('pdf.toolbar')}>
        <button type="button" className="icon" disabled={!open || page <= 1} onClick={() => run('previousPage')} title={i18n.t('pdf.previousPage')} aria-label={i18n.t('pdf.previousPage')}>
          {GLYPH.previous}
        </button>
        <input
          ref={pageInput}
          className="pdf-page-input"
          inputMode="numeric"
          disabled={!open}
          aria-label={i18n.t('pdf.pageNumber')}
          title={i18n.t('pdf.pageNumber')}
          value={pageText ?? (open ? String(page) : '')}
          onChange={(e) => setPageText(e.target.value.replace(/\D+/g, ''))}
          onFocus={(e) => {
            returnFocus.current = e.relatedTarget instanceof HTMLElement ? e.relatedTarget : null;
            e.target.select();
          }}
          onBlur={() => setPageText(null)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            if (e.key === 'Enter') goToTyped();
            else setPageText(null);
            const back = returnFocus.current;
            returnFocus.current = null;
            if (back?.isConnected) back.focus({ preventScroll: true });
            else e.currentTarget.blur();
          }}
        />
        <span className="pdf-page-count">{open ? i18n.t('pdf.pageCount', { count: status.count }) : ''}</span>
        <button type="button" className="icon" disabled={!open || page >= (status?.count ?? 0)} onClick={() => run('nextPage')} title={i18n.t('pdf.nextPage')} aria-label={i18n.t('pdf.nextPage')}>
          {GLYPH.next}
        </button>
        <span className="toolbar-gap" />
        <button type="button" className="icon" disabled={!open} onClick={() => run('zoomOut')} title={i18n.t('pdf.zoomOut')} aria-label={i18n.t('pdf.zoomOut')}>
          {GLYPH.zoomOut}
        </button>
        <span className="pdf-zoom">{open ? i18n.t('pdf.zoom', { percent: Math.round(status.zoom * 100) }) : ''}</span>
        <button type="button" className="icon" disabled={!open} onClick={() => run('zoomIn')} title={i18n.t('pdf.zoomIn')} aria-label={i18n.t('pdf.zoomIn')}>
          {GLYPH.zoomIn}
        </button>
        <button type="button" disabled={!open} aria-pressed={status?.mode === 'fit-width'} onClick={() => run('fitWidth')} title={i18n.t('pdf.fitWidthHint')}>
          {i18n.t('pdf.fitWidth')}
        </button>
        <button type="button" disabled={!open} aria-pressed={status?.mode === 'fit-page'} onClick={() => run('fitPage')} title={i18n.t('pdf.fitPageHint')}>
          {i18n.t('pdf.fitPage')}
        </button>
        <span className="toolbar-gap" />
        <button type="button" disabled={!open} onClick={() => run('toCaret')} title={i18n.t('pdf.toCaretHint')} data-action="toCaret">
          {i18n.t('pdf.toCaret')}
        </button>
        <button type="button" disabled={!open} onClick={() => run('calibrate')} title={i18n.t('pdf.calibrateHint')} data-action="calibrate">
          {i18n.t('pdf.calibrate')}
        </button>
        <button type="button" onClick={() => run('pageMap')} title={i18n.t('pdf.pageMap')} data-action="pageMap">
          {i18n.t('pdf.pageMap')}
        </button>
      </div>
      <div className="pdf-view">
        <div className="pdf-scroll" ref={scroller} hidden={load.state === 'error'} />
        {guide > 0 && <div className="pdf-guide" style={{ top: `${READING_GUIDE_AT * 100}%`, height: `${guide}px` }} />}
        {load.state === 'loading' && <div className="placeholder pdf-message">{i18n.t('pdf.loading')}</div>}
        {load.state === 'error' && <div className="placeholder error pdf-message">{i18n.t('pdf.error', { message: load.message })}</div>}
      </div>
    </div>
  );
}

function sameStatus(a: PdfStatus, b: PdfStatus): boolean {
  return (
    a.page === b.page &&
    a.count === b.count &&
    a.zoom === b.zoom &&
    a.mode === b.mode &&
    a.pageHeight === b.pageHeight &&
    a.pageSize?.width === b.pageSize?.width &&
    a.pageSize?.height === b.pageSize?.height
  );
}
