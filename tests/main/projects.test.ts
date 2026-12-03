import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { decodeUtf8, resolveInside } from '../../src/main/book.js';
import { ProjectService } from '../../src/main/projects.js';
import { StateStore } from '../../src/main/store.js';
import { FIXTURE_DIR } from '../helpers.js';
import { silentLog } from './log.js';

let dir: string;
let epub: string;
let pdf: string;
let store: StateStore;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-proj-'));
  epub = path.join(dir, 'book');
  await cp(path.join(FIXTURE_DIR, 'mini-epub'), epub, { recursive: true });
  pdf = path.join(dir, 'scan.pdf');
  await writeFile(pdf, '%PDF-1.4\n%fake\n');
  store = new StateStore(path.join(dir, 'state'), silentLog(), 1);
  await store.load();
});
afterEach(async () => {
  await store.flush();
  await rm(dir, { recursive: true, force: true });
});

const input = () => ({ name: ' Letters I ', pdfPath: pdf, epubRoot: epub });

describe('projects', () => {
  test('create: documents in spine order with titles, the first one current', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.project.name).toBe('Letters I');
    expect(r.value.bookTitle).toBe('Selected Letters I, 1911-1924');
    expect(r.value.documents.map((d) => [d.fileName, d.title ?? null, d.linear])).toEqual([
      ['cover.xhtml', null, true],
      ['Section0001.xhtml', '1. TO SARAH PHILLIPS LOVECRAFT', true],
      ['Section0002.xhtml', expect.any(String), true],
      ['Section0019.xhtml', '19. TO RHEINHART KLEINER', true],
      ['nav.xhtml', null, false],
    ]);
    expect(r.value.currentHref).toBe('OEBPS/Text/cover.xhtml');
  });

  test('validation errors are codes with params', async () => {
    const svc = new ProjectService(store, silentLog());
    expect(await svc.create({ ...input(), name: '  ' })).toEqual({ ok: false, error: { code: 'project/name-required', params: {} } });
    const missing = path.join(dir, 'nope.pdf');
    expect(await svc.create({ ...input(), pdfPath: missing })).toEqual({ ok: false, error: { code: 'project/pdf-missing', params: { path: missing } } });
    const notPdf = path.join(dir, 'x.pdf');
    await writeFile(notPdf, 'hello');
    expect(await svc.create({ ...input(), pdfPath: notPdf })).toMatchObject({ ok: false, error: { code: 'project/not-pdf' } });
    expect(await svc.create({ ...input(), epubRoot: path.join(epub, 'OEBPS') })).toMatchObject({ ok: false, error: { code: 'project/not-epub' } });
    await writeFile(path.join(epub, 'OEBPS', 'content.opf'), '<package');
    expect(await svc.create(input())).toMatchObject({ ok: false, error: { code: 'project/epub-invalid' } });
    expect(await store.recentProjects()).toEqual([]);
  });

  test('the current document is remembered: reopen comes back to it', async () => {
    const a = new ProjectService(store, silentLog());
    const r = await a.create(input());
    if (!r.ok) throw new Error('create failed');
    a.setCurrentDocument('OEBPS/Text/Section0019.xhtml');
    a.setCurrentDocument('not/in/book.xhtml');
    await store.flush();

    const store2 = new StateStore(store.dir, silentLog());
    const s = await store2.load();
    expect(s.lastProjectId).toBe(r.value.project.id);
    const b = new ProjectService(store2, silentLog());
    const again = await b.open(s.lastProjectId!);
    expect(again.ok && again.value.currentHref).toBe('OEBPS/Text/Section0019.xhtml');
  });

  test('closing forgets the last project but keeps it in the recent list', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    await svc.close();
    expect(store.state.lastProjectId).toBeUndefined();
    expect((await store.recentProjects()).map((p) => p.id)).toEqual([r.value.project.id]);
    expect(await svc.read('OEBPS/Text/cover.xhtml')).toMatchObject({ ok: false, error: { code: 'project/no-project' } });
  });

  test('opening a project whose EPUB folder is gone fails with a code', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    await rm(epub, { recursive: true });
    expect(await new ProjectService(store, silentLog()).open(r.value.project.id)).toMatchObject({ ok: false, error: { code: 'project/epub-missing' } });
    expect(await svc.open('0000-missing')).toMatchObject({ ok: false, error: { code: 'project/not-found' } });
  });

  test('read: exact text, BOM flag and hash; only documents of the book', async () => {
    const svc = new ProjectService(store, silentLog());
    await svc.create(input());
    const href = 'OEBPS/Text/Section0019.xhtml';
    const bytes = await readFile(path.join(epub, ...href.split('/')));
    const r = await svc.read(href);
    expect(r.ok && r.value.content).toBe(bytes.toString('utf8'));
    expect(r.ok && r.value.bom).toBe(false);
    expect(r.ok && r.value.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await svc.read('OEBPS/content.opf')).toMatchObject({ ok: false, error: { code: 'document/not-in-book' } });
    expect(await svc.read('../../state/app-state.json')).toMatchObject({ ok: false, error: { code: 'document/not-in-book' } });

    await writeFile(path.join(epub, ...href.split('/')), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]));
    const withBom = await svc.read(href);
    expect(withBom.ok && withBom.value.bom).toBe(true);
    expect(withBom.ok && withBom.value.content).toBe(bytes.toString('utf8'));
    await writeFile(path.join(epub, ...href.split('/')), Buffer.from([0x3c, 0xff, 0x3e]));
    expect(await svc.read(href)).toMatchObject({ ok: false, error: { code: 'document/not-utf8' } });
  });

  test('helpers: paths stay inside the root; UTF-8 decoding is strict', () => {
    const root = path.resolve('/epub');
    expect(resolveInside(root, 'OEBPS/Text/a.xhtml')).toBe(path.join(root, 'OEBPS', 'Text', 'a.xhtml'));
    expect(resolveInside(root, '../x')).toBeNull();
    expect(resolveInside(root, '')).toBeNull();
    expect(decodeUtf8(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toEqual({ text: 'a', bom: true });
    expect(() => decodeUtf8(new Uint8Array([0xc3]))).toThrow();
  });
});

describe('PDF and page map', () => {
  test('the PDF is opened read-only on request; its first bytes come with the size', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    expect(r.value.pdfs).toEqual([
      { id: r.value.currentPdfId, path: pdf, view: { pageIndex: 0, topFraction: 0, leftFraction: 0, zoom: 'fit-width' }, pageMap: { anchorPattern: '^page(.+)$', segments: [] } },
    ]);
    expect(await svc.pdfStats()).toBeNull();
    const id = r.value.project.id;
    const scan = r.value.currentPdfId!;
    await expect(svc.readPdf(id, scan, 0, 1)).rejects.toThrow(); // not opened yet
    const o = await svc.openPdf(id, scan);
    expect(o).toEqual({ ok: true, value: { size: 15, initial: new TextEncoder().encode('%PDF-1.4\n%fake\n') } });
    expect(new TextDecoder().decode(await svc.readPdf(id, scan, 5, 8))).toBe('1.4');
    expect(await svc.pdfStats()).toEqual({ reads: 2, bytesRead: 18, size: 15 });
    expect(await svc.openPdf('other', scan)).toMatchObject({ ok: false, error: { code: 'project/no-project' } });
    expect(await svc.openPdf(id, 'nope')).toMatchObject({ ok: false, error: { code: 'pdf/no-scan' } });
    await svc.close();
    await expect(svc.readPdf(id, scan, 0, 1)).rejects.toThrow();
  });

  test('a missing PDF is an error, and opening is tried again later', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    await rm(pdf);
    const scan = r.value.currentPdfId!;
    expect(await svc.openPdf(r.value.project.id, scan)).toMatchObject({ ok: false, error: { code: 'project/pdf-missing' } });
    await writeFile(pdf, '%PDF-1.4\n');
    expect(await svc.openPdf(r.value.project.id, scan)).toMatchObject({ ok: true, value: { size: 9 } });
    await svc.close();
  });

  test('view state and page map are stored in the project, sanitized', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    const id = r.value.project.id;
    const scan = r.value.currentPdfId!;
    svc.setPdfView(id, scan, { pageIndex: 12, topFraction: 0.25, leftFraction: 0.5, zoom: 1.5 });
    svc.setPdfView(id, scan, { pageIndex: -3, zoom: 'nonsense' });
    expect(svc.setPageMap(id, scan, { anchorPattern: '^page(.+)$', segments: [{ fromLabel: '7', pdfIndexOffset: 4 }, { fromLabel: 'zz', pdfIndexOffset: 1 }] })).toEqual({
      anchorPattern: '^page(.+)$',
      segments: [{ fromLabel: '7', pdfIndexOffset: 4 }],
    });
    expect(svc.setPageMap('other', scan, { segments: [] })).toBeNull();
    expect(svc.setPageMap(id, 'nope', { segments: [] })).toBeNull();
    await svc.close();
    const reopened = await new ProjectService(store, silentLog()).open(id);
    if (!reopened.ok) throw new Error('open failed');
    expect(reopened.value.pdfs[0]!.view).toEqual({ pageIndex: 12, topFraction: 0.25, leftFraction: 0.5, zoom: 1.5 });
    expect(reopened.value.pdfs[0]!.pageMap.segments).toEqual([{ fromLabel: '7', pdfIndexOffset: 4 }]);
  });

  test('several scans: added, chosen, removed, each with its own view and page map', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    const id = r.value.project.id;
    const first = r.value.currentPdfId!;
    const pdf2 = path.join(dir, 'plates.pdf');
    await writeFile(pdf2, '%PDF-1.7\nplates\n');

    // Not a PDF, missing: refused, nothing changes.
    const notPdf = path.join(dir, 'x.pdf');
    await writeFile(notPdf, 'hello');
    expect(await svc.addPdf(id, notPdf)).toMatchObject({ ok: false, error: { code: 'project/not-pdf' } });
    expect(await svc.addPdf(id, path.join(dir, 'none.pdf'))).toMatchObject({ ok: false, error: { code: 'project/pdf-missing' } });
    expect(await svc.addPdf('other', pdf2)).toMatchObject({ ok: false, error: { code: 'project/no-project' } });

    const added = await svc.addPdf(id, pdf2);
    if (!added.ok) throw new Error('add failed');
    const second = added.value.id;
    expect(added.value).toMatchObject({ path: pdf2, pageMap: { segments: [] } });
    expect(svc.project!.currentPdfId).toBe(second);
    // The same file again: shown, not added twice (Windows compares paths case-insensitively).
    svc.selectPdf(id, first);
    const again = await svc.addPdf(id, process.platform === 'win32' ? pdf2.toUpperCase() : pdf2);
    expect(again.ok && again.value.id).toBe(second);
    expect(svc.project!.pdfs).toHaveLength(2);
    expect(svc.project!.currentPdfId).toBe(second);

    // Each scan opens on its own; its view and page map are its own.
    expect(await svc.openPdf(id, first)).toMatchObject({ ok: true, value: { size: 15 } });
    expect(await svc.openPdf(id, second)).toMatchObject({ ok: true, value: { size: 16 } });
    expect(new TextDecoder().decode(await svc.readPdf(id, second, 9, 15))).toBe('plates');
    expect(await svc.pdfStats()).toMatchObject({ size: 16 });
    svc.setPdfView(id, second, { pageIndex: 3, zoom: 2 });
    svc.setPageMap(id, second, { segments: [{ fromLabel: '1', pdfIndexOffset: 2 }] });
    expect(svc.project!.pdfs.find((s) => s.id === first)).toMatchObject({ view: { pageIndex: 0 }, pageMap: { segments: [] } });

    // Removing the scan shown shows the previous one (none after it); its file is closed, not deleted.
    expect(await svc.removePdf(id, second)).toEqual({ currentPdfId: first });
    await expect(svc.readPdf(id, second, 0, 1)).rejects.toThrow();
    await expect(readFile(pdf2, 'utf8')).resolves.toContain('plates');
    expect(await svc.removePdf(id, second)).toBeNull();
    svc.selectPdf(id, 'nope');
    expect(svc.project!.currentPdfId).toBe(first);

    // Added again later: a new scan with an empty page map; the choice of scan is kept in the project.
    const back = await svc.addPdf(id, pdf2);
    if (!back.ok) throw new Error('add failed');
    expect(back.value.pageMap.segments).toEqual([]);
    svc.selectPdf(id, first);
    await svc.close();
    const reopened = await new ProjectService(store, silentLog()).open(id);
    if (!reopened.ok) throw new Error('open failed');
    expect(reopened.value.pdfs.map((s) => s.path)).toEqual([pdf, pdf2]);
    expect(reopened.value.currentPdfId).toBe(first);

    // The last scan removed: the project has none, and still opens.
    const svc2 = new ProjectService(store, silentLog());
    await svc2.open(id);
    expect(await svc2.removePdf(id, first)).toEqual({ currentPdfId: back.value.id });
    expect(await svc2.removePdf(id, back.value.id)).toEqual({ currentPdfId: null });
    expect(await svc2.pdfStats()).toBeNull();
    await svc2.close();
    const empty = await new ProjectService(store, silentLog()).open(id);
    expect(empty.ok && [empty.value.pdfs, empty.value.currentPdfId]).toEqual([[], null]);
  });

  test('a version 1 project file: its PDF, view and page map become the one scan', async () => {
    const id = 'legacy-1';
    const file = path.join(store.dir, 'projects', `${id}.json`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(
      file,
      JSON.stringify({
        schemaVersion: 1,
        id,
        name: 'Old',
        pdfPath: pdf,
        epubRoot: epub,
        pdfView: { pageIndex: 7, topFraction: 0.5, leftFraction: 0, zoom: 1.25 },
        pageMap: { anchorPattern: '^page(.+)$', segments: [{ fromLabel: '3', pdfIndexOffset: 5 }] },
      }),
    );
    const svc = new ProjectService(store, silentLog());
    const r = await svc.open(id);
    if (!r.ok) throw new Error('open failed');
    expect(r.value.pdfs).toEqual([
      { id: r.value.currentPdfId, path: pdf, view: { pageIndex: 7, topFraction: 0.5, leftFraction: 0, zoom: 1.25 }, pageMap: { anchorPattern: '^page(.+)$', segments: [{ fromLabel: '3', pdfIndexOffset: 5 }] } },
    ]);
    await svc.close();
    const stored = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    expect(stored).toMatchObject({ schemaVersion: 2, currentPdfId: r.value.currentPdfId, pdfs: [{ path: pdf }] });
    expect(stored).not.toHaveProperty('pdfPath');
    expect(stored).not.toHaveProperty('pageMap');
  });

  test('project settings: <i>/<b> by default, stored per project, patched field by field, sanitized', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    expect(r.value.settings).toEqual({ newTags: { italic: 'i', bold: 'b' } });
    expect(svc.setSettings({ newTags: { italic: 'em' } })).toEqual({ newTags: { italic: 'em', bold: 'b' } });
    expect(svc.setSettings({ newTags: { bold: 'strong', italic: 'span' } })).toEqual({ newTags: { italic: 'em', bold: 'strong' } });
    expect(svc.setSettings('nonsense')).toEqual({ newTags: { italic: 'em', bold: 'strong' } });
    const id = r.value.project.id;
    await svc.close();
    expect(svc.setSettings({ newTags: { italic: 'i' } })).toBeNull();
    const reopened = await new ProjectService(store, silentLog()).open(id);
    if (!reopened.ok) throw new Error('open failed');
    expect(reopened.value.settings).toEqual({ newTags: { italic: 'em', bold: 'strong' } });
    // Another project keeps its own.
    const other = await new ProjectService(store, silentLog()).create({ ...input(), name: 'Other' });
    expect(other.ok && other.value.settings).toEqual({ newTags: { italic: 'i', bold: 'b' } });
  });

  test('errata list: empty at first, stored in the project, sanitized, refused for another project', async () => {
    const svc = new ProjectService(store, silentLog());
    const r = await svc.create(input());
    if (!r.ok) throw new Error('create failed');
    expect(r.value.errata).toEqual([]);
    const id = r.value.project.id;
    const pos = (offset: number) => ({ href: 'OEBPS/Text/Section0001.xhtml', blockIndex: 2, offset, affinity: 'before' });
    const e = {
      id: 'e1',
      href: 'OEBPS/Text/Section0001.xhtml',
      start: pos(4),
      end: pos(9),
      page: '8',
      original: 'grandeur',
      before: 'over past',
      after: '',
      correction: 'grandeur',
      note: '',
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:00:00.000Z',
    };
    expect(svc.setErrata(id, [e, { id: 'broken' }])).toEqual([e]);
    expect(svc.setErrata('other', [])).toBeNull();
    await svc.close();
    const reopened = await new ProjectService(store, silentLog()).open(id);
    if (!reopened.ok) throw new Error('open failed');
    expect(reopened.value.errata).toEqual([e]);
  });
});
