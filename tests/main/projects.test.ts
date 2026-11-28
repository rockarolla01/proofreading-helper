import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
