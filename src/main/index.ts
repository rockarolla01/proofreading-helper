import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, screen, shell, type IpcMainInvokeEvent } from 'electron';
import {
  availableLocales,
  createTranslator,
  resolveLocale,
  stripAccessKey,
  type Translator,
} from '../shared/i18n/index.js';
import { channel, type Api, type Events, type LanguageState, type OpenedProject, type Result } from '../shared/ipc.js';
import { initLog } from './log.js';
import { menuTemplate } from './menu.js';
import { ProjectService } from './projects.js';
import { sanitizePaneSizes, StateStore, type WindowBounds } from './store.js';

const dev = !app.isPackaged;
/** Automated runs: an off-screen, inactive window (pdf.js and rAF are throttled for hidden windows, §10). */
const e2e = process.env.EPW_E2E === '1';

// State and logs live in %APPDATA%\EpubProofreader (§6.5); tests point this at a temp folder.
app.setPath('userData', process.env.EPW_USER_DATA ?? path.join(app.getPath('appData'), 'EpubProofreader'));
if (e2e) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const log = initLog(app.getPath('userData'));
const store = new StateStore(app.getPath('userData'), log);
const projects = new ProjectService(store, log);

let win: BrowserWindow | null = null;
let t: Translator = createTranslator('en');
let currentHref: string | null = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(start, (e: unknown) => log.error(`startup: ${String(e)}`));
}

async function start(): Promise<void> {
  log.info(`start: version ${app.getVersion()}, electron ${process.versions.electron}, dev=${dev}`);
  await store.load();
  t = createTranslator(languageState().locale);
  registerIpc();
  await rebuildMenu();
  createWindow();
}

function languageState(): LanguageState {
  const setting = store.state.uiLanguage;
  return {
    setting,
    locale: resolveLocale(setting, app.getPreferredSystemLanguages(), dev),
    available: availableLocales(dev).map((l) => ({ code: l.code, name: l.name })),
  };
}

function send<K extends keyof Events>(event: K, payload: Events[K]): void {
  win?.webContents.send(channel(event), payload);
}

// ---------------------------------------------------------------- window

function createWindow(): void {
  const saved = store.state.window;
  const bounds = saved && isVisible(saved) ? saved : undefined;
  win = new BrowserWindow({
    width: bounds?.width ?? 1280,
    height: bounds?.height ?? 960,
    ...(bounds ? { x: bounds.x, y: bounds.y } : {}),
    ...(e2e ? { x: -4000, y: 0, focusable: false } : {}),
    minWidth: 640,
    minHeight: 480,
    show: false,
    title: t.t('app.name'),
    backgroundColor: '#f4f2ee',
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: !e2e,
    },
  });
  // The title is set by main (§4.1), not by the page.
  win.on('page-title-updated', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', (_e, d) => log.error(`renderer gone: ${d.reason} (${d.exitCode})`));

  win.once('ready-to-show', () => {
    if (!win) return;
    if (e2e) win.showInactive();
    else {
      if (saved?.maximized) win.maximize();
      win.show();
    }
  });

  let boundsTimer: ReturnType<typeof setTimeout> | undefined;
  const saveBounds = () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(rememberBounds, 500);
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('maximize', rememberBounds);
  win.on('unmaximize', rememberBounds);
  win.on('close', rememberBounds);
  win.on('closed', () => {
    win = null;
  });

  const url = process.env.ELECTRON_RENDERER_URL;
  if (dev && url) void win.loadURL(url);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

function rememberBounds(): void {
  if (!win || e2e || win.isMinimized()) return;
  // While maximized, keep the normal bounds so un-maximizing after a restart restores them.
  const b = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
  const bounds: WindowBounds = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
  store.update((s) => (s.window = bounds));
}

/** At least a corner of the title bar is on some display (monitors change between sessions). */
function isVisible(b: WindowBounds): boolean {
  return screen.getAllDisplays().some(({ workArea: w }) => {
    const x = Math.max(b.x, w.x);
    const right = Math.min(b.x + b.width, w.x + w.width);
    const top = b.y >= w.y - 8 && b.y < w.y + w.height - 32;
    return right - x >= 100 && top;
  });
}

function updateTitle(): void {
  if (!win) return;
  const app = t.t('app.name');
  const p = projects.project;
  const doc = currentHref ? projects.documentLabel(currentHref) : undefined;
  win.setTitle(!p ? app : doc ? t.t('window.titleDocument', { document: doc, project: p.name, app }) : t.t('window.title', { project: p.name, app }));
}

// ---------------------------------------------------------------- menu

async function rebuildMenu(): Promise<void> {
  const template = menuTemplate(
    { t, dev, hasProject: projects.project !== null, recent: await store.recentProjects(), language: languageState() },
    {
      newProject: () => send('command', { type: 'newProject' }),
      openRecent: (id) => void openFromMenu(id),
      closeProject: () => void closeFromMenu(),
      nextDocument: () => send('command', { type: 'nextDocument' }),
      previousDocument: () => send('command', { type: 'previousDocument' }),
      setLanguage: (s) => void setLanguage(s),
      openLogs: () => void shell.openPath(log.dir),
      about: () => void showAbout(),
      quit: () => app.quit(),
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function openFromMenu(id: string): Promise<void> {
  const r = await openProject(id);
  send('projectChanged', r);
}

async function closeFromMenu(): Promise<void> {
  await closeProject();
  send('projectChanged', null);
}

async function showAbout(): Promise<void> {
  if (!win) return;
  await dialog.showMessageBox(win, {
    type: 'info',
    title: stripAccessKey(t.t('menu.help.about')),
    message: t.t('dialog.about.message', { app: t.t('app.name'), version: app.getVersion() }),
    detail: t.t('dialog.about.detail'),
    buttons: [t.t('dialog.ok')],
  });
}

async function setLanguage(setting: string): Promise<LanguageState> {
  store.update((s) => (s.uiLanguage = setting));
  const state = languageState();
  t = createTranslator(state.locale);
  log.info(`ui language: ${setting} → ${state.locale}`);
  // No restart: main rebuilds the menu and title, the renderer re-renders (§4.1).
  await rebuildMenu();
  updateTitle();
  send('languageChanged', state);
  return state;
}

// ---------------------------------------------------------------- projects

async function openProject(id: string): Promise<Result<OpenedProject>> {
  await closeProject();
  const r = await projects.open(id);
  return afterOpen(r);
}

async function closeProject(): Promise<void> {
  await projects.close();
  currentHref = null;
  await rebuildMenu();
  updateTitle();
}

async function afterOpen(r: Result<OpenedProject>): Promise<Result<OpenedProject>> {
  currentHref = r.ok ? r.value.currentHref : null;
  await rebuildMenu();
  updateTitle();
  send('recentChanged', await store.recentProjects());
  return r;
}

// ---------------------------------------------------------------- IPC

type Handler<K extends keyof Api> = (e: IpcMainInvokeEvent, ...args: Parameters<Api[K]>) => ReturnType<Api[K]> | Awaited<ReturnType<Api[K]>>;

function handle<K extends keyof Api>(name: K, fn: Handler<K>): void {
  ipcMain.handle(channel(name), async (e, ...args: unknown[]) => {
    // Only our own window may call in.
    if (!win || e.sender !== win.webContents) throw new Error('unexpected sender');
    try {
      return await fn(e, ...(args as Parameters<Api[K]>));
    } catch (err) {
      log.error(`ipc ${name}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      throw err;
    }
  });
}

const isString = (x: unknown): x is string => typeof x === 'string';

function registerIpc(): void {
  handle('getInitialState', async () => {
    const lastId = store.state.lastProjectId;
    const state = {
      language: languageState(),
      paneSizes: store.state.paneSizes,
      recent: await store.recentProjects(),
      appVersion: app.getVersion(),
      dev,
    };
    if (!lastId || projects.project) {
      const p = projects.project;
      if (!p) return state;
      // A renderer reload: hand back the project that is already open.
      const r = await projects.open(p.id);
      return { ...state, lastProject: await afterOpen(r) };
    }
    return { ...state, lastProject: await afterOpen(await projects.open(lastId)) };
  });

  handle('choosePdf', async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, {
      title: t.t('dialog.choosePdf.title'),
      properties: ['openFile'],
      filters: [{ name: t.t('dialog.choosePdf.filter'), extensions: ['pdf'] }],
    });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });

  handle('chooseEpubFolder', async () => {
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title: t.t('dialog.chooseEpub.title'), properties: ['openDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });

  handle('createProject', async (_e, input) => {
    if (!input || !isString(input.name) || !isString(input.pdfPath) || !isString(input.epubRoot)) throw new Error('bad input');
    await closeProject();
    return afterOpen(await projects.create({ name: input.name, pdfPath: input.pdfPath, epubRoot: input.epubRoot }));
  });

  handle('openProject', async (_e, id) => {
    if (!isString(id)) throw new Error('bad id');
    return openProject(id);
  });

  handle('closeProject', () => closeProject());

  handle('removeRecent', async (_e, id) => {
    if (!isString(id)) throw new Error('bad id');
    store.removeRecent(id);
    await rebuildMenu();
    return store.recentProjects();
  });

  handle('readDocument', (_e, href) => {
    if (!isString(href)) throw new Error('bad href');
    return projects.read(href);
  });

  handle('setCurrentDocument', (_e, href) => {
    if (!isString(href)) throw new Error('bad href');
    projects.setCurrentDocument(href);
    if (projects.documentLabel(href) !== undefined) currentHref = href;
    updateTitle();
  });

  handle('setPaneSizes', (_e, sizes) => {
    const s = sanitizePaneSizes(sizes);
    if (s) store.update((st) => (st.paneSizes = s));
  });

  handle('setLanguage', (_e, setting) => {
    if (!isString(setting)) throw new Error('bad language');
    return setLanguage(setting);
  });

  handle('log', (_e, level, message) => {
    const m = `renderer: ${String(message).slice(0, 4000)}`;
    if (level === 'error') log.error(m);
    else if (level === 'warn') log.warn(m);
    else log.info(m);
  });
}

// ---------------------------------------------------------------- quit

let quitting = false;
app.on('before-quit', (e) => {
  if (quitting) return;
  // Write pending state before the process ends.
  e.preventDefault();
  quitting = true;
  store
    .flush()
    .catch((err: unknown) => log.error(`flush on quit: ${String(err)}`))
    .finally(() => {
      log.info('quit');
      app.quit();
    });
});

app.on('window-all-closed', () => app.quit());
