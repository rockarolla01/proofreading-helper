import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Diagnostic } from '../../core/types.js';
import type { AppError, DocumentEntry, OpenedProject, PaneSizes } from '../../shared/ipc.js';
import { contentOf, saveStatus, type ConflictChoice, type Session, type SessionDoc } from '../session/session.js';
import { SourceEditor } from '../source/SourceEditor.js';
import { VisualView } from '../visual/VisualView.js';
import { GLYPH, logError } from './api.js';
import { ConflictDialog } from './ConflictDialog.js';
import { errorText, useI18n } from './i18n.js';
import { PaneLayout } from './PaneLayout.js';

type Load = { href: string; error?: AppError };

export function Workspace({
  opened,
  session,
  href,
  onNavigate,
  paneSizes,
  onPaneSizes,
}: {
  opened: OpenedProject;
  session: Session;
  href: string;
  onNavigate: (href: string) => void;
  paneSizes: PaneSizes;
  onPaneSizes: (s: PaneSizes) => void;
}) {
  const i18n = useI18n();
  useSyncExternalStore(session.subscribe, () => session.version);
  const [load, setLoad] = useState<Load | null>(null);
  /** A message about this document (a copy was saved, a reload failed). */
  const [notice, setNotice] = useState<{ href: string; text: string } | null>(null);
  const docs = opened.documents;
  const index = docs.findIndex((d) => d.href === href);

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
      // Leaving a document saves it (§6.2); its draft stays in memory either way.
      void session.save(href);
    };
  }, [session, href]);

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
          {pane((d) => (
            <VisualView href={d.href} valid={d.lastValid} current={d.parsedContent === contentOf(d) ? d.parsed : null} />
          ))}
        </section>
        <section className="pane-body source-pane" aria-label={i18n.t('pane.source')}>
          {pane((d) => (
            <SourceEditor session={session} doc={d} />
          ))}
        </section>
      </PaneLayout>
      <StatusBar href={href} doc={doc} notice={notice?.href === href ? notice.text : null} />
      {conflict && <ConflictDialog document={documentName(docs, href)} onChoose={resolve} />}
    </div>
  );
}

const documentName = (docs: DocumentEntry[], href: string) => {
  const d = docs.find((x) => x.href === href);
  return d ? (d.title ?? d.fileName) : href;
};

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

function StatusBar({ href, doc, notice }: { href: string; doc: SessionDoc | undefined; notice: string | null }) {
  const i18n = useI18n();
  const items: string[] = [];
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
