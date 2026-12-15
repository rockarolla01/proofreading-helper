/**
 * The single typed interface between main and renderer (ARCHITECTURE §4). The preload script exposes exactly
 * these calls as `window.epw`; the renderer has no other access to Node or the file system.
 */
import type { Erratum } from '../core/errata/errata.js';
import type { PageMap } from '../core/pagemap/pagemap.js';
import type { MessageKey } from './i18n/index.js';
import type { PdfAction, PdfView } from './pdf.js';
import type { AppSettings, ProjectSettings, ProjectSettingsPatch } from './settings.js';
import type { ViewSettings } from './view.js';

/** A failure the UI shows translated: catalog key `error.<code>` with params. */
export interface AppError {
  code: ErrorCode;
  params: Record<string, string>;
}

export type ErrorCode = Extract<MessageKey, `error.${string}`> extends `error.${infer C}` ? C : never;

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export interface ProjectSummary {
  /** The project folder: it holds `project.json`, the backups and the recovery journal (§6.5). */
  path: string;
  name: string;
  epubRoot: string;
  /** ISO time of the last open. */
  openedAt: string;
}

export interface DocumentEntry {
  /** Path relative to the EPUB root, `/`-separated. */
  href: string;
  /** From the nav document or NCX; absent when the document has no TOC entry. */
  title?: string;
  fileName: string;
  linear: boolean;
}

export interface OpenedProject {
  /**
   * The project's id (random, kept in `project.json`): calls that change the project name it, so a late call after a
   * switch is refused. A *Save as* copy gets a new one.
   */
  id: string;
  project: ProjectSummary;
  /** Absolute path of the project file (`project.json` in the project folder). */
  projectFile: string;
  bookTitle?: string;
  documents: DocumentEntry[];
  /** The document to show: the last one viewed, else the first in the spine. */
  currentHref: string;
  /** The book's scans (§9), each with its view and page map; the one shown, `null` when there is none. */
  pdfs: PdfSource[];
  currentPdfId: string | null;
  /** This project's settings (the elements Ctrl+I / Ctrl+B insert). */
  settings: ProjectSettings;
  /** The errata list (§8.1), in the order it was stored. */
  errata: Erratum[];
}

/** One scan of the book (§9): a PDF file, with its own page map and the place it was left at. */
export interface PdfSource {
  id: string;
  /** Absolute path of the PDF file. */
  path: string;
  view: PdfView;
  pageMap: PageMap;
}

/** The open project's PDF, for pdf.js's range transport (§9): its size and its first bytes. */
export interface PdfOpened {
  size: number;
  initial: Uint8Array;
}

/** How much of the PDF has been read (benchmarks and tests: the file is never read whole). */
export interface PdfReadStats {
  reads: number;
  bytesRead: number;
  size: number;
}

export interface LoadedDocument {
  href: string;
  /** Decoded text without the BOM. */
  content: string;
  bom: boolean;
  /** SHA-256 (hex) of the bytes on disk. */
  hash: string;
}

export interface DocumentRef {
  projectId: string;
  href: string;
}

export interface SaveRequest extends DocumentRef {
  /** Text without the BOM; `bom` says whether to write one. */
  content: string;
  bom: boolean;
  /** SHA-256 of the file as the renderer last saw it (`null`: it believes the file is absent). */
  expectedHash: string | null;
}

/** `conflict`: the file changed on disk since it was loaded or saved; nothing was written (§6.2 step 3). */
export type SaveOutcome = { kind: 'saved'; hash: string } | { kind: 'conflict'; diskHash: string | null };

/** An unsaved draft in the recovery journal (§6.4). */
export interface RecoverySnapshot extends DocumentRef {
  content: string;
  bom: boolean;
  /** Hash of the file the draft was based on. */
  baseHash: string | null;
}

export interface RecoveryEntry {
  href: string;
  content: string;
  bom: boolean;
  baseHash: string | null;
  /** ISO time of the snapshot. */
  savedAt: string;
  /** The file as it is on disk now, for the diff preview; `null` if it is missing or unreadable. */
  disk: { content: string; hash: string } | null;
}

/**
 * The answer to "some documents have unsaved drafts" when closing (§6.4). `save` is offered only when autosave
 * is off and some of them can be saved.
 */
export type UnsavedChoice = 'save' | 'keep' | 'discard' | 'cancel';

/** Fractions of the window height for the PDF, visual and source panes; they sum to 1. */
export type PaneSizes = [number, number, number];

export interface LanguageState {
  /** `'system'` or a locale code. */
  setting: string;
  /** The locale actually shown. */
  locale: string;
  available: { code: string; name: string }[];
}

export interface InitialState {
  language: LanguageState;
  paneSizes: PaneSizes;
  view: ViewSettings;
  settings: AppSettings;
  recent: ProjectSummary[];
  /** The last project, reopened on start; an error if it could not be opened. */
  lastProject?: Result<OpenedProject>;
  appVersion: string;
  dev: boolean;
}

export interface NewProjectInput {
  /** The project folder; created if it doesn't exist. It must not hold a project already. */
  folder: string;
  name: string;
  pdfPath: string;
  epubRoot: string;
}

/** Renderer → main calls (`ipcRenderer.invoke`). */
export interface Api {
  getInitialState(): Promise<InitialState>;
  choosePdf(): Promise<string | null>;
  chooseEpubFolder(): Promise<string | null>;
  /** The folder of a new project (a native dialog that can create one); `null`: cancelled. */
  chooseProjectFolder(): Promise<string | null>;
  createProject(input: NewProjectInput): Promise<Result<OpenedProject>>;
  /** Open the project in this folder. */
  openProject(folder: string): Promise<Result<OpenedProject>>;
  /**
   * Copy the open project to `folder` (chosen in main's *Save project as* dialog) and open it from there. Main shows
   * a failure itself; if the copy was made but could not be opened, it sends `projectChanged` too.
   */
  saveProjectAs(projectId: string, folder: string): Promise<Result<OpenedProject>>;
  closeProject(): Promise<void>;
  removeRecent(folder: string): Promise<ProjectSummary[]>;
  readDocument(href: string): Promise<Result<LoadedDocument>>;
  /** The document now shown; saved in the project so a restart comes back to it. */
  setCurrentDocument(href: string): Promise<void>;
  setPaneSizes(sizes: PaneSizes): Promise<void>;
  setLanguage(setting: string): Promise<LanguageState>;
  /** Change global view settings (§6.5); main stores them, updates the View menu and sends `viewChanged`. */
  setViewSettings(patch: Partial<ViewSettings>): Promise<ViewSettings>;
  /** Change global settings (autosave); main stores them, updates the Settings menu and sends `settingsChanged`. */
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** Change the open project's settings; main stores them and sends `projectSettingsChanged`. */
  setProjectSettings(patch: ProjectSettingsPatch): Promise<ProjectSettings | null>;
  /** The document shown has changes that are not saved (autosave off): the window title gets a `*`. */
  setUnsaved(unsaved: boolean): Promise<void>;
  /** The only write into the EPUB: through the write guard and the save pipeline (§6.1, §6.2). */
  saveDocument(req: SaveRequest): Promise<Result<SaveOutcome>>;
  /** Keep the renderer's version as a copy in the backups folder (the third choice on an external change). */
  saveDocumentCopy(req: Omit<SaveRequest, 'expectedHash'>): Promise<Result<{ path: string }>>;
  writeRecovery(snapshot: RecoverySnapshot): Promise<void>;
  discardRecovery(ref: DocumentRef): Promise<void>;
  listRecovery(projectId: string): Promise<RecoveryEntry[]>;
  /**
   * Native dialog: these documents still have drafts that are not in the EPUB. `canSave`: offer *Save* too
   * (autosave is off and some of the drafts are valid).
   */
  askUnsavedDrafts(documents: string[], canSave?: boolean): Promise<UnsavedChoice>;
  /** The renderer has saved what it could: the window may close now (answer to `closeRequested`). */
  closeWindow(): Promise<void>;
  log(level: 'info' | 'warn' | 'error', message: string): Promise<void>;
  /** Open one of the project's scans read-only (§6.1, §9). */
  openPdf(projectId: string, pdfId: string): Promise<Result<PdfOpened>>;
  /** Bytes `[begin, end)` of a scan opened with `openPdf`. */
  readPdf(projectId: string, pdfId: string, begin: number, end: number): Promise<Uint8Array>;
  /** Reads of the scan shown now (`null`: not open). */
  pdfStats(): Promise<PdfReadStats | null>;
  /** Add a scan to the open project and show it; a file already in the project is shown instead of added twice. */
  addPdf(projectId: string, path: string): Promise<Result<PdfSource>>;
  /** Take a scan out of the project (the file stays); returns the scan shown now. */
  removePdf(projectId: string, pdfId: string): Promise<{ currentPdfId: string | null } | null>;
  /** The scan shown in the PDF pane; stored in the project. */
  selectPdf(projectId: string, pdfId: string): Promise<void>;
  /** Where a scan is now; stored in the project (debounced). */
  setPdfView(projectId: string, pdfId: string, view: PdfView): Promise<void>;
  /** Store a scan's changed page map (calibration, a removed segment); returns it as stored. */
  setPageMap(projectId: string, pdfId: string, map: PageMap): Promise<PageMap>;
  /** Store the changed errata list (§8.1); returns it as stored (`null`: that project is not open). */
  setErrata(projectId: string, list: Erratum[]): Promise<Erratum[] | null>;
  /**
   * The context menu of the text and source panes: Cut, Copy, Paste and *Add to errata list* (`errata`: enabled).
   * Resolves with the command chosen that the renderer handles, or `null`.
   */
  showEditMenu(options: { errata: boolean }): Promise<'addErratum' | null>;
  /** Put plain text on the clipboard (works while the window is not focused, unlike `navigator.clipboard`). */
  writeClipboard(text: string): Promise<void>;
}

/** Main → renderer events. */
export interface Events {
  /** A menu command handled by the renderer. */
  command: MenuCommand;
  languageChanged: LanguageState;
  viewChanged: ViewSettings;
  settingsChanged: AppSettings;
  projectSettingsChanged: ProjectSettings;
  /** The project was opened or closed from the menu (`null` = closed). */
  projectChanged: Result<OpenedProject> | null;
  recentChanged: ProjectSummary[];
  /** The window is closing: save, ask about drafts, then call `closeWindow()` (or nothing, to cancel). */
  closeRequested: null;
}

/** Commands that change the project go through the renderer, so it can save its drafts first. */
export type MenuCommand =
  | { type: 'newProject' }
  // A project folder, from the recent list or *Open project…* (main has checked it holds a project).
  | { type: 'openProject'; path: string }
  // *Save project as…*: main has chosen and checked the new folder.
  | { type: 'saveProjectAs'; path: string }
  | { type: 'closeProject' }
  | { type: 'save' }
  | { type: 'saveAll' }
  | { type: 'nextDocument' }
  | { type: 'previousDocument' }
  // Editing commands of the Edit and Go menus. Their keys are handled in the renderer, layout-independently
  // (§3.3); the menu only shows them.
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'italic' }
  | { type: 'bold' }
  // Remove the mark of a possible misprint (the project's class) at the caret or in the selection.
  | { type: 'unmarkMisprint' }
  | { type: 'previousParagraph' }
  | { type: 'nextParagraph' }
  // The errata list (§8.1).
  | { type: 'addErratum' }
  | { type: 'errataList' }
  // Settings → Project settings…: the dialog with the project's files and settings.
  | { type: 'projectSettings' }
  // View → Larger / Smaller / Actual text size: the renderer applies it to the pane with the focus.
  | { type: 'scale'; step: 1 | -1 | 0 }
  // PDF commands (§9); their keys are handled in the renderer too.
  | { type: 'pdf'; action: PdfAction }
  // PDF → a scan of the list: show it.
  | { type: 'selectScan'; id: string };

/** Exposed by the preload script. */
export interface Bridge extends Api {
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void;
}

export const API_METHODS = [
  'getInitialState',
  'choosePdf',
  'chooseEpubFolder',
  'chooseProjectFolder',
  'createProject',
  'openProject',
  'saveProjectAs',
  'closeProject',
  'removeRecent',
  'readDocument',
  'setCurrentDocument',
  'setPaneSizes',
  'setLanguage',
  'setViewSettings',
  'setSettings',
  'setProjectSettings',
  'setUnsaved',
  'saveDocument',
  'saveDocumentCopy',
  'writeRecovery',
  'discardRecovery',
  'listRecovery',
  'askUnsavedDrafts',
  'closeWindow',
  'log',
  'openPdf',
  'readPdf',
  'pdfStats',
  'addPdf',
  'removePdf',
  'selectPdf',
  'setPdfView',
  'setPageMap',
  'setErrata',
  'showEditMenu',
  'writeClipboard',
] as const satisfies readonly (keyof Api)[];

// Every Api method is listed exactly once (compile-time check).
type Missing = Exclude<keyof Api, (typeof API_METHODS)[number]>;
const _allListed: Missing extends never ? true : Missing = true;
void _allListed;

export const EVENT_NAMES = ['command', 'languageChanged', 'viewChanged', 'settingsChanged', 'projectSettingsChanged', 'projectChanged', 'recentChanged', 'closeRequested'] as const satisfies readonly (keyof Events)[];

export const channel = (name: string): string => `epw:${name}`;
