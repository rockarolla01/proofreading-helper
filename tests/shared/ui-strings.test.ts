import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { editMenuTemplate, menuTemplate, type MenuHandlers } from '../../src/main/menu.js';
import { createTranslator, PSEUDO_LOCALE } from '../../src/shared/i18n/index.js';
import { DEFAULT_PROJECT_SETTINGS, DEFAULT_SETTINGS } from '../../src/shared/settings.js';
import { DEFAULT_VIEW } from '../../src/shared/view.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && ext.test(e.name))
    .map((e) => path.join(e.parentPath, e.name));
}

/**
 * ARCHITECTURE §4.1: no user-visible string literals in UI code. oxlint (`react/jsx-no-literals`) checks JSX
 * text; this test checks the props a user reads or hears, which the lint rule leaves alone so that
 * `className`, `type` and friends stay plain strings.
 */
describe('no user-visible literals in renderer UI code', () => {
  const USER_FACING = /\b(title|aria-label|aria-description|placeholder|alt|label)=(["'])/g;
  for (const f of files(path.join(ROOT, 'src/renderer'), /\.tsx$/)) {
    test(path.relative(ROOT, f), () => {
      const src = readFileSync(f, 'utf8');
      const hits = [...src.matchAll(USER_FACING)].map((m) => `${src.slice(0, m.index).split('\n').length}: ${m[0]}`);
      expect(hits).toEqual([]);
    });
  }

  test('DOM-built UI sets title/textContent from the translator only (visual renderer)', () => {
    const src = readFileSync(path.join(ROOT, 'src/renderer/visual/render.ts'), 'utf8');
    expect([...src.matchAll(/\.title = ['"`]/g)]).toEqual([]);
  });
});

describe('native menu', () => {
  const noop = new Proxy({}, { get: () => () => {} }) as MenuHandlers;
  const labels = (items: Electron.MenuItemConstructorOptions[]): string[] =>
    items.flatMap((i) => [...(i.label !== undefined ? [i.label] : []), ...(Array.isArray(i.submenu) ? labels(i.submenu) : [])]);

  test('every label comes from the catalogs (pseudo-locale), except language and project names', () => {
    const items = menuTemplate(
      {
        t: createTranslator(PSEUDO_LOCALE),
        dev: true,
        hasProject: true,
        recent: [{ path: 'C:\\a', name: 'R&D letters', epubRoot: '', openedAt: '' }],
        language: { setting: 'system', locale: PSEUDO_LOCALE, available: [{ code: 'en', name: 'English' }, { code: 'ru', name: 'Русский' }] },
        view: DEFAULT_VIEW,
        settings: DEFAULT_SETTINGS,
        projectSettings: DEFAULT_PROJECT_SETTINGS,
        scans: [{ id: 's', name: 'scan & plates.pdf' }],
        currentScanId: 's',
      },
      noop,
    );
    const all = labels(items);
    const data = ['&1 R&&D letters', 'English', 'Русский', '&1 scan && plates.pdf'];
    expect(all.filter((l) => !data.includes(l) && !(l.startsWith('[') && l.endsWith(']')))).toEqual([]);
    expect(all).toEqual(expect.arrayContaining(data));
  });

  test('context menu: labels from the catalogs; Add to errata list enabled on request and reported back', () => {
    let chosen = 0;
    const items = editMenuTemplate(createTranslator(PSEUDO_LOCALE), true, () => chosen++);
    expect(labels(items).every((l) => l.startsWith('[') && l.endsWith(']'))).toBe(true);
    const add = items.at(-1)!;
    expect(add.enabled).toBe(true);
    (add.click as () => void)();
    expect(chosen).toBe(1);
    expect(editMenuTemplate(createTranslator('en'), false, () => {}).at(-1)).toMatchObject({ label: 'Add to &errata list', enabled: false });
  });

  test('without a project, project commands are disabled; no recent → a disabled note', () => {
    const items = menuTemplate(
      { t: createTranslator('en'), dev: false, hasProject: false, recent: [], language: { setting: 'en', locale: 'en', available: [] }, view: DEFAULT_VIEW, settings: DEFAULT_SETTINGS, projectSettings: null, scans: [], currentScanId: null },
      noop,
    );
    const file = items[0]!.submenu as Electron.MenuItemConstructorOptions[];
    expect(file.find((i) => i.label === '&Close project')!.enabled).toBe(false);
    expect((file.find((i) => i.label === 'Open &recent')!.submenu as Electron.MenuItemConstructorOptions[])[0]).toMatchObject({
      label: 'No recent projects',
      enabled: false,
    });
    // Developer items only in development builds.
    expect(labels(items)).not.toContain('&Developer tools');
    // Project settings need a project; global ones don't.
    const settings = items.find((i) => i.label === '&Settings')!.submenu as Electron.MenuItemConstructorOptions[];
    expect(settings.find((i) => i.label === 'Save &automatically')!.enabled).not.toBe(false);
    expect(settings.find((i) => i.label === '&Italic (Ctrl+I) in this project')!.enabled).toBe(false);
  });

  test('PDF: the scans as radio items, the one shown checked; a click asks to show it', () => {
    const calls: unknown[] = [];
    const h = new Proxy({}, { get: (_t, name) => (arg: unknown) => calls.push([name, arg]) }) as MenuHandlers;
    const model = {
      t: createTranslator('en'),
      dev: false,
      hasProject: true,
      recent: [],
      language: { setting: 'en', locale: 'en', available: [] },
      view: DEFAULT_VIEW,
      settings: DEFAULT_SETTINGS,
      projectSettings: DEFAULT_PROJECT_SETTINGS,
      scans: [
        { id: 'a', name: 'letters.pdf' },
        { id: 'b', name: 'plates.pdf' },
      ],
      currentScanId: 'b',
    };
    const pdfMenu = (m: typeof model | (Omit<typeof model, 'scans' | 'currentScanId'> & { scans: never[]; currentScanId: null })) =>
      menuTemplate(m, h).find((i) => i.label === 'P&DF')!.submenu as Electron.MenuItemConstructorOptions[];
    const items = pdfMenu(model);
    expect(items.slice(0, 2).map((i) => [i.label, i.type, i.checked])).toEqual([
      ['&1 letters.pdf', 'radio', false],
      ['&2 plates.pdf', 'radio', true],
    ]);
    (items[0]!.click as () => void)();
    expect(calls).toEqual([['command', { type: 'selectScan', id: 'a' }]]);
    expect(items.find((i) => i.label === 'Remo&ve scan…')!.enabled).toBe(true);
    // No scan: no list, nothing to remove; a scan can still be added.
    const none = pdfMenu({ ...model, scans: [], currentScanId: null });
    expect(none[0]).toMatchObject({ label: 'Add &scan…', enabled: true });
    expect(none.find((i) => i.label === 'Remo&ve scan…')!.enabled).toBe(false);
  });

  test('Settings: autosave check mark, the project’s tags as radio items; clicks ask for exactly that change', () => {
    const calls: unknown[] = [];
    const h = new Proxy({}, { get: (_t, name) => (arg: unknown) => calls.push([name, arg]) }) as MenuHandlers;
    const items = menuTemplate(
      {
        t: createTranslator('en'),
        dev: false,
        hasProject: true,
        recent: [],
        language: { setting: 'en', locale: 'en', available: [] },
        view: DEFAULT_VIEW,
        settings: { autosave: false },
        projectSettings: { newTags: { italic: 'em', bold: 'b' } },
        scans: [],
        currentScanId: null,
      },
      h,
    );
    const settings = items.find((i) => i.label === '&Settings')!.submenu as Electron.MenuItemConstructorOptions[];
    const autosave = settings.find((i) => i.label === 'Save &automatically')!;
    expect(autosave).toMatchObject({ type: 'checkbox', checked: false });
    const italic = settings.find((i) => i.label === '&Italic (Ctrl+I) in this project')!.submenu as Electron.MenuItemConstructorOptions[];
    const bold = settings.find((i) => i.label === '&Bold (Ctrl+B) in this project')!.submenu as Electron.MenuItemConstructorOptions[];
    expect(italic.map((i) => [i.label, i.checked])).toEqual([['<i>', false], ['<em>', true]]);
    expect(bold.map((i) => [i.label, i.checked])).toEqual([['<b>', true], ['<strong>', false]]);
    const click = (i: Electron.MenuItemConstructorOptions) => (i.click as () => void)();
    click(autosave);
    click(italic[0]!);
    click(bold[1]!);
    expect(calls).toEqual([
      ['setSettings', { autosave: true }],
      ['setProjectSettings', { newTags: { italic: 'i' } }],
      ['setProjectSettings', { newTags: { bold: 'strong' } }],
    ]);
    // Save and Save all are shown but handled in the renderer (layout-independent keys).
    const file = items[0]!.submenu as Electron.MenuItemConstructorOptions[];
    expect(file.filter((i) => i.accelerator?.endsWith('S')).map((i) => [i.accelerator, i.registerAccelerator])).toEqual([
      ['CommandOrControl+S', false],
      ['CommandOrControl+Shift+S', false],
    ]);
  });
});
