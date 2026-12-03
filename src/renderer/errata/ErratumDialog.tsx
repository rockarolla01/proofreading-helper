import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '../shell/i18n.js';

/** What the person can change in an errata entry (§8.1). */
export interface ErratumFields {
  page: string;
  correction: string;
  note: string;
}

/**
 * Add or edit one errata entry: the text as it stands in the book (with a little context, read-only), the
 * printed page (found from the page anchor before it, editable) and the corrected text.
 */
export function ErratumDialog({
  mode,
  document,
  original,
  before,
  after,
  initial,
  onSave,
  onCancel,
}: {
  mode: 'add' | 'edit';
  /** The document's name, for orientation. */
  document: string;
  original: string;
  before: string;
  after: string;
  initial: ErratumFields;
  onSave: (fields: ErratumFields) => void;
  onCancel: () => void;
}) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const correctionInput = useRef<HTMLInputElement>(null);
  const [fields, setFields] = useState(initial);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // The correction is what is typed next: it starts as the original text, selected.
    correctionInput.current?.focus();
    correctionInput.current?.select();
  }, []);

  const set = (k: keyof ErratumFields) => (e: { target: { value: string } }) => setFields((f) => ({ ...f, [k]: e.target.value }));

  return (
    <dialog
      ref={dialog}
      className="dialog erratum-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave({ page: fields.page.trim(), correction: fields.correction, note: fields.note.trim() });
        }}
      >
        <h2 id={`${ids}-title`}>{i18n.t(mode === 'add' ? 'erratum.addTitle' : 'erratum.editTitle')}</h2>
        <dl className="erratum-facts">
          <dt>{i18n.t('erratum.document')}</dt>
          <dd data-content>{document}</dd>
          <dt>{i18n.t('erratum.original')}</dt>
          <dd className="erratum-original" data-content>
            {before && <span className="erratum-context">{before}</span>}
            <mark>{original}</mark>
            {after && <span className="erratum-context">{after}</span>}
          </dd>
        </dl>
        <label htmlFor={`${ids}-page`}>{i18n.t('erratum.page')}</label>
        <input id={`${ids}-page`} className="erratum-page" value={fields.page} onChange={set('page')} maxLength={32} aria-describedby={`${ids}-page-hint`} />
        <p id={`${ids}-page-hint`} className="hint">
          {i18n.t('erratum.pageHint')}
        </p>
        <label htmlFor={`${ids}-correction`}>{i18n.t('erratum.correction')}</label>
        <input id={`${ids}-correction`} ref={correctionInput} className="erratum-correction" value={fields.correction} onChange={set('correction')} maxLength={500} />
        <label htmlFor={`${ids}-note`}>{i18n.t('erratum.note')}</label>
        <input id={`${ids}-note`} className="erratum-note" value={fields.note} onChange={set('note')} maxLength={2000} />
        <div className="buttons">
          <button type="button" onClick={onCancel} data-choice="cancel">
            {i18n.t('erratum.cancel')}
          </button>
          <button type="submit" className="primary" data-choice="save">
            {i18n.t(mode === 'add' ? 'erratum.add' : 'erratum.save')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
