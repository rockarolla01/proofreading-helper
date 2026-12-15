/**
 * Phase 4 with the built app (`npm run test:e2e`): the visual editor. Real keyboard input through Chromium,
 * so `beforeinput`, composition and the caret behave as they do for a person. Every edit is checked as exact
 * bytes on disk; the PDF and every other file keep their hashes. The window is off-screen and inactive
 * (ARCHITECTURE §10).
 */
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FIXTURE_DIR } from '../helpers.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const DOC = 'OEBPS/Text/Section0002.xhtml';
let dir: string;
let userData: string;
let epub: string;
let pdf: string;
let app: ElectronApplication;
let page: Page;
let original: string;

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

const editorText = () => page.evaluate(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc());

/** Wait until autosave has written the editor's content, then return the file. */
async function saved(): Promise<string> {
  await page.waitForFunction(
    () => {
      const s = document.querySelector('.save-state');
      return !s || s.classList.contains('saved');
    },
    undefined,
    { timeout: 10_000 },
  );
  const text = await editorText();
  for (let i = 0; i < 50; i++) {
    const disk = await readFile(docPath(DOC), 'utf8');
    if (disk === text) return disk;
    await page.waitForTimeout(100);
  }
  throw new Error('the file never matched the editor');
}

/**
 * Put the DOM selection in the text pane: from `start` to `end` characters into the first text node of the
 * visual pane that contains `needle` (counted from the needle's start). The pane gets the focus first.
 */
async function place(needle: string, start: number, end = start): Promise<void> {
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
  // Let selectionchange run (it clears pending state and links the caret).
  await page.waitForTimeout(50);
}

const notice = () => page.$eval('.status-bar', (e) => e.querySelector('.status-notice')?.textContent ?? '');

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-e2e4-'));
  userData = path.join(dir, 'user-data');
  epub = path.join(dir, 'book');
  pdf = path.join(dir, 'scan.pdf');
  await cp(path.join(FIXTURE_DIR, 'mini-epub'), epub, { recursive: true });
  await writeFile(pdf, '%PDF-1.4\n%fake\n');
  original = await readFile(docPath(DOC), 'utf8');
  app = await electron.launch({
    args: [ROOT],
    cwd: ROOT,
    env: { ...process.env, EPW_USER_DATA: userData, EPW_E2E: '1', ELECTRON_RENDERER_URL: '' },
  });
  page = await app.firstWindow();
  await page.waitForSelector('.welcome');
  const r = await page.evaluate((input) => window.epw.createProject(input), { folder: path.join(dir, 'project'), name: 'Visual', pdfPath: pdf, epubRoot: epub });
  expect(r.ok).toBe(true);
  await page.reload();
  await page.waitForSelector('.workspace .source-editor .cm-content');
  await page.selectOption('.document-select', DOC);
  await page.waitForFunction((h) => document.querySelector('.status-path')?.textContent === h, DOC);
  await page.waitForSelector('.visual[contenteditable="true"] .block');
});

afterAll(async () => {
  await app?.close();
  await rm(dir, { recursive: true, force: true });
});

/** The file as saved now, and a check that the next save equals it with `from` replaced by `to`. */
async function baseline(): Promise<(from: string, to: string) => Promise<string>> {
  const base = await saved();
  let current = base;
  return async (from, to) => {
    expect(current, `${from} not in the document`).toContain(from);
    current = current.replace(from, to);
    expect(await saved()).toBe(current);
    return current;
  };
}

describe('Phase 4 visual editor (E2E)', () => {
  test('editing a word inside <i> writes exactly that change; nothing else changes', async () => {
    const before = await hashes(epub);
    const pdfHash = await sha(pdf);
    const change = await baseline();
    await place('Elegy', 0, 5);
    await page.keyboard.type('Elegie');
    expect(await change('<i>Elegy</i>', '<i>Elegie</i>')).toBe(original.replace('<i>Elegy</i>', '<i>Elegie</i>'));
    const after = await hashes(epub);
    for (const [f, h] of before) if (f !== path.join(...DOC.split('/'))) expect(after.get(f), f).toBe(h);
    expect([...after.keys()].filter((f) => !before.has(f))).toEqual([]);
    expect(await sha(pdf)).toBe(pdfHash);
  });

  test('typing, Backspace and Ctrl+Backspace at the caret; a deleted word is retyped between its spaces', async () => {
    const change = await baseline();
    await place('Dear Sir:', 4);
    await page.keyboard.type(' old');
    await page.keyboard.press('Backspace');
    await change('Dear Sir:—', 'Dear ol Sir:—');
    await page.keyboard.press('Control+Backspace');
    await page.keyboard.type('dear');
    await change('Dear ol Sir:—', 'Dear dear Sir:—');
  });

  test('Ctrl+Z / Ctrl+Y undo and redo visual edits in the shared history; Russian layout too', async () => {
    const base = await saved();
    await place('Dear dear Sir', 'Dear dear'.length);
    await page.keyboard.type('est');
    expect(await editorText()).toBe(base.replace('Dear dear Sir', 'Dear dearest Sir'));
    await page.keyboard.press('Control+z');
    expect(await editorText()).toBe(base);
    await page.keyboard.press('Control+y');
    expect(await editorText()).toBe(base.replace('Dear dear Sir', 'Dear dearest Sir'));
    // Russian layout: Ctrl+Z gives e.key "я"; the physical key decides (§3.3).
    await page.evaluate(() => {
      document.querySelector('.visual')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'я', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(await editorText()).toBe(base);
    expect(await saved()).toBe(base);
  });

  test('Ctrl+I on a selection wraps it in <i>; Ctrl+B with a collapsed caret is a pending mark', async () => {
    const change = await baseline();
    await place('Astronomy?', 0, 'Astronomy'.length);
    await page.keyboard.press('Control+i');
    await change('science of Astronomy?', 'science of <i>Astronomy</i>?');

    await place('. . . . .', 9);
    await page.keyboard.press('Control+b');
    expect(await page.textContent('.status-bar')).toContain('Next text: bold');
    await page.keyboard.type('!');
    await change('<p>. . . . .</p>', '<p>. . . . .<b>!</b></p>');
  });

  test('a space typed at the end of a paragraph is held until text follows', async () => {
    const change = await baseline();
    await place('H. P. Lovecraft.', 'H. P. Lovecraft.'.length);
    await page.keyboard.type(' ');
    expect(await page.$$('.visual .pending-space')).toHaveLength(1);
    await page.keyboard.type('x');
    await change('H. P. Lovecraft.</p>', 'H. P. Lovecraft. x</p>');
    expect(await page.$$('.visual .pending-space')).toHaveLength(0);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await change('H. P. Lovecraft. x</p>', 'H. P. Lovecraft.</p>');
  });

  test('Enter splits a paragraph; Backspace at the start merges it back', async () => {
    const base = await saved();
    await place('Now I am perfectly', 'Now I am '.length);
    await page.keyboard.press('Enter');
    expect(await editorText()).toBe(base.replace('<p>Now I am perfectly', '<p>Now I am</p>\n    <p>perfectly'));
    expect(await page.textContent('.status-bar')).toMatch(/Paragraph 7 \/ 10/);
    await page.keyboard.press('Backspace');
    expect(await saved()).toBe(base);
  });

  test('merging paragraphs with different classes asks first, and names what is dropped', async () => {
    const base = await saved();
    await place('Very truly yours,', 'Very truly yours,'.length);
    await page.keyboard.press('Delete');
    await page.waitForSelector('.merge-dialog');
    expect(await page.textContent('.merge-dialog')).toContain('class="letterSignature1"');
    await page.click('.merge-dialog [data-choice="cancel"]');
    await page.waitForSelector('.merge-dialog', { state: 'detached' });
    expect(await editorText()).toBe(base);

    // The text pane gets the focus back just after the dialog is gone.
    await page.waitForFunction(() => document.activeElement?.classList.contains('visual'));
    await page.keyboard.press('Delete');
    await page.click('.merge-dialog [data-choice="merge"]');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc().includes('yours, H. P.'));
    expect(await saved()).toBe(base.replace('Very truly yours,</p>\n      <p class="letterSignature1">H. P.', 'Very truly yours, H. P.'));
    await page.keyboard.press('Control+z');
    expect(await saved()).toBe(base);
  });

  test('page anchors: Backspace selects the marker, a second one is refused', async () => {
    const base = await saved();
    await place('that saves my verse', 0);
    await page.keyboard.press('Backspace');
    expect(await page.$$('.visual .atom-selected')).toHaveLength(1);
    await page.keyboard.press('Backspace');
    expect(await notice()).toContain('Anchors can only be removed in the source editor');
    expect(await editorText()).toBe(base);
  });

  test('Shift+Enter and multi-paragraph paste are refused; plain paste works', async () => {
    const base = await saved();
    await place('Through Mr. Daas', 0);
    await page.keyboard.press('Shift+Enter');
    expect(await notice()).toContain('Line breaks can only be added in the source editor');
    const paste = (text: string) =>
      page.evaluate((t) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', t);
        document.querySelector('.visual')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      }, text);
    await paste('One\n\nTwo');
    expect(await notice()).toContain('several paragraphs');
    await paste('So,\nthen ');
    expect(await saved()).toBe(base.replace('<p>Through Mr. Daas', '<p>So, then Through Mr. Daas'));
    await page.keyboard.press('Control+z');
    expect(await saved()).toBe(base);
  });

  test('composition (IME, dead keys) is applied once at its end', async () => {
    const change = await baseline();
    await place('Dear dear Sir', 'Dear'.length);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.imeSetComposition', { text: 'é', selectionStart: 1, selectionEnd: 1 });
    await cdp.send('Input.insertText', { text: 'é' });
    await change('Dear dear Sir', 'Dearé dear Sir');
    // The DOM was rendered again from the projection: the pane shows exactly the source's text.
    expect(await page.textContent('.visual .block[data-index="2"]')).toBe('Dearé dear Sir:—');
    await page.keyboard.press('Backspace');
    await change('Dearé dear', 'Dear dear');
  });

  test('caret linking: the text caret selects the source; the source caret highlights the paragraph', async () => {
    const text = await saved();
    await place('Through Mr. Daas', 'Through'.length);
    const head = await page.evaluate(() => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.selection.main.head);
    expect(text.slice(head - 'Through'.length, head)).toBe('Through');
    expect(await page.$eval('.visual .block.current', (b) => b.textContent)).toContain('Through Mr. Daas');

    await page.evaluate((needle) => {
      const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
      v.focus();
      v.dispatch({ selection: { anchor: v.state.sliceDoc().indexOf(needle) + 3 } });
    }, 'Very truly');
    await page.waitForFunction(() => document.querySelector('.visual .block.current')?.textContent?.startsWith('Very truly'));
    expect(await page.$$('.source-editor .cm-current-block')).not.toHaveLength(0);
  });

  test('the word at the caret is highlighted in both panes, from either pane; View turns it off', async () => {
    const words = () =>
      page.evaluate(() => {
        const h = CSS.highlights.get('caret-word');
        const parts: string[] = [];
        h?.forEach((r) => parts.push(r.toString()));
        const src = [...document.querySelectorAll('.source-editor .cm-caret-word')].map((e) => e.textContent).join('|');
        return { text: h ? parts.join('|') : null, source: src };
      });
    const sourceCaret = (needle: string, into: number) =>
      page.evaluate(
        ([n, i]) => {
          const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
          v.focus();
          v.dispatch({ selection: { anchor: v.state.sliceDoc().indexOf(n as string) + (i as number) }, scrollIntoView: true });
        },
        [needle, into] as const,
      );

    await place('Through Mr. Daas', 3);
    await expect.poll(words).toEqual({ text: 'Through', source: 'Through' });
    // At the end of a word, before punctuation.
    await place('Through Mr. Daas', 'Through Mr'.length);
    await expect.poll(words).toEqual({ text: 'Mr', source: 'Mr' });

    await sourceCaret('Very truly', 'Very tr'.length);
    await expect.poll(words).toEqual({ text: 'truly', source: 'truly' });
    // Inside a tag: no word.
    await sourceCaret('<p', 1);
    await expect.poll(words).toEqual({ text: null, source: '' });

    await page.evaluate(() => window.epw.setViewSettings({ highlightWord: false }));
    await place('Through Mr. Daas', 3);
    await page.waitForTimeout(100);
    expect(await words()).toEqual({ text: null, source: '' });
    await page.evaluate(() => window.epw.setViewSettings({ highlightWord: true }));
    await expect.poll(words).toEqual({ text: 'Through', source: 'Through' });
  });

  test('Ctrl+↓ / Ctrl+↑ move between paragraphs', async () => {
    await place('Dear dear Sir', 0);
    await page.keyboard.press('Control+ArrowDown');
    expect(await page.$eval('.visual .block.current', (b) => b.textContent)).toContain('Through Mr. Daas');
    await page.keyboard.press('Control+ArrowUp');
    await page.keyboard.press('Control+ArrowUp');
    expect(await page.$eval('.visual .block.current', (b) => b.textContent)).toContain('598 Angell St.');
  });

  test('view settings: single-line mode, scale and invisibles from the keyboard, kept in app-state.json', async () => {
    await place('Dear dear Sir', 0);
    await page.keyboard.press('Control+l');
    await page.waitForSelector('.visual.single');
    await page.keyboard.press('Control+=');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.visual')!.style.getPropertyValue('--epub-scale') === '1.1');
    await page.keyboard.press('Control+Shift+8');
    await page.waitForSelector('.visual.show-invisibles');
    // One paragraph per line: the long paragraph is wider than the pane.
    expect(await page.$eval('.visual-scroll', (s) => s.scrollWidth > s.clientWidth)).toBe(true);
    await page.waitForTimeout(1500);
    const state = JSON.parse(await readFile(path.join(userData, 'app-state.json'), 'utf8')) as { view: Record<string, unknown> };
    expect(state.view).toMatchObject({ layout: 'single', epubScale: 1.1, showInvisibles: true });
    await page.keyboard.press('Control+l');
    await page.keyboard.press('Control+0');
    await page.keyboard.press('Control+Shift+8');
    await page.waitForFunction(() => {
      const v = document.querySelector<HTMLElement>('.visual')!;
      return !v.classList.contains('single') && !v.classList.contains('show-invisibles') && v.style.getPropertyValue('--epub-scale') === '1';
    });
  });

  test('text and source sizes are separate: Ctrl+wheel over a pane, keys follow the focus', async () => {
    const scaleOf = (sel: string, prop: string) => page.$eval(sel, (el, p) => (el as HTMLElement).style.getPropertyValue(p), prop);
    const wheelOver = async (sel: string, deltaY: number) => {
      const box = (await page.locator(sel).boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, deltaY);
      await page.keyboard.up('Control');
    };
    await place('Dear dear Sir', 0);
    await wheelOver('.source-pane', -100);
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.source-editor')!.style.getPropertyValue('--source-scale') === '1.1');
    expect(await scaleOf('.visual', '--epub-scale')).toBe('1');
    await wheelOver('.visual-pane', 100);
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.visual')!.style.getPropertyValue('--epub-scale') === '0.9');
    expect(await scaleOf('.source-editor', '--source-scale')).toBe('1.1');
    // The keys change the pane with the focus.
    await page.click('.source-editor .cm-content');
    await page.keyboard.press('Control+=');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.source-editor')!.style.getPropertyValue('--source-scale') === '1.25');
    expect(await scaleOf('.visual', '--epub-scale')).toBe('0.9');
    await page.keyboard.press('Control+0');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.source-editor')!.style.getPropertyValue('--source-scale') === '1');
    await place('Dear dear Sir', 0);
    await page.keyboard.press('Control+0');
    await page.waitForFunction(() => document.querySelector<HTMLElement>('.visual')!.style.getPropertyValue('--epub-scale') === '1');
  });

  test('while the source has errors the text pane is read-only under a banner', async () => {
    const base = await saved();
    await page.evaluate(() => {
      const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
      const at = v.state.sliceDoc().indexOf('<body>') + '<body>'.length;
      v.dispatch({ changes: { from: at, insert: '<p>broken' } });
    });
    await page.waitForSelector('.visual-pane .banner.error');
    expect(await page.getAttribute('.visual', 'contenteditable')).toBe('false');
    await page.evaluate(() => {
      const v = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
      const at = v.state.sliceDoc().indexOf('<p>broken');
      v.dispatch({ changes: { from: at, to: at + '<p>broken'.length } });
    });
    await page.waitForSelector('.visual[contenteditable="true"]');
    expect(await saved()).toBe(base);
  });

  test('the vertical toolbar: buttons act like their menu items and keep the focus; View → Toolbar hides it', async () => {
    const base = await saved();
    const tool = (action: string) => `.side-toolbar button[data-action="${action}"]`;
    await page.waitForSelector('.side-toolbar');
    expect(await page.isEnabled(tool('save'))).toBe(false);
    await place('Dear dear Sir', 'Dear dear '.length, 'Dear dear Sir'.length);
    await page.click(tool('italic'));
    expect(await editorText()).toBe(base.replace('Dear dear Sir', 'Dear dear <i>Sir</i>'));
    // The focus stayed in the text pane.
    expect(await page.evaluate(() => document.activeElement?.closest('.visual') !== null)).toBe(true);
    expect(await page.isEnabled(tool('undo'))).toBe(true);
    await page.click(tool('undo'));
    expect(await editorText()).toBe(base);
    await page.click(tool('redo'));
    await page.click(tool('undo'));
    expect(await editorText()).toBe(base);

    // A toggle shows its state and changes the view setting.
    expect(await page.getAttribute(tool('showInvisibles'), 'aria-pressed')).toBe('false');
    await page.click(tool('showInvisibles'));
    await page.waitForSelector('.visual.show-invisibles');
    expect(await page.getAttribute(tool('showInvisibles'), 'aria-pressed')).toBe('true');
    await page.click(tool('showInvisibles'));
    await page.waitForFunction(() => !document.querySelector('.visual')!.classList.contains('show-invisibles'));

    // View → Toolbar (a checkbox) hides and shows it.
    const toolbarItem = (click: boolean) =>
      app.evaluate(({ Menu }, c) => {
        const view = Menu.getApplicationMenu()!.items.find((i) => i.label === '&View')!;
        const item = view.submenu!.items.find((i) => i.label === 'Tool&bar')!;
        if (c) item.click();
        return item.checked;
      }, click);
    const clickToolbarItem = () => toolbarItem(true);
    expect(await toolbarItem(false)).toBe(true);
    await clickToolbarItem();
    await page.waitForSelector('.side-toolbar', { state: 'detached' });
    expect(await toolbarItem(false)).toBe(false);
    await clickToolbarItem();
    await page.waitForSelector('.side-toolbar');
    expect(await saved()).toBe(base);
  });

  test('the toolbar and Edit menu remove a possible-misprint mark; Undo puts it back', async () => {
    const base = await saved();
    const tool = '.side-toolbar button[data-action="unmarkMisprint"]';
    const marked = base.replace('Dear dear Sir', 'Dear dear <span class="ocrCheck">Sir</span>');
    // The mark comes from the tool that made the EPUB; here it is typed in the source.
    await page.evaluate(() => {
      const view = document.querySelector<HTMLElement>('.source-editor')!.epwView!;
      const text = view.state.sliceDoc();
      const at = text.indexOf('Dear dear Sir') + 'Dear dear '.length;
      view.dispatch({ changes: { from: at, to: at + 3, insert: '<span class="ocrCheck">Sir</span>' } });
    });
    await page.waitForSelector('.visual [data-classes~="ocrCheck"]');
    expect(await saved()).toBe(marked);

    await place('Sir', 1);
    await page.click(tool);
    expect(await editorText()).toBe(base);
    await page.waitForSelector('.visual [data-classes~="ocrCheck"]', { state: 'detached' });
    expect(await page.evaluate(() => document.activeElement?.closest('.visual') !== null)).toBe(true);
    await page.click('.side-toolbar button[data-action="undo"]');
    expect(await editorText()).toBe(marked);
    await page.click('.side-toolbar button[data-action="redo"]');
    expect(await editorText()).toBe(base);
    await page.keyboard.press('Control+z');
    expect(await editorText()).toBe(marked);
    // Ctrl+M does the same.
    await place('Sir', 1);
    await page.keyboard.press('Control+m');
    expect(await editorText()).toBe(base);
    await page.keyboard.press('Control+z');
    expect(await editorText()).toBe(marked);

    // Edit → Remove misprint mark does the same; with nothing marked it says so.
    await place('Sir', 1);
    const menuItem = () =>
      app.evaluate(({ Menu }) => {
        const edit = Menu.getApplicationMenu()!.items.find((i) => i.label === '&Edit')!;
        edit.submenu!.items.find((i) => i.label === 'Remove &misprint mark')!.click();
      });
    await menuItem();
    await page.waitForFunction((b) => document.querySelector<HTMLElement>('.source-editor')!.epwView!.state.sliceDoc() === b, base);
    await place('Dear dear', 1);
    await page.click(tool);
    expect(await notice()).toContain('No possible misprint');
    expect(await saved()).toBe(base);
  });

  test('the whole session changed only the intended bytes', async () => {
    expect(await saved()).toBe(
      original
        .replace('<i>Elegy</i>', '<i>Elegie</i>')
        .replace('Dear Sir:—', 'Dear dear Sir:—')
        .replace('science of Astronomy?', 'science of <i>Astronomy</i>?')
        .replace('<p>. . . . .</p>', '<p>. . . . .<b>!</b></p>'),
    );
  });
});
