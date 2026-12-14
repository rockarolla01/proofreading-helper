import type { MenuItemConstructorOptions } from 'electron';
import type { Translator } from '../shared/i18n/index.js';
import type { LanguageState, MenuCommand, ProjectSummary } from '../shared/ipc.js';
import type { PdfAction } from '../shared/pdf.js';
import { BOLD_TAGS, ITALIC_TAGS, type AppSettings, type ProjectSettings, type ProjectSettingsPatch } from '../shared/settings.js';
import type { ViewSettings, ViewToggle } from '../shared/view.js';

export interface MenuHandlers {
  newProject(): void;
  /** File → Open project…: choose a project folder. */
  openProject(): void;
  /** A project of the recent list, by folder. */
  openRecent(folder: string): void;
  /** File → Save project as…: choose a new folder for the open project. */
  saveProjectAs(): void;
  closeProject(): void;
  save(): void;
  saveAll(): void;
  nextDocument(): void;
  previousDocument(): void;
  /** An editing command handled by the renderer. */
  command(c: MenuCommand): void;
  toggleView(key: ViewToggle): void;
  toggleLayout(): void;
  scale(step: 1 | -1 | 0): void;
  setLanguage(setting: string): void;
  setSettings(patch: Partial<AppSettings>): void;
  setProjectSettings(patch: ProjectSettingsPatch): void;
  openLogs(): void;
  about(): void;
  quit(): void;
}

export interface MenuModel {
  t: Translator;
  dev: boolean;
  hasProject: boolean;
  recent: ProjectSummary[];
  language: LanguageState;
  view: ViewSettings;
  settings: AppSettings;
  /** The open project's settings; `null` without a project. */
  projectSettings: ProjectSettings | null;
  /** The open project's scans (file names) and the one shown. */
  scans: { id: string; name: string }[];
  currentScanId: string | null;
}

/**
 * The application menu. Every label comes from the catalogs (§4.1); it is rebuilt when the language, the
 * recent list or the open project changes. Pure, so it is tested without Electron.
 */
export function menuTemplate(m: MenuModel, h: MenuHandlers): MenuItemConstructorOptions[] {
  const { t } = m;
  const recent: MenuItemConstructorOptions[] =
    m.recent.length === 0
      ? [{ label: t.t('menu.file.noRecent'), enabled: false }]
      : m.recent.map((p, i) => ({
          // Project names are data: `&` is escaped so it is not taken as an access key.
          label: `${i < 9 ? `&${i + 1} ` : ''}${p.name.replace(/&/g, '&&')}`,
          click: () => h.openRecent(p.path),
        }));

  const languages: MenuItemConstructorOptions[] = [
    {
      label: t.t('menu.settings.languageSystem'),
      type: 'radio',
      checked: m.language.setting === 'system',
      click: () => h.setLanguage('system'),
    },
    { type: 'separator' },
    ...m.language.available.map(
      (l): MenuItemConstructorOptions => ({
        // A language's own name is shown untranslated.
        label: l.name.replace(/&/g, '&&'),
        type: 'radio',
        checked: m.language.setting === l.code,
        click: () => h.setLanguage(l.code),
      }),
    ),
  ];

  // Keys handled in the renderer, layout-independently (§3.3): the menu shows them but doesn't register them,
  // so the focused editor gets the key event.
  const shown = (accelerator: string) => ({ accelerator, registerAccelerator: false });
  const p = m.hasProject;
  const check = (key: ViewToggle, label: MenuItemConstructorOptions['label'], extra: MenuItemConstructorOptions = {}): MenuItemConstructorOptions => ({
    label,
    type: 'checkbox',
    checked: m.view[key],
    click: () => h.toggleView(key),
    ...extra,
  });

  const pdf = (action: PdfAction, label: string, accelerator?: string): MenuItemConstructorOptions => ({
    label,
    enabled: p,
    click: () => h.command({ type: 'pdf', action }),
    ...(accelerator ? shown(accelerator) : {}),
  });
  // The scans: file names are data (`&` escaped); the one shown is checked.
  const scans: MenuItemConstructorOptions[] = m.scans.map((s, i) => ({
    label: `${i < 9 ? `&${i + 1} ` : ''}${s.name.replace(/&/g, '&&')}`,
    type: 'radio',
    checked: s.id === m.currentScanId,
    click: () => h.command({ type: 'selectScan', id: s.id }),
  }));
  const pdfMenu: MenuItemConstructorOptions[] = [
    ...scans,
    ...(scans.length ? [{ type: 'separator' } as const] : []),
    pdf('addScan', t.t('menu.pdf.addScan')),
    { ...pdf('removeScan', t.t('menu.pdf.removeScan')), enabled: m.currentScanId !== null },
    { type: 'separator' },
    pdf('previousPage', t.t('menu.pdf.previousPage'), 'Alt+PageUp'),
    pdf('nextPage', t.t('menu.pdf.nextPage'), 'Alt+PageDown'),
    pdf('firstPage', t.t('menu.pdf.firstPage'), 'Alt+Home'),
    pdf('lastPage', t.t('menu.pdf.lastPage'), 'Alt+End'),
    pdf('goToPage', t.t('menu.pdf.goToPage')),
    { type: 'separator' },
    pdf('stepUp', t.t('menu.pdf.stepUp'), 'Alt+Up'),
    pdf('stepDown', t.t('menu.pdf.stepDown'), 'Alt+Down'),
    pdf('stepSmaller', t.t('menu.pdf.stepSmaller'), 'Alt+['),
    pdf('stepLarger', t.t('menu.pdf.stepLarger'), 'Alt+]'),
    check('readingGuide', t.t('menu.pdf.readingGuide'), { enabled: p }),
    { type: 'separator' },
    pdf('zoomIn', t.t('menu.pdf.zoomIn'), 'CommandOrControl+Alt+='),
    pdf('zoomOut', t.t('menu.pdf.zoomOut'), 'CommandOrControl+Alt+-'),
    pdf('fitWidth', t.t('menu.pdf.fitWidth'), 'CommandOrControl+Alt+0'),
    pdf('fitPage', t.t('menu.pdf.fitPage')),
    { type: 'separator' },
    pdf('toCaret', t.t('menu.pdf.toCaret'), 'CommandOrControl+J'),
    check('followCaret', t.t('menu.pdf.follow'), { enabled: p }),
    pdf('calibrate', t.t('menu.pdf.calibrate')),
    pdf('pageMap', t.t('menu.pdf.pageMap')),
  ];

  const view: MenuItemConstructorOptions[] = [
    { label: t.t('menu.view.singleLine'), type: 'checkbox', checked: m.view.layout === 'single', click: () => h.toggleLayout(), ...shown('CommandOrControl+L') },
    { label: t.t('menu.view.zoomIn'), click: () => h.scale(1), ...shown('CommandOrControl+=') },
    { label: t.t('menu.view.zoomOut'), click: () => h.scale(-1), ...shown('CommandOrControl+-') },
    { label: t.t('menu.view.zoomReset'), click: () => h.scale(0), ...shown('CommandOrControl+0') },
    { type: 'separator' },
    check('showInvisibles', t.t('menu.view.showInvisibles'), shown('CommandOrControl+Shift+8')),
    check('blockLabels', t.t('menu.view.blockLabels')),
    { type: 'separator' },
    check('linkToSource', t.t('menu.view.linkToSource')),
    check('linkToVisual', t.t('menu.view.linkToVisual')),
    check('highlightWord', t.t('menu.view.highlightWord')),
  ];

  // Project settings: radio items, disabled without a project. Element names are shown as markup, untranslated.
  const tags = m.projectSettings?.newTags;
  const tagItems = <K extends 'italic' | 'bold'>(mark: K, names: readonly string[]): MenuItemConstructorOptions[] =>
    names.map((name) => ({
      label: t.t('menu.settings.tag', { tag: name }),
      type: 'radio',
      enabled: tags !== undefined,
      checked: tags?.[mark] === name,
      click: () => h.setProjectSettings({ newTags: { [mark]: name } }),
    }));
  const settings: MenuItemConstructorOptions[] = [
    { label: t.t('menu.settings.autosave'), type: 'checkbox', checked: m.settings.autosave, click: () => h.setSettings({ autosave: !m.settings.autosave }) },
    { type: 'separator' },
    { label: t.t('menu.settings.project'), enabled: p, click: () => h.command({ type: 'projectSettings' }) },
    { label: t.t('menu.settings.italicTag'), enabled: p, submenu: tagItems('italic', ITALIC_TAGS) },
    { label: t.t('menu.settings.boldTag'), enabled: p, submenu: tagItems('bold', BOLD_TAGS) },
    { type: 'separator' },
    { label: t.t('menu.settings.language'), submenu: languages },
  ];
  if (m.dev) {
    view.push(
      { type: 'separator' },
      { label: t.t('menu.view.reload'), role: 'reload' },
      { label: t.t('menu.view.devTools'), role: 'toggleDevTools' },
    );
  }

  return [
    {
      label: t.t('menu.file'),
      submenu: [
        { label: t.t('menu.file.newProject'), accelerator: 'CommandOrControl+Shift+N', click: () => h.newProject() },
        { label: t.t('menu.file.openProject'), accelerator: 'CommandOrControl+O', click: () => h.openProject() },
        { label: t.t('menu.file.openRecent'), submenu: recent },
        { label: t.t('menu.file.saveProjectAs'), enabled: m.hasProject, click: () => h.saveProjectAs() },
        { label: t.t('menu.file.closeProject'), enabled: m.hasProject, click: () => h.closeProject() },
        { type: 'separator' },
        // Ctrl+S is handled in the renderer too, layout-independently (§3.3).
        { label: t.t('menu.file.save'), enabled: m.hasProject, click: () => h.save(), ...shown('CommandOrControl+S') },
        { label: t.t('menu.file.saveAll'), enabled: m.hasProject, click: () => h.saveAll(), ...shown('CommandOrControl+Shift+S') },
        { type: 'separator' },
        { label: t.t('menu.file.exit'), accelerator: 'Alt+F4', click: () => h.quit() },
      ],
    },
    {
      label: t.t('menu.edit'),
      submenu: [
        { label: t.t('menu.edit.undo'), enabled: p, click: () => h.command({ type: 'undo' }), ...shown('CommandOrControl+Z') },
        { label: t.t('menu.edit.redo'), enabled: p, click: () => h.command({ type: 'redo' }), ...shown('CommandOrControl+Y') },
        { type: 'separator' },
        { label: t.t('menu.edit.cut'), role: 'cut' },
        { label: t.t('menu.edit.copy'), role: 'copy' },
        { label: t.t('menu.edit.paste'), role: 'paste' },
        { type: 'separator' },
        { label: t.t('menu.edit.italic'), enabled: p, click: () => h.command({ type: 'italic' }), ...shown('CommandOrControl+I') },
        { label: t.t('menu.edit.bold'), enabled: p, click: () => h.command({ type: 'bold' }), ...shown('CommandOrControl+B') },
        { type: 'separator' },
        { label: t.t('menu.edit.addErratum'), enabled: p, click: () => h.command({ type: 'addErratum' }), ...shown('CommandOrControl+E') },
        { label: t.t('menu.edit.errataList'), enabled: p, click: () => h.command({ type: 'errataList' }), ...shown('CommandOrControl+Shift+E') },
      ],
    },
    {
      label: t.t('menu.go'),
      submenu: [
        { label: t.t('menu.go.previousDocument'), accelerator: 'CommandOrControl+PageUp', enabled: p, click: () => h.previousDocument() },
        { label: t.t('menu.go.nextDocument'), accelerator: 'CommandOrControl+PageDown', enabled: p, click: () => h.nextDocument() },
        { type: 'separator' },
        { label: t.t('menu.go.previousParagraph'), enabled: p, click: () => h.command({ type: 'previousParagraph' }), ...shown('CommandOrControl+Up') },
        { label: t.t('menu.go.nextParagraph'), enabled: p, click: () => h.command({ type: 'nextParagraph' }), ...shown('CommandOrControl+Down') },
      ],
    },
    { label: t.t('menu.pdf'), submenu: pdfMenu },
    { label: t.t('menu.view'), submenu: view },
    { label: t.t('menu.settings'), submenu: settings },
    {
      label: t.t('menu.help'),
      submenu: [
        { label: t.t('menu.help.openLogs'), click: () => h.openLogs() },
        { type: 'separator' },
        { label: t.t('menu.help.about'), click: () => h.about() },
      ],
    },
  ];
}

/**
 * The context menu of the text and source panes. Cut, copy and paste are the browser's (the text pane handles
 * their events itself); *Add to errata list* is reported back to the renderer through `onErratum`.
 */
export function editMenuTemplate(t: Translator, errata: boolean, onErratum: () => void): MenuItemConstructorOptions[] {
  return [
    { label: t.t('menu.edit.cut'), role: 'cut' },
    { label: t.t('menu.edit.copy'), role: 'copy' },
    { label: t.t('menu.edit.paste'), role: 'paste' },
    { type: 'separator' },
    { label: t.t('menu.edit.addErratum'), enabled: errata, click: onErratum, accelerator: 'CommandOrControl+E', registerAccelerator: false },
  ];
}
