import { useLayoutEffect, useRef } from 'react';
import type { OpenDocument } from '../../core/document.js';
import { useI18n } from '../shell/i18n.js';
import { renderProjection } from './render.js';

/**
 * The middle pane. React only hosts the container; the content is rendered imperatively (§2).
 * While the source has errors it keeps showing the last valid projection under a banner (§3.2).
 */
export function VisualView({
  href,
  valid,
  current,
}: {
  href: string;
  /** The last valid parse of this document, if there ever was one. */
  valid: Extract<OpenDocument, { valid: true }> | null;
  /** The parse of the current text, `null` while a re-parse is pending. */
  current: OpenDocument | null;
}) {
  const i18n = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const projection = valid ? valid.context.projection : null;

  useLayoutEffect(() => {
    if (box.current && projection) renderProjection(box.current, projection, i18n);
  }, [projection, i18n]);

  useLayoutEffect(() => {
    box.current?.parentElement?.scrollTo(0, 0);
  }, [href]);

  const invalid = current && !current.valid ? current : null;
  const firstError = invalid ? (invalid.diagnostics.find((d) => d.severity === 'error') ?? invalid.diagnostics[0]) : undefined;

  return (
    <div className="visual-scroll">
      {invalid && <div className="banner error">{i18n.t('visual.invalid', { line: firstError?.line ?? 0 })}</div>}
      {!projection && invalid && (
        <ul className="diagnostics">
          {invalid.diagnostics.map((d, i) => (
            <li key={i} className={d.severity}>
              {i18n.t('status.diagnostic', { line: d.line, message: i18n.core(d.code, d.params, d.message) })}
            </li>
          ))}
        </ul>
      )}
      {projection && projection.blocks.length === 0 && <div className="placeholder">{i18n.t('visual.empty')}</div>}
      <div className={invalid ? 'visual stale' : 'visual'} ref={box} lang="" hidden={!projection} />
    </div>
  );
}
