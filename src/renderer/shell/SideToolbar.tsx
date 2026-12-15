import type { MouseEvent, ReactNode } from 'react';
import type { MessageKey } from '../../shared/i18n/index.js';
import type { ViewSettings, ViewToggle } from '../../shared/view.js';
import { TOOL_GLYPH } from './api.js';
import { useI18n } from './i18n.js';

/** A command of the toolbar that isn't a view toggle. */
export type ToolCommand = 'save' | 'undo' | 'redo' | 'italic' | 'bold' | 'addErratum' | 'errataList' | 'projectSettings';

/** The view settings the toolbar switches: the `ViewToggle`s, and the single-line layout. */
export type ToolToggle = Exclude<ViewToggle, 'toolbar' | 'linkToSource' | 'linkToVisual'> | 'singleLine';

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
      {command('save', 'tools.save', TOOL_GLYPH.save, !canSave)}
      {command('undo', 'tools.undo', TOOL_GLYPH.undo, !canUndo)}
      {command('redo', 'tools.redo', TOOL_GLYPH.redo, !canRedo)}
      {gap}
      {command('italic', 'tools.italic', <span className="glyph-italic">{i18n.t('tools.glyph.italic')}</span>)}
      {command('bold', 'tools.bold', <span className="glyph-bold">{i18n.t('tools.glyph.bold')}</span>)}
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
