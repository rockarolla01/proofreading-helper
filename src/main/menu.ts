import type { MenuItemConstructorOptions } from 'electron';
import type { Translator } from '../shared/i18n/index.js';
import type { LanguageState, ProjectSummary } from '../shared/ipc.js';

export interface MenuHandlers {
  newProject(): void;
  openRecent(id: string): void;
  closeProject(): void;
  save(): void;
  nextDocument(): void;
  previousDocument(): void;
  setLanguage(setting: string): void;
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
          click: () => h.openRecent(p.id),
        }));

  const languages: MenuItemConstructorOptions[] = [
    {
      label: t.t('menu.view.languageSystem'),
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

  const view: MenuItemConstructorOptions[] = [{ label: t.t('menu.view.language'), submenu: languages }];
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
        { label: t.t('menu.file.openRecent'), submenu: recent },
        { label: t.t('menu.file.closeProject'), enabled: m.hasProject, click: () => h.closeProject() },
        { type: 'separator' },
        { label: t.t('menu.file.save'), accelerator: 'CommandOrControl+S', enabled: m.hasProject, click: () => h.save() },
        { type: 'separator' },
        { label: t.t('menu.file.exit'), accelerator: 'Alt+F4', click: () => h.quit() },
      ],
    },
    {
      label: t.t('menu.go'),
      submenu: [
        { label: t.t('menu.go.previousDocument'), accelerator: 'CommandOrControl+PageUp', enabled: m.hasProject, click: () => h.previousDocument() },
        { label: t.t('menu.go.nextDocument'), accelerator: 'CommandOrControl+PageDown', enabled: m.hasProject, click: () => h.nextDocument() },
      ],
    },
    { label: t.t('menu.view'), submenu: view },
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
