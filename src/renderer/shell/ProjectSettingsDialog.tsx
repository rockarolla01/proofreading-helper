import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { NewTags } from '../../core/index.js';
import type { OpenedProject, PdfSource } from '../../shared/ipc.js';
import {
  BOLD_TAGS,
  clampTextLeft,
  clampTextWidth,
  DEFAULT_OCR_CHECK,
  DEFAULT_TEXT_WIDTH,
  isClassName,
  ITALIC_TAGS,
  MAX_TEXT_LEFT,
  MAX_TEXT_WIDTH,
  MIN_TEXT_WIDTH,
  type ProjectSettings,
  type ProjectSettingsPatch,
} from '../../shared/settings.js';
import { scanName } from '../pdf/PdfPane.js';
import { RemoveScanDialog } from '../pdf/RemoveScanDialog.js';
import { useI18n } from './i18n.js';

const TABS = ['general', 'markup'] as const;

/** A paragraph width as typed: whole pixels within the limits. */
const isWidth = (v: string) => isWhole(v, MIN_TEXT_WIDTH, MAX_TEXT_WIDTH);
/** Where the text starts, as typed: whole pixels within the limits, or empty (centred). */
const isLeft = (v: string) => v.trim() === '' || isWhole(v, 0, MAX_TEXT_LEFT);
const isWhole = (v: string, min: number, max: number) => v.trim() !== '' && Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;
type Tab = (typeof TABS)[number];

/**
 * Settings → Project settings…, in two tabs:
 * - General: the project's name and files (the project file, the working EPUB folder, the scans), the paragraph
 *   width and left edge of the text pane;
 * - Markup: the elements Ctrl+I / Ctrl+B insert, and the highlight of possible misprints.
 * Changes apply at once; the dialog only closes.
 */
export function ProjectSettingsDialog({
  opened,
  scans,
  currentScanId,
  settings,
  onAddScan,
  onRemoveScan,
  onSelectScan,
  onSettings,
  onClose,
}: {
  opened: OpenedProject;
  scans: readonly PdfSource[];
  currentScanId: string | null;
  settings: ProjectSettings;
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
  const tabRefs = useRef(new Map<Tab, HTMLButtonElement>());
  const [tab, setTab] = useState<Tab>('general');
  /** The scan the person is asked about removing. */
  const [removing, setRemoving] = useState<PdfSource | null>(null);
  /** The class name as typed; stored only while it is a valid class name. */
  const [className, setClassName] = useState(settings.ocrCheck.className);
  const classValid = isClassName(className);
  /** The paragraph width as typed, while the field is edited; stored while it is a number within the limits. */
  const [widthDraft, setWidthDraft] = useState<string | null>(null);
  const width = widthDraft ?? String(settings.textWidth ?? DEFAULT_TEXT_WIDTH);
  const widthValid = isWidth(width);
  /** The same for where the text starts; empty is centred. */
  const [leftDraft, setLeftDraft] = useState<string | null>(null);
  const left = leftDraft ?? (settings.textLeft === null ? '' : String(settings.textLeft));
  const leftValid = isLeft(left);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    close.current?.focus();
  }, []);

  // Tabs: arrow keys, Home and End move between them (WAI-ARIA tabs pattern, automatic activation).
  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const next =
      e.key === 'ArrowRight' ? TABS[(i + 1) % TABS.length] : e.key === 'ArrowLeft' ? TABS[(i + TABS.length - 1) % TABS.length] : e.key === 'Home' ? TABS[0] : e.key === 'End' ? TABS[TABS.length - 1] : undefined;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    tabRefs.current.get(next)?.focus();
  };
  const tabLabel: Record<Tab, string> = { general: i18n.t('projectSettings.tab.general'), markup: i18n.t('projectSettings.tab.markup') };
  const panel = (t: Tab, children: ReactNode) => (
    <div role="tabpanel" id={`${ids}-panel-${t}`} aria-labelledby={`${ids}-tab-${t}`} className="tab-panel" data-tab={t} hidden={tab !== t}>
      {children}
    </div>
  );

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
      <select id={`${ids}-${mark}`} data-tag={mark} value={settings.newTags[mark]} onChange={(e) => onSettings({ newTags: { [mark]: e.target.value } as Partial<NewTags> })}>
        {names.map((n) => (
          <option key={n} value={n}>
            {i18n.t('projectSettings.tag', { tag: n })}
          </option>
        ))}
      </select>
    </>
  );

  const ocr = settings.ocrCheck;
  const general = (
    <>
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

      <h3>{i18n.t('projectSettings.textPane')}</h3>
      <div className="setting-grid">
        <label htmlFor={`${ids}-text-width`}>{i18n.t('projectSettings.textWidth')}</label>
        <span className="width-row">
          <input
            id={`${ids}-text-width`}
            type="number"
            data-setting="textWidth"
            className="width-input"
            min={MIN_TEXT_WIDTH}
            max={MAX_TEXT_WIDTH}
            step={10}
            value={width}
            aria-invalid={!widthValid}
            aria-describedby={`${ids}-text-width-hint`}
            onChange={(e) => {
              setWidthDraft(e.target.value);
              if (isWidth(e.target.value)) onSettings({ textWidth: clampTextWidth(Number(e.target.value)) });
            }}
            // A width out of the limits is not kept: the field shows the stored one again.
            onBlur={() => setWidthDraft(null)}
          />
          <span>{i18n.t('projectSettings.textWidthUnit')}</span>
          <button type="button" data-action="defaultWidth" disabled={settings.textWidth === null} onClick={() => onSettings({ textWidth: null })}>
            {i18n.t('projectSettings.textWidthDefault', { width: DEFAULT_TEXT_WIDTH })}
          </button>
        </span>
        <label htmlFor={`${ids}-text-left`}>{i18n.t('projectSettings.textLeft')}</label>
        <span className="width-row">
          <input
            id={`${ids}-text-left`}
            type="number"
            data-setting="textLeft"
            className="width-input"
            min={0}
            max={MAX_TEXT_LEFT}
            step={10}
            value={left}
            placeholder={i18n.t('projectSettings.textLeftPlaceholder')}
            aria-invalid={!leftValid}
            aria-describedby={`${ids}-text-width-hint`}
            onChange={(e) => {
              const v = e.target.value;
              setLeftDraft(v);
              if (isLeft(v)) onSettings({ textLeft: v.trim() === '' ? null : clampTextLeft(Number(v)) });
            }}
            onBlur={() => setLeftDraft(null)}
          />
          <span>{i18n.t('projectSettings.textLeftUnit')}</span>
          <button type="button" data-action="centreText" disabled={settings.textLeft === null} onClick={() => onSettings({ textLeft: null })}>
            {i18n.t('projectSettings.textCentre')}
          </button>
        </span>
      </div>
      <p className="hint" id={`${ids}-text-width-hint`}>
        {i18n.t('projectSettings.textWidthHint')}
      </p>
    </>
  );

  const markup = (
    <>
      <h3>{i18n.t('projectSettings.newFormatting')}</h3>
      <div className="setting-grid">
        {tagSelect('italic', i18n.t('projectSettings.italicTag'), ITALIC_TAGS)}
        {tagSelect('bold', i18n.t('projectSettings.boldTag'), BOLD_TAGS)}
      </div>
      <p className="hint">{i18n.t('projectSettings.tagHint')}</p>

      <h3>{i18n.t('projectSettings.misprints')}</h3>
      <p className="hint">{i18n.t('projectSettings.misprintsHint', { example: `<span class="${ocr.className}">…</span>` })}</p>
      <label className="check">
        <input type="checkbox" data-setting="ocrEnabled" checked={ocr.enabled} onChange={(e) => onSettings({ ocrCheck: { enabled: e.target.checked } })} />
        {i18n.t('projectSettings.ocrEnabled')}
      </label>
      <div className="setting-grid">
        <label htmlFor={`${ids}-ocr-class`}>{i18n.t('projectSettings.ocrClass')}</label>
        <input
          id={`${ids}-ocr-class`}
          data-setting="ocrClass"
          className="class-input"
          spellCheck={false}
          value={className}
          aria-invalid={!classValid}
          aria-describedby={classValid ? undefined : `${ids}-ocr-class-error`}
          onChange={(e) => {
            setClassName(e.target.value);
            if (isClassName(e.target.value)) onSettings({ ocrCheck: { className: e.target.value } });
          }}
          // An invalid name is not kept: the field shows the stored one again.
          onBlur={() => setClassName(settings.ocrCheck.className)}
        />
        <label htmlFor={`${ids}-ocr-color`}>{i18n.t('projectSettings.ocrColor')}</label>
        <span className="color-row">
          <input id={`${ids}-ocr-color`} type="color" data-setting="ocrColor" value={ocr.color} onChange={(e) => onSettings({ ocrCheck: { color: e.target.value } })} />
          <span className="ocr-sample" style={{ backgroundColor: ocr.color }}>
            {i18n.t('projectSettings.ocrSample')}
          </span>
          <button type="button" data-action="defaultColor" disabled={ocr.color === DEFAULT_OCR_CHECK.color} onClick={() => onSettings({ ocrCheck: { color: DEFAULT_OCR_CHECK.color } })}>
            {i18n.t('projectSettings.ocrDefaultColor')}
          </button>
        </span>
      </div>
      {!classValid && (
        <p className="hint error-text" id={`${ids}-ocr-class-error`}>
          {i18n.t('projectSettings.ocrClassInvalid')}
        </p>
      )}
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
        <div className="tabs" role="tablist" onKeyDown={onTabKey}>
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              id={`${ids}-tab-${t}`}
              data-tab={t}
              aria-selected={tab === t}
              aria-controls={`${ids}-panel-${t}`}
              tabIndex={tab === t ? 0 : -1}
              ref={(el) => {
                if (el) tabRefs.current.set(t, el);
                else tabRefs.current.delete(t);
              }}
              onClick={() => setTab(t)}
            >
              {tabLabel[t]}
            </button>
          ))}
        </div>
        {panel('general', general)}
        {panel('markup', markup)}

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
