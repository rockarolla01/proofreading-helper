import { Transaction, type EditorState, type TransactionSpec } from '@codemirror/state';
import { openDocument, type OpenDocument } from '../../core/document.js';
import type { Api, AppError, RecoveryEntry, Result } from '../../shared/ipc.js';

/**
 * Open documents of one project (ARCHITECTURE §4 `session/`): the CodeMirror state of each, its parse, and the
 * save and recovery scheduling (§6.2, §6.4). No DOM and no React here, so it is unit-tested with fake timers.
 * The editor state is the only document state (§3.1); everything else is derived from `state.sliceDoc()`.
 */

export type SessionApi = Pick<Api, 'readDocument' | 'saveDocument' | 'saveDocumentCopy' | 'writeRecovery' | 'discardRecovery'>;

export interface Timing {
  /** Re-parse after the last change (§7.7). */
  parseMs: number;
  /** Autosave after the last change (§6.2). */
  autosaveMs: number;
  /** Recovery snapshots of unsaved drafts (§6.4). */
  snapshotMs: number;
}

export const DEFAULT_TIMING: Timing = { parseMs: 250, autosaveMs: 1500, snapshotMs: 2000 };

type ValidDocument = Extract<OpenDocument, { valid: true }>;

export type Problem = { kind: 'error'; error: AppError } | { kind: 'conflict'; diskHash: string | null };

export interface SessionDoc {
  readonly href: string;
  bom: boolean;
  state: EditorState;
  /** The content on disk as far as this session knows (after load or the last save). */
  savedContent: string;
  /** Its hash: the `expectedHash` of the next save. */
  savedHash: string | null;
  /** The parse of `parsedContent` (debounced, so it may lag behind the editor by `parseMs`). */
  parsed: OpenDocument;
  parsedContent: string;
  /** The last valid parse: the visual pane keeps showing it while the source has errors (§3.2). */
  lastValid: ValidDocument | null;
  saving: boolean;
  /** A failed save or an external change; autosave waits until it is resolved. */
  problem: Problem | null;
  /** Saved at least once in this session (the status bar then says *Saved*). */
  everSaved: boolean;
  /** The content of the snapshot in the recovery journal, `null` if there is none. */
  snapshotContent: string | null;
}

export type SaveStatus =
  | { kind: 'clean' }
  | { kind: 'saved' }
  | { kind: 'unsaved' }
  | { kind: 'saving' }
  | { kind: 'invalid' }
  | Problem;

export const contentOf = (d: SessionDoc): string => d.state.sliceDoc();
export const isDirty = (d: SessionDoc): boolean => contentOf(d) !== d.savedContent;

/** What the status bar shows: *Saving… / Saved / Error / Invalid — not saved* (§6.2). */
export function saveStatus(d: SessionDoc): SaveStatus {
  if (d.saving) return { kind: 'saving' };
  if (d.problem) return d.problem;
  const content = contentOf(d);
  if (content === d.savedContent) return { kind: d.everSaved ? 'saved' : 'clean' };
  if (d.parsedContent === content && !d.parsed.valid) return { kind: 'invalid' };
  return { kind: 'unsaved' };
}

export type ConflictChoice = 'reload' | 'overwrite' | 'copy';

/**
 * The editor view that shows one document (the source pane). Visual edits and undo go through it while it
 * shows that document's state, so the view stays in step; otherwise the state is updated directly.
 */
export interface EditorTarget {
  readonly href: string;
  readonly state: EditorState;
  dispatch(tr: Transaction | TransactionSpec): void;
}

interface Timers {
  parse?: ReturnType<typeof setTimeout>;
  save?: ReturnType<typeof setTimeout>;
}

export class Session {
  private readonly docs = new Map<string, SessionDoc>();
  private readonly loading = new Map<string, Promise<Result<SessionDoc>>>();
  private readonly timers = new Map<string, Timers>();
  private readonly inflight = new Map<string, Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private snapshotTimer: ReturnType<typeof setInterval> | undefined;
  private snapshotting: Promise<void> = Promise.resolve();
  private disposed = false;
  private target: EditorTarget | null = null;
  /**
   * Autosave (a global setting): save `autosaveMs` after the last change and when leaving a document (§6.2).
   * Off: only explicit saves (Ctrl+S, Save all, the close dialog's *Save*) write into the EPUB. Recovery
   * snapshots are written either way.
   */
  private autosave = true;
  /** Bumped on every change; React reads it through `useSyncExternalStore`. */
  version = 0;

  constructor(
    readonly projectId: string,
    private readonly api: SessionApi,
    /** A new editor state for a text (the editor's extensions; `lineSeparator` `"\n"`, §6.3). */
    private readonly createState: (doc: string) => EditorState,
    private readonly timing: Timing = DEFAULT_TIMING,
    private readonly log: (message: string) => void = () => {},
  ) {
    this.snapshotTimer = setInterval(() => void this.writeSnapshots(), timing.snapshotMs);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private emit(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  get(href: string): SessionDoc | undefined {
    return this.docs.get(href);
  }

  get documents(): SessionDoc[] {
    return [...this.docs.values()];
  }

  /** A document from memory (its draft is kept), else read from disk. */
  load(href: string): Promise<Result<SessionDoc>> {
    const have = this.docs.get(href);
    if (have) return Promise.resolve({ ok: true, value: have });
    let p = this.loading.get(href);
    if (!p) {
      p = this.api.readDocument(href).then((r): Result<SessionDoc> => {
        this.loading.delete(href);
        if (!r.ok) return r;
        // A restore may have created it meanwhile.
        const existing = this.docs.get(href);
        if (existing) return { ok: true, value: existing };
        const d = this.newDoc(href, r.value.content, r.value.content, r.value.hash, r.value.bom);
        this.emit();
        return { ok: true, value: d };
      });
      this.loading.set(href, p);
    }
    return p;
  }

  /** Open a draft from the recovery journal (§6.4). Saving it goes through the external-change check as usual. */
  restore(entry: RecoveryEntry): SessionDoc {
    // The draft was based on `baseHash`. If the file changed since, the first save reports the change.
    const disk = entry.disk;
    const savedHash = disk && disk.hash === entry.baseHash ? disk.hash : entry.baseHash;
    const d = this.newDoc(entry.href, entry.content, disk?.content ?? '', savedHash, entry.bom);
    d.snapshotContent = entry.content;
    this.schedule(entry.href, d);
    this.emit();
    return d;
  }

  private newDoc(href: string, content: string, savedContent: string, savedHash: string | null, bom: boolean): SessionDoc {
    const parsed = openDocument(href, content);
    const d: SessionDoc = {
      href,
      bom,
      state: this.createState(content),
      savedContent,
      savedHash,
      parsed,
      parsedContent: content,
      lastValid: parsed.valid ? parsed : null,
      saving: false,
      problem: null,
      everSaved: false,
      snapshotContent: null,
    };
    this.docs.set(href, d);
    return d;
  }

  get autosaveOn(): boolean {
    return this.autosave;
  }

  /** Turning autosave on saves every draft that is waiting now; turning it off cancels the scheduled saves. */
  setAutosave(on: boolean): void {
    if (on === this.autosave) return;
    this.autosave = on;
    if (on) {
      for (const d of this.docs.values()) if (isDirty(d)) void this.save(d.href);
    } else {
      for (const t of this.timers.values()) {
        clearTimeout(t.save);
        t.save = undefined;
      }
    }
    this.emit();
  }

  /** The source pane's view registers itself here (`null` when it goes away). */
  attach(target: EditorTarget | null): void {
    this.target = target;
  }

  /**
   * Apply a transaction to a document: visual edits, undo/redo from the text pane, caret linking (§3.1).
   * One buffer, so both editors share one undo history.
   */
  dispatch(href: string, spec: Transaction | TransactionSpec): void {
    const d = this.docs.get(href);
    if (!d || this.disposed) return;
    const t = this.target;
    if (t && t.href === href && t.state === d.state) {
      t.dispatch(spec);
      return;
    }
    const tr = spec instanceof Transaction ? spec : d.state.update(spec);
    this.update(href, tr.state, tr.docChanged);
  }

  /**
   * The parse of the current text, now (not after the debounce). The visual editor needs it before every
   * edit, since the source may have changed in the last `parseMs`.
   */
  parseNow(href: string): OpenDocument | null {
    const d = this.docs.get(href);
    if (!d) return null;
    if (this.reparse(d)) this.emit();
    return d.parsed;
  }

  /** A parse the caller already made of exactly the current text (a visual edit parses its result). */
  adoptParse(href: string, content: string, parsed: OpenDocument): void {
    const d = this.docs.get(href);
    if (!d || contentOf(d) !== content || d.parsedContent === content) return;
    d.parsed = parsed;
    d.parsedContent = content;
    if (parsed.valid) d.lastValid = parsed;
    this.emit();
  }

  /** The editor's new state after a transaction. */
  update(href: string, state: EditorState, docChanged: boolean): void {
    const d = this.docs.get(href);
    if (!d || this.disposed) return;
    d.state = state;
    if (!docChanged) return;
    if (d.problem?.kind === 'error') d.problem = null;
    this.schedule(href, d);
    this.emit();
  }

  private timersOf(href: string): Timers {
    let t = this.timers.get(href);
    if (!t) this.timers.set(href, (t = {}));
    return t;
  }

  private schedule(href: string, d: SessionDoc): void {
    const t = this.timersOf(href);
    clearTimeout(t.parse);
    t.parse = setTimeout(() => {
      t.parse = undefined;
      if (this.reparse(d)) this.emit();
    }, this.timing.parseMs);
    clearTimeout(t.save);
    t.save = undefined;
    if (!this.autosave) return;
    t.save = setTimeout(() => {
      t.save = undefined;
      void this.save(href);
    }, this.timing.autosaveMs);
  }

  /** The document is no longer shown: save it if autosave is on (§6.2). Its draft stays in memory either way. */
  leave(href: string): Promise<void> {
    return this.autosave ? this.save(href) : Promise.resolve();
  }

  /** Save every document with changes (File → Save all, the close dialog's *Save*). */
  async saveAll(): Promise<void> {
    await Promise.all([...this.docs.keys()].map((href) => this.save(href)));
  }

  /** Parse the current content if it changed since the last parse. True if it did. */
  private reparse(d: SessionDoc): boolean {
    const content = contentOf(d);
    if (content === d.parsedContent) return false;
    d.parsed = openDocument(d.href, content);
    d.parsedContent = content;
    if (d.parsed.valid) d.lastValid = d.parsed;
    return true;
  }

  /**
   * Save now (autosave, Ctrl+S, document switch). Skipped when the content equals the saved content, when it
   * is invalid (an invalid draft is never written, §3.2), or while an external change is unresolved.
   */
  async save(href: string): Promise<void> {
    const t = this.timers.get(href);
    if (t?.save) {
      clearTimeout(t.save);
      t.save = undefined;
    }
    // One save per document at a time; a later request saves whatever is current when it runs.
    for (let running = this.inflight.get(href); running; running = this.inflight.get(href)) await running;
    const d = this.docs.get(href);
    if (!d || d.problem?.kind === 'conflict' || this.disposed) return;
    const content = contentOf(d);
    if (content === d.savedContent) return;
    if (this.reparse(d)) this.emit();
    if (!d.parsed.valid) return;
    const run = this.doSave(d, content).finally(() => this.inflight.delete(href));
    this.inflight.set(href, run);
    await run;
  }

  private async doSave(d: SessionDoc, content: string): Promise<void> {
    const snapshotBefore = d.snapshotContent;
    d.saving = true;
    d.problem = null;
    this.emit();
    let r: Awaited<ReturnType<SessionApi['saveDocument']>>;
    try {
      r = await this.api.saveDocument({ projectId: this.projectId, href: d.href, content, bom: d.bom, expectedHash: d.savedHash });
    } catch (e) {
      r = { ok: false, error: { code: 'unknown', params: { detail: String(e) } } };
    }
    d.saving = false;
    if (!r.ok) {
      d.problem = { kind: 'error', error: r.error };
      this.log(`save ${d.href}: ${r.error.code}`);
    } else if (r.value.kind === 'conflict') {
      d.problem = { kind: 'conflict', diskHash: r.value.diskHash };
      this.log(`save ${d.href}: changed on disk`);
    } else {
      d.savedContent = content;
      d.savedHash = r.value.hash;
      d.everSaved = true;
      // Main deleted the snapshot sent before this save. One sent during the save was written after that
      // deletion (main runs one file's operations in order), so it is still there.
      if (d.snapshotContent === snapshotBefore) d.snapshotContent = null;
    }
    this.emit();
  }

  /** The three choices after an external change (§6.2 step 3). */
  async resolveConflict(href: string, choice: ConflictChoice): Promise<Result<{ copyPath?: string }>> {
    const d = this.docs.get(href);
    if (!d || d.problem?.kind !== 'conflict') return { ok: true, value: {} };
    if (choice === 'overwrite') {
      d.savedHash = d.problem.diskHash;
      d.problem = null;
      await this.save(href);
      return { ok: true, value: {} };
    }
    let copyPath: string | undefined;
    if (choice === 'copy') {
      const c = await this.api.saveDocumentCopy({ projectId: this.projectId, href, content: contentOf(d), bom: d.bom });
      if (!c.ok) return c;
      copyPath = c.value.path;
    }
    const r = await this.reload(href);
    if (!r.ok) return r;
    return { ok: true, value: copyPath !== undefined ? { copyPath } : {} };
  }

  /** Replace the draft with the file on disk (a new editor state: the undo history starts again). */
  async reload(href: string): Promise<Result<SessionDoc>> {
    const r = await this.api.readDocument(href);
    if (!r.ok) return r;
    const old = this.docs.get(href);
    this.clearTimers(href);
    const d = this.newDoc(href, r.value.content, r.value.content, r.value.hash, r.value.bom);
    if (old && old.snapshotContent !== null) await this.api.discardRecovery({ projectId: this.projectId, href });
    this.emit();
    return { ok: true, value: d };
  }

  /** Write a snapshot of every draft that changed since its last one; remove those no longer needed (§6.4). */
  writeSnapshots(): Promise<void> {
    this.snapshotting = this.snapshotting.then(async () => {
      for (const d of this.docs.values()) {
        const content = contentOf(d);
        try {
          if (content === d.savedContent) {
            if (d.snapshotContent !== null && !d.saving) {
              d.snapshotContent = null;
              await this.api.discardRecovery({ projectId: this.projectId, href: d.href });
            }
          } else if (content !== d.snapshotContent) {
            d.snapshotContent = content;
            await this.api.writeRecovery({ projectId: this.projectId, href: d.href, content, bom: d.bom, baseHash: d.savedHash });
          }
        } catch (e) {
          d.snapshotContent = null;
          this.log(`snapshot ${d.href}: ${String(e)}`);
        }
      }
    });
    return this.snapshotting;
  }

  /**
   * Before the project closes: save every valid draft (only with autosave on), snapshot the rest. Returns the
   * documents whose drafts are still not in the EPUB (invalid, failed, changed on disk, or not saved because
   * autosave is off), for the close dialog (§6.4).
   */
  async settle(): Promise<string[]> {
    for (const href of this.docs.keys()) this.clearTimers(href);
    if (this.autosave) await this.saveAll();
    await this.writeSnapshots();
    return this.documents.filter(isDirty).map((d) => d.href);
  }

  /** Could a save write this document now (valid, no unresolved external change)? For the close dialog's *Save*. */
  canSave(href: string): boolean {
    const d = this.docs.get(href);
    if (!d || !isDirty(d) || d.problem?.kind === 'conflict') return false;
    this.reparse(d);
    return d.parsed.valid;
  }

  /** Remove the snapshots of these drafts (the close dialog's *discard*). The drafts stay in memory. */
  async discardDrafts(hrefs: string[]): Promise<void> {
    for (const href of hrefs) {
      const d = this.docs.get(href);
      if (d) d.snapshotContent = null;
      await this.api.discardRecovery({ projectId: this.projectId, href });
    }
  }

  private clearTimers(href: string): void {
    const t = this.timers.get(href);
    if (!t) return;
    clearTimeout(t.parse);
    clearTimeout(t.save);
    this.timers.delete(href);
  }

  /** Stop all timers; nothing is saved after this. */
  dispose(): void {
    this.disposed = true;
    clearInterval(this.snapshotTimer);
    for (const href of [...this.timers.keys()]) this.clearTimers(href);
    this.listeners.clear();
  }
}
