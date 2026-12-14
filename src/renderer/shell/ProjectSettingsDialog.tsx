import { useEffect, useId, useRef, useState } from 'react';
import type { NewTags } from '../../core/index.js';
import type { OpenedProject, PdfSource } from '../../shared/ipc.js';
import { BOLD_TAGS, ITALIC_TAGS, type ProjectSettingsPatch } from '../../shared/settings.js';
import { scanName } from '../pdf/PdfPane.js';
import { RemoveScanDialog } from '../pdf/RemoveScanDialog.js';
import { useI18n } from './i18n.js';

/**
 * Settings → Project settings…: where the project's files are (the project file, the working EPUB folder, the
 * scans) and its own settings. Changes apply at once, as in the menu; the dialog only closes.
 */
export function ProjectSettingsDialog({
  opened,
  scans,
  currentScanId,
  tags,
  onAddScan,
  onRemoveScan,
  onSelectScan,
  onSettings,
  onClose,
}: {
  opened: OpenedProject;
  scans: readonly PdfSource[];
  currentScanId: string | null;
  tags: NewTags;
  onAddScan: () => void;
  onRemoveScan: (s: PdfSource) => void;
  onSelectScan: (id: string) => void;
  onSettings: (patch: ProjectSettingsPatch) => void;
  onClose: () => void;
}) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  /** The scan the person is asked about removing. */
  const [removing, setRemoving] = useState<PdfSource | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    close.current?.focus();
  }, []);

  const path = (id: string, label: string, value: string, hint: string) => (
    <>
      <span className="label" id={`${ids}-${id}`}>
        {label}
      </span>
      <div className="file-row" aria-labelledby={`${ids}-${id}`}>
        <span className="path" data-content data-path={id}>
          {value}
        </span>
      </div>
      <p className="hint">{hint}</p>
    </>
  );

  const tagSelect = <K extends keyof NewTags>(mark: K, label: string, names: readonly NewTags[K][]) => (
    <>
      <label htmlFor={`${ids}-${mark}`}>{label}</label>
      <select id={`${ids}-${mark}`} data-tag={mark} value={tags[mark]} onChange={(e) => onSettings({ newTags: { [mark]: e.target.value } as Partial<NewTags> })}>
        {names.map((n) => (
          <option key={n} value={n}>
            {i18n.t('menu.settings.tag', { tag: n })}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <dialog
      ref={dialog}
      className="dialog project-settings-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="project-settings">
        <h2 id={`${ids}-title`}>{i18n.t('projectSettings.title')}</h2>

        <span className="label">{i18n.t('projectSettings.name')}</span>
        <p className="project-settings-name" data-content>
          {opened.project.name}
        </p>

        {path('file', i18n.t('projectSettings.projectFile'), opened.projectFile, i18n.t('projectSettings.projectFileHint'))}
        {path('epub', i18n.t('projectSettings.epub'), opened.project.epubRoot, i18n.t('projectSettings.epubHint'))}

        <span className="label" id={`${ids}-scans`}>
          {i18n.t('projectSettings.scans')}
        </span>
        {scans.length === 0 ? (
          <p className="hint">{i18n.t('projectSettings.noScans')}</p>
        ) : (
          <ul className="scan-list" aria-labelledby={`${ids}-scans`}>
            {scans.map((s) => {
              const name = scanName(s);
              const shown = s.id === currentScanId;
              return (
                <li key={s.id} data-scan={s.id} className={shown ? 'shown' : undefined}>
                  <span className="scan-file">
                    <span className="scan-name" data-content>
                      {name}
                    </span>
                    <span className="path scan-path" data-content>
                      {s.path}
                    </span>
                  </span>
                  {shown ? (
                    <span className="scan-shown">{i18n.t('projectSettings.shown')}</span>
                  ) : (
                    <button type="button" data-action="showScan" onClick={() => onSelectScan(s.id)}>
                      {i18n.t('projectSettings.show')}
                    </button>
                  )}
                  <button type="button" data-action="removeScan" aria-label={i18n.t('projectSettings.removeNamed', { name })} onClick={() => setRemoving(s)}>
                    {i18n.t('projectSettings.remove')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div>
          <button type="button" data-action="addScan" onClick={onAddScan}>
            {i18n.t('projectSettings.addScan')}
          </button>
        </div>

        <h3>{i18n.t('projectSettings.markup')}</h3>
        <div className="tag-grid">
          {tagSelect('italic', i18n.t('projectSettings.italicTag'), ITALIC_TAGS)}
          {tagSelect('bold', i18n.t('projectSettings.boldTag'), BOLD_TAGS)}
        </div>
        <p className="hint">{i18n.t('projectSettings.tagHint')}</p>

        <div className="buttons">
          <button type="button" ref={close} className="primary" onClick={onClose}>
            {i18n.t('projectSettings.close')}
          </button>
        </div>
      </div>
      {removing && (
        <RemoveScanDialog
          name={scanName(removing)}
          onRemove={() => {
            const s = removing;
            setRemoving(null);
            onRemoveScan(s);
            close.current?.focus();
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </dialog>
  );
}
