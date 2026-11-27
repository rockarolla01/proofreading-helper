import { makeDiagnostic, type Diagnostic } from '../types.js';
import type { PageAnchor } from '../projection/types.js';
import { attr, isAllXmlWhitespace, walkElements, XHTML_NS, type XDocument } from './tree.js';

const FORMATTING = new Set(['i', 'em', 'b', 'strong', 'u', 'small', 'span', 'sup', 'sub', 's', 'strike', 'mark', 'q', 'cite', 'code', 'abbr']);
const PREDEFINED = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

/** Empty inline formatting elements: `<i></i>`, `<b> </b>`, `<span class="x"/>` (§7.8). Elements with an id are anchors, not formatting. */
export function lintEmptyInline(doc: XDocument): Diagnostic[] {
  const out: Diagnostic[] = [];
  for (const el of walkElements(doc.root)) {
    if (el.ns !== XHTML_NS || !FORMATTING.has(el.local) || attr(el, 'id') !== undefined) continue;
    const empty = el.children.every((c) => c.kind === 'text' && isAllXmlWhitespace(c.value));
    if (!empty) continue;
    const what = el.children.length === 0 ? 'Empty' : 'Whitespace-only';
    out.push(makeDiagnostic(doc.source, 'warning', 'lint/empty-inline', `${what} <${el.name}> element`, el.range.from, el.range.to));
  }
  return out;
}

/**
 * Named entities other than the five predefined ones (§7.8). They make the document not well-formed
 * (XHTML in EPUB 3 has no DTD); this check works on any source and lists every occurrence at once.
 */
export function lintEntities(source: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const skip = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g;
  const holes: [number, number][] = [];
  for (let m; (m = skip.exec(source)); ) holes.push([m.index, m.index + m[0].length]);
  const re = /&([A-Za-z_:][\w.:-]*);/g;
  for (let m; (m = re.exec(source)); ) {
    const name = m[1]!;
    if (PREDEFINED.has(name)) continue;
    if (holes.some(([a, b]) => m!.index >= a && m!.index < b)) continue;
    out.push(
      makeDiagnostic(
        source,
        'warning',
        'lint/undefined-entity',
        `Undefined entity &${name}; — use a character reference (for example &#160; instead of &nbsp;)`,
        m.index,
        m.index + m[0].length,
      ),
    );
  }
  return out;
}

export interface DocumentAnchors {
  href: string;
  source: string;
  anchors: readonly PageAnchor[];
}

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };

export function romanValue(s: string): number | null {
  if (!/^[ivxlcdm]+$/i.test(s)) return null;
  const t = s.toLowerCase();
  let total = 0;
  for (let i = 0; i < t.length; i++) {
    const v = ROMAN[t[i]!]!;
    const next = ROMAN[t[i + 1] ?? ''] ?? 0;
    total += v < next ? -v : v;
  }
  return total;
}

/** Classify a page label: roman (front matter) or arabic. Other labels are not checked. */
export function pageLabelValue(label: string): { kind: 'roman' | 'arabic'; value: number } | null {
  if (/^\d+$/.test(label)) return { kind: 'arabic', value: parseInt(label, 10) };
  const r = romanValue(label);
  return r === null ? null : { kind: 'roman', value: r };
}

/** Page anchors out of order or duplicated within the book, in spine order (§7.8). */
export function lintPageAnchors(docs: readonly DocumentAnchors[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Map<string, string>();
  const last: Record<'roman' | 'arabic', { value: number; label: string } | undefined> = { roman: undefined, arabic: undefined };
  for (const d of docs) {
    for (const a of d.anchors) {
      const v = pageLabelValue(a.label);
      const push = (code: string, message: string) => {
        const diag = makeDiagnostic(d.source, 'warning', code, message, a.range.from, a.range.to);
        diag.href = d.href;
        out.push(diag);
      };
      const key = v ? `${v.kind}:${v.value}` : `other:${a.label}`;
      const prev = seen.get(key);
      if (prev !== undefined) push('lint/page-duplicate', `Page ${a.label} already has an anchor (in ${prev})`);
      else seen.set(key, d.href);
      if (!v) continue;
      const l = last[v.kind];
      if (l && v.value < l.value) push('lint/page-order', `Page ${a.label} comes after page ${l.label}`);
      last[v.kind] = { value: v.value, label: a.label };
    }
  }
  return out;
}
