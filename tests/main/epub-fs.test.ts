import { promises as fs } from 'node:fs';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { sha256 } from '../../src/main/book.js';
import { HISTORY_LIMIT } from '../../src/main/epub-fs.js';
import { ProjectService } from '../../src/main/projects.js';
import { StateStore } from '../../src/main/store.js';
import type { SaveOutcome } from '../../src/shared/ipc.js';
import { FIXTURE_DIR } from '../helpers.js';
import { silentLog } from './log.js';

/** ARCHITECTURE §10, main: write guard, atomic save, external changes, backups, recovery, temp files, retry, BOM/CRLF. */

const DOC = 'OEBPS/Text/Section0001.xhtml';
let dir: string;
let epub: string;
let state: string;
/** The project folder: backups and recovery are kept here. */
let folder: string;
let store: StateStore;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-save-'));
  epub = path.join(dir, 'book');
  state = path.join(dir, 'state');
  folder = path.join(dir, 'project');
  await cp(path.join(FIXTURE_DIR, 'mini-epub'), epub, { recursive: true });
  await writeFile(path.join(dir, 'scan.pdf'), '%PDF-1.4\n%fake\n');
  store = new StateStore(state, silentLog(), 1);
  await store.load();
  clock = Date.UTC(2026, 10, 28, 10, 0, 0);
});
afterEach(async () => {
  await store.flush();
  await rm(dir, { recursive: true, force: true });
});

type Opts = ConstructorParameters<typeof ProjectService>[2];

async function openProject(opts: Opts = {}) {
  const log = silentLog();
  const svc = new ProjectService(store, log, { now: () => new Date((clock += 1000)), ...opts });
  // Several openProject() calls in one test: the second one opens the same folder.
  const r = (await store.hasProject(folder)) ? await svc.open(folder) : await svc.create({ folder, name: 'P', pdfPath: path.join(dir, 'scan.pdf'), epubRoot: epub });
  if (!r.ok) throw new Error(r.error.code);
  const id = r.value.id;
  const read = async (href = DOC) => {
    const d = await svc.read(href);
    if (!d.ok) throw new Error(d.error.code);
    return d.value;
  };
  return { svc, log, id, read };
}

const file = (href: string) => path.join(epub, ...href.split('/'));
const saved = (hash: string): { ok: true; value: SaveOutcome } => ({ ok: true, value: { kind: 'saved', hash } });

async function listFiles(root: string): Promise<string[]> {
  try {
    return (await readdir(root, { recursive: true, withFileTypes: true }))
      .filter((e) => e.isFile())
      .map((e) => path.relative(root, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
      .sort();
  } catch {
    return [];
  }
}

describe('write guard (§6.1)', () => {
  test('only XHTML manifest items inside the EPUB root can be written', async () => {
    const { svc, id, log } = await openProject();
    const opf = await readFile(file('OEBPS/content.opf'));
    for (const href of ['OEBPS/content.opf', 'OEBPS/ncx/toc.ncx', '../scan.pdf', 'OEBPS/Text/../../../scan.pdf', 'OEBPS/Text/missing.xhtml', 'mimetype']) {
      const r = await svc.save({ projectId: id, href, content: '<a/>', bom: false, expectedHash: null });
      expect(r, href).toEqual({ ok: false, error: { code: 'save/not-writable', params: { href } } });
    }
    expect(await readFile(file('OEBPS/content.opf'))).toEqual(opf);
    expect(await readFile(path.join(dir, 'scan.pdf'), 'utf8')).toBe('%PDF-1.4\n%fake\n');
    expect(log.lines.filter((l) => l.includes('write guard: refused'))).toHaveLength(6);
    expect(await svc.saveCopy({ projectId: id, href: 'OEBPS/content.opf', content: 'x', bom: false })).toMatchObject({ ok: false, error: { code: 'save/not-writable' } });
  });

  test('a manifest item that is a link pointing outside the EPUB is not writable', async () => {
    const outside = path.join(dir, 'outside.xhtml');
    await writeFile(outside, '<html/>');
    await rm(file(DOC));
    try {
      await fs.symlink(outside, file(DOC), 'file');
    } catch {
      return; // creating symlinks needs developer mode on Windows; nothing to check without one
    }
    const { svc, id } = await openProject();
    const r = await svc.save({ projectId: id, href: DOC, content: '<html/>', bom: false, expectedHash: sha256(Buffer.from('<html/>')) });
    expect(r).toMatchObject({ ok: false, error: { code: 'save/not-writable' } });
  });

  test('a call for another project is refused', async () => {
    const { svc, read } = await openProject();
    const d = await read();
    expect(await svc.save({ projectId: 'other', href: DOC, content: d.content, bom: d.bom, expectedHash: d.hash })).toMatchObject({ ok: false, error: { code: 'project/no-project' } });
  });

  test('an invalid document is never written', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const before = await readFile(file(DOC));
    const r = await svc.save({ projectId: id, href: DOC, content: d.content.replace('</body>', '</bdy>'), bom: d.bom, expectedHash: d.hash });
    expect(r).toEqual({ ok: false, error: { code: 'save/invalid', params: { href: DOC } } });
    expect(await readFile(file(DOC))).toEqual(before);
    expect(await listFiles(path.join(folder, 'backups'))).toEqual([]);
  });
});

describe('save pipeline (§6.2)', () => {
  test('save writes the content and returns the new hash; backups: original once, history of replaced versions', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const original = await readFile(file(DOC));
    const v1 = d.content.replace('</body>', '<p>one</p></body>');
    const r1 = await svc.save({ projectId: id, href: DOC, content: v1, bom: d.bom, expectedHash: d.hash });
    const disk1 = await readFile(file(DOC));
    expect(disk1.toString('utf8')).toBe(v1);
    expect(r1).toEqual(saved(sha256(disk1)));

    const v2 = v1.replace('one', 'two');
    const r2 = await svc.save({ projectId: id, href: DOC, content: v2, bom: d.bom, expectedHash: sha256(disk1) });
    expect(r2).toEqual(saved(sha256(Buffer.from(v2))));

    const backups = path.join(folder, 'backups');
    expect(await readFile(path.join(backups, 'originals', DOC))).toEqual(original);
    const history = await listFiles(path.join(backups, 'history', DOC));
    expect(history).toHaveLength(2);
    expect(await readFile(path.join(backups, 'history', DOC, history[0]!))).toEqual(original);
    expect(await readFile(path.join(backups, 'history', DOC, history[1]!), 'utf8')).toBe(v1);
    // No temp files are left anywhere in the EPUB.
    expect((await listFiles(epub)).filter((f) => f.endsWith('.epw-tmp'))).toEqual([]);
  });

  test('the original is never overwritten, even by a later project open', async () => {
    const first = await openProject();
    const d = await first.read();
    const original = await readFile(file(DOC));
    const v1 = d.content.replace('</body>', '<p>one</p></body>');
    await first.svc.save({ projectId: first.id, href: DOC, content: v1, bom: false, expectedHash: d.hash });
    await first.svc.close();
    const re = await first.svc.open(folder);
    if (!re.ok) throw new Error(re.error.code);
    const d2 = await first.read();
    await first.svc.save({ projectId: re.value.id, href: DOC, content: v1 + '\n', bom: false, expectedHash: d2.hash });
    expect(await readFile(path.join(folder, 'backups', 'originals', DOC))).toEqual(original);
  });

  test(`history keeps the last ${HISTORY_LIMIT} versions`, async () => {
    const { svc, id, read } = await openProject();
    let d = await read();
    for (let i = 0; i < HISTORY_LIMIT + 4; i++) {
      const content = d.content.replace(/(<\/body>)/, `<p>v${i}</p>$1`);
      const r = await svc.save({ projectId: id, href: DOC, content, bom: false, expectedHash: d.hash });
      expect(r.ok && r.value.kind).toBe('saved');
      d = await read();
    }
    const history = path.join(folder, 'backups', 'history', DOC);
    const kept = await listFiles(history);
    expect(kept).toHaveLength(HISTORY_LIMIT);
    // The newest one is the version before the last save.
    expect(await readFile(path.join(history, kept.at(-1)!), 'utf8')).toContain(`<p>v${HISTORY_LIMIT + 2}</p>`);
  });

  test('saving the content already on disk writes nothing', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const st = await fs.stat(file(DOC));
    expect(await svc.save({ projectId: id, href: DOC, content: d.content, bom: d.bom, expectedHash: d.hash })).toEqual(saved(d.hash));
    expect((await fs.stat(file(DOC))).mtimeMs).toBe(st.mtimeMs);
    expect(await listFiles(path.join(folder, 'backups'))).toEqual([]);
  });

  test('external change: nothing is written, the disk hash is reported; overwriting needs that hash', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const external = d.content.replace('</body>', '<p>edited elsewhere</p></body>');
    await writeFile(file(DOC), external);
    const mine = d.content.replace('</body>', '<p>mine</p></body>');
    const r = await svc.save({ projectId: id, href: DOC, content: mine, bom: false, expectedHash: d.hash });
    const diskHash = sha256(Buffer.from(external));
    expect(r).toEqual({ ok: true, value: { kind: 'conflict', diskHash } });
    expect(await readFile(file(DOC), 'utf8')).toBe(external);

    // Overwrite: the external version goes to the history first.
    expect(await svc.save({ projectId: id, href: DOC, content: mine, bom: false, expectedHash: diskHash })).toEqual(saved(sha256(Buffer.from(mine))));
    expect(await readFile(file(DOC), 'utf8')).toBe(mine);
    const history = path.join(folder, 'backups', 'history', DOC);
    expect(await readFile(path.join(history, (await listFiles(history))[0]!), 'utf8')).toBe(external);
  });

  test('a deleted file is an external change too (disk hash null)', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    await rm(file(DOC));
    expect(await svc.save({ projectId: id, href: DOC, content: d.content, bom: false, expectedHash: d.hash })).toEqual({ ok: true, value: { kind: 'conflict', diskHash: null } });
  });

  test('a copy goes to the backups folder, never into the EPUB', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const before = await listFiles(epub);
    const r = await svc.saveCopy({ projectId: id, href: DOC, content: 'my <version>', bom: true });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(path.relative(path.join(folder, 'backups', 'copies', DOC), r.value.path)).not.toMatch(/^\.\./);
    expect(await readFile(r.value.path)).toEqual(Buffer.from('﻿my <version>', 'utf8'));
    expect(await listFiles(epub)).toEqual(before);
    expect(d.hash).toBe(sha256(await readFile(file(DOC))));
  });

  test('BOM and CRLF line endings round-trip byte for byte', async () => {
    const crlf = '﻿<?xml version="1.0" encoding="utf-8"?>\r\n<html xmlns="http://www.w3.org/1999/xhtml">\r\n<body>\r\n<p>a</p>\n</body>\r\n</html>\r\n';
    await writeFile(file(DOC), crlf, 'utf8');
    const { svc, id, read } = await openProject();
    const d = await read();
    expect(d.bom).toBe(true);
    expect(d.content).toBe(crlf.slice(1));
    const edited = d.content.replace('<p>a</p>', '<p>b</p>');
    const r = await svc.save({ projectId: id, href: DOC, content: edited, bom: d.bom, expectedHash: d.hash });
    expect(r.ok).toBe(true);
    expect(await readFile(file(DOC))).toEqual(Buffer.from('﻿' + edited, 'utf8'));
    expect((await readFile(file(DOC), 'utf8')).match(/\r\n/g)).toHaveLength(5);
  });

  test('a locked file is retried, then the save succeeds', async () => {
    let failures = 0;
    const rename = async (a: string, b: string) => {
      if (b.endsWith('.xhtml') && failures < 3) {
        failures++;
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      await fs.rename(a, b);
    };
    const { svc, id, read } = await openProject({ atomic: { rename, initialDelayMs: 1 } });
    const d = await read();
    const content = d.content.replace('</body>', '<p>x</p></body>');
    expect(await svc.save({ projectId: id, href: DOC, content, bom: false, expectedHash: d.hash })).toMatchObject({ ok: true, value: { kind: 'saved' } });
    expect(failures).toBe(3);
    expect(await readFile(file(DOC), 'utf8')).toBe(content);
  });

  test('a file that stays locked: error, the old content stays, no temp file is left', async () => {
    const rename = async (a: string, b: string) => {
      if (b.endsWith('.xhtml')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      await fs.rename(a, b);
    };
    const { svc, id, read } = await openProject({ atomic: { rename, initialDelayMs: 1 } });
    const d = await read();
    const before = await readFile(file(DOC));
    const r = await svc.save({ projectId: id, href: DOC, content: d.content + ' ', bom: false, expectedHash: d.hash });
    expect(r).toEqual({ ok: false, error: { code: 'save/failed', params: { href: DOC, detail: 'EBUSY' } } });
    expect(await readFile(file(DOC))).toEqual(before);
    expect((await listFiles(epub)).filter((f) => f.endsWith('.epw-tmp'))).toEqual([]);
  });
});

describe('temp files', () => {
  test('stray .*.epw-tmp files are removed on project open; nothing else is touched', async () => {
    const text = path.join(epub, 'OEBPS', 'Text');
    await writeFile(path.join(text, '.Section0001.xhtml.epw-tmp'), 'half');
    await writeFile(path.join(epub, '.x.epw-tmp'), 'half');
    const keep = ['Section0001.xhtml.epw-tmp', '.epw-tmp', '.a.epw-tmp.bak', 'notes.txt'];
    for (const k of keep) await writeFile(path.join(text, k), 'keep');
    await openProject();
    const left = await listFiles(epub);
    expect(left).not.toContain('OEBPS/Text/.Section0001.xhtml.epw-tmp');
    expect(left).not.toContain('.x.epw-tmp');
    for (const k of keep) expect(left).toContain(`OEBPS/Text/${k}`);
  });
});

describe('recovery journal (§6.4)', () => {
  test('snapshots are listed with the disk version; a save or a discard removes them', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const draft = d.content.replace('</body>', '<p>draft</p></body>');
    await svc.writeRecovery(id, DOC, draft, false, d.hash);
    await svc.writeRecovery(id, 'OEBPS/Text/Section0002.xhtml', 'broken <p', false, 'h2');
    await svc.writeRecovery(id, 'OEBPS/content.opf', 'nope', false, null); // not writable: ignored

    const entries = await svc.listRecovery(id);
    expect(entries.map((e) => e.href)).toEqual([DOC, 'OEBPS/Text/Section0002.xhtml']);
    expect(entries[0]).toMatchObject({ href: DOC, content: draft, bom: false, baseHash: d.hash, disk: { content: d.content, hash: d.hash } });
    expect(entries[1]).toMatchObject({ content: 'broken <p', baseHash: 'h2' });
    expect(entries[0]!.savedAt).toMatch(/^2026-11-28T/);

    await svc.save({ projectId: id, href: DOC, content: draft, bom: false, expectedHash: d.hash });
    await svc.discardRecovery(id, 'OEBPS/Text/Section0002.xhtml');
    expect(await svc.listRecovery(id)).toEqual([]);
  });

  test('a snapshot sent after a save is kept (operations on one file run in order)', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    const a = d.content.replace('</body>', '<p>a</p></body>');
    const b = d.content.replace('</body>', '<p>ab</p></body>');
    const s = svc.save({ projectId: id, href: DOC, content: a, bom: false, expectedHash: d.hash });
    const w = svc.writeRecovery(id, DOC, b, false, d.hash);
    await Promise.all([s, w]);
    expect((await svc.listRecovery(id)).map((e) => e.content)).toEqual([b]);
  });

  test('snapshots survive a restart and stay per project; a corrupt one is skipped and kept', async () => {
    const { svc, id, read } = await openProject();
    const d = await read();
    await svc.writeRecovery(id, DOC, 'draft', false, d.hash);
    await svc.close();
    const corrupt = path.join(folder, 'recovery', 'OEBPS', 'Text', 'Section0002.xhtml.json');
    await writeFile(corrupt, '{not json');
    const again = new ProjectService(store, silentLog());
    const re = await again.open(folder);
    if (!re.ok) throw new Error(re.error.code);
    expect((await again.listRecovery(re.value.id)).map((e) => [e.href, e.content])).toEqual([[DOC, 'draft']]);
    expect(re.value.id).toBe(id);
    expect(await again.listRecovery('someone-else')).toEqual([]);
    expect(await readFile(corrupt, 'utf8')).toBe('{not json');
  });

  test('the disk version of a deleted file is null', async () => {
    const { svc, id } = await openProject();
    await svc.writeRecovery(id, DOC, 'draft', false, 'h');
    await rm(file(DOC));
    expect((await svc.listRecovery(id))[0]!.disk).toBeNull();
  });
});
