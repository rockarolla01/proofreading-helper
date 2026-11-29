import { useEffect, useId, useRef, useState } from 'react';
import { errataText, errataXhtml, sortErrata, type Erratum, type ErrataWords } from '../../core/index.js';
import type { DocumentEntry } from '../../shared/ipc.js';
import { api, GLYPH, logError } from '../shell/api.js';
import { useI18n } from '../shell/i18n.js';
import { ErratumDialog, type ErratumFields } from './ErratumDialog.js';

/**
 * The errata list (§8.1) in book order: page, document, the text with its context, the correction. Entries are
 * edited, removed or gone to from here; the whole list is copied as plain text or as XHTML for an errata page.
 */
export function ErrataDialog({
  errata,
  documents,
  documentName,
  onChange,
  onGoTo,
  onClose,
}: {
  errata: readonly Erratum[];
  documents: readonly DocumentEntry[];
  documentName: (href: string) => string;
  onChange: (next: Erratum[]) => void;
  onGoTo: (e: Erratum) => void;
  onClose: () => void;
}) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState<Erratum | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    close.current?.focus();
  }, []);

  const sorted = sortErrata(
    errata,
    documents.map((d) => d.href),
  );

  const words: ErrataWords = { page: (label) => i18n.t('errata.export.page', { label }), group: documentName };

  const copy = async (kind: 'text' | 'xhtml') => {
    const text = kind === 'text' ? errataText(sorted, words) : errataXhtml(sorted, words);
    try {
      await api.writeClipboard(text);
      setMessage(i18n.t('errata.copied', { count: sorted.length }));
    } catch (e) {
      logError('copy errata', e);
    }
  };

  const save = (target: Erratum, f: ErratumFields) => {
    const now = new Date().toISOString();
    onChange(errata.map((x) => (x.id === target.id ? { ...x, ...f, updatedAt: now } : x)));
    setEditing(null);
  };

  return (
    <dialog
      ref={dialog}
      className="dialog errata-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        if (!editing) onClose();
      }}
    >
      <h2 id={`${ids}-title`}>
        {i18n.t('errata.title')} <span className="errata-count">{i18n.t('errata.count', { count: sorted.length })}</span>
      </h2>
      {sorted.length === 0 ? (
        <p className="errata-empty">{i18n.t('errata.empty')}</p>
      ) : (
        <div className="errata-scroll">
          <table className="errata">
            <thead>
              <tr>
                <th scope="col">{i18n.t('errata.page')}</th>
                <th scope="col">{i18n.t('errata.document')}</th>
                <th scope="col">{i18n.t('errata.text')}</th>
                <th scope="col">{i18n.t('errata.correction')}</th>
                <th scope="col">{i18n.t('errata.note')}</th>
                <th scope="col">
                  <span className="visually-hidden">{i18n.t('errata.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((e) => (
                <tr key={e.id} data-id={e.id}>
                  <td data-content>{e.page}</td>
                  <td data-content>{documentName(e.href)}</td>
                  <td data-content>
                    {e.before && <span className="erratum-context">{e.before}</span>}
                    <mark>{e.original}</mark>
                    {e.after && <span className="erratum-context">{e.after}</span>}
                  </td>
                  <td data-content className="errata-correction">
                    {e.correction}
                  </td>
                  <td data-content>{e.note}</td>
                  <td className="errata-actions">
                    <button type="button" onClick={() => onGoTo(e)} title={i18n.t('errata.goToNamed', { original: e.original })} data-action="goTo">
                      {i18n.t('errata.goTo')}
                    </button>
                    <button type="button" onClick={() => setEditing(e)} title={i18n.t('errata.editNamed', { original: e.original })} data-action="edit">
                      {i18n.t('errata.edit')}
                    </button>
                    <button
                      type="button"
                      className="icon"
                      onClick={() => onChange(errata.filter((x) => x.id !== e.id))}
                      title={i18n.t('errata.removeNamed', { original: e.original })}
                      aria-label={i18n.t('errata.removeNamed', { original: e.original })}
                      data-action="remove"
                    >
                      {GLYPH.remove}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="buttons">
        {message && (
          <span className="errata-message" role="status">
            {message}
          </span>
        )}
        <button type="button" onClick={() => void copy('text')} disabled={sorted.length === 0} data-choice="copyText">
          {i18n.t('errata.copyText')}
        </button>
        <button type="button" onClick={() => void copy('xhtml')} disabled={sorted.length === 0} data-choice="copyXhtml">
          {i18n.t('errata.copyXhtml')}
        </button>
        <button type="button" ref={close} className="primary" onClick={onClose} data-choice="close">
          {i18n.t('errata.close')}
        </button>
      </div>
      {editing && (
        <ErratumDialog
          mode="edit"
          document={documentName(editing.href)}
          original={editing.original}
          before={editing.before}
          after={editing.after}
          initial={{ page: editing.page, correction: editing.correction, note: editing.note }}
          onSave={(f) => save(editing, f)}
          onCancel={() => setEditing(null)}
        />
      )}
    </dialog>
  );
}
