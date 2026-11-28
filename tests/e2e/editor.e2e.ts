/**
 * Phase 3 with the built app (`npm run test:e2e`): source editing is safe on its own.
 * - an edit reaches the disk through autosave; the PDF and unrelated files keep their hashes;
 * - kill the process mid-edit → the draft is offered on the next start;
 * - an invalid draft is never written; files outside the writable set can't be written;
 * - an external change stops the save and offers the three choices;
 * - closing with an invalid draft asks keep / discard / cancel.
 * The window is off-screen and inactive (ARCHITECTURE §10).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIXTURE_DIR } from '../helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOC = 'OEBPS/Text/Section0001.xhtml';
let dir: string;
let userData: string;
let epub: string;
let pdf: string;

const docPath = (href: string) => path.join(epub, ...href.split('/'));
const sha = async (f: string) => createHash('sha256').update(await readFile(f)).digest('hex');

async function hashes(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const f = path.join(e.parentPath, e.name);
    out.set(path.relative(root, f), await sha(f));
  }
  return out;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e3-'));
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
  await page.waitForSelector('.welcome, .workspace, .recovery-dialog');
  return { app, page };
}

/** Answer the next native message boxes with these buttons (main process), and count them. */
async function answerDialogs(app: ElectronApplication, responses: number[]): Promise<void> {
  await app.evaluate(({ dialog }, rs) => {
    const g = globalThis as unknown as { epwDialogs: number };
    g.epwDialogs = 0;
    dialog.showMessageBox = (async () => {
      g.epwDialogs++;
      return { response: rs.shift() ?? 2, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, responses);
}
const dialogsShown = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { epwDialogs: number }).epwDialogs);

const editorText = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc());

async function show(page: Page, href: string): Promise<void> {
  await page.selectOption('.document-select', href);
  await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, href);
  const file = await readFile(docPath(href), 'utf8').catch(() => null);
  await page.waitForFunction((f) => {
    const v = document.querySelector<HTMLElement>('.source-editor')?.epwView;
    return !!v && (f === null || v.state.sliceDoc().length > 0);
  }, file);
}

/** Put the caret after `needle` in the source editor and type `text` with the keyboard. */
async function typeAfter(page: Page, needle: string, text: string): Promise<void> {
  await page.evaluate((n) => {
    const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
    const at = v.state.sliceDoc().indexOf(n);
    if (at < 0) throw new Error(`${n} not in the editor`);
    v.dispatch({ selection: { anchor: at + n.length }, scrollIntoView: true });
    v.focus();
  }, needle);
  await page.keyboard.type(text);
}

/** Kill the app with its child processes, like a crash: no close handling runs. */
async function killTree(app: ElectronApplication): Promise<void> {
  const proc = app.process();
  const exited = new Promise<void>((r) => proc.once('exit', () => r()));
  if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
  else proc.kill('SIGKILL');
  await exited;
  // Give the children a moment to release the single-instance lock and the profile.
  await new Promise((r) => setTimeout(r, 1000));
}

const saveState = (page: Page) => page.$eval('.status-bar', (e) => e.querySelector('.save-state')?.className ?? '');

describe('Phase 3 source editor and save pipeline (E2E)', () => {
  let projectId = '';

  test('an edit in the source is autosaved; the PDF and other files are untouched', async () => {
    const { app, page } = await launch();
    try {
      const r = await page.evaluate((input) => window.epw.createProject(input), { name: 'Edit', pdfPath: pdf, epubRoot: epub });
      expect(r.ok).toBe(true);
      if (r.ok) projectId = r.value.project.id;
      await page.reload();
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      const before = await hashes(epub);
      const pdfHash = await sha(pdf);
      const original = await readFile(docPath(DOC), 'utf8');

      await typeAfter(page, '<body>', '<!--proofread-->');
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('saved'), undefined, { timeout: 10_000 });
      const disk = await readFile(docPath(DOC), 'utf8');
      expect(disk).toBe(original.replace('<body>', '<body><!--proofread-->'));
      expect(disk).toBe(await editorText(page));

      const after = await hashes(epub);
      for (const [f, h] of before) if (f !== path.join(...DOC.split('/'))) expect(after.get(f), f).toBe(h);
      expect(await sha(pdf)).toBe(pdfHash);
      // Backups and the journal live in the app data folder, never in the EPUB (D7).
      expect([...after.keys()].filter((f) => !before.has(f))).toEqual([]);
      const originals = path.join(userData, 'backups', projectId, 'originals', ...DOC.split('/'));
      expect(await readFile(originals, 'utf8')).toBe(original);

      // Ctrl+S from the menu saves at once.
      await typeAfter(page, '<!--proofread-->', '!');
      await app.evaluate(({ Menu }) => {
        const file = Menu.getApplicationMenu()!.items[0]!.submenu!;
        file.items.find((i) => i.accelerator === 'CommandOrControl+S')!.click();
      });
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('saved'));
      expect(await readFile(docPath(DOC), 'utf8')).toContain('<!--proofread-->!');
    } finally {
      await app.close();
    }
  });

  test('files outside the writable set cannot be written', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace');
      const opf = await sha(docPath('OEBPS/content.opf'));
      for (const href of ['OEBPS/content.opf', 'mimetype', '../scan.pdf', 'META-INF/container.xml']) {
        const r = await page.evaluate((h) => window.epw.saveDocument({ projectId: '', href: h, content: '<x/>', bom: false, expectedHash: null }), href);
        expect(r.ok, href).toBe(false);
        const own = await page.evaluate(
          ([id, h]) => window.epw.saveDocument({ projectId: id!, href: h!, content: '<x/>', bom: false, expectedHash: null }),
          [projectId, href],
        );
        expect(own, href).toEqual({ ok: false, error: { code: 'save/not-writable', params: { href } } });
      }
      expect(await sha(docPath('OEBPS/content.opf'))).toBe(opf);
      expect(await readFile(pdf, 'utf8')).toBe('%PDF-1.4\n%fake\n');
    } finally {
      await app.close();
    }
  });

  test('kill mid-edit → the draft is offered on the next start; an invalid draft is never written', async () => {
    const { app, page } = await launch();
    const diskBefore = await readFile(docPath(DOC), 'utf8');
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      // Break the XML: autosave must not write it.
      await typeAfter(page, '<body>', '<p>unclosed');
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('invalid'));
      await page.waitForSelector('.visual-pane .banner.error');
      // The visual pane keeps the last valid projection.
      expect(await page.$$eval('.visual .block', (b) => b.length)).toBeGreaterThan(0);
      // Wait for a recovery snapshot (every 2 s), then kill the process: no close handling at all.
      const snapshot = path.join(userData, 'recovery', projectId, ...DOC.split('/')) + '.json';
      for (let i = 0; i < 50; i++) {
        const s = await readFile(snapshot, 'utf8').catch(() => '');
        if (s.includes('unclosed')) break;
        await page.waitForTimeout(200);
      }
      await killTree(app);
    } catch (e) {
      await app.close();
      throw e;
    }
    expect(await readFile(docPath(DOC), 'utf8')).toBe(diskBefore);

    const second = await launch();
    try {
      const { page } = second;
      await page.waitForSelector('.recovery-dialog');
      expect(await page.$$eval('.recovery-list li', (ls) => ls.length)).toBe(1);
      expect(await page.$eval('.recovery-preview', (p) => p.textContent)).toContain('<p>unclosed');
      await page.click('.recovery-dialog [data-action="restore"]');
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      expect(await editorText(page)).toContain('<body><p>unclosed');
      expect(await saveState(page)).toContain('invalid');
      await page.waitForTimeout(2000);
      expect(await readFile(docPath(DOC), 'utf8')).toBe(diskBefore);

      // Fix it: now it is saved and the snapshot goes away.
      await typeAfter(page, '<p>unclosed', '</p>');
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('saved'), undefined, { timeout: 10_000 });
      expect(await readFile(docPath(DOC), 'utf8')).toContain('<body><p>unclosed</p>');
      await page.waitForTimeout(2500);
      expect(await readdir(path.join(userData, 'recovery', projectId), { recursive: true }).then((f) => f.filter((x) => String(x).endsWith('.json')))).toEqual([]);
    } finally {
      await second.app.close();
    }
  });

  test('an external change stops the save and offers reload / overwrite / copy', async () => {
    const { app, page } = await launch();
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      const external = (await readFile(docPath(DOC), 'utf8')).replace('<body>', '<body><!--external-->');
      await writeFile(docPath(DOC), external);
      await typeAfter(page, '<body>', '<!--mine-->');
      await page.waitForSelector('.conflict-dialog', { timeout: 10_000 });
      expect(await readFile(docPath(DOC), 'utf8')).toBe(external);

      await page.click('.conflict-dialog [data-choice="copy"]');
      await page.waitForSelector('.conflict-dialog', { state: 'detached' });
      expect(await editorText(page)).toBe(external);
      const copies = path.join(userData, 'backups', projectId, 'copies', ...DOC.split('/'));
      const [copy] = await readdir(copies);
      expect(await readFile(path.join(copies, copy!), 'utf8')).toContain('<!--mine-->');
      expect(await page.$eval('.status-notice', (n) => n.textContent)).toContain(copies);

      // Overwrite: my version replaces the external one.
      await writeFile(docPath(DOC), external.replace('external', 'external 2'));
      await typeAfter(page, '<body>', '<!--mine 2-->');
      await page.waitForSelector('.conflict-dialog', { timeout: 10_000 });
      await page.click('.conflict-dialog [data-choice="overwrite"]');
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('saved'));
      expect(await readFile(docPath(DOC), 'utf8')).toBe(await editorText(page));
      expect(await editorText(page)).toContain('<!--mine 2-->');
    } finally {
      await app.close();
    }
  });

  test('closing with an invalid draft asks: cancel keeps the window, keep leaves the draft for next time', async () => {
    const { app, page } = await launch();
    let closed = false;
    try {
      await page.waitForSelector('.workspace .source-editor .cm-content');
      await show(page, DOC);
      const disk = await readFile(docPath(DOC), 'utf8');
      await typeAfter(page, '<body>', '<p>broken');
      await page.waitForFunction(() => document.querySelector('.save-state')?.classList.contains('invalid'));

      // Cancel (button 2): the window stays open.
      await answerDialogs(app, [2]);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
      await page.waitForTimeout(1000);
      expect(await dialogsShown(app)).toBe(1);
      expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

      // Keep (button 0): the app quits, the draft stays in the journal, the file is unchanged.
      await answerDialogs(app, [0]);
      const exited = new Promise<void>((r) => app.process().once('exit', () => r()));
      await app.evaluate(({ app: a }) => a.quit());
      await exited;
      closed = true;
      expect(await readFile(docPath(DOC), 'utf8')).toBe(disk);
      const snapshot = JSON.parse(await readFile(path.join(userData, 'recovery', projectId, ...DOC.split('/')) + '.json', 'utf8')) as { content: string };
      expect(snapshot.content).toContain('<p>broken');
    } finally {
      if (!closed) await app.close();
    }

    // Next start offers it; discard removes it.
    const again = await launch();
    try {
      await again.page.waitForSelector('.recovery-dialog');
      await again.page.click('.recovery-dialog [data-action="discard"]');
      await again.page.waitForSelector('.workspace');
      await again.page.waitForTimeout(300);
      expect((await readdir(path.join(userData, 'recovery', projectId), { recursive: true })).filter((x) => String(x).endsWith('.json'))).toEqual([]);
    } finally {
      await again.app.close();
    }
  });
});
