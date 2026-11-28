import { useLayoutEffect, useRef } from 'react';
import type { OpenDocument } from '../../core/document.js';
import { useI18n } from '../shell/i18n.js';
import { renderProjection } from './render.js';

/** The middle pane. React only hosts the container; the content is rendered imperatively (§2). */
export function VisualView({ doc }: { doc: OpenDocument }) {
  const i18n = useI18n();
  const box = useRef<HTMLDivElement>(null);
  const projection = doc.valid ? doc.context.projection : null;

  useLayoutEffect(() => {
    if (box.current && projection) renderProjection(box.current, projection, i18n);
  }, [projection, i18n]);

  useLayoutEffect(() => {
    box.current?.parentElement?.scrollTo(0, 0);
  }, [doc]);

  if (!doc.valid) {
    const first = doc.diagnostics.find((d) => d.severity === 'error') ?? doc.diagnostics[0];
    return (
      <div className="visual-scroll">
        <div className="banner error">{i18n.t('visual.invalid', { line: first?.line ?? 0 })}</div>
        <ul className="diagnostics">
          {doc.diagnostics.map((d, i) => (
            <li key={i} className={d.severity}>
              {i18n.t('status.diagnostic', { line: d.line, message: i18n.core(d.code, d.params, d.message) })}
            </li>
          ))}
        </ul>
      </div>
    );
  }
  return (
    <div className="visual-scroll">
      {projection!.blocks.length === 0 && <div className="placeholder">{i18n.t('visual.empty')}</div>}
      <div className="visual" ref={box} lang="" />
    </div>
  );
}
