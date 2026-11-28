import { useEffect, useId, useRef } from 'react';
import { calibrate, pdfIndexOf, removeSegment, type PageMap } from '../../core/index.js';
import { GLYPH } from '../shell/api.js';
import { useI18n } from '../shell/i18n.js';

/**
 * The page map's segments (ARCHITECTURE §9): where each one starts, the PDF page of that start, and whether
 * the sheets are two-page spreads. Rows are added with Calibrate; here they can be corrected or removed.
 */
export function PageMapDialog({ map, onChange, onClose }: { map: PageMap; onChange: (m: PageMap) => void; onClose: () => void }) {
  const i18n = useI18n();
  const ids = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    close.current?.focus();
  }, []);

  const startPage = (from: string): number | null => {
    const t = pdfIndexOf(map, from);
    return t.kind === 'page' ? t.pdfIndex : null;
  };

  /** Switching the sheet layout keeps the row's first page where it is. */
  const setSheets = (from: string, n: 1 | 2) => {
    const at = startPage(from);
    if (at === null) return;
    const next = calibrate(removeSegment(map, from), from, at, n);
    if (next) onChange(next);
  };

  return (
    <dialog
      ref={dialog}
      className="dialog page-map-dialog"
      aria-labelledby={`${ids}-title`}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <h2 id={`${ids}-title`}>{i18n.t('pageMap.title')}</h2>
      <p className="hint">{i18n.t('pageMap.intro')}</p>
      {map.segments.length === 0 ? (
        <p className="page-map-empty">{i18n.t('pageMap.empty')}</p>
      ) : (
        <table className="page-map">
          <thead>
            <tr>
              <th scope="col">{i18n.t('pageMap.from')}</th>
              <th scope="col">{i18n.t('pageMap.pdfPage')}</th>
              <th scope="col">{i18n.t('pageMap.sheets')}</th>
              <th scope="col">
                <span className="visually-hidden">{i18n.t('pageMap.remove')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {map.segments.map((s) => {
              const at = startPage(s.fromLabel);
              return (
                <tr key={s.fromLabel}>
                  <td data-content>{s.fromLabel}</td>
                  <td>{at === null ? '' : i18n.number(at + 1)}</td>
                  <td>
                    <select
                      value={s.pagesPerSheet === 2 ? '2' : '1'}
                      aria-label={i18n.t('pageMap.sheets')}
                      onChange={(e) => setSheets(s.fromLabel, e.target.value === '2' ? 2 : 1)}
                    >
                      <option value="1">{i18n.t('pageMap.single')}</option>
                      <option value="2">{i18n.t('pageMap.spread')}</option>
                    </select>
                  </td>
                  <td>
                    <button
                      type="button"
                      className="icon"
                      onClick={() => onChange(removeSegment(map, s.fromLabel))}
                      title={i18n.t('pageMap.removeNamed', { label: s.fromLabel })}
                      aria-label={i18n.t('pageMap.removeNamed', { label: s.fromLabel })}
                    >
                      {GLYPH.remove}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="buttons">
        <button type="button" ref={close} className="primary" onClick={onClose}>
          {i18n.t('pageMap.close')}
        </button>
      </div>
    </dialog>
  );
}
