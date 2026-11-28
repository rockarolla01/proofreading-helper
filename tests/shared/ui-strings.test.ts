import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { menuTemplate, type MenuHandlers } from '../../src/main/menu.js';
import { createTranslator, PSEUDO_LOCALE } from '../../src/shared/i18n/index.js';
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
        recent: [{ id: 'a', name: 'R&D letters', pdfPath: '', epubRoot: '', openedAt: '' }],
        language: { setting: 'system', locale: PSEUDO_LOCALE, available: [{ code: 'en', name: 'English' }, { code: 'ru', name: 'Русский' }] },
        view: DEFAULT_VIEW,
      },
      noop,
    );
    const all = labels(items);
    const data = ['&1 R&&D letters', 'English', 'Русский'];
    expect(all.filter((l) => !data.includes(l) && !(l.startsWith('[') && l.endsWith(']')))).toEqual([]);
    expect(all).toEqual(expect.arrayContaining(data));
  });

  test('without a project, project commands are disabled; no recent → a disabled note', () => {
    const items = menuTemplate(
      { t: createTranslator('en'), dev: false, hasProject: false, recent: [], language: { setting: 'en', locale: 'en', available: [] }, view: DEFAULT_VIEW },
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
  });
});
