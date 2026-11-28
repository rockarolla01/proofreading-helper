import { useEffect, useId, useRef, useState } from 'react';
import type { ConflictChoice } from '../session/session.js';
import { useI18n } from './i18n.js';

/** The file changed on disk since it was loaded or saved: nothing was written (§6.2 step 3). */
export function ConflictDialog({ document, onChoose }: { document: string; onChoose: (c: ConflictChoice) => Promise<void> }) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const safe = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // The default is the choice that loses nothing, not the first (destructive) one.
    safe.current?.focus();
  }, []);

  const choose = (c: ConflictChoice) => {
    setBusy(true);
    // If it failed (the dialog is still shown), the choices are offered again.
    void onChoose(c).finally(() => setBusy(false));
  };

  return (
    <dialog
      ref={dialog}
      className="dialog conflict-dialog"
      aria-labelledby={`${ids}-title`}
      // Escape doesn't dismiss it: one of the three choices is needed before this document is saved again.
      onCancel={(e) => e.preventDefault()}
    >
      <h2 id={`${ids}-title`}>{i18n.t('conflict.title')}</h2>
      <p>{i18n.t('conflict.message', { document })}</p>
      <ul className="choices">
        <li>
          <button type="button" disabled={busy} onClick={() => choose('reload')} data-choice="reload">
            {i18n.t('conflict.reload')}
          </button>
          <span className="hint">{i18n.t('conflict.reloadHint')}</span>
        </li>
        <li>
          <button type="button" disabled={busy} onClick={() => choose('overwrite')} data-choice="overwrite">
            {i18n.t('conflict.overwrite')}
          </button>
          <span className="hint">{i18n.t('conflict.overwriteHint')}</span>
        </li>
        <li>
          <button type="button" ref={safe} disabled={busy} onClick={() => choose('copy')} data-choice="copy">
            {i18n.t('conflict.copy')}
          </button>
          <span className="hint">{i18n.t('conflict.copyHint')}</span>
        </li>
      </ul>
    </dialog>
  );
}
