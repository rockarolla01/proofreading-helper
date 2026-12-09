import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { AppError, NewProjectInput } from '../../shared/ipc.js';
import { api } from './api.js';
import { errorText, useI18n } from './i18n.js';

/** Choose the PDF, the EPUB folder and the project folder, name the project. Main validates and opens it. */
export function NewProjectDialog({ onCreate, onCancel }: { onCreate: (input: NewProjectInput) => Promise<AppError | null>; onCancel: () => void }) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [pdfPath, setPdf] = useState('');
  const [epubRoot, setEpub] = useState('');
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);

  const choosePdf = async () => {
    const p = await api.choosePdf();
    if (!p) return;
    setPdf(p);
    // Suggest a name from the file name.
    if (!name) setName(p.split(/[\\/]/).pop()!.replace(/\.pdf$/i, ''));
  };
  const chooseEpub = async () => {
    const p = await api.chooseEpubFolder();
    if (p) setEpub(p);
  };
  const chooseFolder = async () => {
    const p = await api.chooseProjectFolder();
    if (p) setFolder(p);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const err = await onCreate({ folder, name, pdfPath, epubRoot });
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <dialog
      ref={dialog}
      className="dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <form onSubmit={(e) => void submit(e)}>
        <h2 id={`${ids}-title`}>{i18n.t('newProject.title')}</h2>
        <label htmlFor={`${ids}-name`}>{i18n.t('newProject.name')}</label>
        <input id={`${ids}-name`} value={name} onChange={(e) => setName(e.target.value)} autoFocus />

        <span className="label" id={`${ids}-pdf`}>
          {i18n.t('newProject.pdf')}
        </span>
        <div className="file-row" aria-labelledby={`${ids}-pdf`}>
          <span className={pdfPath ? 'path' : 'path muted'} data-content={pdfPath ? '' : undefined}>{pdfPath || i18n.t('newProject.notChosen')}</span>
          <button type="button" onClick={() => void choosePdf()}>
            {i18n.t('newProject.choose')}
          </button>
        </div>

        <span className="label" id={`${ids}-epub`}>
          {i18n.t('newProject.epub')}
        </span>
        <div className="file-row" aria-labelledby={`${ids}-epub`}>
          <span className={epubRoot ? 'path' : 'path muted'} data-content={epubRoot ? '' : undefined}>{epubRoot || i18n.t('newProject.notChosen')}</span>
          <button type="button" onClick={() => void chooseEpub()}>
            {i18n.t('newProject.choose')}
          </button>
        </div>
        <p className="hint">{i18n.t('newProject.hint')}</p>

        <span className="label" id={`${ids}-folder`}>
          {i18n.t('newProject.folder')}
        </span>
        <div className="file-row" aria-labelledby={`${ids}-folder`}>
          <span className={folder ? 'path' : 'path muted'} data-content={folder ? '' : undefined}>{folder || i18n.t('newProject.notChosen')}</span>
          <button type="button" onClick={() => void chooseFolder()}>
            {i18n.t('newProject.choose')}
          </button>
        </div>
        <p className="hint">{i18n.t('newProject.folderHint')}</p>

        {error && (
          <p className="banner error" role="alert">
            {errorText(i18n, error)}
          </p>
        )}
        <div className="buttons">
          <button type="button" onClick={onCancel} disabled={busy}>
            {i18n.t('dialog.cancel')}
          </button>
          <button type="submit" className="primary" disabled={busy}>
            {busy ? i18n.t('newProject.creating') : i18n.t('newProject.create')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
