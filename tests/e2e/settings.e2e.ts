/**
 * Settings with the built app (`npm run test:e2e`):
 * - autosave off (global, in app-state.json): edits are not written, the document is marked `*` in the document
 *   list and the window title, also after switching documents; Ctrl+S (any layout) saves; closing offers *Save*;
 * - the elements Ctrl+I / Ctrl+B insert (per project, in the project file).
 * The settings are changed through the Settings menu, as a person would. The window is off-screen and inactive
 * (ARCHITECTURE §10).
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIXTURE_DIR } from '../helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOC = 'OEBPS/Text/Section0001.xhtml';
const OTHER = 'OEBPS/Text/Section0002.xhtml';
let dir: string;
let userData: string;
let epub: string;
let pdf: string;

const docPath = (href: string) => path.join(epub, ...href.split('/'));

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e-settings-'));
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

/** Click a menu item by its labels from the top (English UI). */
async function clickMenu(app: ElectronApplication, labels: string[]): Promise<void> {
  await app.evaluate(({ Menu }, ls) => {
    let items = Menu.getApplicationMenu()!.items;
    let item: Electron.MenuItem | undefined;
    for (const l of ls) {
      item = items.find((i) => i.label === l);
      if (!item) throw new Error(`no menu item ${l}`);
      items = item.submenu?.items ?? [];
    }
    item!.click();
  }, labels);
}

async function menuItem(app: ElectronApplication, labels: string[]): Promise<{ checked: boolean; enabled: boolean }> {
  return app.evaluate(({ Menu }, ls) => {
    let items = Menu.getApplicationMenu()!.items;
    let item: Electron.MenuItem | undefined;
    for (const l of ls) {
      item = items.find((i) => i.label === l);
      items = item?.submenu?.items ?? [];
    }
    return { checked: item!.checked, enabled: item!.enabled };
  }, labels);
}

const title = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getTitle());
const optionText = (page: Page, href: string) => page.$eval(`.document-select option[value="${href}"]`, (o) => o.textContent ?? '');
const editorText = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc());

async function show(page: Page, href: string): Promise<void> {
  await page.selectOption('.document-select', href);
  await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, href);
  await page.waitForSelector('.visual[contenteditable="true"] .block');
}

/** The DOM selection in the text pane, `start`..`end` characters into the text node containing `needle`. */
async function place(page: Page, needle: string, start: number, end = start): Promise<void> {
  await page.evaluate(
    ([n, a, b]) => {
      const root = document.querySelector<HTMLElement>('.visual')!;
      root.focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
        const i = t.data.indexOf(n as string);
        if (i >= 0) {
          document.getSelection()!.setBaseAndExtent(t, i + (a as number), t, i + (b as number));
          return;
        }
      }
      throw new Error(`${n as string} not in the text pane`);
    },
    [needle, start, end] as const,
  );
  await page.waitForTimeout(50);
}

async function readJsonEventually(file: string, ok: (x: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  for (let i = 0; i < 50; i++) {
    const x = (await readFile(file, 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>).catch(() => null)) ?? {};
    if (ok(x)) return x;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${file} never matched`);
}

const savedState = (page: Page) =>
  page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('saved'), undefined, { timeout: 10_000 });

describe('Settings (E2E)', () => {
  test('autosave off: nothing is written, the document is marked *, Ctrl+S saves (any layout)', async () => {
    const { app, page } = await launch();
    try {
      const r = await page.evaluate((input) => window.epw.createProject(input), { folder: path.join(dir, 'project'), name: 'Settings', pdfPath: pdf, epubRoot: epub });
      expect(r.ok).toBe(true);
      await page.reload();
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      const original = await readFile(docPath(DOC), 'utf8');

      expect(await menuItem(app, ['&Settings', 'Save &automatically'])).toMatchObject({ checked: true });
      await clickMenu(app, ['&Settings', 'Save &automatically']);
      expect(await menuItem(app, ['&Settings', 'Save &automatically'])).toMatchObject({ checked: false });
      await readJsonEventually(path.join(userData, 'app-state.json'), (x) => (x.settings as { autosave?: boolean } | undefined)?.autosave === false);

      await place(page, 'Dear Mother:', 'Dear Mother'.length);
      await page.keyboard.type(' dear');
      const edited = original.replace('Dear Mother:', 'Dear Mother dear:');
      expect(await editorText(page)).toBe(edited);
      await page.waitForTimeout(2500); // well past the 1.5 s autosave delay
      expect(await readFile(docPath(DOC), 'utf8')).toBe(original);
      expect(await page.textContent('.save-state')).toBe('Unsaved changes');
      expect(await title(app)).toMatch(/^\*/);
      expect(await optionText(page, DOC)).toMatch(/^\*/);

      // Switching documents keeps the draft and doesn't write it; the list still marks it.
      await show(page, OTHER);
      await page.waitForTimeout(500);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(original);
      expect(await optionText(page, DOC)).toMatch(/^\*/);
      expect(await optionText(page, OTHER)).not.toMatch(/^\*/);
      expect(await title(app)).not.toMatch(/^\*/);
      await show(page, DOC);
      expect(await editorText(page)).toBe(edited);
      expect(await title(app)).toMatch(/^\*/);

      // Ctrl+S saves now; the marks go.
      await page.keyboard.press('Control+s');
      await savedState(page);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(edited);
      expect(await title(app)).not.toMatch(/^\*/);
      expect(await optionText(page, DOC)).not.toMatch(/^\*/);

      // Russian layout: Ctrl+S gives e.key "ы"; the physical key decides (§3.3).
      await place(page, 'Dear Mother dear:', 'Dear Mother dear'.length);
      await page.keyboard.type('est');
      await page.waitForFunction(() => document.querySelector('.save-state')?.textContent === 'Unsaved changes');
      await page.evaluate(() => {
        document.querySelector('.visual')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ы', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }));
      });
      await savedState(page);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(original.replace('Dear Mother:', 'Dear Mother dearest:'));
    } finally {
      await app.close();
    }
  });

  test('Ctrl+I / Ctrl+B insert the element set for the project; the setting is stored in the project', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      // Autosave is still off: it is a global setting and was stored.
      expect(await menuItem(app, ['&Settings', 'Save &automatically'])).toMatchObject({ checked: false });
      expect(await menuItem(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<i>'])).toMatchObject({ checked: true, enabled: true });

      await clickMenu(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<em>']);
      await clickMenu(app, ['&Settings', '&Bold (Ctrl+B) in this project', '<strong>']);
      expect(await menuItem(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<em>'])).toMatchObject({ checked: true });
      await readJsonEventually(path.join(dir, 'project', 'project.json'), (x) => {
        const tags = (x.settings as { newTags?: { italic?: string; bold?: string } } | undefined)?.newTags;
        return tags?.italic === 'em' && tags.bold === 'strong';
      });

      const before = await editorText(page);
      await place(page, 'Dear Mother', 0, 'Dear'.length);
      await page.keyboard.press('Control+i');
      await place(page, 'Mother', 0, 'Mother'.length);
      await page.keyboard.press('Control+b');
      await page.keyboard.press('Control+s');
      await savedState(page);
      const expected = before.replace('Dear Mother', '<em>Dear</em> <strong>Mother</strong>');
      expect(await editorText(page)).toBe(expected);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(expected);

      // Back to <i>: existing <em> is still italic (removing it works), new wrappers are <i>.
      await clickMenu(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<i>']);
      await page.waitForTimeout(100);
      await place(page, 'Dear', 0, 'Dear'.length);
      await page.keyboard.press('Control+i');
      expect(await editorText(page)).toBe(before.replace('Dear Mother', 'Dear <strong>Mother</strong>'));
      await place(page, 'Dear', 0, 'Dear'.length);
      await page.keyboard.press('Control+i');
      expect(await editorText(page)).toBe(before.replace('Dear Mother', '<i>Dear</i> <strong>Mother</strong>'));
      await page.keyboard.press('Control+s');
      await savedState(page);
    } finally {
      await app.close();
    }
  });

  test('Settings → Project settings… shows the project file, the EPUB folder and the scans, and changes the project settings', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await clickMenu(app, ['&Settings', '&Project settings…']);
      await page.waitForSelector('.project-settings-dialog[open]');
      const text = (sel: string) => page.textContent(`.project-settings-dialog ${sel}`);
      expect(await text('.project-settings-name')).toBe('Settings');
      expect(await text('[data-path="file"]')).toBe(path.join(dir, 'project', 'project.json'));
      expect(await text('[data-path="epub"]')).toBe(epub);
      expect(await page.$$eval('.scan-list li', (li) => li.map((l) => l.querySelector('.scan-path')!.textContent))).toEqual([pdf]);
      expect(await text('.scan-list li .scan-shown')).toBe('Shown');
      // Another menu command does not open a second dialog.
      await clickMenu(app, ['&Settings', '&Project settings…']);
      expect(await page.$$eval('dialog[open]', (d) => d.length)).toBe(1);

      // The markup selects show the stored settings and change them as the menu does.
      expect(await page.inputValue('select[data-tag="italic"]')).toBe('i');
      expect(await page.inputValue('select[data-tag="bold"]')).toBe('strong');
      await page.selectOption('select[data-tag="italic"]', 'em');
      await readJsonEventually(path.join(dir, 'project', 'project.json'), (x) => (x.settings as { newTags?: { italic?: string } } | undefined)?.newTags?.italic === 'em');
      await expect.poll(() => menuItem(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<em>'])).toMatchObject({ checked: true });
      // A change from the menu shows in the open dialog.
      await clickMenu(app, ['&Settings', '&Italic (Ctrl+I) in this project', '<i>']);
      await page.waitForFunction(() => document.querySelector<HTMLSelectElement>('select[data-tag="italic"]')!.value === 'i');

      // Removing a scan asks first; Cancel keeps it.
      await page.click('.scan-list [data-action="removeScan"]');
      await page.waitForSelector('.remove-scan-dialog[open]');
      await page.click('.remove-scan-dialog button.primary');
      expect(await page.$$('.scan-list li')).toHaveLength(1);
      expect(await page.$('.project-settings-dialog[open]')).not.toBeNull();
      await page.click('.scan-list [data-action="removeScan"]');
      await page.click('.remove-scan-dialog [data-action="confirmRemove"]');
      await page.waitForFunction(() => !document.querySelector('.scan-list'));
      await readJsonEventually(path.join(dir, 'project', 'project.json'), (x) => Array.isArray(x.pdfs) && x.pdfs.length === 0);
      expect(await page.$('.project-settings-dialog[open]')).not.toBeNull();

      await page.keyboard.press('Escape');
      await page.waitForSelector('.project-settings-dialog', { state: 'detached' });
    } finally {
      await app.close();
    }
  });

  test('closing with unsaved changes (autosave off) offers Save, which writes them', async () => {
    const { app, page } = await launch();
    let closed = false;
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      const disk = await readFile(docPath(DOC), 'utf8');
      await place(page, 'Mother', 'Mother'.length);
      await page.keyboard.type('!');
      const draft = await editorText(page);
      expect(draft).not.toBe(disk);

      // Native dialogs answered from a queue; the buttons offered are recorded.
      await app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { epwButtons: string[][]; epwAnswers: number[] };
        g.epwButtons = [];
        g.epwAnswers = [3, 0]; // Cancel, then Save
        dialog.showMessageBox = (async (_w: unknown, o: Electron.MessageBoxOptions) => {
          g.epwButtons.push(o.buttons ?? []);
          return { response: g.epwAnswers.shift() ?? 3, checkboxChecked: false };
        }) as unknown as typeof dialog.showMessageBox;
      });
      const buttons = () => app.evaluate(() => (globalThis as unknown as { epwButtons: string[][] }).epwButtons);

      // Cancel: the window stays, nothing is written.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await page.waitForTimeout(1000);
      expect(await buttons()).toEqual([['&Save', '&Keep for the next session', '&Discard', 'Cancel']]);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(disk);

      // Save: written, then the app quits.
      const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await exited;
      closed = true;
      expect(await readFile(docPath(DOC), 'utf8')).toBe(draft);
    } finally {
      if (!closed) await app.close();
    }
  });
});
