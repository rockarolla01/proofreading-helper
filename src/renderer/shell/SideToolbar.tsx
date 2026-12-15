import type { MouseEvent, ReactNode } from 'react';
import type { MessageKey } from '../../shared/i18n/index.js';
import type { ViewSettings, ViewToggle } from '../../shared/view.js';
import { TOOL_GLYPH } from './api.js';
import { useI18n } from './i18n.js';

/** A command of the toolbar that isn't a view toggle. */
export type ToolCommand = 'save' | 'undo' | 'redo' | 'italic' | 'bold' | 'unmarkMisprint' | 'addErratum' | 'errataList' | 'projectSettings';

/** The view settings the toolbar switches: the `ViewToggle`s, and the single-line layout. */
export type ToolToggle = Exclude<ViewToggle, 'toolbar' | 'linkToSource' | 'linkToVisual'> | 'singleLine';

/** Save: a floppy disk, with its shutter and label. */
function SaveIcon() {
  return (
    <svg className="tool-svg" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M3.5 2.5h10.5l3.5 3.5v10.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" />
      <path d="M6 2.5v4.5h7v-4.5" />
      <rect x="10.25" y="3.75" width="1.5" height="2" fill="currentColor" stroke="none" />
      <rect x="5" y="10.5" width="10" height="7" rx="0.5" />
    </svg>
  );
}

/** Remove a misprint mark: a word in a dashed frame (the marking span), crossed out at the corner. */
function UnmarkMisprintIcon() {
  return (
    <svg className="tool-svg" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <rect x="1.5" y="4.5" width="14" height="9" rx="2" strokeDasharray="2.5 2" />
      <rect x="4.5" y="8" width="8" height="2" rx="1" fill="currentColor" stroke="none" />
      <path d="M13.5 13.5l5 5M18.5 13.5l-5 5" />
    </svg>
  );
}

/** The reading guide: two lines across a page, with a line of words between them. */
function ReadingGuideIcon() {
  return (
    <svg className="tool-svg" viewBox="0 0 20 20" aria-hidden="true">
      <line x1="1.5" y1="4" x2="18.5" y2="4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <line x1="1.5" y1="16" x2="18.5" y2="16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect x="2.5" y="8.75" width="4.5" height="2.5" rx="1" fill="currentColor" />
      <rect x="8.5" y="8.75" width="3" height="2.5" rx="1" fill="currentColor" />
      <rect x="13" y="8.75" width="4.5" height="2.5" rx="1" fill="currentColor" />
    </svg>
  );
}

/**
 * The vertical toolbar at the right of the panes (View → Toolbar). Each button does what its menu item does.
 * A click doesn't take the focus: the editor that had it keeps its caret and selection, so Italic, Undo and
 * *Add to errata list* apply to the pane the person was working in.
 */
export function SideToolbar({
  view,
  canSave,
  canUndo,
  canRedo,
  onCommand,
  onToggle,
}: {
  view: ViewSettings;
  canSave: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onCommand: (c: ToolCommand) => void;
  onToggle: (t: ToolToggle) => void;
}) {
  const i18n = useI18n();
  const keepFocus = (e: MouseEvent) => e.preventDefault();

  const button = (key: MessageKey, glyph: ReactNode, onClick: () => void, extra: { disabled?: boolean; pressed?: boolean; action: string }) => (
    <button
      type="button"
      className="icon"
      title={i18n.t(key)}
      aria-label={i18n.t(key)}
      aria-pressed={extra.pressed}
      disabled={extra.disabled}
      data-action={extra.action}
      onMouseDown={keepFocus}
      onClick={onClick}
    >
      {glyph}
    </button>
  );
  const command = (c: ToolCommand, key: MessageKey, glyph: ReactNode, disabled?: boolean) => button(key, glyph, () => onCommand(c), { disabled, action: c });
  const toggle = (t: ToolToggle, key: MessageKey, glyph: ReactNode) =>
    button(key, glyph, () => onToggle(t), { pressed: t === 'singleLine' ? view.layout === 'single' : view[t], action: t });
  const gap = <span className="side-toolbar-gap" role="separator" />;

  return (
    <div className="side-toolbar" role="toolbar" aria-orientation="vertical" aria-label={i18n.t('tools.label')}>
      {command('save', 'tools.save', <SaveIcon />, !canSave)}
      {command('undo', 'tools.undo', TOOL_GLYPH.undo, !canUndo)}
      {command('redo', 'tools.redo', TOOL_GLYPH.redo, !canRedo)}
      {gap}
      {command('italic', 'tools.italic', <span className="glyph-italic">{i18n.t('tools.glyph.italic')}</span>)}
      {command('bold', 'tools.bold', <span className="glyph-bold">{i18n.t('tools.glyph.bold')}</span>)}
      {command('unmarkMisprint', 'tools.unmarkMisprint', <UnmarkMisprintIcon />)}
      {gap}
      {command('addErratum', 'tools.addErratum', TOOL_GLYPH.addErratum)}
      {command('errataList', 'tools.errataList', TOOL_GLYPH.errataList)}
      {gap}
      {toggle('singleLine', 'tools.singleLine', TOOL_GLYPH.singleLine)}
      {toggle('showInvisibles', 'tools.showInvisibles', TOOL_GLYPH.showInvisibles)}
      {toggle('blockLabels', 'tools.blockLabels', i18n.t('tools.glyph.blockLabels'))}
      {toggle('highlightWord', 'tools.highlightWord', <span className="glyph-word">{i18n.t('tools.glyph.highlightWord')}</span>)}
      {gap}
      {toggle('followCaret', 'tools.followCaret', TOOL_GLYPH.followCaret)}
      {toggle('readingGuide', 'tools.readingGuide', <ReadingGuideIcon />)}
      <span className="side-toolbar-fill" />
      {command('projectSettings', 'tools.projectSettings', TOOL_GLYPH.projectSettings)}
    </div>
  );
}
