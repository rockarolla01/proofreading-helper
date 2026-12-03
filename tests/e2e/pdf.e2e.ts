/**
 * Phase 5 with the built app (`npm run test:e2e`): the PDF pane. A generated PDF where every page has its own
 * colour, so the drawn canvas shows which page is rendered. Like the reference scan it has a portrait cover,
 * two-page spreads and a portrait plate in between. The window is off-screen and inactive, with occlusion
 * tracking off, so pdf.js's animation frames run (ARCHITECTURE §10).
 */
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIXTURE_DIR } from '../helpers.js';
import { makePdf, pageColor, type FixturePage } from './pdf-fixture.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOC = 'OEBPS/Text/Section0019.xhtml';
/** Sheet 0: cover; 1–19 spreads; 20: a plate; 21–39 spreads. */
const PAGES: FixturePage[] = Array.from({ length: 40 }, (_, i) => (i === 0 || i === 20 ? { width: 400, height: 560 } : { width: 800, height: 560 }));

let dir: string;
let userData: string;
let epub: string;
let pdf: string;
let app: ElectronApplication;
let page: Page;
let projectId: string;

const sha = async (f: string) => createHash('sha256').update(await readFile(f)).digest('hex');

async function launch(): Promise<void> {
  app = await electron.launch({
    args: [ROOT],
    cwd: ROOT,
    env: { ...process.env, EPW_USER_DATA: userData, EPW_E2E: '1', ELECTRON_RENDERER_URL: '' },
  });
  page = await app.firstWindow();
}

async function openWorkspace(): Promise<void> {
  await page.waitForSelector('.workspace .source-editor .cm-content');
  await page.waitForFunction(() => (document.querySelector('.pdf-scroll') as HTMLElement & { epwViewer?: { pageCount: number } })?.epwViewer?.pageCount === 40, undefined, { timeout: 20_000 });
}

/** The viewer's state, as the tests see it. */
const viewer = () =>
  page.evaluate(() => {
    const el = document.querySelector('.pdf-scroll') as HTMLElement & {
      epwViewer?: { currentPage(): number; currentView: { pageIndex: number; topFraction: number; leftFraction: number; zoom: number | string } };
    };
    const v = el.epwViewer!;
    return { current: v.currentPage(), view: v.currentView, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft, height: el.clientHeight };
  });

/** Wait until the current page is `n` and its canvas is drawn; return the colour at the middle of that canvas. */
async function drawn(n: number): Promise<[number, number, number]> {
  await page.waitForFunction(
    (i) => {
      const el = document.querySelector('.pdf-scroll') as HTMLElement & { epwViewer?: { currentPage(): number } };
      return el.epwViewer?.currentPage() === i && !!document.querySelector(`.pdf-page[data-index="${i}"] canvas`);
    },
    n,
    { timeout: 10_000 },
  );
  return page.evaluate((i) => {
    const c = document.querySelector<HTMLCanvasElement>(`.pdf-page[data-index="${i}"] canvas`)!;
    const d = c.getContext('2d')!.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data;
    return [d[0]!, d[1]!, d[2]!] as [number, number, number];
  }, n);
}

const expectColor = (got: [number, number, number], i: number) => {
  const want = pageColor(i);
  for (let k = 0; k < 3; k++) expect(Math.abs(got[k]! - want[k]!), `page ${i} colour ${got} vs ${want}`).toBeLessThanOrEqual(2);
};

const notice = () => page.$eval('.status-bar', (e) => e.querySelector('.status-notice')?.textContent ?? '');

/** Put the source caret right after `needle` (the source editor gets the focus, as when a person clicks there). */
async function sourceCaretAfter(needle: string): Promise<void> {
  await page.evaluate((n) => {
    const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
    const i = v.state.sliceDoc().indexOf(n);
    if (i < 0) throw new Error(`${n} not in the source`);
    v.focus();
    v.dispatch({ selection: { anchor: i + n.length } });
  }, needle);
  await page.waitForTimeout(50);
}

const sourceText = () => page.evaluate(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc());

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e5-'));
  userData = path.join(dir, 'user-data');
  epub = path.join(dir, 'book');
  pdf = path.join(dir, 'scan.pdf');
  await cp(path.join(FIXTURE_DIR, 'mini-epub'), epub, { recursive: true });
  await writeFile(pdf, makePdf(PAGES));
  await launch();
  await page.waitForSelector('.welcome');
  const r = await page.evaluate((input) => window.epw.createProject(input), { name: 'PDF', pdfPath: pdf, epubRoot: epub });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  projectId = r.value.project.id;
  await page.reload();
  await openWorkspace();
  await page.selectOption('.document-select', DOC);
  await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, DOC);
  await page.waitForSelector('.visual[contenteditable="true"] .block');
});

afterAll(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

describe('Phase 5 PDF viewer (E2E)', () => {
  test('opens through the range transport and draws the first page', async () => {
    expectColor(await drawn(0), 0);
    expect(await page.textContent('.pdf-page-count')).toBe('/ 40');
    const stats = await page.evaluate(() => window.epw.pdfStats());
    expect(stats!.reads).toBeGreaterThanOrEqual(1);
    expect(stats!.size).toBe((await readFile(pdf)).length);
    // Only pages near the viewport have canvases.
    expect(await page.$$eval('.pdf-page canvas', (cs) => cs.length)).toBeLessThanOrEqual(4);
  });

  test('keys work while the focus stays in the text pane; the editors never see them', async () => {
    await page.focus('.visual');
    const before = await sourceText();
    await page.keyboard.press('Alt+PageDown');
    expectColor(await drawn(1), 1);
    await page.keyboard.press('Alt+PageDown');
    expectColor(await drawn(2), 2);
    await page.keyboard.press('Alt+PageUp');
    expectColor(await drawn(1), 1);
    expect(await page.evaluate(() => document.activeElement?.classList.contains('visual'))).toBe(true);
    await page.keyboard.press('Alt+End');
    expectColor(await drawn(39), 39);
    await page.keyboard.press('Alt+Home');
    expectColor(await drawn(0), 0);
    expect(await sourceText()).toBe(before);
  });

  test('Alt+↓ / Alt+↑ step-scroll from the source editor without moving a line; Alt+[ / ] change the step', async () => {
    await sourceCaretAfter('<a id="page30"></a>');
    const before = await sourceText();
    const a = await viewer();
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    const b = await viewer();
    expect(b.scrollTop).toBeGreaterThan(a.scrollTop);
    await page.keyboard.press('Alt+ArrowUp');
    expect((await viewer()).scrollTop).toBeLessThan(b.scrollTop);
    expect(await sourceText()).toBe(before);
    expect(await page.evaluate(() => document.querySelector('.source-editor')!.contains(document.activeElement))).toBe(true);
    const step = await page.evaluate(async () => (await window.epw.getInitialState()).view.pdfStep);
    await page.keyboard.press('Alt+BracketRight');
    await page.waitForFunction(async (s) => (await window.epw.getInitialState()).view.pdfStep > s, step);
    expect(await notice()).toMatch(/PDF step/);
    await page.keyboard.press('Alt+BracketLeft');
    await page.waitForFunction(async (s) => Math.abs((await window.epw.getInitialState()).view.pdfStep - s) < 1e-4, step);
  });

  test('zoom keys, zoom display, fit width; high zoom renders a tile under the pixel cap', async () => {
    await page.keyboard.press('Alt+Home');
    await drawn(0);
    const fit = await page.textContent('.pdf-zoom');
    await page.keyboard.press('Control+Alt+Equal');
    await page.waitForFunction((f) => document.querySelector('.pdf-zoom')?.textContent !== f, fit);
    expect((await viewer()).view.zoom).toEqual(expect.any(Number));
    // Up to the largest zoom: the canvas covers only part of the page.
    for (let i = 0; i < 25; i++) await page.keyboard.press('Control+Alt+Equal');
    await page.waitForFunction(() => document.querySelector('.pdf-zoom')?.textContent === '800%');
    await page.keyboard.press('Alt+PageDown');
    await page.waitForFunction(() => {
      const c = document.querySelector<HTMLCanvasElement>('.pdf-page[data-index="1"] canvas');
      return !!c && parseFloat(c.style.width) < 100;
    }, undefined, { timeout: 10_000 });
    const px = await page.$eval('.pdf-page[data-index="1"] canvas', (c) => (c as HTMLCanvasElement).width * (c as HTMLCanvasElement).height);
    expect(px).toBeLessThanOrEqual(24e6);
    await page.keyboard.press('Control+Alt+Digit0');
    // Fit width of this page (a spread, wider than the cover).
    await page.waitForFunction(() => document.querySelector('.pdf-toolbar [aria-pressed="true"]') !== null);
    expect((await viewer()).view.zoom).toBe('fit-width');
  });

  test('Go to page from the menu: type the number, Enter, and the focus is back in the editor', async () => {
    await page.focus('.visual');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('epw:command', { type: 'pdf', action: 'goToPage' }));
    await page.waitForFunction(() => document.activeElement?.classList.contains('pdf-page-input'));
    await page.keyboard.type('4');
    await page.keyboard.press('Enter');
    await drawn(3);
    expect(await page.evaluate(() => document.activeElement?.classList.contains('visual'))).toBe(true);
  });

  test('resizing the pane keeps the top edge anchored', async () => {
    await page.fill('.pdf-page-input', '6');
    await page.press('.pdf-page-input', 'Enter');
    await drawn(5);
    await page.keyboard.press('Alt+ArrowDown');
    await page.keyboard.press('Alt+ArrowDown');
    const before = (await viewer()).view;
    expect(before.pageIndex).toBe(5);
    expect(before.topFraction).toBeGreaterThan(0);
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const [width, height] = w.getSize();
      w.setSize(width! - 300, height! - 120);
    });
    await page.waitForTimeout(400);
    const after = (await viewer()).view;
    expect(after.pageIndex).toBe(5);
    expect(after.topFraction).toBeCloseTo(before.topFraction, 2);
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]!;
      const [width, height] = w.getSize();
      w.setSize(width! + 300, height! + 120);
    });
    await page.waitForTimeout(400);
    expect((await viewer()).view.topFraction).toBeCloseTo(before.topFraction, 2);
  });

  test('calibrate on a spread, Ctrl+J across a plate, follow mode', async () => {
    // Sheet 18 shows pages 30 | 31 (0-based index 18).
    await page.fill('.pdf-page-input', '19');
    await page.press('.pdf-page-input', 'Enter');
    await drawn(18);
    await sourceCaretAfter('<a id="page30"></a>');
    await page.click('[data-action="calibrate"]');
    await page.waitForFunction(() => /page 30 → PDF page 19, two pages per sheet/.test(document.querySelector('.status-notice')?.textContent ?? ''));
    // Ctrl+J from another place.
    await page.keyboard.press('Alt+Home');
    await drawn(0);
    await sourceCaretAfter('<a id="page31"></a>');
    await page.keyboard.press('Control+KeyJ');
    await drawn(18);
    await sourceCaretAfter('<a id="page33"></a>');
    await page.keyboard.press('Control+KeyJ');
    await drawn(19);
    // Before the plate the map is right; after it, one sheet off until calibrated there.
    await sourceCaretAfter('<a id="page34"></a>');
    await page.keyboard.press('Control+KeyJ');
    await drawn(20);
    await page.keyboard.press('Alt+PageDown');
    await drawn(21);
    await page.click('[data-action="calibrate"]');
    await page.waitForFunction(() => /page 34 → PDF page 22/.test(document.querySelector('.status-notice')?.textContent ?? ''));
    for (const [label, sheet] of [
      ['31', 18],
      ['33', 19],
      ['35', 21],
      ['36', 22],
      ['42', 25],
    ] as const) {
      await sourceCaretAfter(`<a id="page${label}"></a>`);
      await page.keyboard.press('Control+KeyJ');
      expectColor(await drawn(sheet), sheet);
    }
    // Follow mode: crossing an anchor shows its page.
    await page.evaluate(() => window.epw.setViewSettings({ followCaret: true }));
    await sourceCaretAfter('<a id="page36"></a>');
    await page.keyboard.press('Alt+Home');
    await drawn(0);
    await sourceCaretAfter('<a id="page38"></a>');
    expectColor(await drawn(23), 23);
    await page.evaluate(() => window.epw.setViewSettings({ followCaret: false }));
  });

  test('a caret before the first anchor of a document uses the previous document; messages when it cannot', async () => {
    await page.selectOption('.document-select', 'OEBPS/Text/Section0002.xhtml');
    await page.waitForFunction(() => document.querySelector('.status-path')?.textContent === 'OEBPS/Text/Section0002.xhtml');
    await page.waitForSelector('.visual .block');
    // Before its first anchor: page 3, from the end of Section0001. The map starts at page 30.
    await sourceCaretAfter('<body');
    await page.keyboard.press('Control+KeyJ');
    await page.waitForFunction(() => (document.querySelector('.status-notice')?.textContent ?? '').includes('page 3 yet'));
    await sourceCaretAfter('<a id="page5"></a>');
    await page.keyboard.press('Control+KeyJ');
    await page.waitForFunction(() => (document.querySelector('.status-notice')?.textContent ?? '').includes('page 5 yet'));
  });

  test('the view and the page map survive a restart; the PDF and the book are never written', async () => {
    const pdfHash = await sha(pdf);
    await page.fill('.pdf-page-input', '13');
    await page.press('.pdf-page-input', 'Enter');
    await drawn(12);
    await page.keyboard.press('Alt+ArrowDown');
    const before = (await viewer()).view;
    // Closed at once, as with the window's close button: the view still waiting to be stored is sent then.
    const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await exited;
    const stored = JSON.parse(await readFile(path.join(userData, 'projects', `${projectId}.json`), 'utf8')) as { pdfs: { view: unknown; pageMap: { segments: unknown[] } }[] };
    expect(stored.pdfs).toHaveLength(1);
    expect(stored.pdfs[0]!.view).toEqual(before);
    expect(stored.pdfs[0]!.pageMap.segments).toEqual([
      { fromLabel: '30', pdfIndexOffset: 3, pagesPerSheet: 2 },
      { fromLabel: '34', pdfIndexOffset: 4, pagesPerSheet: 2 },
    ]);
    await launch();
    await openWorkspace();
    await drawn(12);
    expect((await viewer()).view).toEqual(before);
    expect(await sha(pdf)).toBe(pdfHash);
  });

  test('several scans: added, switched (each keeps its place and page map), removed; none left', async () => {
    const plates = path.join(dir, 'plates.pdf');
    await writeFile(plates, makePdf(Array.from({ length: 7 }, () => ({ width: 400, height: 560 }))));
    const hashes = [await sha(pdf), await sha(plates)];
    // The file dialog answers with the given file.
    const answer = (file: string) =>
      app.evaluate(({ dialog }, f) => {
        dialog.showOpenDialog = (() => Promise.resolve({ canceled: false, filePaths: [f] })) as unknown as typeof dialog.showOpenDialog;
      }, file);
    const count = (n: number) => page.waitForFunction((t) => document.querySelector('.pdf-page-count')?.textContent === t, `/ ${n}`, { timeout: 20_000 });
    const scans = () => page.$$eval('.pdf-scan-select option', (os) => os.map((o) => [o.textContent, (o as HTMLOptionElement).selected]));

    await answer(plates);
    await page.click('[data-action="addScan"]');
    await count(7);
    expect(await scans()).toEqual([
      ['scan.pdf', false],
      ['plates.pdf', true],
    ]);
    expect(await notice()).toBe('Scan added: plates.pdf');
    // Its own page map: empty.
    await page.click('[data-action="pageMap"]');
    await page.waitForSelector('.page-map-dialog .page-map-empty');
    await page.keyboard.press('Escape');
    await page.fill('.pdf-page-input', '4');
    await page.press('.pdf-page-input', 'Enter');
    expectColor(await drawn(3), 3);
    // Back to the first scan: where it was left.
    await page.selectOption('.pdf-scan-select', { label: 'scan.pdf' });
    await count(40);
    expectColor(await drawn(12), 12);
    // Adding the same file again only shows it, where it was left.
    await page.click('[data-action="addScan"]');
    await count(7);
    expect(await notice()).toBe('plates.pdf is already one of the scans.');
    expect(await page.$$eval('.pdf-scan-select option', (os) => os.length)).toBe(2);
    expectColor(await drawn(3), 3);
    // The first scan's page map still places its pages.
    await page.selectOption('.pdf-scan-select', { label: 'scan.pdf' });
    await count(40);
    await page.selectOption('.document-select', DOC);
    await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, DOC);
    await page.waitForSelector('.visual .block');
    await sourceCaretAfter('<a id="page42"></a>');
    await page.keyboard.press('Control+KeyJ');
    expectColor(await drawn(25), 25);

    // Remove: asked first; Escape keeps it.
    await page.selectOption('.pdf-scan-select', { label: 'plates.pdf' });
    await count(7);
    await page.click('[data-action="removeScan"]');
    await page.waitForSelector('.remove-scan-dialog');
    expect(await page.textContent('.remove-scan-dialog p')).toContain('plates.pdf');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.remove-scan-dialog', { state: 'detached' });
    expect(await page.$$eval('.pdf-scan-select option', (os) => os.length)).toBe(2);
    await page.click('[data-action="removeScan"]');
    await page.click('.remove-scan-dialog [data-action="confirmRemove"]');
    await count(40);
    expect(await scans()).toEqual([['scan.pdf', true]]);
    expect(await notice()).toBe('Scan removed from the project: plates.pdf');

    // The last one too: the pane offers to add one. A restart keeps it that way.
    await page.click('[data-action="removeScan"]');
    await page.click('.remove-scan-dialog [data-action="confirmRemove"]');
    await page.waitForSelector('.pdf-no-scan');
    expect(await page.$('.pdf-scan-select')).toBeNull();
    expect(await page.isDisabled('[data-action="pageMap"]')).toBe(true);
    const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await exited;
    const stored = JSON.parse(await readFile(path.join(userData, 'projects', `${projectId}.json`), 'utf8')) as { pdfs: unknown[]; currentPdfId: unknown };
    expect([stored.pdfs, stored.currentPdfId]).toEqual([[], null]);
    await launch();
    await page.waitForSelector('.workspace .pdf-no-scan');
    await answer(pdf);
    await page.click('.pdf-no-scan button');
    await count(40);
    expectColor(await drawn(0), 0); // added anew: from the start, with an empty page map
    expect([await sha(pdf), await sha(plates)]).toEqual(hashes);
  });
});
