/**
 * Phase 2 smoke test with the built app (`npm run test:e2e`): open a project, browse documents, restart →
 * same document and layout; switch the UI language without a restart; the pseudo-locale shows no
 * untranslated text. The window is off-screen and inactive (ARCHITECTURE §10).
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { en as enCatalog } from '../../src/shared/i18n/en.js';
import { ru as ruCatalog } from '../../src/shared/i18n/ru.js';
import { FIXTURE_DIR } from '../helpers.js';

/** Strings that are the same in English and Russian (`PDF`), so they may stay. */
const SAME_IN_RU = new Set(
  (Object.keys(enCatalog) as (keyof typeof enCatalog)[]).filter((k) => enCatalog[k] === ruCatalog[k]).map((k) => String(enCatalog[k])),
);

const ROOT = path.resolve(import.meta.dirname, '../..');
let dir: string;
let userData: string;
let epub: string;
let pdf: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e-'));
  userData = path.join(dir, 'user-data');
  epub = path.join(dir, 'book');
  pdf = path.join(dir, 'scan.pdf');
  await cp(path.join(FIXTURE_DIR, 'mini-epub'), epub, { recursive: true });
  await writeFile(pdf, '%PDF-1.4\n%fake\n');
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [ROOT],
    cwd: ROOT,
    env: { ...process.env, EPW_USER_DATA: userData, EPW_E2E: '1', ELECTRON_RENDERER_URL: '' },
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.welcome, .workspace');
  return { app, page };
}

const menuLabels = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => [i.label, ...i.submenu!.items.map((s) => s.label)]));
const title = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle());

/** UI chrome text (labels, tooltips) outside book content, paths and data. */
function chromeTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const skip = (el: Element | null) => !!el?.closest('.visual, .cm-content, [data-content], option');
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const s = n.textContent!.trim();
      if (s && !skip(n.parentElement)) out.push(s);
    }
    for (const el of document.querySelectorAll('[title], [aria-label]')) {
      if (skip(el)) continue;
      for (const a of ['title', 'aria-label']) {
        const v = el.getAttribute(a);
        if (v) out.push(v);
      }
    }
    return out;
  });
}

// Glyph-only labels, numbers and the document position (`2 / 5`) carry no language text.
const languageNeutral = (s: string) => !/\p{L}/u.test(s);

describe('Phase 2 shell (E2E)', () => {
  let projectId = '';

  test('open a project and browse the documents in spine order', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.welcome');
      const r = await page.evaluate((input) => window.epw.createProject(input), { folder: path.join(dir, 'project'), name: 'Mini', pdfPath: pdf, epubRoot: epub });
      expect(r.ok).toBe(true);
      if (r.ok) projectId = r.value.id;
      await page.reload();
      await page.waitForSelector('.workspace .visual .block');

      const options = await page.$$eval('.document-select option', (os) => os.map((o) => (o as HTMLOptionElement).value));
      expect(options).toEqual([
        'OEBPS/Text/cover.xhtml',
        'OEBPS/Text/Section0001.xhtml',
        'OEBPS/Text/Section0002.xhtml',
        'OEBPS/Text/Section0019.xhtml',
        'OEBPS/Text/nav.xhtml',
      ]);
      // Every document opens in both panes; the source pane shows the exact file.
      for (const href of options) {
        await page.selectOption('.document-select', href);
        await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, href);
        // The editor holds the exact file (CRLF and all); CodeMirror renders only the visible lines, so read its state.
        const file = await readFile(path.join(epub, ...href.split('/')), 'utf8');
        await page.waitForFunction((f) => document.querySelector<HTMLElement>('.source-editor')?.epwView?.state.sliceDoc() === f, file);
      }
      // Section0019 has a page anchor in the middle of a paragraph, shown as a marker.
      await page.selectOption('.document-select', 'OEBPS/Text/Section0019.xhtml');
      await page.waitForSelector('.visual .atom-page');
      expect(await page.$$eval('.visual .atom-page', (as) => as.length)).toBeGreaterThan(0);
      expect(await title(app)).toMatch(/^19\. TO RHEINHART KLEINER — Mini — EPUB Proofreader$/);

      // Next/previous document from the menu (Ctrl+PgDn / Ctrl+PgUp).
      const clickAccelerator = (acc: string) =>
        app.evaluate(({ Menu }, a) => {
          const items = Menu.getApplicationMenu()!.items.flatMap((m) => m.submenu?.items ?? []);
          items.find((i) => i.accelerator === a)!.click();
        }, acc);
      await clickAccelerator('CommandOrControl+PageDown');
      await page.waitForFunction(() => document.querySelector('.status-path')?.textContent === 'OEBPS/Text/nav.xhtml');
      await clickAccelerator('CommandOrControl+PageUp');
      await page.waitForFunction(() => document.querySelector('.status-path')?.textContent === 'OEBPS/Text/Section0019.xhtml');

      // Resize the panes from the keyboard (commits like a drag).
      await page.focus('.splitter');
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(100);
    } finally {
      await app.close();
    }
  });

  test('restart → the same project, document and layout come back', async () => {
    const state = JSON.parse(await readFile(path.join(userData, 'app-state.json'), 'utf8')) as { paneSizes: number[]; lastProject: string };
    expect(state.lastProject).toBe(path.join(dir, 'project'));
    expect(state.paneSizes[0]).toBeCloseTo(0.55, 5);

    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace');
      await page.waitForFunction(() => document.querySelector('.status-path')?.textContent === 'OEBPS/Text/Section0019.xhtml');
      const grow = await page.$$eval('.pane', (ps) => ps.map((p) => Number((p as HTMLElement).style.flexGrow)));
      expect(grow.map((g) => g.toFixed(3))).toEqual(state.paneSizes.map((g) => g.toFixed(3)));
    } finally {
      await app.close();
    }
  });

  test('switching the UI language changes every visible string at once, without a restart', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace .visual .block');
      await page.evaluate(() => window.epw.setLanguage('en'));
      await page.waitForFunction(() => document.documentElement.lang === 'en');
      const en = await chromeTexts(page);
      const enMenu = await menuLabels(app);

      await page.evaluate(() => window.epw.setLanguage('ru'));
      await page.waitForFunction(() => document.documentElement.lang === 'ru');
      const ru = await chromeTexts(page);
      const ruMenu = await menuLabels(app);
      expect(ru.some((s) => /абзац/.test(s))).toBe(true);
      expect(ruMenu[0]).toContain('&Сохранить');
      expect(ruMenu[0]![0]).toBe('&Файл');
      expect(await title(app)).toMatch(/— Mini — EPUB Proofreader$/);
      // Nothing English is left in the chrome (except language-neutral strings and the app name).
      const englishLeft = ru.filter((s) => en.includes(s) && !languageNeutral(s) && !SAME_IN_RU.has(s));
      expect(englishLeft).toEqual([]);
      const menuLeft = ruMenu.flat().filter((s, i) => s === enMenu.flat()[i] && /\p{L}/u.test(s) && !['English', 'Русский', 'Pseudo (qps-ploc)', '&1 scan.pdf'].includes(s));
      expect(menuLeft).toEqual([]);

      await page.evaluate(() => window.epw.setLanguage('qps-ploc'));
      await page.waitForFunction(() => document.documentElement.lang === 'qps-ploc');
      const pseudo = await chromeTexts(page);
      const untranslated = pseudo.filter((s) => !languageNeutral(s) && !(s.startsWith('[') && s.endsWith(']')));
      expect(untranslated).toEqual([]);
      const menu = (await menuLabels(app)).flat().filter((s) => /\p{L}/u.test(s) && !['English', 'Русский', 'Pseudo (qps-ploc)', '&1 scan.pdf'].includes(s));
      expect(menu.filter((s) => !(s.startsWith('[') && s.endsWith(']')))).toEqual([]);
    } finally {
      await page.evaluate(() => window.epw.setLanguage('system')).catch(() => undefined);
      await app.close();
    }
  });

  test('save project as: the copy opens in its new folder, the original stays; restart → the copy', async () => {
    const original = path.join(dir, 'project');
    const copy = path.join(dir, 'copy');
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace');
      const file = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0]!.submenu!.items.map((i) => [i.label, i.enabled]));
      expect(file).toContainEqual(['Save project &as…', true]);
      expect(file).toContainEqual(['&Open project…', true]);
      // What the menu sends once main has chosen and checked the folder.
      await app.evaluate(({ BrowserWindow }, folder) => BrowserWindow.getAllWindows()[0]!.webContents.send('epw:command', { type: 'saveProjectAs', path: folder }), copy);
      await expect.poll(() => readFile(path.join(copy, 'project.json'), 'utf8').then((t) => (JSON.parse(t) as { name: string }).name, () => null)).toBe('Mini');
      await page.waitForSelector('.workspace .visual .block');
      const ids = await Promise.all([original, copy].map(async (f) => (JSON.parse(await readFile(path.join(f, 'project.json'), 'utf8')) as { id: string }).id));
      expect(ids[0]).toBe(projectId);
      expect(ids[1]).not.toBe(projectId);
    } finally {
      await app.close();
    }
    const state = JSON.parse(await readFile(path.join(userData, 'app-state.json'), 'utf8')) as { lastProject: string; recentProjects: string[] };
    expect(state.lastProject).toBe(copy);
    expect(state.recentProjects).toEqual([copy, original]);
  });
});
