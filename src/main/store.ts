import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { sanitizeErrata, type Erratum } from '../core/errata/errata.js';
import { DEFAULT_ANCHOR_PATTERN, sanitizePageMap, type PageMap } from '../core/pagemap/pagemap.js';
import type { LogicalPosition } from '../core/position/position.js';
import type { PaneSizes, PdfSource, ProjectSummary } from '../shared/ipc.js';
import { DEFAULT_PDF_VIEW, sanitizePdfView } from '../shared/pdf.js';
import { DEFAULT_PROJECT_SETTINGS, DEFAULT_SETTINGS, sanitizeProjectSettings, sanitizeSettings, type AppSettings, type ProjectSettings } from '../shared/settings.js';
import { DEFAULT_VIEW, sanitizeView, type ViewSettings } from '../shared/view.js';
import { Debouncer, writeJsonAtomic } from './atomic.js';

/**
 * State files (ARCHITECTURE §6.5): `app-state.json` in the app data folder, and `project.json` in each project's
 * own folder, which the person chooses. Written atomically, debounced 1 s, each with a schema version.
 */

/** 2: projects are folders (`lastProject`, `recentProjects` are their paths). */
export const APP_STATE_VERSION = 2;
/** 3: the project is its folder (`project.json` in it). */
export const PROJECT_VERSION = 3;
/** The project file in a project folder. */
export const PROJECT_FILE = 'project.json';
export const MAX_RECENT = 10;
export const DEFAULT_PANE_SIZES: PaneSizes = [0.45, 0.3, 0.25];

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface AppState {
  schemaVersion: number;
  window?: WindowBounds;
  /** Global: the preferred layout, not per project. */
  paneSizes: PaneSizes;
  /** The folder of the project open at exit, reopened on start. */
  lastProject?: string;
  /** Project folders, most recent first. */
  recentProjects: string[];
  /** `'system'` or a locale code (§4.1). */
  uiLanguage: string;
  /** Global view settings of the text pane (§8). */
  view: ViewSettings;
  /** Global settings (the Settings menu): autosave. */
  settings: AppSettings;
}

/** `project.json`. The project is found by its folder; `id` only tells two openings or copies apart. */
export interface ProjectFile {
  schemaVersion: number;
  /** Random; IPC calls that change the project name it (`OpenedProject.id`). A *Save as* copy gets a new one. */
  id: string;
  name: string;
  epubRoot: string;
  createdAt: string;
  openedAt: string;
  /** The book's scans, in the order they were added; each has its own page map and view. */
  pdfs: PdfSource[];
  /** The scan shown in the PDF pane; `null` when the project has none. */
  currentPdfId: string | null;
  /** Settings of this book's markup (the Settings menu): the elements Ctrl+I / Ctrl+B insert. */
  settings: ProjectSettings;
  epubView: { position: LogicalPosition | null; scrollTopFraction: number };
  bookmarks: unknown[];
  /** The errata list (§8.1). */
  errata: Erratum[];
}

export class StoreError extends Error {
  constructor(
    readonly code: 'not-found' | 'unreadable' | 'exists',
    message: string,
  ) {
    super(message);
  }
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export function defaultAppState(): AppState {
  return { schemaVersion: APP_STATE_VERSION, paneSizes: [...DEFAULT_PANE_SIZES], recentProjects: [], uiLanguage: 'system', view: { ...DEFAULT_VIEW }, settings: { ...DEFAULT_SETTINGS } };
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const str = (x: unknown): x is string => typeof x === 'string';

/** The same file, as Windows compares paths (case-insensitive there). */
export const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
/** A key for a folder: absolute, compared the way the platform compares paths. */
const folderKey = (dir: string) => (process.platform === 'win32' ? path.resolve(dir).toLowerCase() : path.resolve(dir));

/** Valid pane sizes: three positive fractions; normalized to sum to 1. */
export function sanitizePaneSizes(x: unknown): PaneSizes | undefined {
  if (!Array.isArray(x) || x.length !== 3 || !x.every((v) => finite(v) && v > 0)) return undefined;
  const sum = x.reduce((a: number, b: number) => a + b, 0);
  return x.map((v: number) => v / sum) as PaneSizes;
}

function sanitizeAppState(raw: unknown): AppState {
  const s = defaultAppState();
  if (!isObject(raw)) return s;
  const w = raw.window;
  if (isObject(w) && finite(w.x) && finite(w.y) && finite(w.width) && finite(w.height) && w.width > 0 && w.height > 0) {
    s.window = { x: w.x, y: w.y, width: w.width, height: w.height, maximized: w.maximized === true };
  }
  s.paneSizes = sanitizePaneSizes(raw.paneSizes) ?? s.paneSizes;
  if (str(raw.lastProject) && raw.lastProject) s.lastProject = raw.lastProject;
  if (Array.isArray(raw.recentProjects)) {
    for (const d of raw.recentProjects) if (str(d) && d && !s.recentProjects.some((x) => samePath(x, d))) s.recentProjects.push(d);
    s.recentProjects = s.recentProjects.slice(0, MAX_RECENT);
  }
  if (str(raw.uiLanguage)) s.uiLanguage = raw.uiLanguage;
  s.view = sanitizeView(raw.view);
  s.settings = sanitizeSettings(raw.settings);
  return s;
}

const PDF_ID = /^[a-z0-9-]{1,64}$/;
const PROJECT_ID = PDF_ID;

/** A scan as stored; `null` when it has no id or path. */
function sanitizePdfSource(raw: unknown): PdfSource | null {
  if (!isObject(raw) || !str(raw.id) || !PDF_ID.test(raw.id) || !str(raw.path) || !raw.path) return null;
  return { id: raw.id, path: raw.path, view: sanitizePdfView(raw.view), pageMap: sanitizePageMap(raw.pageMap) };
}

export function newPdfSource(pdfPath: string): PdfSource {
  return { id: randomUUID(), path: pdfPath, view: { ...DEFAULT_PDF_VIEW }, pageMap: emptyPageMap() };
}

const emptyPageMap = (): PageMap => ({ anchorPattern: DEFAULT_ANCHOR_PATTERN, segments: [] });

function sanitizeProject(raw: unknown, file: string): ProjectFile {
  if (!isObject(raw) || !str(raw.name) || !str(raw.epubRoot)) {
    throw new StoreError('unreadable', `${file}: missing name or paths`);
  }
  const now = new Date().toISOString();
  const p = newProjectFile({ name: raw.name, epubRoot: raw.epubRoot, pdfs: [] }, now);
  if (str(raw.id) && PROJECT_ID.test(raw.id)) p.id = raw.id;
  p.createdAt = str(raw.createdAt) ? raw.createdAt : now;
  p.openedAt = str(raw.openedAt) ? raw.openedAt : p.createdAt;
  if (Array.isArray(raw.pdfs)) {
    for (const s of raw.pdfs.map(sanitizePdfSource)) if (s && !p.pdfs.some((x) => x.id === s.id)) p.pdfs.push(s);
  }
  p.currentPdfId = str(raw.currentPdfId) && p.pdfs.some((s) => s.id === raw.currentPdfId) ? raw.currentPdfId : (p.pdfs[0]?.id ?? null);
  p.settings = sanitizeProjectSettings(raw.settings);
  if (isObject(raw.epubView)) {
    const pos = raw.epubView.position;
    if (isObject(pos) && str(pos.href) && finite(pos.blockIndex) && finite(pos.offset)) {
      p.epubView.position = pos as unknown as LogicalPosition;
    }
    if (finite(raw.epubView.scrollTopFraction)) p.epubView.scrollTopFraction = raw.epubView.scrollTopFraction;
  }
  if (Array.isArray(raw.bookmarks)) p.bookmarks = raw.bookmarks;
  p.errata = sanitizeErrata(raw.errata);
  return p;
}

export function newProjectFile(input: { name: string; epubRoot: string; pdfs: PdfSource[] }, now: string): ProjectFile {
  return {
    schemaVersion: PROJECT_VERSION,
    id: randomUUID(),
    name: input.name,
    epubRoot: input.epubRoot,
    createdAt: now,
    openedAt: now,
    pdfs: input.pdfs,
    currentPdfId: input.pdfs[0]?.id ?? null,
    settings: structuredClone(DEFAULT_PROJECT_SETTINGS),
    epubView: { position: null, scrollTopFraction: 0 },
    bookmarks: [],
    errata: [],
  };
}

export function summary(dir: string, p: ProjectFile): ProjectSummary {
  return { path: dir, name: p.name, epubRoot: p.epubRoot, openedAt: p.openedAt };
}

/** `project.json` of a project folder. */
export const projectFilePath = (dir: string) => path.join(dir, PROJECT_FILE);

export class StateStore {
  private app: AppState = defaultAppState();
  /** Set when app-state.json was written by a newer version: we never overwrite it. */
  private appReadOnly = false;
  private readonly appWriter: Debouncer;
  /** Pending project writes, by folder (`folderKey`). */
  private readonly projectWriters = new Map<string, { file: ProjectFile; writer: Debouncer }>();

  constructor(
    /** The app data folder: `app-state.json` (and the logs). */
    readonly dir: string,
    private readonly log: Logger,
    private readonly debounceMs = 1000,
  ) {
    this.appWriter = new Debouncer(() => this.writeApp(), debounceMs, (e) => this.log.error(`app-state.json: ${String(e)}`));
  }

  get appStatePath(): string {
    return path.join(this.dir, 'app-state.json');
  }

  async load(): Promise<AppState> {
    const raw = await this.readJson(this.appStatePath);
    if (raw === undefined) {
      this.app = defaultAppState();
    } else if (isObject(raw) && finite(raw.schemaVersion) && raw.schemaVersion > APP_STATE_VERSION) {
      this.log.warn(`app-state.json has schema version ${raw.schemaVersion}; using defaults and not overwriting it`);
      this.appReadOnly = true;
      this.app = defaultAppState();
    } else {
      this.app = sanitizeAppState(raw);
    }
    return this.state;
  }

  get state(): AppState {
    return structuredClone(this.app);
  }

  update(fn: (s: AppState) => void): void {
    fn(this.app);
    this.app.paneSizes = sanitizePaneSizes(this.app.paneSizes) ?? [...DEFAULT_PANE_SIZES];
    this.appWriter.schedule();
  }

  /** The project in folder `dir`. */
  async readProject(dir: string): Promise<ProjectFile> {
    const cached = this.projectWriters.get(folderKey(dir));
    if (cached) return structuredClone(cached.file);
    const file = projectFilePath(dir);
    const raw = await this.readJson(file);
    if (raw === undefined) throw new StoreError('not-found', `${file} not found`);
    if (isObject(raw) && finite(raw.schemaVersion) && raw.schemaVersion > PROJECT_VERSION) {
      throw new StoreError('unreadable', `${file} has schema version ${raw.schemaVersion}`);
    }
    return sanitizeProject(raw, file);
  }

  /** Whether folder `dir` holds a project. */
  async hasProject(dir: string): Promise<boolean> {
    if (this.projectWriters.has(folderKey(dir))) return true;
    return (await fs.stat(projectFilePath(dir)).catch(() => null))?.isFile() === true;
  }

  /** A new project in folder `dir` (created if needed). A folder that already holds a project is refused. */
  async createProject(dir: string, input: { name: string; pdfPath: string; epubRoot: string }): Promise<ProjectFile> {
    const file = newProjectFile({ name: input.name, epubRoot: input.epubRoot, pdfs: [newPdfSource(input.pdfPath)] }, new Date().toISOString());
    await this.writeNewProject(dir, file);
    return structuredClone(file);
  }

  /** Write `file` as the project of folder `dir` now (Save as, a new project). Refused if `dir` holds a project. */
  async writeNewProject(dir: string, file: ProjectFile): Promise<void> {
    if (await this.hasProject(dir)) throw new StoreError('exists', `${projectFilePath(dir)} exists`);
    await fs.mkdir(dir, { recursive: true });
    this.writeProject(dir, file);
    await this.flushProject(dir);
  }

  /** Schedule a write of the project of folder `dir` (debounced). */
  writeProject(dir: string, file: ProjectFile): void {
    const key = folderKey(dir);
    let entry = this.projectWriters.get(key);
    if (!entry) {
      const target = projectFilePath(dir);
      const writer = new Debouncer(
        () => writeJsonAtomic(target, this.projectWriters.get(key)!.file),
        this.debounceMs,
        (e) => this.log.error(`${target}: ${String(e)}`),
      );
      entry = { file, writer };
      this.projectWriters.set(key, entry);
    }
    entry.file = structuredClone(file);
    entry.writer.schedule();
  }

  /** Write the project of folder `dir` now if a write is pending. */
  async flushProject(dir: string): Promise<void> {
    await this.projectWriters.get(folderKey(dir))?.writer.flush();
  }

  /** Recent projects that can still be read, most recent first. */
  async recentProjects(): Promise<ProjectSummary[]> {
    const out: ProjectSummary[] = [];
    for (const dir of this.app.recentProjects) {
      try {
        out.push(summary(dir, await this.readProject(dir)));
      } catch (e) {
        this.log.warn(`recent project ${dir} skipped: ${String(e)}`);
      }
    }
    return out;
  }

  markOpened(dir: string): void {
    this.update((s) => {
      s.lastProject = dir;
      s.recentProjects = [dir, ...s.recentProjects.filter((x) => !samePath(x, dir))].slice(0, MAX_RECENT);
    });
  }

  removeRecent(dir: string): void {
    this.update((s) => {
      s.recentProjects = s.recentProjects.filter((x) => !samePath(x, dir));
      if (s.lastProject !== undefined && samePath(s.lastProject, dir)) delete s.lastProject;
    });
  }

  async flush(): Promise<void> {
    await Promise.all([this.appWriter.flush(), ...[...this.projectWriters.values()].map((e) => e.writer.flush())]);
  }

  private async writeApp(): Promise<void> {
    if (this.appReadOnly) return;
    await writeJsonAtomic(this.appStatePath, this.app);
  }

  /** `undefined` when the file does not exist. A corrupt file is moved aside (kept for inspection). */
  private async readJson(file: string): Promise<unknown> {
    let text: string;
    try {
      text = await fs.readFile(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
    try {
      return JSON.parse(text) as unknown;
    } catch (e) {
      const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      this.log.error(`${file} is not valid JSON (${String(e)}); moved to ${aside}`);
      await fs.rename(file, aside).catch(() => undefined);
      return undefined;
    }
  }
}
