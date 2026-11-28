import type { LoadedDocument, NewProjectInput, OpenedProject, RecoveryEntry, Result, SaveOutcome, SaveRequest } from '../shared/ipc.js';
import { fail, openBook, readDocument, validateNewProject, type Book } from './book.js';
import { EpubFiles, type EpubFilesOptions } from './epub-fs.js';
import { StoreError, summary, type Logger, type ProjectFile, type StateStore } from './store.js';

/** The open project and the operations on it. No Electron here, so it is tested directly. */
export class ProjectService {
  private current: { file: ProjectFile; book: Book; files: EpubFiles } | null = null;

  constructor(
    private readonly store: StateStore,
    private readonly log: Logger,
    /** For tests: retry timing, a failing rename, the clock. */
    private readonly fileOptions: Pick<EpubFilesOptions, 'atomic' | 'now'> = {},
  ) {}

  get project(): ProjectFile | null {
    return this.current ? structuredClone(this.current.file) : null;
  }

  get documents() {
    return this.current?.book.documents ?? [];
  }

  async create(input: NewProjectInput): Promise<Result<OpenedProject>> {
    const v = await validateNewProject(input);
    if (!v.ok) return v;
    // Check the EPUB package before the project is stored.
    const book = await openBook(v.value.epubRoot);
    if (!book.ok) return book;
    const file = await this.store.createProject(v.value);
    this.log.info(`project created: ${file.id} "${file.name}" pdf=${file.pdfPath} epub=${file.epubRoot}`);
    return this.activate(file, book.value);
  }

  async open(id: string): Promise<Result<OpenedProject>> {
    let file: ProjectFile;
    try {
      file = await this.store.readProject(id);
    } catch (e) {
      this.log.warn(`open project ${id}: ${String(e)}`);
      return fail(e instanceof StoreError && e.code === 'not-found' ? 'project/not-found' : 'io', { detail: String(e) });
    }
    const book = await openBook(file.epubRoot);
    if (!book.ok) {
      this.log.warn(`open project ${id}: ${book.error.code} ${JSON.stringify(book.error.params)}`);
      return book;
    }
    return this.activate(file, book.value);
  }

  async close(): Promise<void> {
    if (!this.current) return;
    const id = this.current.file.id;
    this.current = null;
    await this.store.flushProject(id);
    this.store.update((s) => {
      delete s.lastProjectId;
    });
    this.log.info(`project closed: ${id}`);
  }

  async read(href: string): Promise<Result<LoadedDocument>> {
    if (!this.current) return fail('project/no-project');
    const r = await readDocument(this.current.book, href);
    if (!r.ok) this.log.warn(`read ${href}: ${r.error.code}`);
    return r;
  }

  /** Remember the document shown (§6.5 `epubView`); a restart comes back to it. */
  setCurrentDocument(href: string): void {
    const c = this.current;
    if (!c || !c.book.documents.some((d) => d.href === href)) return;
    if (c.file.epubView.position?.href === href) return;
    c.file.epubView = { position: { href, blockIndex: 0, offset: 0, affinity: 'after' }, scrollTopFraction: 0 };
    this.store.writeProject(c.file);
  }

  /** Title of a document for the window title: its TOC title, else its file name. */
  documentLabel(href: string): string | undefined {
    const d = this.current?.book.documents.find((x) => x.href === href);
    return d ? (d.title ?? d.fileName) : undefined;
  }

  /** The open project's files, if `projectId` is still the open project (a late call after a switch is refused). */
  private filesOf(projectId: string): EpubFiles | null {
    return this.current && this.current.file.id === projectId ? this.current.files : null;
  }

  async save(req: SaveRequest): Promise<Result<SaveOutcome>> {
    const f = this.filesOf(req.projectId);
    if (!f) return fail('project/no-project');
    return f.save(req.href, req.content, req.bom, req.expectedHash);
  }

  async saveCopy(req: Omit<SaveRequest, 'expectedHash'>): Promise<Result<{ path: string }>> {
    const f = this.filesOf(req.projectId);
    if (!f) return fail('project/no-project');
    return f.saveCopy(req.href, req.content, req.bom);
  }

  async writeRecovery(projectId: string, href: string, content: string, bom: boolean, baseHash: string | null): Promise<void> {
    await this.filesOf(projectId)?.writeRecovery(href, content, bom, baseHash);
  }

  async discardRecovery(projectId: string, href: string): Promise<void> {
    await this.filesOf(projectId)?.discardRecovery(href);
  }

  async listRecovery(projectId: string): Promise<RecoveryEntry[]> {
    return (await this.filesOf(projectId)?.listRecovery()) ?? [];
  }

  private async activate(file: ProjectFile, book: Book): Promise<Result<OpenedProject>> {
    file.openedAt = new Date().toISOString();
    const files = await EpubFiles.open({ ...this.fileOptions, projectId: file.id, root: book.root, pkg: book.pkg, dataDir: this.store.dir, log: this.log });
    try {
      await files.cleanupTempFiles();
    } catch (e) {
      this.log.warn(`temp clean-up: ${String(e)}`);
    }
    this.current = { file, book, files };
    this.store.writeProject(file);
    this.store.markOpened(file.id);
    const remembered = file.epubView.position?.href;
    const currentHref = book.documents.some((d) => d.href === remembered) ? remembered! : book.documents[0]!.href;
    this.log.info(`project opened: ${file.id} (${book.documents.length} documents, current ${currentHref})`);
    const opened: OpenedProject = { project: summary(file), documents: book.documents, currentHref };
    if (book.pkg.title !== undefined) opened.bookTitle = book.pkg.title;
    return { ok: true, value: opened };
  }
}
