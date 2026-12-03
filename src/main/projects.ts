import { sanitizeErrata, type Erratum } from '../core/errata/errata.js';
import { sanitizePageMap, type PageMap } from '../core/pagemap/pagemap.js';
import type { LoadedDocument, NewProjectInput, OpenedProject, PdfOpened, PdfReadStats, PdfSource, RecoveryEntry, Result, SaveOutcome, SaveRequest } from '../shared/ipc.js';
import { sanitizePdfView } from '../shared/pdf.js';
import { patchProjectSettings, type ProjectSettings } from '../shared/settings.js';
import { fail, openBook, readDocument, validateNewProject, validatePdf, type Book } from './book.js';
import { EpubFiles, type EpubFilesOptions } from './epub-fs.js';
import { INITIAL_RANGE, PdfFile } from './pdf-file.js';
import { newPdfSource, StoreError, summary, type Logger, type ProjectFile, type StateStore } from './store.js';

/** The same file, as Windows compares paths (case-insensitive there). */
const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

/** The open project and the operations on it. No Electron here, so it is tested directly. */
export class ProjectService {
  /** `pdfs`: the scans opened so far, by id; each is opened once and closed when removed or with the project. */
  private current: { file: ProjectFile; book: Book; files: EpubFiles; pdfs: Map<string, Promise<PdfFile>> } | null = null;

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
    this.log.info(`project created: ${file.id} "${file.name}" pdf=${file.pdfs[0]?.path} epub=${file.epubRoot}`);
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
    const pdfs = [...this.current.pdfs.values()];
    this.current = null;
    await Promise.all(pdfs.map((p) => p.then((f) => f.close()).catch(() => undefined)));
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

  /** The open project and one of its scans, if `projectId` is still the open project. */
  private scan(projectId: string, pdfId: string) {
    const c = this.current;
    if (!c || c.file.id !== projectId) return null;
    const source = c.file.pdfs.find((s) => s.id === pdfId);
    return source ? { c, source } : null;
  }

  /** Open a scan read-only (once) and hand over its size and first bytes (§9). */
  async openPdf(projectId: string, pdfId: string): Promise<Result<PdfOpened>> {
    const at = this.scan(projectId, pdfId);
    if (!at) return fail(this.current?.file.id === projectId ? 'pdf/no-scan' : 'project/no-project');
    const { c, source } = at;
    let opening = c.pdfs.get(pdfId);
    if (!opening) {
      opening = PdfFile.open(source.path);
      c.pdfs.set(pdfId, opening);
    }
    let f: PdfFile;
    try {
      f = await opening;
    } catch (e) {
      if (c.pdfs.get(pdfId) === opening) c.pdfs.delete(pdfId); // try again next time
      const code = (e as NodeJS.ErrnoException).code;
      this.log.warn(`open pdf ${source.path}: ${String(e)}`);
      return fail(code === 'ENOENT' ? 'project/pdf-missing' : 'pdf/open-failed', { path: source.path, detail: code ?? String(e) });
    }
    const initial = await f.read(0, Math.min(f.size, INITIAL_RANGE));
    this.log.info(`pdf opened: ${f.path} (${f.size} bytes)`);
    return { ok: true, value: { size: f.size, initial } };
  }

  async readPdf(projectId: string, pdfId: string, begin: number, end: number): Promise<Uint8Array> {
    const opening = this.scan(projectId, pdfId) && this.current!.pdfs.get(pdfId);
    if (!opening) throw new Error('this scan is not open');
    return (await opening).read(begin, end);
  }

  /** Reads of the scan shown now. */
  async pdfStats(): Promise<PdfReadStats | null> {
    const c = this.current;
    const opening = c?.file.currentPdfId ? c.pdfs.get(c.file.currentPdfId) : undefined;
    if (!opening) return null;
    try {
      const f = await opening;
      return { ...f.getStats(), size: f.size };
    } catch {
      return null;
    }
  }

  /** Add a scan and show it. A file that is already one of the scans is shown, not added again. */
  async addPdf(projectId: string, file: string): Promise<Result<PdfSource>> {
    if (this.current?.file.id !== projectId) return fail('project/no-project');
    const v = await validatePdf(file);
    const c = this.current;
    if (c?.file.id !== projectId) return fail('project/no-project'); // switched meanwhile
    if (!v.ok) return v;
    let source = c.file.pdfs.find((s) => samePath(s.path, v.value));
    if (!source) {
      source = newPdfSource(v.value);
      c.file.pdfs.push(source);
      this.log.info(`scan added: ${source.id} ${source.path}`);
    }
    c.file.currentPdfId = source.id;
    this.store.writeProject(c.file);
    return { ok: true, value: structuredClone(source) };
  }

  /** Take a scan out of the project (its file is closed, never deleted). The next one is shown, else the previous one. */
  async removePdf(projectId: string, pdfId: string): Promise<{ currentPdfId: string | null } | null> {
    const at = this.scan(projectId, pdfId);
    if (!at) return null;
    const { c } = at;
    const i = c.file.pdfs.findIndex((s) => s.id === pdfId);
    c.file.pdfs.splice(i, 1);
    if (c.file.currentPdfId === pdfId) c.file.currentPdfId = (c.file.pdfs[i] ?? c.file.pdfs[i - 1])?.id ?? null;
    this.store.writeProject(c.file);
    const opening = c.pdfs.get(pdfId);
    c.pdfs.delete(pdfId);
    this.log.info(`scan removed: ${pdfId} ${at.source.path}`);
    await opening?.then((f) => f.close()).catch(() => undefined);
    return { currentPdfId: c.file.currentPdfId };
  }

  selectPdf(projectId: string, pdfId: string): void {
    const at = this.scan(projectId, pdfId);
    if (!at || at.c.file.currentPdfId === pdfId) return;
    at.c.file.currentPdfId = pdfId;
    this.store.writeProject(at.c.file);
  }

  setPdfView(projectId: string, pdfId: string, view: unknown): void {
    const at = this.scan(projectId, pdfId);
    if (!at) return;
    at.source.view = sanitizePdfView(view, at.source.view);
    this.store.writeProject(at.c.file);
  }

  setPageMap(projectId: string, pdfId: string, map: unknown): PageMap | null {
    const at = this.scan(projectId, pdfId);
    if (!at) return null;
    at.source.pageMap = sanitizePageMap(map);
    this.store.writeProject(at.c.file);
    this.log.info(`page map of ${pdfId}: ${JSON.stringify(at.source.pageMap.segments)}`);
    return structuredClone(at.source.pageMap);
  }

  /** Replace the errata list (§8.1); returns it as stored. */
  setErrata(projectId: string, list: unknown): Erratum[] | null {
    const c = this.current;
    if (!c || c.file.id !== projectId) return null;
    c.file.errata = sanitizeErrata(list);
    this.store.writeProject(c.file);
    return structuredClone(c.file.errata);
  }

  /** Change the open project's settings; returns them as stored (`null`: no project open). */
  setSettings(patch: unknown): ProjectSettings | null {
    const c = this.current;
    if (!c) return null;
    c.file.settings = patchProjectSettings(c.file.settings, patch);
    this.store.writeProject(c.file);
    this.log.info(`project settings: ${JSON.stringify(c.file.settings)}`);
    return structuredClone(c.file.settings);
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
    this.current = { file, book, files, pdfs: new Map() };
    this.store.writeProject(file);
    this.store.markOpened(file.id);
    const remembered = file.epubView.position?.href;
    const currentHref = book.documents.some((d) => d.href === remembered) ? remembered! : book.documents[0]!.href;
    this.log.info(`project opened: ${file.id} (${book.documents.length} documents, current ${currentHref})`);
    const opened: OpenedProject = {
      project: summary(file),
      documents: book.documents,
      currentHref,
      pdfs: structuredClone(file.pdfs),
      currentPdfId: file.currentPdfId,
      settings: structuredClone(file.settings),
      errata: structuredClone(file.errata),
    };
    if (book.pkg.title !== undefined) opened.bookTitle = book.pkg.title;
    return { ok: true, value: opened };
  }
}
