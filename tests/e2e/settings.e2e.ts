/**
 * Settings with the built app (`npm run test:e2e`):
 * - autosave off (global, in app-state.json): edits are not written, the document is marked `*` in the document
 *   list and the window title, also after switching documents; Ctrl+S (any layout) saves; closing offers *Save*;
 * - the elements Ctrl+I / Ctrl+B insert, the misprint highlight and the text column's width and left edge (per project, in the project file);
 * - the project settings dialog (Settings → Project settings…): the project's files, the scans.
 * The settings are changed through the Settings menu and the dialog, as a person would. The window is off-screen and inactive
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
  // A possible misprint, marked by the tool that made the EPUB.
  const other = docPath(OTHER);
  await writeFile(other, (await readFile(other, 'utf8')).replace('strength of Antaeus', 'strength of <span class="note ocrCheck">Antaeus</span>'));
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

/** Settings → Project settings…, on the given tab. */
async function openProjectSettings(app: ElectronApplication, page: Page, tab: 'general' | 'markup' = 'general'): Promise<void> {
  await clickMenu(app, ['&Settings', '&Project settings…']);
  await page.waitForSelector('.project-settings-dialog[open]');
  await page.click(`.project-settings-dialog [role="tab"][data-tab="${tab}"]`);
  await page.waitForSelector(`.project-settings-dialog [role="tabpanel"][data-tab="${tab}"]:not([hidden])`);
}

async function closeProjectSettings(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.waitForSelector('.project-settings-dialog', { state: 'detached' });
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
      await openProjectSettings(app, page, 'markup');
      expect(await page.inputValue('select[data-tag="italic"]')).toBe('i');
      expect(await page.inputValue('select[data-tag="bold"]')).toBe('b');
      await page.selectOption('select[data-tag="italic"]', 'em');
      await page.selectOption('select[data-tag="bold"]', 'strong');
      await closeProjectSettings(page);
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
      await openProjectSettings(app, page, 'markup');
      await page.selectOption('select[data-tag="italic"]', 'i');
      await closeProjectSettings(page);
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

  test('Settings → Project settings…, General: the project file, the EPUB folder and the scans; a scan is removed after asking', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      // No tag submenus in the Settings menu: the project's settings are in the dialog.
      expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.find((i) => i.label === '&Settings')!.submenu!.items.map((i) => i.label).filter(Boolean))).toEqual([
        'Save &automatically',
        '&Project settings…',
        '&Language',
      ]);
      await openProjectSettings(app, page);
      const text = (sel: string) => page.textContent(`.project-settings-dialog ${sel}`);
      expect(await page.getAttribute('[role="tab"][data-tab="general"]', 'aria-selected')).toBe('true');
      expect(await text('.project-settings-name')).toBe('Settings');
      expect(await text('[data-path="file"]')).toBe(path.join(dir, 'project', 'project.json'));
      expect(await text('[data-path="epub"]')).toBe(epub);
      expect(await page.$$eval('.scan-list li', (li) => li.map((l) => l.querySelector('.scan-path')!.textContent))).toEqual([pdf]);
      expect(await text('.scan-list li .scan-shown')).toBe('Shown');
      // The scan to show is chosen in the PDF bar, not here.
      expect(await page.$$('.project-settings-dialog [data-action="showScan"]')).toHaveLength(0);
      // Another menu command does not open a second dialog.
      await clickMenu(app, ['&Settings', '&Project settings…']);
      expect(await page.$$eval('dialog[open]', (d) => d.length)).toBe(1);

      // The tabs: arrow keys move between them; the dialog keeps its size, and the hidden tab can't be reached.
      const size = () => page.$eval('.project-settings-dialog', (d) => [(d as HTMLElement).offsetWidth, (d as HTMLElement).offsetHeight]);
      const generalSize = await size();
      await page.focus('[role="tab"][data-tab="general"]');
      await page.keyboard.press('ArrowRight');
      expect(await page.getAttribute('[role="tab"][data-tab="markup"]', 'aria-selected')).toBe('true');
      expect(await page.isVisible('.scan-list')).toBe(false);
      expect(await size()).toEqual(generalSize);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement?.closest('[role="tabpanel"]')?.getAttribute('data-tab'))).toBe('markup');
      await page.focus('[role="tab"][data-tab="markup"]');
      await page.keyboard.press('ArrowLeft');
      expect(await page.isVisible('.scan-list')).toBe(true);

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
      await closeProjectSettings(page);

      // The cross at the top right, on the title's line, closes it too.
      await openProjectSettings(app, page);
      const corner = await page.$eval('.project-settings-dialog', (d) => {
        const x = d.querySelector('[data-action="closeCorner"]')!.getBoundingClientRect();
        const h = d.querySelector('h2')!.getBoundingClientRect();
        const r = d.getBoundingClientRect();
        return { offCentre: Math.abs(x.top + x.height / 2 - (h.top + h.height / 2)), right: r.right - x.right, label: d.querySelector('[data-action="closeCorner"]')!.getAttribute('aria-label') };
      });
      expect(corner.label).toBe('Close');
      expect(corner.offCentre).toBeLessThan(1);
      // 12 px inside the border.
      expect(corner.right).toBeGreaterThanOrEqual(12);
      expect(corner.right).toBeLessThan(14);
      await page.click('[data-action="closeCorner"]');
      await page.waitForSelector('.project-settings-dialog', { state: 'detached' });

      // Ctrl+, opens it from the text pane too; pressed again while it is open, it opens no second one.
      await page.click('.visual .block');
      await page.keyboard.press('Control+Comma');
      await page.waitForSelector('.project-settings-dialog[open]');
      await page.keyboard.press('Control+Comma');
      expect(await page.$$eval('dialog[open]', (d) => d.length)).toBe(1);
      await closeProjectSettings(page);
    } finally {
      await app.close();
    }
  });

  test('Project settings, Markup: possible misprints are highlighted; on/off, class and colour are stored in the project', async () => {
    const { app, page } = await launch();
    const projectFile = path.join(dir, 'project', 'project.json');
    type Ocr = { enabled?: boolean; className?: string; color?: string };
    const stored = (ok: (o: Ocr) => boolean) => readJsonEventually(projectFile, (x) => ok((x.settings as { ocrCheck?: Ocr } | undefined)?.ocrCheck ?? {}));
    const background = () => page.$eval('.visual [data-classes~="ocrCheck"]', (el) => getComputedStyle(el).backgroundColor);
    const PINK = 'rgb(255, 200, 210)';
    const NONE = 'rgba(0, 0, 0, 0)';
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, OTHER);
      // On by default: light pink.
      expect(await page.textContent('.visual [data-classes~="ocrCheck"]')).toBe('Antaeus');
      expect(await background()).toBe(PINK);

      await openProjectSettings(app, page, 'markup');
      expect(await page.isChecked('[data-setting="ocrEnabled"]')).toBe(true);
      expect(await page.inputValue('[data-setting="ocrClass"]')).toBe('ocrCheck');
      expect(await page.inputValue('[data-setting="ocrColor"]')).toBe('#ffc8d2');
      expect(await page.isDisabled('[data-action="defaultColor"]')).toBe(true);

      // Another colour applies at once; Default colour brings the pink back.
      await page.fill('[data-setting="ocrColor"]', '#ffff00');
      await page.waitForFunction(() => getComputedStyle(document.querySelector('.visual [data-classes~="ocrCheck"]')!).backgroundColor === 'rgb(255, 255, 0)');
      await stored((o) => o.color === '#ffff00');
      await page.click('[data-action="defaultColor"]');
      await expect.poll(background).toBe(PINK);

      // Off: no highlight.
      await page.click('[data-setting="ocrEnabled"]');
      await expect.poll(() => page.isChecked('[data-setting="ocrEnabled"]')).toBe(false);
      await expect.poll(background).toBe(NONE);
      await stored((o) => o.enabled === false);
      await page.click('[data-setting="ocrEnabled"]');
      await expect.poll(() => page.isChecked('[data-setting="ocrEnabled"]')).toBe(true);
      await expect.poll(background).toBe(PINK);

      // Another class. A name with a space is not stored, and the field shows the stored one again on blur.
      await page.fill('[data-setting="ocrClass"]', 'note'); // the span has this class too
      await stored((o) => o.className === 'note');
      expect(await background()).toBe(PINK);
      await page.fill('[data-setting="ocrClass"]', 'doubt');
      await expect.poll(background).toBe(NONE);
      await page.fill('[data-setting="ocrClass"]', 'two words');
      expect(await page.getAttribute('[data-setting="ocrClass"]', 'aria-invalid')).toBe('true');
      await page.click('[role="tab"][data-tab="markup"]');
      expect(await page.inputValue('[data-setting="ocrClass"]')).toBe('doubt');
      await page.fill('[data-setting="ocrClass"]', 'ocrCheck');
      await stored((o) => o.className === 'ocrCheck' && o.enabled === true && o.color === '#ffc8d2');
      await closeProjectSettings(page);
      expect(await background()).toBe(PINK);
      // Highlighting changes no text.
      expect(await editorText(page)).toContain('strength of <span class="note ocrCheck">Antaeus</span>');
    } finally {
      await app.close();
    }
  });

  test('text column: width and left edge dragged, each edge on its own; stored in the project; not in Project settings', async () => {
    const { app, page } = await launch();
    const projectFile = path.join(dir, 'project', 'project.json');
    type Box = { textWidth?: number | null; textLeft?: number | null };
    const stored = (ok: (b: Box) => boolean) => readJsonEventually(projectFile, (x) => ok((x.settings as Box | undefined) ?? {}));
    /** The text column's content box, in CSS pixels from the pane's left. */
    const column = () =>
      page.$eval('.visual', (el) => {
        const s = getComputedStyle(el);
        const left = el.getBoundingClientRect().left - el.parentElement!.getBoundingClientRect().left + parseFloat(s.paddingLeft);
        const width = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        return { left: Math.round(left), width, right: Math.round(left + width), pane: el.parentElement!.clientWidth };
      });
    const contentWidth = async () => (await column()).width;
    /** Drag an edge's grip by `dx`; checks the label shown while dragging. */
    async function drag(side: 'left' | 'right', dx: number, label: string): Promise<void> {
      // The grip follows the column's edge once the pane has laid out.
      await page.waitForFunction((sd) => {
        const g = document.querySelector(`[data-edge-grip="${sd}"]`)!.getBoundingClientRect();
        const v = document.querySelector('.visual')!;
        const r = v.getBoundingClientRect();
        const st = getComputedStyle(v);
        const edge = sd === 'left' ? r.left + parseFloat(st.paddingLeft) - 12 : r.right - parseFloat(st.paddingRight) + 12;
        return Math.abs(g.left + g.width / 2 - edge) < 1;
      }, side);
      const box = (await page.$(`[data-edge-grip="${side}"]`).then((g) => g!.boundingBox()))!;
      const x = box.x + box.width / 2;
      const y = box.y + 40;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y, { steps: 4 });
      expect(await page.textContent(`[data-edge-grip="${side}"] .edge-grip-label`)).toBe(label);
      await page.mouse.up();
      await page.waitForSelector('.edge-grip-label', { state: 'detached' });
    }
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      // A wide window, so the text pane is wider than the widths tried here (it stays off-screen).
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(2400, 900));
      await page.waitForFunction(() => document.querySelector('.visual-scroll')!.clientWidth > 1000);
      expect(await page.$$('[data-edge-grip]')).toHaveLength(2);
      // The default: 812 px at any scale, centred, as before the settings existed.
      const initial = await column();
      expect(initial.width).toBe(812);
      expect(Math.abs(initial.left - (initial.pane - initial.right))).toBeLessThanOrEqual(1);

      // Project settings has no fields for them.
      await openProjectSettings(app, page);
      expect(await page.$$('[data-setting="textWidth"], [data-setting="textLeft"]')).toHaveLength(0);
      await closeProjectSettings(page);

      // Stored settings apply at once; no left edge centres the text again.
      const set = (patch: Box) => page.evaluate((p) => window.epw.setProjectSettings(p), patch);
      await set({ textWidth: 300 });
      await stored((b) => b.textWidth === 300);
      await expect.poll(contentWidth).toBe(300);
      await set({ textLeft: 100 });
      await stored((b) => b.textLeft === 100);
      await expect.poll(column).toMatchObject({ left: 100, width: 300 });
      await set({ textLeft: null });
      await stored((b) => b.textLeft === null);

      // The width grows with the text scale (the lines break at the same words); the left edge doesn't move.
      await page.evaluate(() => window.epw.setViewSettings({ epubScale: 1.25 }));
      await expect.poll(contentWidth).toBe(375);
      await page.evaluate(() => window.epw.setViewSettings({ epubScale: 1 }));
      await expect.poll(contentWidth).toBe(300);

      // The right edge alone: the text keeps starting where it did (the column is no longer centred).
      const centred = await column();
      await drag('right', -20, `Left ${centred.left} px · width 280 px at 100 %`);
      await stored((b) => b.textWidth === 280 && b.textLeft === centred.left);
      expect(await column()).toMatchObject({ left: centred.left, width: 280, right: centred.right - 20 });
      // The left edge alone: the right edge stays put.
      await drag('left', 30, `Left ${centred.left + 30} px · width 250 px at 100 %`);
      await stored((b) => b.textWidth === 250 && b.textLeft === centred.left + 30);
      expect(await column()).toMatchObject({ left: centred.left + 30, width: 250, right: centred.right - 20 });
      await drag('left', -130, `Left ${centred.left - 100} px · width 380 px at 100 %`);
      await stored((b) => b.textWidth === 380 && b.textLeft === centred.left - 100);
      // At another scale the text starts at the same place and the width grows.
      await page.evaluate(() => window.epw.setViewSettings({ epubScale: 1.25 }));
      await expect.poll(column).toMatchObject({ left: centred.left - 100, width: 475 });
      await page.evaluate(() => window.epw.setViewSettings({ epubScale: 1 }));
      await expect.poll(contentWidth).toBe(380);

      // Double-click the left edge: centred again, the width kept; the right edge: the default width.
      await page.dblclick('[data-edge-grip="left"]');
      await stored((b) => b.textLeft === null && b.textWidth === 380);
      await page.dblclick('[data-edge-grip="right"]');
      await stored((b) => b.textLeft === null && b.textWidth === null);
      await expect.poll(column).toEqual(initial);

      // Single-line mode doesn't use them: no grips.
      await page.evaluate(() => window.epw.setViewSettings({ layout: 'single' }));
      await page.waitForSelector('[data-edge-grip]', { state: 'detached' });
      await page.evaluate(() => window.epw.setViewSettings({ layout: 'multi' }));
      await page.waitForSelector('[data-edge-grip]');
      await expect.poll(column).toEqual(initial);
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
