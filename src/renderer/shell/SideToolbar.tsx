import type { MouseEvent, ReactNode } from 'react';
import type { MessageKey } from '../../shared/i18n/index.js';
import type { ViewSettings, ViewToggle } from '../../shared/view.js';
import { useI18n } from './i18n.js';

/** A command of the toolbar that isn't a view toggle. */
export type ToolCommand = 'save' | 'undo' | 'redo' | 'italic' | 'bold' | 'unmarkMisprint' | 'addErratum' | 'errataList' | 'projectSettings';

/** The view settings the toolbar switches: the `ViewToggle`s, and the single-line layout. */
export type ToolToggle = Exclude<ViewToggle, 'toolbar' | 'linkToSource' | 'linkToVisual'> | 'singleLine';

/*
 * Every icon is drawn on one 32 × 32 box, one user unit a pixel, centred in the 45 px button. What is centred is
 * the ink, not the box or the font's baseline: each icon's visible extent sits on the box's centre, a corner badge
 * counting as ink, within 28 × 28. Lines are 2.25 px with round ends, about the stem of the semibold UI font the
 * letters are set in, so drawn icons and letters weigh the same. Letters are placed by their cap or x-height, so
 * a translation's letters centre the same way.
 */
function Icon({ children, transform }: { children: ReactNode; transform?: string }) {
  return (
    <svg className="tool-icon" viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round">
      {transform ? <g transform={transform}>{children}</g> : children}
    </svg>
  );
}

/** Mirrors an icon left to right, for Redo. */
const MIRROR = 'matrix(-1 0 0 1 32 0)';

/** Save: a floppy disk, with its shutter and label. Drawn on 20 units and scaled up, its lines kept at 2.25 px. */
const SaveIcon = () => (
  <Icon transform="translate(1.5 1.5) scale(1.45)">
    <g strokeWidth="1.55">
      <path d="M3.5 2.5h10.5l3.5 3.5v10.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" />
      <path d="M6 2.5v4.5h7v-4.5" />
      <rect x="10.25" y="3.75" width="1.5" height="2" fill="currentColor" stroke="none" />
      <rect x="5" y="10.5" width="10" height="7" rx="0.5" />
    </g>
  </Icon>
);

/** Project settings: a gear of eight teeth, apart from each other, with its axle hole; lighter lines than the rest. */
const SettingsIcon = () => (
  <Icon>
    <path strokeWidth="1.9" d="M13.72 6.52L13.97 3.16A13 13 0 0 1 18.03 3.16L18.28 6.52A9.75 9.75 0 0 1 21.09 7.69L21.09 7.69L23.64 5.48A13 13 0 0 1 26.52 8.36L24.31 10.91A9.75 9.75 0 0 1 25.48 13.72L25.48 13.72L28.84 13.97A13 13 0 0 1 28.84 18.03L25.48 18.28A9.75 9.75 0 0 1 24.31 21.09L24.31 21.09L26.52 23.64A13 13 0 0 1 23.64 26.52L21.09 24.31A9.75 9.75 0 0 1 18.28 25.48L18.28 25.48L18.03 28.84A13 13 0 0 1 13.97 28.84L13.72 25.48A9.75 9.75 0 0 1 10.91 24.31L10.91 24.31L8.36 26.52A13 13 0 0 1 5.48 23.64L7.69 21.09A9.75 9.75 0 0 1 6.52 18.28L6.52 18.28L3.16 18.03A13 13 0 0 1 3.16 13.97L6.52 13.72A9.75 9.75 0 0 1 7.69 10.91L7.69 10.91L5.48 8.36A13 13 0 0 1 8.36 5.48L10.91 7.69A9.75 9.75 0 0 1 13.72 6.52Z" />
    <circle cx="16" cy="16" r="3.6" strokeWidth="1.9" />
  </Icon>
);

/** Undo: an arrow that turns back to the left; a little heavier than the other lines, and narrower than Save. */
const UNDO = 'M11.5 6.75L6 12.25L11.5 17.75M6 12.25h13a6.5 6.5 0 0 1 0 13H15';
const UndoIcon = () => <Icon><path d={UNDO} strokeWidth="2.5" /></Icon>;
/** Redo: the same, mirrored. */
const RedoIcon = () => <Icon transform={MIRROR}><path d={UNDO} strokeWidth="2.5" /></Icon>;

/**
 * Italic and Bold: the letters in Georgia, which says "type style" better than the UI font, softened by a thin
 * outline with round joins that thickens its hairline serifs and rounds its corners. The italic sits a little left,
 * so its ink, not its slanted advance, is centred.
 */
function SerifLetterIcon({ glyph, italic }: { glyph: string; italic?: boolean }) {
  return (
    <Icon>
      <text className="tool-serif" x={italic ? 15.4 : 16} y="24.97" fontSize="26" fontStyle={italic ? 'italic' : undefined} fontWeight={italic ? 400 : 700}
        fill="currentColor" strokeWidth={italic ? 1.1 : 0.8} paintOrder="stroke" textAnchor="middle">
        {glyph}
      </text>
    </Icon>
  );
}

/** A remark at the bottom right of a word icon, clear of the word: a plus, three lines of a list, or a cross. */
const BADGE = {
  add: 'M26.5 23v7M23 26.5h7',
  list: 'M23.5 23.5h6.5M23.5 27h6.5M23.5 30.5h4',
  remove: 'M24 20.5l6 6M30 20.5l-6 6',
} as const;

/*
 * In the errata icons a typo (`tools.glyph.misprint`, *teh*) stands for a misprint.
 */

/** An erratum, with a remark at the corner: *teh* struck through in red, over *the*. */
function ErratumIcon({ badge }: { badge: 'add' | 'list' }) {
  const i18n = useI18n();
  return (
    <Icon>
      <text className="tool-typo" x="2" y="11.2" fontSize="12.5" stroke="none">{i18n.t('tools.glyph.misprint')}</text>
      <path className="tool-strike" d="M1.5 8h18.5" />
      <text x="2" y="25" fontSize="12.5" fill="currentColor" stroke="none">{i18n.t('tools.glyph.corrected')}</text>
      <path d={BADGE[badge]} strokeWidth="2" />
    </Icon>
  );
}

/**
 * Remove a misprint mark: *the* on the light-red mark (a word the EPUB marks as doubtful), crossed out just below
 * the mark's corner.
 */
function UnmarkMisprintIcon() {
  const i18n = useI18n();
  return (
    <Icon>
      <rect className="tool-mark" x="2" y="5.5" width="22" height="15.5" rx="2.5" stroke="none" />
      <text x="13" y="18.2" fontSize="13.5" fill="currentColor" stroke="none" textAnchor="middle">{i18n.t('tools.glyph.corrected')}</text>
      <path d={BADGE.remove} strokeWidth="2" />
    </Icon>
  );
}

/** Single-line paragraphs: the lines of a wrapped paragraph, merging into one long line. */
const SingleLineIcon = () => (
  <Icon transform="translate(2.2 1.95) scale(1.45)">
    <rect x="2" y="2" width="11" height="2.6" rx="1.3" fill="currentColor" stroke="none" />
    <rect x="2" y="6.2" width="7" height="2.6" rx="1.3" fill="currentColor" stroke="none" />
    <path d="M10 9.5v2.5M8.2 10.8L10 12.6L11.8 10.8" strokeWidth="1.4" />
    <rect x="2" y="14.6" width="15" height="2.8" rx="1.4" fill="currentColor" stroke="none" />
  </Icon>
);

/** PDF: follow the caret: a page with the caret's line lit, and an arrow up and down beside it. */
const FollowCaretIcon = () => (
  <Icon transform="translate(0.1 1.5) scale(1.45)">
    <rect x="2.5" y="1" width="12" height="18" rx="1.5" fill="#fff" strokeWidth="1.3" />
    <rect x="4.5" y="4" width="8" height="1.6" rx="0.8" fill="currentColor" stroke="none" opacity="0.45" />
    <rect className="tool-lit" x="4" y="8.6" width="9" height="3" rx="1" stroke="none" />
    <rect x="4.5" y="14.2" width="8" height="1.6" rx="0.8" fill="currentColor" stroke="none" opacity="0.45" />
    <path d="M17.8 5.5v9M16.2 7L17.8 5.2L19.4 7M16.2 13L17.8 14.8L19.4 13" strokeWidth="1.3" />
  </Icon>
);

/** Show invisible characters: a pilcrow, its bowl filled; drawn, as the font's is a hairline. */
const PilcrowIcon = () => (
  <Icon transform="scale(1.6)">
    <g strokeWidth="1.4">
      <path d="M10 3.5v13M14 3.5v13M7.5 3.5h8" />
      <path d="M10 3.5H8a3.25 3.25 0 0 0 0 6.5h2z" fill="currentColor" />
    </g>
  </Icon>
);

/** Show paragraph tags: a tag's name between drawn angle brackets, which the UI font doesn't have. */
function BlockLabelsIcon() {
  const i18n = useI18n();
  return (
    <Icon>
      <path d="M8 8.5L3 16L8 23.5M24 8.5L29 16L24 23.5" />
      <text x="16" y="19.5" fontSize="22" fill="currentColor" stroke="none" textAnchor="middle">{i18n.t('tools.glyph.blockLabels')}</text>
    </Icon>
  );
}

/** Highlight the word at the caret: a word on a highlight. */
function HighlightWordIcon() {
  const i18n = useI18n();
  return (
    <Icon>
      <rect className="tool-highlight" x="2" y="6" width="28" height="20" rx="3" stroke="none" />
      <text x="16" y="23" fontSize="20" fill="currentColor" stroke="none" textAnchor="middle">{i18n.t('tools.glyph.highlightWord')}</text>
    </Icon>
  );
}

/** The reading guide: two lines across a page, with a line of words between them. */
const ReadingGuideIcon = () => (
  <Icon transform="translate(1.5 1.5) scale(1.45)">
    <path d="M1.5 4h17M1.5 16h17" strokeWidth="1.55" />
    <rect x="2.5" y="8.75" width="4.5" height="2.5" rx="1" fill="currentColor" stroke="none" />
    <rect x="8.5" y="8.75" width="3" height="2.5" rx="1" fill="currentColor" stroke="none" />
    <rect x="13" y="8.75" width="4.5" height="2.5" rx="1" fill="currentColor" stroke="none" />
  </Icon>
);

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
      {command('undo', 'tools.undo', <UndoIcon />, !canUndo)}
      {command('redo', 'tools.redo', <RedoIcon />, !canRedo)}
      {gap}
      {command('italic', 'tools.italic', <SerifLetterIcon glyph={i18n.t('tools.glyph.italic')} italic />)}
      {command('bold', 'tools.bold', <SerifLetterIcon glyph={i18n.t('tools.glyph.bold')} />)}
      {command('unmarkMisprint', 'tools.unmarkMisprint', <UnmarkMisprintIcon />)}
      {gap}
      {command('addErratum', 'tools.addErratum', <ErratumIcon badge="add" />)}
      {command('errataList', 'tools.errataList', <ErratumIcon badge="list" />)}
      {gap}
      {toggle('singleLine', 'tools.singleLine', <SingleLineIcon />)}
      {toggle('showInvisibles', 'tools.showInvisibles', <PilcrowIcon />)}
      {toggle('blockLabels', 'tools.blockLabels', <BlockLabelsIcon />)}
      {toggle('highlightWord', 'tools.highlightWord', <HighlightWordIcon />)}
      {gap}
      {toggle('followCaret', 'tools.followCaret', <FollowCaretIcon />)}
      {toggle('readingGuide', 'tools.readingGuide', <ReadingGuideIcon />)}
      <span className="side-toolbar-fill" />
      {command('projectSettings', 'tools.projectSettings', <SettingsIcon />)}
    </div>
  );
}
