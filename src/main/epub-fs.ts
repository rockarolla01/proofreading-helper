import { promises as fs } from 'node:fs';
import path from 'node:path';
import { XHTML_MEDIA_TYPE, type EpubPackage } from '../core/epub/package.js';
import { validate } from '../core/xhtml/parse.js';
import type { RecoveryEntry, Result, SaveOutcome } from '../shared/ipc.js';
import { writeFileAtomic, writeJsonAtomic, type AtomicOptions } from './atomic.js';
import { decodeUtf8, fail, resolveInside, sha256 } from './book.js';
import type { Logger } from './store.js';

/** Versions of each file kept in `backups\<id>\history` (§6.2 step 5). */
export const HISTORY_LIMIT = 10;
/** The temp file of an atomic save: `.<name>.epw-tmp` next to the target (§6.2 step 6). */
export const TEMP_SUFFIX = '.epw-tmp';
const TEMP_FILE = /^\..+\.epw-tmp$/;
const BOM = new Uint8Array([0xef, 0xbb, 0xbf]);
const utf8 = new TextEncoder();

export function encodeUtf8(text: string, bom: boolean): Uint8Array {
  const body = utf8.encode(text);
  if (!bom) return body;
  const out = new Uint8Array(BOM.length + body.length);
  out.set(BOM);
  out.set(body, BOM.length);
  return out;
}

/** A file-name-safe, sortable time stamp: `2026-11-28T10-15-30-123Z`. */
const stamp = (d: Date) => d.toISOString().replace(/[:.]/g, '-');

async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

const errText = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e));

export interface EpubFilesOptions {
  projectId: string;
  /** The EPUB folder. */
  root: string;
  pkg: EpubPackage;
  /** `%APPDATA%\EpubProofreader`: backups and the recovery journal live here, never in the EPUB (D7). */
  dataDir: string;
  log: Logger;
  /** For tests: retry timing and a rename that can fail. */
  atomic?: Pick<AtomicOptions, 'tries' | 'initialDelayMs' | 'rename'>;
  now?: () => Date;
}

/**
 * Every write of an open project (ARCHITECTURE §6): the write guard, the save pipeline with backups, copies,
 * the recovery journal and the clean-up of stray temp files. Operations on one document run one after another,
 * so a snapshot sent after a save is never deleted by it.
 */
export class EpubFiles {
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly now: () => Date;

  private constructor(
    private readonly o: EpubFilesOptions,
    /** href → real absolute path; the only files that may be written (§6.1). */
    private readonly writable: ReadonlyMap<string, string>,
  ) {
    this.now = o.now ?? (() => new Date());
  }

  /** Compute the writable set: the manifest's XHTML items whose real path lies under the EPUB root. */
  static async open(o: EpubFilesOptions): Promise<EpubFiles> {
    const realRoot = await fs.realpath(o.root);
    const writable = new Map<string, string>();
    for (const item of o.pkg.manifest) {
      if (item.mediaType !== XHTML_MEDIA_TYPE) continue;
      const abs = resolveInside(o.root, item.path);
      if (!abs) continue;
      let real: string;
      try {
        real = await fs.realpath(abs);
      } catch {
        continue; // missing: it can't be opened either
      }
      const rel = path.relative(realRoot, real);
      if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
        o.log.warn(`write guard: ${item.path} resolves outside the EPUB folder (${real})`);
        continue;
      }
      writable.set(item.path, real);
    }
    return new EpubFiles(o, writable);
  }

  isWritable(href: string): boolean {
    return this.writable.has(href);
  }

  private get backupDir(): string {
    return path.join(this.o.dataDir, 'backups', this.o.projectId);
  }

  private get recoveryDir(): string {
    return path.join(this.o.dataDir, 'recovery', this.o.projectId);
  }

  private underDir(dir: string, href: string, suffix = ''): string {
    return path.join(dir, ...href.split('/')) + suffix;
  }

  private serial<T>(href: string, op: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(href) ?? Promise.resolve();
    const next = prev.then(op, op);
    const settled = next.catch(() => undefined);
    this.queues.set(href, settled);
    void settled.then(() => {
      if (this.queues.get(href) === settled) this.queues.delete(href);
    });
    return next;
  }

  /** The save pipeline (§6.2 steps 2–7). */
  save(href: string, content: string, bom: boolean, expectedHash: string | null): Promise<Result<SaveOutcome>> {
    return this.serial(href, async () => {
      const target = this.writable.get(href);
      if (!target) {
        this.o.log.warn(`write guard: refused ${href}`);
        return fail('save/not-writable', { href });
      }
      // Defence in depth: the renderer never sends an invalid document, and main never writes one (§3.2).
      if (validate(content, 1).length > 0) {
        this.o.log.warn(`save ${href}: refused, not well-formed`);
        return fail('save/invalid', { href });
      }
      try {
        const disk = await readIfExists(target);
        const diskHash = disk ? sha256(disk) : null;
        if (diskHash !== expectedHash) {
          this.o.log.warn(`save ${href}: external change (expected ${expectedHash}, on disk ${diskHash})`);
          return { ok: true, value: { kind: 'conflict', diskHash } };
        }
        const bytes = encodeUtf8(content, bom);
        const hash = sha256(bytes);
        if (hash !== diskHash) {
          if (disk) {
            await this.backupOriginal(href, disk);
            await this.addHistory(href, disk);
          }
          await writeFileAtomic(target, bytes, { ...this.o.atomic, tmpPath: path.join(path.dirname(target), `.${path.basename(target)}${TEMP_SUFFIX}`) });
          this.o.log.info(`saved ${href} (${bytes.length} bytes)`);
        }
        await fs.rm(this.underDir(this.recoveryDir, href, '.json'), { force: true });
        return { ok: true, value: { kind: 'saved', hash } };
      } catch (e) {
        this.o.log.error(`save ${href}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
        return fail('save/failed', { href, detail: errText(e) });
      }
    });
  }

  /** The original, copied once: the first modification of this file in this project (§6.2 step 4). */
  private async backupOriginal(href: string, disk: Uint8Array): Promise<void> {
    const file = this.underDir(path.join(this.backupDir, 'originals'), href);
    await fs.mkdir(path.dirname(file), { recursive: true });
    try {
      await fs.writeFile(file, disk, { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }

  /** The version being replaced; the last HISTORY_LIMIT are kept (§6.2 step 5). */
  private async addHistory(href: string, disk: Uint8Array): Promise<void> {
    const dir = this.underDir(path.join(this.backupDir, 'history'), href);
    await this.writeStamped(dir, disk);
    const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.xhtml')).sort();
    for (const old of files.slice(0, Math.max(0, files.length - HISTORY_LIMIT))) await fs.rm(path.join(dir, old), { force: true });
  }

  /** `<dir>\<time stamp>.xhtml`, never overwriting an existing file; returns its path. */
  private async writeStamped(dir: string, bytes: Uint8Array): Promise<string> {
    await fs.mkdir(dir, { recursive: true });
    const base = stamp(this.now());
    for (let n = 0; ; n++) {
      const file = path.join(dir, `${base}${n ? `-${n}` : ''}.xhtml`);
      try {
        await fs.writeFile(file, bytes, { flag: 'wx' });
        return file;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || n > 1000) throw e;
      }
    }
  }

  /** The renderer's version, kept in `backups\<id>\copies` (external change, third choice). Never in the EPUB. */
  saveCopy(href: string, content: string, bom: boolean): Promise<Result<{ path: string }>> {
    return this.serial(href, async () => {
      if (!this.writable.has(href)) return fail('save/not-writable', { href });
      try {
        const file = await this.writeStamped(this.underDir(path.join(this.backupDir, 'copies'), href), encodeUtf8(content, bom));
        this.o.log.info(`copy of ${href} saved to ${file}`);
        return { ok: true, value: { path: file } };
      } catch (e) {
        this.o.log.error(`copy ${href}: ${String(e)}`);
        return fail('save/failed', { href, detail: errText(e) });
      }
    });
  }

  // ------------------------------------------------------------ recovery journal (§6.4)

  writeRecovery(href: string, content: string, bom: boolean, baseHash: string | null): Promise<void> {
    return this.serial(href, async () => {
      if (!this.writable.has(href)) return;
      const snapshot = { schemaVersion: 1, href, content, bom, baseHash, savedAt: this.now().toISOString() };
      await writeJsonAtomic(this.underDir(this.recoveryDir, href, '.json'), snapshot, this.o.atomic);
    });
  }

  discardRecovery(href: string): Promise<void> {
    return this.serial(href, async () => {
      await fs.rm(this.underDir(this.recoveryDir, href, '.json'), { force: true });
      this.o.log.info(`recovery: discarded ${href}`);
    });
  }

  /** The drafts left by an earlier session, with the file now on disk for the diff preview. */
  async listRecovery(): Promise<RecoveryEntry[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.recoveryDir, { recursive: true })).map(String);
    } catch {
      return [];
    }
    const out: RecoveryEntry[] = [];
    for (const name of names.filter((n) => n.endsWith('.json')).sort()) {
      const href = name.slice(0, -'.json'.length).split(path.sep).join('/');
      const file = path.join(this.recoveryDir, name);
      const entry = await this.readSnapshot(file, href);
      if (!entry) {
        this.o.log.warn(`recovery: unreadable snapshot ${file}, left in place`);
        continue;
      }
      out.push(entry);
    }
    return out;
  }

  private async readSnapshot(file: string, href: string): Promise<RecoveryEntry | null> {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      return null;
    }
    if (typeof raw !== 'object' || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.content !== 'string' || typeof r.savedAt !== 'string') return null;
    if (r.href !== href) return null;
    const baseHash = typeof r.baseHash === 'string' ? r.baseHash : null;
    let disk: RecoveryEntry['disk'] = null;
    const target = this.writable.get(href) ?? resolveInside(this.o.root, href);
    if (target) {
      try {
        const bytes = await readIfExists(target);
        if (bytes) disk = { content: decodeUtf8(bytes).text, hash: sha256(bytes) };
      } catch {
        disk = null;
      }
    }
    return { href, content: r.content, bom: r.bom === true, baseHash, savedAt: r.savedAt, disk };
  }

  // ------------------------------------------------------------ temp files

  /** Remove `.*.epw-tmp` files left by a crash (§6.2). Only that exact pattern is touched. */
  async cleanupTempFiles(): Promise<string[]> {
    const removed: string[] = [];
    const entries = await fs.readdir(this.o.root, { withFileTypes: true, recursive: true });
    for (const e of entries) {
      if (!e.isFile() || !TEMP_FILE.test(e.name)) continue;
      const file = path.join(e.parentPath, e.name);
      try {
        await fs.rm(file);
        removed.push(file);
      } catch (err) {
        this.o.log.warn(`temp clean-up: ${file}: ${errText(err)}`);
      }
    }
    if (removed.length) this.o.log.info(`temp clean-up: removed ${removed.length} stray temp file(s)`);
    return removed;
  }
}
