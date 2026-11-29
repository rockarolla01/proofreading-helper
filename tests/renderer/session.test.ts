import { createHash } from 'node:crypto';
import { EditorState } from '@codemirror/state';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { contentOf, saveStatus, Session, type SessionApi } from '../../src/renderer/session/session.js';
import type { RecoverySnapshot, SaveRequest } from '../../src/shared/ipc.js';
import { wrap } from '../helpers.js';

/** The session layer (§4 `session/`, §6.2, §6.4) against an in-memory "main process". */

const A = 'Text/a.xhtml';
const B = 'Text/b.xhtml';
const hash = (s: string, bom = false) => createHash('sha256').update((bom ? '﻿' : '') + s).digest('hex');
const valid = (text: string) => wrap(`<p>${text}</p>`);

class FakeMain implements SessionApi {
  disk = new Map<string, { content: string; bom: boolean }>();
  journal = new Map<string, RecoverySnapshot>();
  saves: SaveRequest[] = [];
  /** Resolves a held save; when set, saves wait for it. */
  hold: Promise<void> | null = null;

  constructor(files: Record<string, string>) {
    for (const [href, content] of Object.entries(files)) this.disk.set(href, { content, bom: false });
  }
  readDocument: SessionApi['readDocument'] = async (href) => {
    const f = this.disk.get(href);
    if (!f) return { ok: false, error: { code: 'document/not-in-book', params: { href } } };
    return { ok: true, value: { href, content: f.content, bom: f.bom, hash: hash(f.content, f.bom) } };
  };
  saveDocument: SessionApi['saveDocument'] = async (req) => {
    this.saves.push(req);
    const f = this.disk.get(req.href);
    const diskHash = f ? hash(f.content, f.bom) : null;
    if (diskHash !== req.expectedHash) return { ok: true, value: { kind: 'conflict', diskHash } };
    // Main runs one file's operations in order: a snapshot sent after this request is written after the deletion.
    this.journal.delete(req.href);
    if (this.hold) await this.hold;
    this.disk.set(req.href, { content: req.content, bom: req.bom });
    return { ok: true, value: { kind: 'saved', hash: hash(req.content, req.bom) } };
  };
  saveDocumentCopy: SessionApi['saveDocumentCopy'] = async (req) => ({ ok: true, value: { path: `copies/${req.href}` } });
  writeRecovery: SessionApi['writeRecovery'] = async (s) => {
    this.journal.set(s.href, s);
  };
  discardRecovery: SessionApi['discardRecovery'] = async (ref) => {
    this.journal.delete(ref.href);
  };
}

const createState = (doc: string) => EditorState.create({ doc, extensions: EditorState.lineSeparator.of('\n') });

let main: FakeMain;
let session: Session;

beforeEach(() => {
  vi.useFakeTimers();
  main = new FakeMain({ [A]: valid('one'), [B]: valid('bee') });
  session = new Session('p1', main, createState);
});
afterEach(() => {
  session.dispose();
  vi.useRealTimers();
});

async function open(href: string) {
  const r = await session.load(href);
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

/** Type like the editor does: a transaction on the current state, handed back to the session. */
function type(href: string, find: string, replace: string) {
  const d = session.get(href)!;
  const content = contentOf(d);
  const at = content.indexOf(find);
  if (at < 0) throw new Error(`${find} not found`);
  const tr = d.state.update({ changes: { from: at, to: at + find.length, insert: replace } });
  session.update(href, tr.state, tr.docChanged);
}

describe('session', () => {
  test('autosave 1.5 s after the last change; status unsaved → saving → saved', async () => {
    const d = await open(A);
    expect(saveStatus(d).kind).toBe('clean');
    type(A, 'one', 'two');
    expect(saveStatus(d).kind).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(1000);
    type(A, 'two', 'three');
    await vi.advanceTimersByTimeAsync(1400);
    expect(main.saves).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(main.saves.map((s) => s.content)).toEqual([valid('three')]);
    expect(main.disk.get(A)!.content).toBe(valid('three'));
    expect(saveStatus(d).kind).toBe('saved');
    expect(d.savedHash).toBe(hash(valid('three')));
  });

  test('an invalid draft is never written; it is snapshotted; fixing it saves', async () => {
    const d = await open(A);
    type(A, '</p>', '</q>');
    await vi.advanceTimersByTimeAsync(300);
    expect(d.parsed.valid).toBe(false);
    expect(d.lastValid?.valid).toBe(true); // the visual pane keeps the last valid projection
    expect(saveStatus(d).kind).toBe('invalid');
    await vi.advanceTimersByTimeAsync(5000);
    expect(main.saves).toEqual([]);
    expect(main.journal.get(A)?.content).toBe(contentOf(d));
    expect(main.journal.get(A)?.baseHash).toBe(hash(valid('one')));
    // An explicit save (Ctrl+S) doesn't write it either.
    await session.save(A);
    expect(main.saves).toEqual([]);

    type(A, '</q>', '</p>');
    type(A, 'one', 'uno');
    await vi.advanceTimersByTimeAsync(1600);
    expect(main.disk.get(A)!.content).toBe(valid('uno'));
    expect(main.journal.has(A)).toBe(false);
  });

  test('switching documents keeps drafts in memory; flushing saves at once', async () => {
    await open(A);
    type(A, 'one', 'two');
    await open(B);
    await session.save(A);
    expect(main.disk.get(A)!.content).toBe(valid('two'));
    type(B, 'bee', '</p'); // invalid
    // Back to A and to B again: the same objects, B's draft is still there.
    expect(contentOf(await open(B))).toBe(valid('</p'));
    expect(main.saves).toHaveLength(1);
  });

  test('snapshots every 2 s while dirty; removed when the content is back to the saved one', async () => {
    const d = await open(A);
    type(A, '<p>', '<p'); // invalid, so the autosave doesn't save it first
    await vi.advanceTimersByTimeAsync(1000);
    expect(main.journal.size).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(main.journal.get(A)?.content).toBe(valid('one').replace('<p>', '<p'));
    // Undo back to the saved content.
    type(A, '<pone', '<p>one');
    await vi.advanceTimersByTimeAsync(2000);
    expect(main.journal.has(A)).toBe(false);
    expect(main.saves).toEqual([]);
    expect(saveStatus(d).kind).toBe('clean');
  });

  test('a snapshot taken during a save stays (the save removed only the older one)', async () => {
    const d = await open(A);
    type(A, 'one', 'two');
    let release!: () => void;
    main.hold = new Promise((r) => (release = r));
    const saving = session.save(A);
    expect(saveStatus(d).kind).toBe('saving');
    type(A, 'two', 'three');
    await session.writeSnapshots();
    expect(main.journal.get(A)?.content).toBe(valid('three'));
    main.hold = null;
    release();
    await saving;
    // The save removed only the snapshot sent before it; the session doesn't remove the newer one.
    await session.writeSnapshots();
    expect(saveStatus(d).kind).toBe('unsaved');
    expect(main.journal.get(A)?.content).toBe(valid('three'));
  });

  test('external change: conflict status, autosave stops; overwrite saves over the new disk version', async () => {
    const d = await open(A);
    main.disk.set(A, { content: valid('theirs'), bom: false });
    type(A, 'one', 'mine');
    await vi.advanceTimersByTimeAsync(1600);
    expect(saveStatus(d)).toEqual({ kind: 'conflict', diskHash: hash(valid('theirs')) });
    expect(main.disk.get(A)!.content).toBe(valid('theirs'));
    type(A, 'mine', 'mine!');
    await vi.advanceTimersByTimeAsync(1600);
    expect(main.saves).toHaveLength(1);

    await session.resolveConflict(A, 'overwrite');
    expect(main.disk.get(A)!.content).toBe(valid('mine!'));
    expect(saveStatus(d).kind).toBe('saved');
  });

  test('external change: reload takes the disk version; copy keeps mine in the backups, then reloads', async () => {
    await open(A);
    main.disk.set(A, { content: valid('theirs'), bom: false });
    type(A, 'one', 'mine');
    await vi.advanceTimersByTimeAsync(2100);
    expect(main.journal.has(A)).toBe(true);
    const copy = vi.spyOn(main, 'saveDocumentCopy');
    const r = await session.resolveConflict(A, 'copy');
    expect(r).toEqual({ ok: true, value: { copyPath: `copies/${A}` } });
    expect(copy.mock.calls[0]![0]).toMatchObject({ href: A, content: valid('mine') });
    const d = session.get(A)!;
    expect(contentOf(d)).toBe(valid('theirs'));
    expect(saveStatus(d).kind).toBe('clean');
    expect(main.journal.has(A)).toBe(false);

    main.disk.set(A, { content: valid('again'), bom: false });
    type(A, 'theirs', 'x');
    await vi.advanceTimersByTimeAsync(1600);
    await session.resolveConflict(A, 'reload');
    expect(contentOf(session.get(A)!)).toBe(valid('again'));
  });

  test('a failed save shows the error and is retried on the next change', async () => {
    const d = await open(A);
    const spy = vi.spyOn(main, 'saveDocument').mockResolvedValueOnce({ ok: false, error: { code: 'save/failed', params: { href: A, detail: 'EBUSY' } } });
    type(A, 'one', 'two');
    await vi.advanceTimersByTimeAsync(1600);
    expect(saveStatus(d)).toEqual({ kind: 'error', error: { code: 'save/failed', params: { href: A, detail: 'EBUSY' } } });
    type(A, 'two', 'three');
    expect(saveStatus(d).kind).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(1600);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(main.disk.get(A)!.content).toBe(valid('three'));
  });

  test('settle: saves valid drafts, snapshots the rest, returns what is still unsaved', async () => {
    await open(A);
    await open(B);
    type(A, 'one', 'two');
    type(B, '</p>', '</q>');
    const unsaved = await session.settle();
    expect(unsaved).toEqual([B]);
    expect(main.disk.get(A)!.content).toBe(valid('two'));
    expect(main.journal.get(B)?.content).toBe(contentOf(session.get(B)!));
    await session.discardDrafts(unsaved);
    expect(main.journal.size).toBe(0);
  });

  test('autosave off: nothing is written until an explicit save; drafts are still snapshotted', async () => {
    session.setAutosave(false);
    const d = await open(A);
    type(A, 'one', 'two');
    await vi.advanceTimersByTimeAsync(5000);
    expect(main.saves).toEqual([]);
    expect(saveStatus(d).kind).toBe('unsaved');
    expect(main.journal.get(A)?.content).toBe(valid('two')); // crash safety is unchanged
    // Leaving the document keeps the draft in memory and doesn't write it.
    await session.leave(A);
    expect(main.saves).toEqual([]);
    // Ctrl+S writes it.
    await session.save(A);
    expect(main.disk.get(A)!.content).toBe(valid('two'));
    expect(saveStatus(d).kind).toBe('saved');
  });

  test('autosave off: settle saves nothing and reports every draft; canSave tells the valid ones; saveAll writes them', async () => {
    session.setAutosave(false);
    await open(A);
    await open(B);
    type(A, 'one', 'two');
    type(B, '</p>', '</q>');
    expect(await session.settle()).toEqual([A, B]);
    expect(main.saves).toEqual([]);
    expect([session.canSave(A), session.canSave(B)]).toEqual([true, false]);
    await session.saveAll();
    expect(main.disk.get(A)!.content).toBe(valid('two'));
    expect(await session.settle()).toEqual([B]);
  });

  test('turning autosave off cancels a scheduled save; turning it on saves what is waiting', async () => {
    await open(A);
    type(A, 'one', 'two');
    await vi.advanceTimersByTimeAsync(1000);
    session.setAutosave(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(main.saves).toEqual([]);
    session.setAutosave(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(main.disk.get(A)!.content).toBe(valid('two'));
  });

  test('restore: the draft is dirty and autosaves; a changed disk file gives a conflict instead', async () => {
    const draft = valid('restored');
    const d = session.restore({ href: A, content: draft, bom: false, baseHash: hash(valid('one')), savedAt: '', disk: { content: valid('one'), hash: hash(valid('one')) } });
    expect(saveStatus(d).kind).toBe('unsaved');
    await vi.advanceTimersByTimeAsync(1600);
    expect(main.disk.get(A)!.content).toBe(draft);

    main.disk.set(B, { content: valid('changed'), bom: false });
    const e = session.restore({ href: B, content: valid('mine'), bom: false, baseHash: hash(valid('bee')), savedAt: '', disk: { content: valid('changed'), hash: hash(valid('changed')) } });
    await vi.advanceTimersByTimeAsync(1600);
    expect(saveStatus(e).kind).toBe('conflict');
    expect(main.disk.get(B)!.content).toBe(valid('changed'));
  });

  test('BOM is kept; CRLF content round-trips (positions are string offsets, §6.3)', async () => {
    const crlf = valid('one').replace(/\n/g, '\r\n');
    main.disk.set(A, { content: crlf, bom: true });
    const d = await open(A);
    expect(d.state.doc.length).toBe(crlf.length);
    type(A, 'one', 'two');
    await vi.advanceTimersByTimeAsync(1600);
    expect(main.disk.get(A)).toEqual({ content: crlf.replace('one', 'two'), bom: true });
  });

  test('dispose: nothing is saved afterwards', async () => {
    await open(A);
    type(A, 'one', 'two');
    session.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(main.saves).toEqual([]);
    expect(main.journal.size).toBe(0);
  });
});
