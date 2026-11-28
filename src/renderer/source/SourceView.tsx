import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * The bottom pane, read-only in Phase 2: the exact source with line numbers. CodeMirror 6 replaces it in
 * Phase 3. Lines are split on LF only, like CodeMirror with `lineSeparator: "\n"` (§6.3).
 */
export function SourceView({ text }: { text: string }) {
  const lines = useMemo(() => text.split('\n'), [text]);
  const gutter = useMemo(() => lines.map((_, i) => i + 1).join('\n'), [lines]);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.scrollTo(0, 0);
  }, [text]);
  return (
    <div className="source-scroll" ref={box}>
      <pre className="source-gutter" aria-hidden="true">
        {gutter}
      </pre>
      <pre className="source-text">{text.replace(/\r/g, '')}</pre>
    </div>
  );
}
