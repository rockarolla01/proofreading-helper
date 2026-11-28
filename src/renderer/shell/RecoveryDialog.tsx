import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { diffHunks, lineDiff } from '../../core/diff.js';
import { validate } from '../../core/xhtml/parse.js';
import type { DocumentEntry, RecoveryEntry } from '../../shared/ipc.js';
import { useI18n } from './i18n.js';

/**
 * Drafts left by an earlier session (crash, or *keep for the next session*): restore or discard each one, with a
 * diff against the file on disk (§6.4).
 */
export function RecoveryDialog({
  entries,
  documents,
  onRestore,
  onDiscard,
}: {
  entries: RecoveryEntry[];
  documents: DocumentEntry[];
  onRestore: (e: RecoveryEntry) => void;
  onDiscard: (e: RecoveryEntry) => void;
}) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    // Restore, not discard, is the default.
    restore.current?.focus();
  }, []);

  const entry = entries[Math.min(selected, entries.length - 1)];
  const inBook = (e: RecoveryEntry) => documents.some((d) => d.href === e.href);
  const label = (e: RecoveryEntry) => {
    const d = documents.find((x) => x.href === e.href);
    return d ? (d.title ?? d.fileName) : e.href;
  };

  return (
    <dialog ref={dialog} className="dialog recovery-dialog" aria-labelledby={`${ids}-title`} onCancel={(e) => e.preventDefault()}>
      <h2 id={`${ids}-title`}>{i18n.t('recovery.title')}</h2>
      <p>{i18n.t('recovery.intro', { count: entries.length })}</p>
      <div className="recovery-body">
        <ul className="recovery-list" role="listbox" aria-label={i18n.t('recovery.list')}>
          {entries.map((e, i) => (
            <li key={e.href} role="option" aria-selected={e === entry} className={e === entry ? 'selected' : ''} onClick={() => setSelected(i)}>
              <span className="name" data-content>
                {label(e)}
              </span>
              <span className="when">{i18n.t('recovery.savedAt', { time: i18n.date(new Date(e.savedAt), { dateStyle: 'medium', timeStyle: 'short' }) })}</span>
            </li>
          ))}
        </ul>
        {entry && <Preview entry={entry} inBook={inBook(entry)} />}
      </div>
      {entry && (
        <div className="buttons">
          <button type="button" onClick={() => onDiscard(entry)} data-action="discard">
            {i18n.t('recovery.discard')}
          </button>
          <button type="button" ref={restore} className="primary" disabled={!inBook(entry)} onClick={() => onRestore(entry)} data-action="restore">
            {i18n.t('recovery.restore')}
          </button>
        </div>
      )}
    </dialog>
  );
}

function Preview({ entry, inBook }: { entry: RecoveryEntry; inBook: boolean }) {
  const i18n = useI18n();
  const hunks = useMemo(() => diffHunks(lineDiff(entry.disk?.content ?? '', entry.content), 2), [entry]);
  const invalid = useMemo(() => validate(entry.content, 1).length > 0, [entry]);
  const notes: string[] = [];
  if (!inBook) notes.push(i18n.t('recovery.notInBook'));
  if (!entry.disk) notes.push(i18n.t('recovery.diskMissing'));
  else if (entry.disk.hash !== entry.baseHash) notes.push(i18n.t('recovery.diskChanged'));
  if (invalid) notes.push(i18n.t('recovery.invalid'));
  return (
    <div className="recovery-preview">
      {notes.map((n) => (
        <p key={n} className="note">
          {n}
        </p>
      ))}
      {hunks.length === 0 ? (
        <p className="note">{i18n.t('recovery.noChanges')}</p>
      ) : (
        <pre className="diff">
          {hunks.map((h, i) => (
            <div key={i} className="hunk">
              {h.skipped > 0 && <div className="skipped">{i18n.t('recovery.skipped', { count: h.skipped })}</div>}
              {h.lines.map((l, j) => (
                <div key={j} className={`line ${l.kind}`} data-content>
                  {l.text.replace(/\r$/, '')}
                </div>
              ))}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}
