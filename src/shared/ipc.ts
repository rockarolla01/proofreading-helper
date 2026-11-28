/**
 * The single typed interface between main and renderer (ARCHITECTURE §4). The preload script exposes exactly
 * these calls as `window.epw`; the renderer has no other access to Node or the file system.
 */
import type { MessageKey } from './i18n/index.js';

/** A failure the UI shows translated: catalog key `error.<code>` with params. */
export interface AppError {
  code: ErrorCode;
  params: Record<string, string>;
}

export type ErrorCode = Extract<MessageKey, `error.${string}`> extends `error.${infer C}` ? C : never;

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export interface ProjectSummary {
  id: string;
  name: string;
  pdfPath: string;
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
  project: ProjectSummary;
  bookTitle?: string;
  documents: DocumentEntry[];
  /** The document to show: the last one viewed, else the first in the spine. */
  currentHref: string;
}

export interface LoadedDocument {
  href: string;
  /** Decoded text without the BOM. */
  content: string;
  bom: boolean;
  /** SHA-256 (hex) of the bytes on disk. */
  hash: string;
}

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
  recent: ProjectSummary[];
  /** The last project, reopened on start; an error if it could not be opened. */
  lastProject?: Result<OpenedProject>;
  appVersion: string;
  dev: boolean;
}

export interface NewProjectInput {
  name: string;
  pdfPath: string;
  epubRoot: string;
}

/** Renderer → main calls (`ipcRenderer.invoke`). */
export interface Api {
  getInitialState(): Promise<InitialState>;
  choosePdf(): Promise<string | null>;
  chooseEpubFolder(): Promise<string | null>;
  createProject(input: NewProjectInput): Promise<Result<OpenedProject>>;
  openProject(id: string): Promise<Result<OpenedProject>>;
  closeProject(): Promise<void>;
  removeRecent(id: string): Promise<ProjectSummary[]>;
  readDocument(href: string): Promise<Result<LoadedDocument>>;
  /** The document now shown; saved in the project so a restart comes back to it. */
  setCurrentDocument(href: string): Promise<void>;
  setPaneSizes(sizes: PaneSizes): Promise<void>;
  setLanguage(setting: string): Promise<LanguageState>;
  log(level: 'info' | 'warn' | 'error', message: string): Promise<void>;
}

/** Main → renderer events. */
export interface Events {
  /** A menu command handled by the renderer. */
  command: MenuCommand;
  languageChanged: LanguageState;
  /** The project was opened or closed from the menu (`null` = closed). */
  projectChanged: Result<OpenedProject> | null;
  recentChanged: ProjectSummary[];
}

export type MenuCommand = { type: 'newProject' } | { type: 'nextDocument' } | { type: 'previousDocument' };

/** Exposed by the preload script. */
export interface Bridge extends Api {
  on<K extends keyof Events>(event: K, listener: (payload: Events[K]) => void): () => void;
}

export const API_METHODS = [
  'getInitialState',
  'choosePdf',
  'chooseEpubFolder',
  'createProject',
  'openProject',
  'closeProject',
  'removeRecent',
  'readDocument',
  'setCurrentDocument',
  'setPaneSizes',
  'setLanguage',
  'log',
] as const satisfies readonly (keyof Api)[];

// Every Api method is listed exactly once (compile-time check).
type Missing = Exclude<keyof Api, (typeof API_METHODS)[number]>;
const _allListed: Missing extends never ? true : Missing = true;
void _allListed;

export const EVENT_NAMES = ['command', 'languageChanged', 'projectChanged', 'recentChanged'] as const satisfies readonly (keyof Events)[];

export const channel = (name: string): string => `epw:${name}`;
