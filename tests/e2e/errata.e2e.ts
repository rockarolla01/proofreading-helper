/**
 * The errata list with the built app (`npm run test:e2e`, ARCHITECTURE §8.1):
 * - Ctrl+E on a selection in the text pane, and on the word at the caret in the source pane, opens the Add
 *   dialog with the printed page found from the anchor before the text; the entry is stored in the project file;
 * - Ctrl+Shift+E shows the list in book order: edit, go to (switching documents), copy as XHTML, remove;
 * - the EPUB is never changed.
 * The window is off-screen and inactive (ARCHITECTURE §10).
 */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Erratum } from '../../src/core/index.js';
import { FIXTURE_DIR } from '../helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const FIRST = 'OEBPS/Text/Section0001.xhtml';
const SECOND = 'OEBPS/Text/Section0002.xhtml';
let dir: string;
let userData: string;
let epub: string;
let pdf: string;

const docPath = (href: string) => path.join(epub, ...href.split('/'));

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e-errata-'));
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

async function show(page: Page, href: string): Promise<void> {
  await page.selectOption('.document-select', href);
  await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, href);
  await page.waitForSelector('.visual[contenteditable="true"] .block');
}

/** Select `needle` in the text pane. */
async function selectText(page: Page, needle: string): Promise<void> {
  await page.evaluate((n) => {
    const root = document.querySelector<HTMLElement>('.visual')!;
    root.focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const i = t.data.indexOf(n);
      if (i >= 0) {
        document.getSelection()!.setBaseAndExtent(t, i, t, i + n.length);
        return;
      }
    }
    throw new Error(`${n} not in the text pane`);
  }, needle);
  await page.waitForTimeout(50);
}

/** The text selected in the text pane. */
const selected = (page: Page) => page.evaluate(() => document.getSelection()!.toString());

async function errataOnDisk(id: string, ok: (list: Erratum[]) => boolean): Promise<Erratum[]> {
  const file = path.join(userData, 'projects', `${id}.json`);
  for (let i = 0; i < 50; i++) {
    const x = await readFile(file, 'utf8').then((t) => JSON.parse(t) as { errata?: Erratum[] }, () => null);
    if (x?.errata && ok(x.errata)) return x.errata;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the errata list on disk never matched');
}

describe('Errata list (E2E)', () => {
  test('add from both panes, list, edit, go to, copy, remove; the EPUB is untouched', async () => {
    const { app, page } = await launch();
    const before = [await readFile(docPath(FIRST), 'utf8'), await readFile(docPath(SECOND), 'utf8')];
    try {
      const r = await page.evaluate((input) => window.epw.createProject(input), { name: 'Errata', pdfPath: pdf, epubRoot: epub });
      if (!r.ok) throw new Error('create failed');
      const id = r.value.project.id;
      await page.reload();
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, SECOND);

      // Text pane: a selected misprint after the anchor of page 4.
      await selectText(page, 'nonsenical');
      await page.keyboard.press('Control+e');
      await page.waitForSelector('.erratum-dialog[open]');
      expect(await page.inputValue('.erratum-page')).toBe('4');
      expect(await page.textContent('.erratum-original mark')).toBe('nonsenical');
      expect(await page.textContent('.erratum-original')).toBe('gravity the most nonsenical collection of wild');
      // The correction starts as the original, selected: typing replaces it.
      await page.keyboard.type('nonsensical');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.erratum-dialog', { state: 'detached' });
      let list = await errataOnDisk(id, (l) => l.length === 1);
      expect(list[0]).toMatchObject({ href: SECOND, page: '4', pageAnchor: { href: SECOND, id: 'page4' }, original: 'nonsenical', correction: 'nonsensical' });
      // The focus is back in the text pane.
      await page.waitForFunction(() => document.activeElement?.closest('.visual-pane') !== null);

      // Source pane: the word at the caret; the page is that of the anchor before it (page 5 here), editable.
      await page.evaluate(() => {
        const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
        const at = v.state.sliceDoc().indexOf('Venus!') + 2;
        v.focus();
        v.dispatch({ selection: { anchor: at } });
      });
      await page.keyboard.press('Control+e');
      await page.waitForSelector('.erratum-dialog[open]');
      expect(await page.inputValue('.erratum-page')).toBe('5');
      expect(await page.textContent('.erratum-original mark')).toBe('Venus');
      await page.fill('.erratum-note', 'check the scan');
      await page.click('.erratum-dialog [data-choice="save"]');
      list = await errataOnDisk(id, (l) => l.length === 2);
      expect(list[1]).toMatchObject({ page: '5', original: 'Venus', correction: 'Venus', note: 'check the scan' });

      // Right-click: the native context menu (stubbed here to choose Add to errata list) opens the same dialog.
      await app.evaluate(({ Menu }) => {
        Menu.prototype.popup = function (this: Electron.Menu, opts?: Electron.PopupOptions) {
          (globalThis as { epwMenuLabels?: string[] }).epwMenuLabels = this.items.map((i) => i.label);
          const add = this.items.find((i) => i.label === 'Add to &errata list')!;
          if (add.enabled) add.click();
          opts?.callback?.();
        };
      });
      await selectText(page, 'Hartmann scarce');
      await page.dispatchEvent('.visual .block.current', 'contextmenu', { button: 2 });
      await page.waitForSelector('.erratum-dialog[open]');
      expect(await page.textContent('.erratum-original mark')).toBe('Hartmann scarce');
      expect(await app.evaluate(() => (globalThis as { epwMenuLabels?: string[] }).epwMenuLabels)).toEqual(['Cu&t', '&Copy', '&Paste', '', 'Add to &errata list']);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.erratum-dialog', { state: 'detached' });
      expect((await errataOnDisk(id, () => true)).length).toBe(2);

      // Nothing to add from a selection without text: a message, no dialog.
      await page.evaluate(() => {
        const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
        const at = v.state.sliceDoc().indexOf('<p>. . . . .</p>');
        v.focus();
        v.dispatch({ selection: { anchor: at + 1, head: at + 2 } }); // inside the tag
      });
      await page.keyboard.press('Control+e');
      await page.waitForFunction(() => document.querySelector('.status-notice')?.textContent?.startsWith('Select a word'));
      expect(await page.$('.erratum-dialog')).toBeNull();

      // The list, in book order (in the document, Venus comes after nonsenical).
      await show(page, FIRST);
      await page.keyboard.press('Control+Shift+E');
      await page.waitForSelector('.errata-dialog[open]');
      const rows = () => page.$$eval('.errata tbody tr', (trs) => trs.map((tr) => [...tr.querySelectorAll('td')].slice(0, 5).map((td) => td.textContent)));
      expect(await rows()).toEqual([
        ['4', '2. TO MAURICE W. MOE', 'gravity the most nonsenical collection of wild', 'nonsensical', ''],
        ['5', '2. TO MAURICE W. MOE', 'to the planet Venus! Even the', 'Venus', 'check the scan'],
      ]);

      // Edit the second entry.
      await page.click(`.errata tbody tr:nth-child(2) [data-action="edit"]`);
      await page.waitForSelector('.erratum-dialog[open]');
      await page.keyboard.type('Venus (planet)');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.erratum-dialog', { state: 'detached' });
      expect((await rows())[1]![3]).toBe('Venus (planet)');
      await errataOnDisk(id, (l) => l[1]?.correction === 'Venus (planet)');

      // Copy as XHTML: the errata pages' markup, the page linked to its anchor.
      await page.click('.errata-dialog [data-choice="copyXhtml"]');
      await page.waitForFunction(() => document.querySelector('.errata-message')?.textContent === 'Copied 2 entries.');
      const xhtml = await app.evaluate(({ clipboard }) => clipboard.readText());
      expect(xhtml).toContain('<li><span class="errataPage"><a href="Section0002.xhtml#page4">Page 4</a>: </span>gravity the most <b>nonsenical</b> collection of wild ⇒ nonsensical</li>');

      // Go to: switches to the entry's document and selects its text.
      await page.click(`.errata tbody tr:nth-child(1) [data-action="goTo"]`);
      await page.waitForSelector('.errata-dialog', { state: 'detached' });
      await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, SECOND);
      await page.waitForFunction(() => document.getSelection()!.toString() === 'nonsenical');
      expect(await selected(page)).toBe('nonsenical');

      // Remove.
      await page.keyboard.press('Control+Shift+E');
      await page.waitForSelector('.errata-dialog[open]');
      await page.click(`.errata tbody tr:nth-child(1) [data-action="remove"]`);
      expect((await rows()).map((x) => x[2])).toEqual(['to the planet Venus! Even the']);
      list = await errataOnDisk(id, (l) => l.length === 1);
      expect(list[0]!.original).toBe('Venus');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.errata-dialog', { state: 'detached' });

      // A restart keeps the list.
      await app.close();
      const again = await launch();
      try {
        await again.page.waitForSelector('.workspace .source-editor .cm-content');
        await again.page.keyboard.press('Control+Shift+E');
        await again.page.waitForSelector('.errata-dialog[open]');
        expect(await again.page.$$eval('.errata tbody tr', (trs) => trs.length)).toBe(1);
      } finally {
        await again.app.close();
      }
      expect([await readFile(docPath(FIRST), 'utf8'), await readFile(docPath(SECOND), 'utf8')]).toEqual(before);
    } finally {
      await app.close().catch(() => undefined);
    }
  });
});
