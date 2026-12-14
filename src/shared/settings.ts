import { DEFAULT_NEW_TAGS, type NewTags } from '../core/edit/common.js';

/**
 * Settings (ARCHITECTURE §6.5), shown in the Settings menu. Main owns them; the renderer asks for changes and gets
 * `settingsChanged` / `projectSettingsChanged`.
 *
 * - Global (`app-state.json`): how this person works, the same for every book.
 * - Project (`projects/<id>.json`): conventions of one book's markup.
 */

export interface AppSettings {
  /**
   * Save 1.5 s after the last change and when switching documents (§6.2). Off: only File → Save (Ctrl+S) and
   * Save all write into the EPUB; documents with unsaved changes are marked with `*`, and closing asks.
   */
  autosave: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = { autosave: true };

/**
 * Highlighting of possible misprints: the tool that made the EPUB may wrap dubious words or phrases in an
 * element with a class (`<span class="ocrCheck">…</span>`). The text pane shows such elements on a coloured background.
 */
export interface OcrCheck {
  enabled: boolean;
  /** The class that marks a possible misprint: one class name, no spaces. */
  className: string;
  /** Background colour, `#rrggbb`. */
  color: string;
}

export const DEFAULT_OCR_CHECK: OcrCheck = { enabled: true, className: 'ocrCheck', color: '#ffc8d2' };

/** A class name as it appears in a `class` attribute: one token, no whitespace. */
export const isClassName = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100 && !/\s/.test(x);
export const isColor = (x: unknown): x is string => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x);

export interface ProjectSettings {
  /** The element Ctrl+I / Ctrl+B wrap new text in (§7.3). Both elements of a pair always count as italic / bold. */
  newTags: NewTags;
  ocrCheck: OcrCheck;
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = { newTags: { ...DEFAULT_NEW_TAGS }, ocrCheck: { ...DEFAULT_OCR_CHECK } };

export const ITALIC_TAGS = ['i', 'em'] as const satisfies readonly NewTags['italic'][];
export const BOLD_TAGS = ['b', 'strong'] as const satisfies readonly NewTags['bold'][];

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Each field checked on its own; an invalid one keeps its value from `base` (§6.5: reading is forgiving). */
export function sanitizeSettings(raw: unknown, base: AppSettings = DEFAULT_SETTINGS): AppSettings {
  const s = { ...base };
  if (isObject(raw) && typeof raw.autosave === 'boolean') s.autosave = raw.autosave;
  return s;
}

export function sanitizeProjectSettings(raw: unknown, base: ProjectSettings = DEFAULT_PROJECT_SETTINGS): ProjectSettings {
  const s: ProjectSettings = { newTags: { ...base.newTags }, ocrCheck: { ...DEFAULT_OCR_CHECK, ...base.ocrCheck } };
  if (!isObject(raw)) return s;
  if (isObject(raw.newTags)) {
    const { italic, bold } = raw.newTags;
    if (ITALIC_TAGS.includes(italic as never)) s.newTags.italic = italic as NewTags['italic'];
    if (BOLD_TAGS.includes(bold as never)) s.newTags.bold = bold as NewTags['bold'];
  }
  if (isObject(raw.ocrCheck)) {
    const { enabled, className, color } = raw.ocrCheck;
    if (typeof enabled === 'boolean') s.ocrCheck.enabled = enabled;
    if (isClassName(className)) s.ocrCheck.className = className;
    if (isColor(color)) s.ocrCheck.color = color.toLowerCase();
  }
  return s;
}

/** A patch of project settings: each group may be partial. */
export interface ProjectSettingsPatch {
  newTags?: Partial<NewTags>;
  ocrCheck?: Partial<OcrCheck>;
}

export function patchProjectSettings(base: ProjectSettings, patch: unknown): ProjectSettings {
  if (!isObject(patch)) return sanitizeProjectSettings(base);
  return sanitizeProjectSettings(
    {
      newTags: isObject(patch.newTags) ? { ...base.newTags, ...patch.newTags } : base.newTags,
      ocrCheck: isObject(patch.ocrCheck) ? { ...base.ocrCheck, ...patch.ocrCheck } : base.ocrCheck,
    },
    base,
  );
}
