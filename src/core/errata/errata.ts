import { dirname, normalize } from '../epub/path.js';
import { makePosition, sourceToPosition, type LogicalPosition } from '../position/position.js';
import { wordAtSource } from '../projection/word.js';
import type { Block, Projection, Unit } from '../projection/types.js';
import { escapeText } from '../xhtml/escape.js';

/**
 * The errata list (ARCHITECTURE §8.1): misprints the proofreader notes while reading, each with its printed page
 * and the corrected text. The list is kept in the project file; it never changes the EPUB. Pure, so it is tested
 * directly; the UI formats nothing itself.
 */

/** Where an entry is in its document: display positions of its first and past-its-last character. */
export interface ErratumLocation {
  start: LogicalPosition;
  end: LogicalPosition;
}

export interface Erratum extends ErratumLocation {
  id: string;
  /** The document, relative to the EPUB root. */
  href: string;
  /** The printed page label (`30`, `xxviii`); empty when it is not known. */
  page: string;
  /** The page anchor the page came from, for a link in the exported list. */
  pageAnchor?: { href: string; id: string };
  /** The text as it stands in the book. */
  original: string;
  /**
   * A few words on each side, to tell entries of the same word apart. The spacing next to the text is kept
   * (`over past ` + `granduer`, `Venus` + `! Even the`), so they are joined as they are.
   */
  before: string;
  after: string;
  /** The corrected text. */
  correction: string;
  note: string;
  /** ISO times. */
  createdAt: string;
  updatedAt: string;
}

/** The text an entry is about, found from a selection or the caret. */
export interface ErratumText extends ErratumLocation {
  original: string;
  before: string;
  after: string;
  /** Source offset of its first character (for the page anchor before it). */
  sourceFrom: number;
}

/** Words of context kept on each side. */
export const CONTEXT_WORDS = 3;
/** Longest stored text; longer selections are refused by the UI (a misprint is a few words). */
export const MAX_ERRATUM_TEXT = 500;

/** A unit as plain text: a marker of a line break counts as a space, other markers as nothing. */
function unitText(u: Unit): string {
  if (u.kind === 'atom') return u.atom.type === 'br' ? ' ' : '';
  return u.text;
}

const blank = (u: Unit | undefined) => !u || u.kind === 'space' || (u.kind === 'atom' && u.atom.type !== 'image') || /^\s$/u.test(u.text);

function textOf(units: readonly Unit[]): string {
  return units.map(unitText).join('').replace(/\s+/gu, ' ');
}

const BEFORE = new RegExp(String.raw`(?:\S+ ?){1,${CONTEXT_WORDS}}$`, 'u');
const AFTER = new RegExp(String.raw`^(?: ?\S+){1,${CONTEXT_WORDS}}`, 'u');

function contextBefore(block: Block, offset: number): string {
  return BEFORE.exec(textOf(block.units.slice(0, offset)))?.[0] ?? '';
}

function contextAfter(block: Block, offset: number): string {
  return AFTER.exec(textOf(block.units.slice(offset)))?.[0] ?? '';
}

/**
 * The text of a selection given as source offsets `[from, to]` (from either pane), or the word at `from` when the
 * selection is empty. Spaces and markers at its edges are left out; a selection across blocks joins them with a
 * space. `null` when there is no text: an empty selection off a word, or only spaces and markers.
 */
export function erratumTextAt(proj: Projection, href: string, from: number, to: number): ErratumText | null {
  if (from > to) [from, to] = [to, from];
  let a: { block: Block; offset: number };
  let b: { block: Block; offset: number };
  if (from === to) {
    const w = wordAtSource(proj, from);
    if (!w) return null;
    a = { block: w.block, offset: w.start };
    b = { block: w.block, offset: w.end };
  } else {
    const pa = sourceToPosition(proj, href, from);
    const pb = sourceToPosition(proj, href, to);
    if (!pa || !pb) return null;
    a = { block: proj.blocks[pa.blockIndex]!, offset: pa.offset };
    b = { block: proj.blocks[pb.blockIndex]!, offset: pb.offset };
  }
  // Skip blank units at the edges, moving across block boundaries.
  const blocks = proj.blocks;
  while (a.block.index < b.block.index || (a.block.index === b.block.index && a.offset < b.offset)) {
    if (a.offset >= a.block.units.length) {
      a = { block: blocks[a.block.index + 1]!, offset: 0 };
      continue;
    }
    if (!blank(a.block.units[a.offset])) break;
    a = { block: a.block, offset: a.offset + 1 };
  }
  while (a.block.index < b.block.index || (a.block.index === b.block.index && a.offset < b.offset)) {
    if (b.offset <= 0) {
      const prev = blocks[b.block.index - 1]!;
      b = { block: prev, offset: prev.units.length };
      continue;
    }
    if (!blank(b.block.units[b.offset - 1])) break;
    b = { block: b.block, offset: b.offset - 1 };
  }
  if (a.block.index > b.block.index || (a.block.index === b.block.index && a.offset >= b.offset)) return null;

  const parts: string[] = [];
  for (let i = a.block.index; i <= b.block.index; i++) {
    const block = blocks[i]!;
    parts.push(textOf(block.units.slice(i === a.block.index ? a.offset : 0, i === b.block.index ? b.offset : block.units.length)).trim());
  }
  const original = parts.filter(Boolean).join(' ');
  if (!original) return null;
  return {
    start: makePosition(href, a.block, a.offset, 'before'),
    end: makePosition(href, b.block, b.offset, 'after'),
    original,
    before: contextBefore(a.block, a.offset),
    after: contextAfter(b.block, b.offset),
    sourceFrom: a.block.units[a.offset]!.from,
  };
}

// ------------------------------------------------------------------ the stored list

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown): x is string => typeof x === 'string';
const count = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;

function sanitizePosition(x: unknown, href: string): LogicalPosition | null {
  if (!isObject(x) || !count(x.blockIndex) || !count(x.offset)) return null;
  const p: LogicalPosition = { href, blockIndex: x.blockIndex, offset: x.offset, affinity: x.affinity === 'after' ? 'after' : 'before' };
  if (str(x.blockId)) p.blockId = x.blockId;
  return p;
}

/** One stored entry, or `null` when it can't be used. Text fields are cut to a sane length. */
export function sanitizeErratum(x: unknown): Erratum | null {
  if (!isObject(x) || !str(x.id) || x.id === '' || !str(x.href) || x.href === '' || !str(x.original)) return null;
  const start = sanitizePosition(x.start, x.href);
  const end = sanitizePosition(x.end, x.href);
  if (!start || !end) return null;
  const text = (v: unknown, max = MAX_ERRATUM_TEXT) => (str(v) ? v.slice(0, max) : '');
  const now = new Date().toISOString();
  const e: Erratum = {
    id: x.id.slice(0, 64),
    href: x.href,
    start,
    end,
    page: text(x.page, 32).trim(),
    original: text(x.original),
    before: text(x.before, 200),
    after: text(x.after, 200),
    correction: text(x.correction),
    note: text(x.note, 2000),
    createdAt: str(x.createdAt) ? x.createdAt : now,
    updatedAt: str(x.updatedAt) ? x.updatedAt : str(x.createdAt) ? x.createdAt : now,
  };
  const pa = x.pageAnchor;
  if (isObject(pa) && str(pa.href) && str(pa.id) && pa.id !== '') e.pageAnchor = { href: pa.href, id: pa.id };
  return e;
}

/** A stored list: bad entries and repeated ids dropped. */
export function sanitizeErrata(raw: unknown): Erratum[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: Erratum[] = [];
  for (const x of raw) {
    const e = sanitizeErratum(x);
    if (!e || seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

/** Book order: documents in spine order (`documents`, unknown ones last), then by position in the document. */
export function sortErrata(list: readonly Erratum[], documents: readonly string[]): Erratum[] {
  const rank = new Map(documents.map((h, i) => [h, i]));
  const r = (h: string) => rank.get(h) ?? documents.length;
  return [...list].sort(
    (x, y) =>
      r(x.href) - r(y.href) ||
      (x.href < y.href ? -1 : x.href > y.href ? 1 : 0) ||
      x.start.blockIndex - y.start.blockIndex ||
      x.start.offset - y.start.offset ||
      (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0),
  );
}

// ------------------------------------------------------------------ export

/** Words the exported list needs, in the language the person chose (the core holds no UI text, §4.1). */
export interface ErrataWords {
  /** `Page 30`. */
  page(label: string): string;
  /** The heading of a document's group: its TOC title or file name. */
  group(href: string): string;
}

/** Path of `target` relative to the folder of `from` (both relative to the EPUB root). */
export function relativeHref(from: string, target: string): string {
  const base = dirname(normalize(from)).split('/').filter(Boolean);
  const parts = normalize(target).split('/');
  let i = 0;
  while (i < base.length && i < parts.length - 1 && base[i] === parts[i]) i++;
  return [...base.slice(i).map(() => '..'), ...parts.slice(i)].join('/');
}

const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** Plain text, one entry per line, grouped by document: `Page 8: over past [granduer] ⇒ grandeur (note)`. */
export function errataText(sorted: readonly Erratum[], words: ErrataWords): string {
  const lines: string[] = [];
  let group: string | null = null;
  for (const e of sorted) {
    if (e.href !== group) {
      if (group !== null) lines.push('');
      group = e.href;
      lines.push(words.group(e.href));
    }
    const ctx = `${e.before}[${e.original}]${e.after}`;
    const page = e.page ? `${words.page(e.page)}: ` : '';
    lines.push(`${page}${ctx} ⇒ ${e.correction}${e.note ? ` (${e.note})` : ''}`);
  }
  return lines.join('\n');
}

/**
 * XHTML in the markup of the reference book's errata pages: a `div.errataGroup` per document, an
 * `li` per entry, the page linked to its anchor. Links are relative to `targetHref`, the document the list is
 * meant for (the first entry's document folder when not given).
 */
export function errataXhtml(sorted: readonly Erratum[], words: ErrataWords, targetHref?: string): string {
  const out: string[] = [];
  let group: string | null = null;
  const base = targetHref ?? sorted[0]?.href ?? '';
  for (const e of sorted) {
    if (e.href !== group) {
      if (group !== null) out.push('  </ul>', '</div>');
      group = e.href;
      out.push('<div class="errataGroup">', `  <p class="errataHeader">${escapeText(words.group(e.href))}</p>`, '  <ul class="errataItem">');
    }
    let page = '';
    if (e.page) {
      const label = escapeText(words.page(e.page));
      const link = e.pageAnchor ? `<a href="${escapeAttr(`${relativeHref(base, e.pageAnchor.href)}#${e.pageAnchor.id}`)}">${label}</a>` : label;
      page = `<span class="errataPage">${link}: </span>`;
    }
    const before = escapeText(e.before);
    const after = escapeText(e.after);
    const note = e.note ? ` (<i>${escapeText(e.note)}</i>)` : '';
    out.push(`    <li>${page}${before}<b>${escapeText(e.original)}</b>${after} ⇒ ${escapeText(e.correction)}${note}</li>`);
  }
  if (group !== null) out.push('  </ul>', '</div>');
  return out.join('\n');
}
