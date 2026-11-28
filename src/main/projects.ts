import type { LoadedDocument, NewProjectInput, OpenedProject, Result } from '../shared/ipc.js';
import { fail, openBook, readDocument, validateNewProject, type Book } from './book.js';
import { StoreError, summary, type Logger, type ProjectFile, type StateStore } from './store.js';

/** The open project and the operations on it. No Electron here, so it is tested directly. */
export class ProjectService {
  private current: { file: ProjectFile; book: Book } | null = null;

  constructor(
    private readonly store: StateStore,
    private readonly log: Logger,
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

  private activate(file: ProjectFile, book: Book): Result<OpenedProject> {
    file.openedAt = new Date().toISOString();
    this.current = { file, book };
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
