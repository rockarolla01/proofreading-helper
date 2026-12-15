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

/** Project settings: a gear of eight teeth, with its axle hole. */
function SettingsIcon() {
  return (
    <svg className="tool-svg" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
      <path d="M16.31 8.05L18.82 8.21L18.82 11.79L16.31 11.95L15.84 13.08L17.5 14.97L14.97 17.5L13.08 15.84L11.95 16.31L11.79 18.82L8.21 18.82L8.05 16.31L6.92 15.84L5.03 17.5L2.5 14.97L4.16 13.08L3.69 11.95L1.18 11.79L1.18 8.21L3.69 8.05L4.16 6.92L2.5 5.03L5.03 2.5L6.92 4.16L8.05 3.69L8.21 1.18L11.79 1.18L11.95 3.69L13.08 4.16L14.97 2.5L17.5 5.03L15.84 6.92Z" />
      <circle cx="10" cy="10" r="2.75" />
    </svg>
  );
}

/*
 * The errata and misprint-mark icons are words, so they are drawn larger than the 1em icons: 36×36, at one user
 * unit a pixel, in the button's UI font. In the errata icons a typo (`tools.glyph.misprint`, *teh*) stands for a
 * misprint.
 */

/** A remark at the bottom right of a word icon, hanging below the word: a plus, three lines of a list, or a cross. */
const BADGE = {
  add: 'M30.5 23v9M26 27.5h9',
  list: 'M27 23.5h8M27 27.5h8M27 31.5h5',
  remove: 'M28.5 26.5l6 6M34.5 26.5l-6 6',
} as const;

/** An erratum, with a remark at the corner: *teh* struck through in red, over *the*. */
function ErratumIcon({ badge }: { badge: 'add' | 'list' }) {
  const i18n = useI18n();
  return (
    <svg className="tool-svg-words" viewBox="0 0 36 36" aria-hidden="true" fontSize="14" fontWeight="600">
      <text className="tool-typo" x="2" y="13">{i18n.t('tools.glyph.misprint')}</text>
      <path className="tool-strike" d="M1 8.5h23" />
      <text x="2" y="28" fill="currentColor">{i18n.t('tools.glyph.corrected')}</text>
      <path className="tool-badge" d={BADGE[badge]} />
    </svg>
  );
}

/** Remove a misprint mark: *the* on the light-red mark (a word the EPUB marks as doubtful), crossed out at the corner. */
function UnmarkMisprintIcon() {
  const i18n = useI18n();
  return (
    <svg className="tool-svg-words" viewBox="0 0 36 36" aria-hidden="true" fontSize="15" fontWeight="600">
      <rect className="tool-mark" x="0.5" y="3.5" width="26" height="18" rx="2" />
      <text x="2.5" y="17.5" fill="currentColor">{i18n.t('tools.glyph.corrected')}</text>
      <path className="tool-badge" d={BADGE.remove} />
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
      {command('addErratum', 'tools.addErratum', <ErratumIcon badge="add" />)}
      {command('errataList', 'tools.errataList', <ErratumIcon badge="list" />)}
      {gap}
      {toggle('singleLine', 'tools.singleLine', TOOL_GLYPH.singleLine)}
      {toggle('showInvisibles', 'tools.showInvisibles', TOOL_GLYPH.showInvisibles)}
      {toggle('blockLabels', 'tools.blockLabels', i18n.t('tools.glyph.blockLabels'))}
      {toggle('highlightWord', 'tools.highlightWord', <span className="glyph-word">{i18n.t('tools.glyph.highlightWord')}</span>)}
      {gap}
      {toggle('followCaret', 'tools.followCaret', TOOL_GLYPH.followCaret)}
      {toggle('readingGuide', 'tools.readingGuide', <ReadingGuideIcon />)}
      <span className="side-toolbar-fill" />
      {command('projectSettings', 'tools.projectSettings', <SettingsIcon />)}
    </div>
  );
}
