import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Debouncer, withRetry, writeFileAtomic } from '../../src/main/atomic.js';
import { APP_STATE_VERSION, DEFAULT_PANE_SIZES, MAX_RECENT, PROJECT_VERSION, sanitizePaneSizes, StateStore } from '../../src/main/store.js';
import { DEFAULT_SETTINGS } from '../../src/shared/settings.js';
import { DEFAULT_VIEW } from '../../src/shared/view.js';
import { silentLog } from './log.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-store-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const readJson = async (p: string) => JSON.parse(await readFile(p, 'utf8')) as Record<string, unknown>;

describe('atomic write', () => {
  test('writes the content and leaves no temp file', async () => {
    const f = path.join(dir, 'sub', 'a.json');
    await writeFileAtomic(f, 'one');
    await writeFileAtomic(f, 'two');
    expect(await readFile(f, 'utf8')).toBe('two');
    expect(await readdir(path.dirname(f))).toEqual(['a.json']);
  });

  test('retries EBUSY/EPERM with backoff, then gives up', async () => {
    let n = 0;
    const busy = Object.assign(new Error('busy'), { code: 'EBUSY' });
    await expect(withRetry(async () => (++n < 3 ? Promise.reject(busy) : 'ok'), { initialDelayMs: 1 })).resolves.toBe('ok');
    expect(n).toBe(3);
    n = 0;
    await expect(withRetry(async () => (n++, Promise.reject(busy)), { tries: 5, initialDelayMs: 1 })).rejects.toThrow('busy');
    expect(n).toBe(5);
    n = 0;
    const other = Object.assign(new Error('nope'), { code: 'ENOENT' });
    await expect(withRetry(async () => (n++, Promise.reject(other)), { initialDelayMs: 1 })).rejects.toThrow('nope');
    expect(n).toBe(1);
  });

  test('debouncer runs once after the last call; flush runs a pending call now', async () => {
    vi.useFakeTimers();
    try {
      const fn = vi.fn(async () => {});
      const d = new Debouncer(fn, 1000, () => {});
      d.schedule();
      d.schedule();
      await vi.advanceTimersByTimeAsync(999);
      expect(fn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fn).toHaveBeenCalledTimes(1);
      d.schedule();
      await d.flush();
      expect(fn).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2000);
      expect(fn).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('state store (ARCHITECTURE §6.5)', () => {
  test('defaults when there is no state yet', async () => {
    const s = await new StateStore(dir, silentLog()).load();
    expect(s).toEqual({ schemaVersion: APP_STATE_VERSION, paneSizes: DEFAULT_PANE_SIZES, recentProjects: [], uiLanguage: 'system', view: DEFAULT_VIEW, settings: DEFAULT_SETTINGS });
  });

  test('app state round-trips through app-state.json with a schema version', async () => {
    const a = new StateStore(dir, silentLog(), 10);
    await a.load();
    a.update((s) => {
      s.window = { x: 10, y: 20, width: 1200, height: 900, maximized: true };
      s.paneSizes = [2, 1, 1];
      s.uiLanguage = 'ru';
      s.view = { ...s.view, epubScale: 1.25, layout: 'single', showInvisibles: true };
      s.settings = { autosave: false };
    });
    await a.flush();
    const raw = await readJson(path.join(dir, 'app-state.json'));
    expect(raw.schemaVersion).toBe(2);
    const b = await new StateStore(dir, silentLog()).load();
    expect(b.window).toEqual({ x: 10, y: 20, width: 1200, height: 900, maximized: true });
    expect(b.paneSizes).toEqual([0.5, 0.25, 0.25]);
    expect(b.uiLanguage).toBe('ru');
    expect(b.view).toEqual({ ...DEFAULT_VIEW, epubScale: 1.25, layout: 'single', showInvisibles: true });
    expect(b.settings).toEqual({ autosave: false });
  });

  test('a corrupt file is moved aside and defaults are used', async () => {
    await writeFile(path.join(dir, 'app-state.json'), '{ not json');
    const log = silentLog();
    const s = await new StateStore(dir, log).load();
    expect(s.recentProjects).toEqual([]);
    expect((await readdir(dir)).some((f) => f.startsWith('app-state.json.corrupt-'))).toBe(true);
    expect(log.lines.some((l) => l.startsWith('error'))).toBe(true);
  });

  test('invalid fields fall back to defaults one by one', async () => {
    await writeFile(
      path.join(dir, 'app-state.json'),
      JSON.stringify({ schemaVersion: 2, paneSizes: [1, -1, 2], window: { x: 'a' }, recentProjects: ['C:\\a', 3, 'C:\\a', '', 'C:\\b'], lastProject: 7, uiLanguage: 'ru', view: { epubScale: 'big', layout: 'single', linkToSource: 1, showInvisibles: true }, settings: { autosave: 'no' } }),
    );
    const s = await new StateStore(dir, silentLog()).load();
    expect(s.paneSizes).toEqual(DEFAULT_PANE_SIZES);
    expect(s.window).toBeUndefined();
    expect(s.recentProjects).toEqual(['C:\\a', 'C:\\b']);
    expect(s.lastProject).toBeUndefined();
    expect(s.uiLanguage).toBe('ru');
    // View settings are checked field by field too.
    expect(s.view).toEqual({ ...DEFAULT_VIEW, layout: 'single', showInvisibles: true });
    expect(s.settings).toEqual(DEFAULT_SETTINGS);
  });

  test('a file from a newer version is never overwritten', async () => {
    const f = path.join(dir, 'app-state.json');
    await writeFile(f, JSON.stringify({ schemaVersion: 99, future: true }));
    const st = new StateStore(dir, silentLog(), 1);
    await st.load();
    st.update((s) => (s.uiLanguage = 'en'));
    await st.flush();
    expect(await readJson(f)).toEqual({ schemaVersion: 99, future: true });
  });

  test('pane sizes: three positive fractions, normalized', () => {
    expect(sanitizePaneSizes([1, 1, 2])).toEqual([0.25, 0.25, 0.5]);
    expect(sanitizePaneSizes([1, 0, 2])).toBeUndefined();
    expect(sanitizePaneSizes([1, 2])).toBeUndefined();
    expect(sanitizePaneSizes('x')).toBeUndefined();
  });

  test('projects: a folder each, read back; recent list most recent first and capped', async () => {
    const st = new StateStore(dir, silentLog(), 1);
    await st.load();
    const folders: string[] = [];
    for (let i = 0; i < MAX_RECENT + 2; i++) {
      const folder = path.join(dir, 'projects', `p${i}`);
      await st.createProject(folder, { name: `P${i}`, pdfPath: 'C:\\b.pdf', epubRoot: 'C:\\e' });
      st.markOpened(folder);
      folders.push(folder);
    }
    // Opened again: moved to the top, not listed twice.
    st.markOpened(folders[5]!);
    await st.flush();
    const again = new StateStore(dir, silentLog());
    await again.load();
    const recent = await again.recentProjects();
    expect(recent.map((r) => r.path)).toEqual([folders[5], ...folders.slice(-MAX_RECENT).reverse().filter((f) => f !== folders[5])]);
    expect(recent[0]).toMatchObject({ name: 'P5', epubRoot: 'C:\\e' });
    expect(again.state.lastProject).toBe(folders[5]);
    const file = await readJson(path.join(folders[0]!, 'project.json'));
    expect(file).toMatchObject({ schemaVersion: PROJECT_VERSION, name: 'P0', pdfs: [{ path: 'C:\\b.pdf', pageMap: { anchorPattern: '^page(.+)$', segments: [] } }], bookmarks: [] });
    expect((file as { id: string }).id).toMatch(/^[0-9a-f-]{36}$/);
    expect((file as { currentPdfId: string }).currentPdfId).toBe((file as { pdfs: { id: string }[] }).pdfs[0]!.id);
  });

  test('missing projects are skipped in the recent list; removing one forgets it', async () => {
    const st = new StateStore(dir, silentLog(), 1);
    await st.load();
    const kept = path.join(dir, 'kept');
    await st.createProject(kept, { name: 'Kept', pdfPath: 'a.pdf', epubRoot: 'e' });
    st.update((s) => (s.recentProjects = [path.join(dir, 'gone'), kept]));
    expect((await st.recentProjects()).map((r) => r.name)).toEqual(['Kept']);
    st.markOpened(kept);
    st.removeRecent(process.platform === 'win32' ? kept.toUpperCase() : kept);
    expect(st.state.recentProjects).toEqual([path.join(dir, 'gone')]);
    expect(st.state.lastProject).toBeUndefined();
    await st.flush();
  });

  test('a folder that holds a project is never overwritten by a new one', async () => {
    const st = new StateStore(dir, silentLog(), 1);
    await st.load();
    const folder = path.join(dir, 'p');
    await st.createProject(folder, { name: 'First', pdfPath: 'a.pdf', epubRoot: 'e' });
    await expect(new StateStore(dir, silentLog()).createProject(folder, { name: 'Second', pdfPath: 'a.pdf', epubRoot: 'e' })).rejects.toMatchObject({ code: 'exists' });
    expect(await readJson(path.join(folder, 'project.json'))).toMatchObject({ name: 'First' });
    expect(await st.hasProject(folder)).toBe(true);
    expect(await st.hasProject(dir)).toBe(false);
  });

  test('a project file from a newer version is refused', async () => {
    const folder = path.join(dir, 'future');
    await mkdir(folder);
    await writeFile(path.join(folder, 'project.json'), JSON.stringify({ schemaVersion: PROJECT_VERSION + 1, name: 'F', epubRoot: 'e' }));
    await expect(new StateStore(dir, silentLog()).readProject(folder)).rejects.toMatchObject({ code: 'unreadable' });
  });
});
