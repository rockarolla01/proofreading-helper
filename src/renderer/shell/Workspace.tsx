import type { ReactNode } from 'react';
import type { Diagnostic } from '../../core/types.js';
import type { DocumentEntry, OpenedProject, PaneSizes } from '../../shared/ipc.js';
import { useDocument, type DocumentState } from '../session/useDocument.js';
import { SourceView } from '../source/SourceView.js';
import { VisualView } from '../visual/VisualView.js';
import { GLYPH } from './api.js';
import { errorText, useI18n } from './i18n.js';
import { PaneLayout } from './PaneLayout.js';

export function Workspace({
  opened,
  href,
  onNavigate,
  paneSizes,
  onPaneSizes,
}: {
  opened: OpenedProject;
  href: string;
  onNavigate: (href: string) => void;
  paneSizes: PaneSizes;
  onPaneSizes: (s: PaneSizes) => void;
}) {
  const i18n = useI18n();
  const doc = useDocument(href);
  const docs = opened.documents;
  const index = docs.findIndex((d) => d.href === href);

  return (
    <div className="workspace">
      <DocumentBar documents={docs} index={index} onNavigate={onNavigate} />
      <PaneLayout sizes={paneSizes} onCommit={onPaneSizes}>
        <section className="pane-body pdf-pane" aria-label={i18n.t('pane.pdf')}>
          <div className="placeholder">
            <p>{i18n.t('pane.pdf.notYet')}</p>
            <p className="path" data-content>
              {opened.project.pdfPath}
            </p>
          </div>
        </section>
        <section className="pane-body visual-pane" aria-label={i18n.t('pane.visual')}>
          <DocumentPane state={doc}>{(s) => <VisualView doc={s.doc} />}</DocumentPane>
        </section>
        <section className="pane-body source-pane" aria-label={i18n.t('pane.source')}>
          <DocumentPane state={doc}>{(s) => <SourceView text={s.loaded.content} />}</DocumentPane>
        </section>
      </PaneLayout>
      <StatusBar state={doc} />
    </div>
  );
}

function DocumentPane({ state, children }: { state: DocumentState; children: (s: Extract<DocumentState, { status: 'ready' }>) => ReactNode }) {
  const i18n = useI18n();
  if (state.status === 'loading') return <div className="placeholder">{i18n.t('pane.loading')}</div>;
  if (state.status === 'error') return <div className="placeholder error">{errorText(i18n, state.error)}</div>;
  return <>{children(state)}</>;
}

export function documentLabel(t: ReturnType<typeof useI18n>, d: DocumentEntry): string {
  const entry = d.title ? t.t('documentList.entry', { title: d.title, file: d.fileName }) : d.fileName;
  return d.linear ? entry : t.t('documentList.nonLinear', { entry });
}

function DocumentBar({ documents, index, onNavigate }: { documents: DocumentEntry[]; index: number; onNavigate: (href: string) => void }) {
  const i18n = useI18n();
  const go = (i: number) => {
    const d = documents[i];
    if (d) onNavigate(d.href);
  };
  return (
    <div className="toolbar" role="toolbar">
      <button type="button" className="icon" onClick={() => go(index - 1)} disabled={index <= 0} title={i18n.t('toolbar.previousDocument')} aria-label={i18n.t('toolbar.previousDocument')}>
        {GLYPH.previous}
      </button>
      <select className="document-select" value={documents[index]?.href ?? ''} onChange={(e) => onNavigate(e.target.value)} aria-label={i18n.t('toolbar.document')}>
        {documents.map((d) => (
          <option key={d.href} value={d.href}>
            {documentLabel(i18n, d)}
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

function StatusBar({ state }: { state: DocumentState }) {
  const i18n = useI18n();
  const items: string[] = [i18n.t('status.readOnly')];
  let first: Diagnostic | undefined;
  if (state.status === 'ready') {
    const d = state.doc;
    const errors = d.diagnostics.filter((x) => x.severity === 'error');
    const warnings = d.diagnostics.filter((x) => x.severity === 'warning');
    if (d.valid) {
      items.push(i18n.t('status.blocks', { count: d.context.projection.blocks.length }));
      items.push(i18n.t('status.pageAnchors', { count: d.context.projection.pageAnchors.length }));
    }
    if (errors.length) items.push(i18n.t('status.errors', { count: errors.length }));
    if (warnings.length) items.push(i18n.t('status.warnings', { count: warnings.length }));
    first = errors[0] ?? warnings[0];
  }
  return (
    <footer className="status-bar">
      <span className="status-path" data-content>
        {state.href}
      </span>
      {items.map((s) => (
        <span key={s}>{s}</span>
      ))}
      {first && (
        <span className={`status-diagnostic ${first.severity}`}>
          {i18n.t('status.diagnostic', { line: first.line, message: i18n.core(first.code, first.params, first.message) })}
        </span>
      )}
    </footer>
  );
}
