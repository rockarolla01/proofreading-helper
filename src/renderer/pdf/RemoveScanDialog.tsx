import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../shell/i18n.js';

/** Removing a scan loses its page map: asked first. The default button keeps it. */
export function RemoveScanDialog({ name, onRemove, onCancel }: { name: string; onRemove: () => void; onCancel: () => void }) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    cancel.current?.focus();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="dialog remove-scan-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
    >
      <h2 id={`${ids}-title`}>{i18n.t('removeScan.title')}</h2>
      <p>{i18n.t('removeScan.message', { name })}</p>
      <div className="buttons">
        <button type="button" onClick={onRemove} data-action="confirmRemove">
          {i18n.t('removeScan.remove')}
        </button>
        <button type="button" ref={cancel} className="primary" onClick={onCancel}>
          {i18n.t('removeScan.cancel')}
        </button>
      </div>
    </dialog>
  );
}
