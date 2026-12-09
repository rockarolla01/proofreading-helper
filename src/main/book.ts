import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { EpubError, loadPackage, XHTML_MEDIA_TYPE, type EpubPackage } from '../core/epub/package.js';
import type { AppError, DocumentEntry, LoadedDocument, NewProjectInput, Result } from '../shared/ipc.js';

/** Reading the EPUB folder (read-only in Phase 2; writes and the write guard come in Phase 3). */

export const fail = (code: AppError['code'], params: Record<string, string> = {}): { ok: false; error: AppError } => ({
  ok: false,
  error: { code, params },
});

const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Bytes → text; a BOM is removed and reported (ARCHITECTURE §6.3). Throws on invalid UTF-8. */
export function decodeUtf8(bytes: Uint8Array): { text: string; bom: boolean } {
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { text: utf8.decode(bom ? bytes.subarray(3) : bytes), bom };
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The absolute path of `href` inside `root`, or null if it would leave the root. */
export function resolveInside(root: string, href: string): string | null {
  const abs = path.resolve(root, ...href.split('/'));
  const rel = path.relative(path.resolve(root), abs);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return abs;
}

async function stat(p: string) {
  try {
    return await fs.stat(p);
  } catch {
    return null;
  }
}

/** Check the inputs of a new project. Paths are made absolute. */
export async function validateNewProject(input: NewProjectInput): Promise<Result<NewProjectInput>> {
  const name = input.name.trim();
  if (!name) return fail('project/name-required');
  if (!input.folder.trim()) return fail('project/folder-required');
  const folder = path.resolve(input.folder);
  const existing = await stat(folder);
  if (existing && !existing.isDirectory()) return fail('project/folder-required');
  const pdf = await validatePdf(input.pdfPath);
  if (!pdf.ok) return pdf;
  const pdfPath = pdf.value;
  const epubRoot = path.resolve(input.epubRoot);
  const root = await stat(epubRoot);
  if (!input.epubRoot || !root?.isDirectory()) return fail('project/epub-missing', { path: epubRoot });
  if (!(await stat(path.join(epubRoot, 'META-INF', 'container.xml')))?.isFile()) return fail('project/not-epub', { path: epubRoot });
  if (isInside(epubRoot, folder)) return fail('project/folder-in-epub', { path: folder });
  return { ok: true, value: { folder, name, pdfPath, epubRoot } };
}

/**
 * `inner` is `outer` or a folder under it. The project folder must not be in the EPUB folder: its backups would end
 * up in the rebuilt book (D7).
 */
export function isInside(outer: string, inner: string): boolean {
  const rel = path.relative(path.resolve(outer), path.resolve(inner));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Check a scan's file: it exists and is a PDF. Returns its absolute path. */
export async function validatePdf(file: string): Promise<Result<string>> {
  const pdfPath = path.resolve(file);
  if (!file || !(await stat(pdfPath))?.isFile()) return fail('project/pdf-missing', { path: pdfPath });
  if (!(await hasPdfHeader(pdfPath))) return fail('project/not-pdf', { path: pdfPath });
  return { ok: true, value: pdfPath };
}

async function hasPdfHeader(file: string): Promise<boolean> {
  // The PDF is only ever opened read-only (§6.1).
  const h = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(1024);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead).includes('%PDF-');
  } finally {
    await h.close();
  }
}

export interface Book {
  root: string;
  pkg: EpubPackage;
  documents: DocumentEntry[];
}

/** Read container.xml → OPF → spine; the documents are the XHTML items of the spine, in spine order. */
export async function openBook(epubRoot: string): Promise<Result<Book>> {
  const root = path.resolve(epubRoot);
  if (!(await stat(root))?.isDirectory()) return fail('project/epub-missing', { path: root });
  if (!(await stat(path.join(root, 'META-INF', 'container.xml')))?.isFile()) return fail('project/not-epub', { path: root });
  let pkg: EpubPackage;
  try {
    pkg = await loadPackage(async (href) => {
      const abs = resolveInside(root, href);
      if (!abs) throw new EpubError(`${href} is outside the EPUB folder`);
      return decodeUtf8(await fs.readFile(abs)).text;
    });
  } catch (e) {
    return fail('project/epub-invalid', { detail: e instanceof Error ? e.message : String(e) });
  }
  const documents: DocumentEntry[] = pkg.spine
    .filter((s) => s.mediaType === XHTML_MEDIA_TYPE)
    .map((s) => {
      const d: DocumentEntry = { href: s.path, fileName: s.path.split('/').pop()!, linear: s.linear };
      if (s.title !== undefined) d.title = s.title;
      return d;
    });
  if (documents.length === 0) return fail('project/no-documents');
  return { ok: true, value: { root, pkg, documents } };
}

export async function readDocument(book: Book, href: string): Promise<Result<LoadedDocument>> {
  if (!book.documents.some((d) => d.href === href)) return fail('document/not-in-book', { href });
  const abs = resolveInside(book.root, href);
  if (!abs) return fail('document/not-in-book', { href });
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(abs);
  } catch (e) {
    return fail('document/read-failed', { href, detail: (e as NodeJS.ErrnoException).code ?? String(e) });
  }
  try {
    const { text, bom } = decodeUtf8(bytes);
    return { ok: true, value: { href, content: text, bom, hash: sha256(bytes) } };
  } catch {
    return fail('document/not-utf8', { href });
  }
}
