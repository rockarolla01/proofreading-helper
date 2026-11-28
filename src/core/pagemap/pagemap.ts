/**
 * Page map (ARCHITECTURE §9): the printed page labels of the EPUB's page anchors ↔ PDF page indices.
 *
 * Labels are numbers in one of two sequences, arabic (`30`) and roman (`xxviii`); each has its own segments.
 * A segment maps every label of its sequence from `fromLabel` up to the next segment's start:
 * `pdfIndex = floor(value / pagesPerSheet) + pdfIndexOffset`. `pagesPerSheet` is 2 when the PDF is scanned as
 * two-page spreads (even pages on the left, as in printed books); plates (unnumbered PDF pages) shift the
 * offset, hence several segments. Pure and language-neutral.
 */

export type LabelKind = 'arabic' | 'roman';

export interface PageMapSegment {
  fromLabel: string;
  pdfIndexOffset: number;
  /** 1 (default): one printed page per PDF page; 2: two-page spreads. */
  pagesPerSheet?: 1 | 2;
}

export interface PageMap {
  /** Source of the `id` pattern of page anchors (group 1 is the label). */
  anchorPattern: string;
  segments: PageMapSegment[];
}

export const DEFAULT_ANCHOR_PATTERN = '^page(.+)$';

export interface PageLabel {
  kind: LabelKind;
  value: number;
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

/** A roman numeral's value, or null if `s` is not one written in the canonical form. */
export function romanValue(s: string): number | null {
  const t = s.toLowerCase();
  if (!/^[ivxlcdm]+$/.test(t)) return null;
  let v = 0;
  for (let i = 0; i < t.length; i++) {
    const cur = ROMAN[t[i]!]!;
    const next = ROMAN[t[i + 1] ?? ''] ?? 0;
    v += cur < next ? -cur : cur;
  }
  // Only canonical numerals (`iv`, not `iiii` or `vx`): the value must print back the same.
  return v > 0 && v < 4000 && toRoman(v) === t ? v : null;
}

export function toRoman(v: number): string {
  const table: [number, string][] = [
    [1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'],
    [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i'],
  ];
  let out = '';
  for (const [n, s] of table) {
    while (v >= n) {
      out += s;
      v -= n;
    }
  }
  return out;
}

/** The kind and value of a page label; null for a label the page map can't place (`12a`, `A-3`). */
export function parseLabel(label: string): PageLabel | null {
  const s = label.trim();
  if (/^\d{1,6}$/.test(s)) return { kind: 'arabic', value: Number(s) };
  const r = romanValue(s);
  return r === null ? null : { kind: 'roman', value: r };
}

const perSheet = (s: PageMapSegment): 1 | 2 => (s.pagesPerSheet === 2 ? 2 : 1);

/** The segment that covers a label: the one of its kind with the greatest start at or below it. */
function segmentFor(map: PageMap, label: PageLabel): PageMapSegment | null {
  let best: { seg: PageMapSegment; from: number } | null = null;
  for (const seg of map.segments) {
    const from = parseLabel(seg.fromLabel);
    if (!from || from.kind !== label.kind || from.value > label.value) continue;
    if (!best || from.value > best.from) best = { seg, from: from.value };
  }
  return best?.seg ?? null;
}

export type PdfTarget =
  | {
      kind: 'page';
      pdfIndex: number;
      /** Two-page spreads: 0 = the left half, 1 = the right half. Absent for single pages. */
      half?: 0 | 1;
    }
  /** The label is not a number the map can place. */
  | { kind: 'unknown-label' }
  /** No calibration covers this label yet. */
  | { kind: 'not-calibrated'; labelKind: LabelKind };

/** The PDF page (0-based) that shows a printed page. */
export function pdfIndexOf(map: PageMap, label: string): PdfTarget {
  const l = parseLabel(label);
  if (!l) return { kind: 'unknown-label' };
  const seg = segmentFor(map, l);
  if (!seg) return { kind: 'not-calibrated', labelKind: l.kind };
  const n = perSheet(seg);
  const pdfIndex = Math.floor(l.value / n) + seg.pdfIndexOffset;
  return n === 2 ? { kind: 'page', pdfIndex, half: (l.value % 2 === 0 ? 0 : 1) } : { kind: 'page', pdfIndex };
}

/**
 * "Calibrate here" (§9): `label` is printed on PDF page `pdfIndex`. Adds a segment starting at `label`, or
 * updates the one that starts there. Nothing is added when the map already places the label there with the
 * same sheet layout. Segments stay sorted (roman first, then arabic, each by value) so the stored file reads
 * well. Returns null for a label the map can't place.
 *
 * A single page among spreads (a page scanned alone next to a plate): the spreads are assumed to resume with
 * the next page on the next sheet, so a second segment starts there unless one already does. Calibrating
 * again corrects that guess like any other.
 */
export function calibrate(map: PageMap, label: string, pdfIndex: number, pagesPerSheet: 1 | 2): PageMap | null {
  const l = parseLabel(label);
  if (!l || !Number.isInteger(pdfIndex) || pdfIndex < 0) return null;
  const startsAt = (s: PageMapSegment, value: number) => {
    const f = parseLabel(s.fromLabel);
    return !!f && f.kind === l.kind && f.value === value;
  };
  const segment: PageMapSegment = { fromLabel: label.trim(), pdfIndexOffset: pdfIndex - Math.floor(l.value / pagesPerSheet) };
  if (pagesPerSheet === 2) segment.pagesPerSheet = 2;
  const rest = map.segments.filter((s) => !startsAt(s, l.value));
  const covering = segmentFor({ ...map, segments: rest }, l);
  const same = covering && covering.pdfIndexOffset === segment.pdfIndexOffset && perSheet(covering) === pagesPerSheet;
  if (same) return { ...map, segments: sortSegments(rest) };
  const added = [segment];
  if (pagesPerSheet === 1 && covering && perSheet(covering) === 2 && !rest.some((s) => startsAt(s, l.value + 1))) {
    const next = l.value + 1;
    added.push({ fromLabel: l.kind === 'roman' ? toRoman(next) : String(next), pdfIndexOffset: pdfIndex + 1 - Math.floor(next / 2), pagesPerSheet: 2 });
  }
  return { ...map, segments: sortSegments([...rest, ...added]) };
}

/** Remove the segment that starts at `fromLabel`. */
export function removeSegment(map: PageMap, fromLabel: string): PageMap {
  return { ...map, segments: map.segments.filter((s) => s.fromLabel !== fromLabel) };
}

export function sortSegments(segments: PageMapSegment[]): PageMapSegment[] {
  const key = (s: PageMapSegment) => {
    const l = parseLabel(s.fromLabel);
    return l ? (l.kind === 'roman' ? 0 : 1e7) + l.value : 2e7;
  };
  return [...segments].sort((a, b) => key(a) - key(b));
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** A page map from a state file: each segment checked on its own; invalid ones are dropped (§6.5). */
export function sanitizePageMap(raw: unknown): PageMap {
  const map: PageMap = { anchorPattern: DEFAULT_ANCHOR_PATTERN, segments: [] };
  if (!isObject(raw)) return map;
  if (typeof raw.anchorPattern === 'string' && raw.anchorPattern.length > 0) {
    try {
      new RegExp(raw.anchorPattern);
      map.anchorPattern = raw.anchorPattern;
    } catch {
      // keep the default
    }
  }
  if (!Array.isArray(raw.segments)) return map;
  const seen = new Set<string>();
  for (const s of raw.segments) {
    if (!isObject(s) || typeof s.fromLabel !== 'string' || typeof s.pdfIndexOffset !== 'number' || !Number.isInteger(s.pdfIndexOffset)) continue;
    const l = parseLabel(s.fromLabel);
    if (!l || seen.has(`${l.kind}:${l.value}`)) continue;
    seen.add(`${l.kind}:${l.value}`);
    const seg: PageMapSegment = { fromLabel: s.fromLabel, pdfIndexOffset: s.pdfIndexOffset };
    if (s.pagesPerSheet === 2) seg.pagesPerSheet = 2;
    map.segments.push(seg);
  }
  map.segments = sortSegments(map.segments);
  return map;
}

/**
 * The page anchor at or before a source offset: the last one that ends at or before it. A caret right after
 * a marker is on that marker's page; right before it, still on the previous page. Anchors are in document
 * order (the projection lists them so).
 */
export function anchorBefore<A extends { range: { from: number; to: number } }>(anchors: readonly A[], sourceOffset: number): A | null {
  let found: A | null = null;
  for (const a of anchors) {
    if (a.range.to > sourceOffset) break;
    found = a;
  }
  return found;
}
