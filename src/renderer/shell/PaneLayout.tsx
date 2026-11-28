import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { PaneSizes } from '../../shared/ipc.js';
import { useI18n } from './i18n.js';

const MIN_PANE_PX = 48;
const KEY_STEP = 0.02;

/**
 * Three vertical panes with two draggable splitters (PLAN Phase 2). Sizes are fractions of the height;
 * `onCommit` runs when a drag or key press ends, so the size is stored once, not on every pointer move.
 */
export function PaneLayout({
  sizes,
  onCommit,
  children,
}: {
  sizes: PaneSizes;
  onCommit: (s: PaneSizes) => void;
  children: [ReactNode, ReactNode, ReactNode];
}) {
  const { t } = useI18n();
  const [live, setLive] = useState<PaneSizes>(sizes);
  const [prevSizes, setPrevSizes] = useState(sizes);
  if (sizes !== prevSizes) {
    // New sizes from the parent (e.g. initial state) replace the local ones.
    setPrevSizes(sizes);
    setLive(sizes);
  }
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ index: 0 | 1; startY: number; start: PaneSizes; height: number } | null>(null);

  const resize = useCallback((start: PaneSizes, index: 0 | 1, delta: number, height: number): PaneSizes => {
    const min = Math.min(0.3, MIN_PANE_PX / Math.max(height, 1));
    const pair = start[index] + start[index + 1]!;
    const a = Math.min(Math.max(start[index] + delta, min), pair - min);
    const next = [...start] as PaneSizes;
    next[index] = a;
    next[index + 1] = pair - a;
    return next;
  }, []);

  const onPointerDown = (index: 0 | 1) => (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !box.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { index, startY: e.clientY, start: live, height: box.current.clientHeight };
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    setLive(resize(d.start, d.index, (e.clientY - d.startY) / d.height, d.height));
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    drag.current = null;
    onCommit(live);
  };
  const onKeyDown = (index: 0 | 1) => (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowUp' ? -KEY_STEP : e.key === 'ArrowDown' ? KEY_STEP : 0;
    if (!step) return;
    e.preventDefault();
    const next = resize(live, index, step, box.current?.clientHeight ?? 600);
    setLive(next);
    onCommit(next);
  };

  const splitter = (index: 0 | 1) => (
    <div
      className="splitter"
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('pane.resize')}
      aria-valuenow={Math.round(live.slice(0, index + 1).reduce((a, b) => a + b, 0) * 100)}
      tabIndex={0}
      onPointerDown={onPointerDown(index)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown(index)}
    />
  );

  return (
    <div className="panes" ref={box}>
      <div className="pane" style={{ flexGrow: live[0] }}>
        {children[0]}
      </div>
      {splitter(0)}
      <div className="pane" style={{ flexGrow: live[1] }}>
        {children[1]}
      </div>
      {splitter(1)}
      <div className="pane" style={{ flexGrow: live[2] }}>
        {children[2]}
      </div>
    </div>
  );
}
