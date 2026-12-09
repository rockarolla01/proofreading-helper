import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, screen, shell, type IpcMainInvokeEvent } from 'electron';
import {
  availableLocales,
  createTranslator,
  resolveLocale,
  stripAccessKey,
  type MessageKey,
  type Translator,
} from '../shared/i18n/index.js';
import { channel, type Api, type AppError, type Events, type LanguageState, type OpenedProject, type Result, type UnsavedChoice } from '../shared/ipc.js';
import { isInside, validateNewProject } from './book.js';
import { initLog } from './log.js';
import { editMenuTemplate, menuTemplate } from './menu.js';
import { ProjectService } from './projects.js';
import { samePath, sanitizePaneSizes, StateStore, type WindowBounds } from './store.js';
import { sanitizeSettings, type AppSettings, type ProjectSettings } from '../shared/settings.js';
import { sanitizeView, type ViewSettings } from '../shared/view.js';

const dev = !app.isPackaged;
/** Automated runs: an off-screen, inactive window (pdf.js and rAF are throttled for hidden windows, §10). */
const e2e = process.env.EPW_E2E === '1';

// App state and logs live in %APPDATA%\EpubProofreader (§6.5), projects in folders the person chooses; tests point
// this at a temp folder.
app.setPath('userData', process.env.EPW_USER_DATA ?? path.join(app.getPath('appData'), 'EpubProofreader'));
if (e2e) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const log = initLog(app.getPath('userData'));
const store = new StateStore(app.getPath('userData'), log);
const projects = new ProjectService(store, log);

let win: BrowserWindow | null = null;
let t: Translator = createTranslator('en');
let currentHref: string | null = null;
/** The document shown has unsaved changes (autosave off): the title starts with `*`. */
let currentUnsaved = false;
/** The renderer has saved what it could and allowed the window to close (§6.4). */
let closeAllowed = false;
/** Waiting for the renderer's answer to `closeRequested`. */
let closePending = false;
let closeTimer: ReturnType<typeof setTimeout> | undefined;
/** If the renderer never answers (hung), the window closes anyway; the recovery journal holds the drafts. */
const CLOSE_TIMEOUT_MS = 15_000;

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
  win.on('close', (e) => {
    rememberBounds();
    if (closeAllowed || !projects.project) return;
    e.preventDefault();
    requestClose();
  });
  win.on('closed', () => {
    win = null;
    clearTimeout(closeTimer);
  });
  // A crashed renderer can't answer; the journal already holds its drafts.
  win.webContents.on('render-process-gone', () => {
    if (closePending) allowClose();
  });

  const url = process.env.ELECTRON_RENDERER_URL;
  if (dev && url) void win.loadURL(url);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

/** Ask the renderer to save its drafts; it answers with `closeWindow()` (or not at all, to cancel). */
function requestClose(): void {
  if (!win) return;
  if (win.webContents.isCrashed()) return allowClose();
  if (closePending) return;
  closePending = true;
  send('closeRequested', null);
  armCloseTimer();
}

function armCloseTimer(): void {
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    log.warn('close: the renderer did not answer, closing anyway');
    allowClose();
  }, CLOSE_TIMEOUT_MS);
}

function allowClose(): void {
  clearTimeout(closeTimer);
  closePending = false;
  closeAllowed = true;
  win?.close();
}

async function askUnsavedDrafts(documents: string[], canSave: boolean): Promise<UnsavedChoice> {
  if (!win) return 'keep';
  // The person is deciding: no time-out while the dialog is open.
  clearTimeout(closeTimer);
  const shown = documents.slice(0, 15);
  const more = documents.length - shown.length;
  const list = [...shown, ...(more > 0 ? [t.t('dialog.unsaved.more', { count: more })] : []), ''];
  // With autosave off the drafts are usually just not saved yet: *Save* comes first.
  const choices: UnsavedChoice[] = canSave ? ['save', 'keep', 'discard', 'cancel'] : ['keep', 'discard', 'cancel'];
  const label: Record<UnsavedChoice, string> = {
    save: t.t('dialog.unsaved.save'),
    keep: t.t('dialog.unsaved.keep'),
    discard: t.t('dialog.unsaved.discard'),
    cancel: t.t('dialog.cancel'),
  };
  const r = await dialog.showMessageBox(win, {
    type: 'warning',
    title: t.t('app.name'),
    message: canSave ? t.t('dialog.unsavedChanges.message', { count: documents.length }) : t.t('dialog.unsaved.message', { count: documents.length }),
    detail: [...list, canSave ? t.t('dialog.unsavedChanges.detail') : t.t('dialog.unsaved.detail')].join('\n'),
    buttons: choices.map((c) => label[c]),
    defaultId: 0,
    cancelId: choices.length - 1,
    noLink: true,
  });
  const choice: UnsavedChoice = choices[r.response] ?? 'cancel';
  log.info(`unsaved drafts (${documents.length}): ${choice}`);
  if (closePending) {
    if (choice === 'cancel') closePending = false;
    else armCloseTimer();
  }
  return choice;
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
  const title = !p ? app : doc ? t.t('window.titleDocument', { document: doc, project: p.name, app }) : t.t('window.title', { project: p.name, app });
  win.setTitle(p && currentUnsaved ? t.t('window.unsaved', { title }) : title);
}

// ---------------------------------------------------------------- menu

async function rebuildMenu(): Promise<void> {
  const template = menuTemplate(
    {
      t,
      dev,
      hasProject: projects.project !== null,
      recent: await store.recentProjects(),
      language: languageState(),
      view: store.state.view,
      settings: store.state.settings,
      projectSettings: projects.project?.settings ?? null,
      scans: projects.project?.pdfs.map((s) => ({ id: s.id, name: path.basename(s.path) })) ?? [],
      currentScanId: projects.project?.currentPdfId ?? null,
    },
    {
      newProject: () => send('command', { type: 'newProject' }),
      // Through the renderer, so it saves its drafts first.
      openProject: () => void chooseProjectToOpen(),
      openRecent: (folder) => send('command', { type: 'openProject', path: folder }),
      saveProjectAs: () => void chooseSaveAsFolder(),
      closeProject: () => send('command', { type: 'closeProject' }),
      save: () => send('command', { type: 'save' }),
      saveAll: () => send('command', { type: 'saveAll' }),
      nextDocument: () => send('command', { type: 'nextDocument' }),
      previousDocument: () => send('command', { type: 'previousDocument' }),
      command: (c) => send('command', c),
      toggleView: (key) => void setView({ [key]: !store.state.view[key] }),
      toggleLayout: () => void setView({ layout: store.state.view.layout === 'single' ? 'multi' : 'single' }),
      // The renderer knows which pane has the focus (text or source).
      scale: (step) => send('command', { type: 'scale', step }),
      setLanguage: (s) => void setLanguage(s),
      setSettings: (patch) => void setSettings(patch),
      setProjectSettings: (patch) => void setProjectSettings(patch),
      openLogs: () => void shell.openPath(log.dir),
      about: () => void showAbout(),
      quit: () => app.quit(),
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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

/** View settings (§8): stored globally, shown in the View menu, sent to the renderer. */
async function setView(patch: Partial<ViewSettings>): Promise<ViewSettings> {
  const view = sanitizeView(patch, store.state.view);
  store.update((s) => (s.view = view));
  await rebuildMenu();
  send('viewChanged', view);
  return view;
}

/** Global settings: stored in app-state.json, shown in the Settings menu, sent to the renderer. */
async function setSettings(patch: unknown): Promise<AppSettings> {
  const settings = sanitizeSettings(patch, store.state.settings);
  store.update((s) => (s.settings = settings));
  log.info(`settings: ${JSON.stringify(settings)}`);
  await rebuildMenu();
  send('settingsChanged', settings);
  return settings;
}

/** The open project's settings: stored in its project file. */
async function setProjectSettings(patch: unknown): Promise<ProjectSettings | null> {
  const settings = projects.setSettings(patch);
  if (!settings) return null;
  await rebuildMenu();
  send('projectSettingsChanged', settings);
  return settings;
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

async function openProject(folder: string): Promise<Result<OpenedProject>> {
  await closeProject();
  const r = await projects.open(folder);
  return afterOpen(r);
}

function errorMessage(e: AppError): string {
  return t.t(`error.${e.code}` as MessageKey, e.params);
}

async function showError(message: string): Promise<void> {
  if (!win) return;
  await dialog.showMessageBox(win, { type: 'error', title: t.t('app.name'), message, buttons: [t.t('dialog.ok')], noLink: true });
}

/** A native folder dialog; `create`: the person may make a new folder in it. */
async function chooseFolder(title: string, create: boolean): Promise<string | null> {
  if (!win) return null;
  const r = await dialog.showOpenDialog(win, { title, properties: create ? ['openDirectory', 'createDirectory', 'promptToCreate'] : ['openDirectory'] });
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

/** File → Open project…: a folder that holds a project, opened through the renderer (it saves its drafts first). */
async function chooseProjectToOpen(): Promise<void> {
  const folder = await chooseFolder(t.t('dialog.chooseProject.open'), false);
  if (!folder) return;
  if (!(await store.hasProject(folder))) return showError(t.t('dialog.chooseProject.notProject'));
  send('command', { type: 'openProject', path: folder });
}

/** File → Save project as…: a new folder, checked here, then saved through the renderer (it saves its drafts first). */
async function chooseSaveAsFolder(): Promise<void> {
  const p = projects.project;
  const current = projects.folder;
  if (!p || !current) return;
  const folder = await chooseFolder(t.t('dialog.chooseProject.saveAs'), true);
  if (!folder) return;
  if (isInside(p.epubRoot, folder)) return showError(errorMessage({ code: 'project/folder-in-epub', params: { path: folder } }));
  if (samePath(path.resolve(folder), current) || (await store.hasProject(folder))) return showError(t.t('dialog.chooseProject.exists'));
  send('command', { type: 'saveProjectAs', path: folder });
}

async function closeProject(): Promise<void> {
  await projects.close();
  currentHref = null;
  currentUnsaved = false;
  await rebuildMenu();
  updateTitle();
}

async function afterOpen(r: Result<OpenedProject>): Promise<Result<OpenedProject>> {
  currentHref = r.ok ? r.value.currentHref : null;
  currentUnsaved = false;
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
    const last = store.state.lastProject;
    const state = {
      language: languageState(),
      paneSizes: store.state.paneSizes,
      view: store.state.view,
      settings: store.state.settings,
      recent: await store.recentProjects(),
      appVersion: app.getVersion(),
      dev,
    };
    const open = projects.folder;
    if (!last || open) {
      if (!open) return state;
      // A renderer reload: hand back the project that is already open.
      await projects.close();
      return { ...state, lastProject: await afterOpen(await projects.open(open)) };
    }
    return { ...state, lastProject: await afterOpen(await projects.open(last)) };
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

  handle('chooseProjectFolder', () => chooseFolder(t.t('dialog.chooseProject.new'), true));

  handle('createProject', async (_e, input) => {
    if (!input || !isString(input.folder) || !isString(input.name) || !isString(input.pdfPath) || !isString(input.epubRoot)) throw new Error('bad input');
    const v = { folder: input.folder, name: input.name, pdfPath: input.pdfPath, epubRoot: input.epubRoot };
    // Validate first: a mistake in the dialog must not close the open project.
    const checked = await validateNewProject(v);
    if (!checked.ok) return checked;
    if (await store.hasProject(checked.value.folder)) return { ok: false, error: { code: 'project/exists', params: { path: checked.value.folder } } };
    await closeProject();
    return afterOpen(await projects.create(v));
  });

  handle('openProject', async (_e, folder) => {
    if (!isString(folder)) throw new Error('bad folder');
    return openProject(folder);
  });

  handle('saveProjectAs', async (_e, projectId, folder) => {
    if (!isString(projectId) || !isString(folder)) throw new Error('bad folder');
    const r = await projects.saveAs(projectId, folder);
    if (r.ok) return afterOpen(r);
    await showError(`${t.t('dialog.saveAs.failed')}\n\n${errorMessage(r.error)}`);
    // The copy was made but could not be opened: the old project is closed too.
    if (!projects.project) send('projectChanged', await afterOpen(r));
    return r;
  });

  handle('closeProject', () => closeProject());

  handle('removeRecent', async (_e, folder) => {
    if (!isString(folder)) throw new Error('bad folder');
    store.removeRecent(folder);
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

  handle('setViewSettings', (_e, patch) => setView(patch));

  handle('setSettings', (_e, patch) => setSettings(patch));

  handle('setProjectSettings', (_e, patch) => setProjectSettings(patch));

  handle('setUnsaved', (_e, unsaved) => {
    if (typeof unsaved !== 'boolean') throw new Error('bad flag');
    if (unsaved === currentUnsaved) return;
    currentUnsaved = unsaved;
    updateTitle();
  });

  handle('setLanguage', (_e, setting) => {
    if (!isString(setting)) throw new Error('bad language');
    return setLanguage(setting);
  });

  handle('saveDocument', (_e, req) => {
    if (!req || !isString(req.projectId) || !isString(req.href) || !isString(req.content) || typeof req.bom !== 'boolean' || !(req.expectedHash === null || isString(req.expectedHash))) {
      throw new Error('bad save request');
    }
    return projects.save({ projectId: req.projectId, href: req.href, content: req.content, bom: req.bom, expectedHash: req.expectedHash });
  });

  handle('saveDocumentCopy', (_e, req) => {
    if (!req || !isString(req.projectId) || !isString(req.href) || !isString(req.content) || typeof req.bom !== 'boolean') throw new Error('bad copy request');
    return projects.saveCopy({ projectId: req.projectId, href: req.href, content: req.content, bom: req.bom });
  });

  handle('writeRecovery', (_e, s) => {
    if (!s || !isString(s.projectId) || !isString(s.href) || !isString(s.content) || typeof s.bom !== 'boolean' || !(s.baseHash === null || isString(s.baseHash))) {
      throw new Error('bad snapshot');
    }
    return projects.writeRecovery(s.projectId, s.href, s.content, s.bom, s.baseHash);
  });

  handle('discardRecovery', (_e, ref) => {
    if (!ref || !isString(ref.projectId) || !isString(ref.href)) throw new Error('bad ref');
    return projects.discardRecovery(ref.projectId, ref.href);
  });

  handle('listRecovery', (_e, projectId) => {
    if (!isString(projectId)) throw new Error('bad id');
    return projects.listRecovery(projectId);
  });

  handle('askUnsavedDrafts', (_e, documents, canSave) => {
    if (!Array.isArray(documents) || !documents.every(isString)) throw new Error('bad list');
    return askUnsavedDrafts(documents, canSave === true);
  });

  handle('closeWindow', () => {
    allowClose();
  });

  handle('openPdf', (_e, projectId, pdfId) => {
    if (!isString(projectId) || !isString(pdfId)) throw new Error('bad id');
    return projects.openPdf(projectId, pdfId);
  });

  handle('readPdf', (_e, projectId, pdfId, begin, end) => {
    if (!isString(projectId) || !isString(pdfId) || typeof begin !== 'number' || typeof end !== 'number') throw new Error('bad range');
    return projects.readPdf(projectId, pdfId, begin, end);
  });

  handle('pdfStats', () => projects.pdfStats());

  // Adding, removing or choosing a scan changes the PDF menu's list of scans.
  handle('addPdf', async (_e, projectId, file) => {
    if (!isString(projectId) || !isString(file)) throw new Error('bad scan');
    const r = await projects.addPdf(projectId, file);
    if (r.ok) await rebuildMenu();
    return r;
  });

  handle('removePdf', async (_e, projectId, pdfId) => {
    if (!isString(projectId) || !isString(pdfId)) throw new Error('bad id');
    const r = await projects.removePdf(projectId, pdfId);
    if (r) await rebuildMenu();
    return r;
  });

  handle('selectPdf', async (_e, projectId, pdfId) => {
    if (!isString(projectId) || !isString(pdfId)) throw new Error('bad id');
    projects.selectPdf(projectId, pdfId);
    await rebuildMenu();
  });

  handle('setPdfView', (_e, projectId, pdfId, view) => {
    if (!isString(projectId) || !isString(pdfId)) throw new Error('bad id');
    projects.setPdfView(projectId, pdfId, view);
  });

  handle('setPageMap', (_e, projectId, pdfId, map) => {
    if (!isString(projectId) || !isString(pdfId)) throw new Error('bad id');
    const stored = projects.setPageMap(projectId, pdfId, map);
    if (!stored) throw new Error('no such project open');
    return stored;
  });

  handle('setErrata', (_e, projectId, list) => {
    if (!isString(projectId)) throw new Error('bad id');
    return projects.setErrata(projectId, list);
  });

  handle('showEditMenu', (_e, options) => {
    if (!win) return null;
    const w = win;
    return new Promise<'addErratum' | null>((resolve) => {
      let chosen: 'addErratum' | null = null;
      const menu = Menu.buildFromTemplate(editMenuTemplate(t, options?.errata === true && projects.project !== null, () => (chosen = 'addErratum')));
      // `click` runs before the menu reports it closed.
      menu.popup({ window: w, callback: () => resolve(chosen) });
    });
  });

  handle('writeClipboard', (_e, text) => {
    if (!isString(text)) throw new Error('bad text');
    clipboard.writeText(text);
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
  // The window closes first: the renderer saves its drafts, then closes it, and the quit continues
  // from `window-all-closed`.
  if (win && !closeAllowed && projects.project) {
    e.preventDefault();
    requestClose();
    return;
  }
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
