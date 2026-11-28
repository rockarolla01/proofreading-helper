import { SaxesParser } from 'saxes';
import { makeDiagnostic, type Diagnostic } from '../types.js';
import {
  XML_NS,
  type TextSegment,
  type XAttribute,
  type XDocument,
  type XElement,
  type XNode,
  type XText,
} from './tree.js';

export type ParseResult = { ok: true; doc: XDocument } | { ok: false; errors: Diagnostic[] };

const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * Parse an XML document, keeping the exact source range of every node.
 *
 * Two passes: saxes checks well-formedness (it is the authority on what is valid XML, and reports
 * line/column), then a small scanner that may assume well-formed input builds the position-tracking
 * tree. Every range in the tree is an offset into `source` (UTF-16 code units).
 */
export function parseXml(source: string): ParseResult {
  const errors = validate(source);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, doc: new Scanner(source).scanDocument() };
}

/** Well-formedness errors (empty when the source is well-formed). At most `limit` are returned. */
export function validate(source: string, limit = 20): Diagnostic[] {
  const errors: Diagnostic[] = [];
  const parser = new SaxesParser({ xmlns: true, position: true });
  parser.on('error', (e: Error) => {
    if (errors.length >= limit) return;
    const message = e.message.replace(/^\d+:\d+:\s*/, '').replace(/\.$/, '');
    let to = Math.min(parser.position, source.length);
    let from = Math.max(0, to - 1);
    let text = message;
    if (/undefined entity/.test(message)) {
      const amp = source.lastIndexOf('&', from);
      if (amp >= 0) {
        from = amp;
        to = source.indexOf(';', amp) + 1 || to;
        const name = source.slice(amp + 1, to - 1);
        text = `Undefined entity &${name}; — XHTML without a DTD only knows &amp; &lt; &gt; &quot; &apos;; use a character reference such as &#160;`;
      }
    }
    errors.push(makeDiagnostic(source, 'error', 'xml/not-well-formed', capitalize(text), from, Math.max(to, from)));
  });
  try {
    parser.write(source).close();
  } catch (e) {
    // saxes throws only when no error handler is set; keep a fallback anyway.
    errors.push(makeDiagnostic(source, 'error', 'xml/not-well-formed', String(e), 0, 0));
  }
  return errors;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

class Scanner {
  private i = 0;

  constructor(private readonly src: string) {}

  scanDocument(): XDocument {
    const children: XNode[] = [];
    let root: XElement | null = null;
    const top: Scope = { parent: null, map: new Map([['xml', XML_NS]]) };
    while (this.i < this.src.length) {
      const node = this.scanNode(null, top);
      if (node.kind === 'element') root = node;
      children.push(node);
    }
    if (!root) throw new Error('no root element');
    return { source: this.src, children, root };
  }

  private scanNode(parent: XElement | null, scope: Scope): XNode {
    const s = this.src;
    const start = this.i;
    if (s.charCodeAt(start) !== 0x3c /* < */) return this.scanText(parent);
    if (s.startsWith('<?', start)) {
      const end = s.indexOf('?>', start + 2) + 2;
      this.i = end;
      const m = /^<\?([^\s?]+)/.exec(s.slice(start, end));
      return { kind: 'pi', target: m?.[1] ?? '', range: { from: start, to: end }, parent };
    }
    if (s.startsWith('<!--', start)) {
      const end = s.indexOf('-->', start + 4) + 3;
      this.i = end;
      return { kind: 'comment', range: { from: start, to: end }, parent };
    }
    if (s.startsWith('<![CDATA[', start)) {
      const close = s.indexOf(']]>', start + 9);
      this.i = close + 3;
      return { kind: 'cdata', value: s.slice(start + 9, close), range: { from: start, to: close + 3 }, parent };
    }
    if (s.startsWith('<!', start)) {
      this.i = this.skipDeclaration(start);
      return { kind: 'doctype', range: { from: start, to: this.i }, parent };
    }
    return this.scanElement(parent, scope);
  }

  /** `<!DOCTYPE …>` including an internal subset with quoted strings and comments. */
  private skipDeclaration(start: number): number {
    const s = this.src;
    let i = start + 2;
    let depth = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === '"' || c === "'") {
        i = s.indexOf(c, i + 1) + 1;
        continue;
      }
      if (s.startsWith('<!--', i)) {
        i = s.indexOf('-->', i + 4) + 3;
        continue;
      }
      if (c === '[') depth++;
      else if (c === ']') depth--;
      else if (c === '>' && depth === 0) return i + 1;
      i++;
    }
    return s.length;
  }

  private scanText(parent: XElement | null): XText {
    const s = this.src;
    const start = this.i;
    let end = s.indexOf('<', start);
    if (end < 0) end = s.length;
    const segments: TextSegment[] = [];
    let i = start;
    let litStart = start;
    while (i < end) {
      if (s.charCodeAt(i) === 0x26 /* & */) {
        if (i > litStart) segments.push({ from: litStart, to: i, value: s.slice(litStart, i), isRef: false });
        const semi = s.indexOf(';', i);
        segments.push({ from: i, to: semi + 1, value: decodeReference(s.slice(i + 1, semi)), isRef: true });
        i = semi + 1;
        litStart = i;
      } else {
        i++;
      }
    }
    if (end > litStart) segments.push({ from: litStart, to: end, value: s.slice(litStart, end), isRef: false });
    this.i = end;
    return {
      kind: 'text',
      value: segments.map((g) => g.value).join(''),
      segments,
      range: { from: start, to: end },
      parent,
    };
  }

  private scanElement(parent: XElement | null, outer: Scope): XElement {
    const s = this.src;
    const start = this.i;
    let i = start + 1;
    const nameEnd = this.nameEnd(i);
    const name = s.slice(i, nameEnd);
    i = nameEnd;
    const raw: { name: string; value: string; range: { from: number; to: number }; valueRange: { from: number; to: number } }[] = [];
    for (;;) {
      i = this.skipWs(i);
      const c = s[i];
      if (c === '>' || c === '/') break;
      const aStart = i;
      const aNameEnd = this.nameEnd(i);
      const aName = s.slice(i, aNameEnd);
      i = this.skipWs(aNameEnd);
      i = this.skipWs(i + 1); // '='
      const q = s[i]!;
      const vFrom = i + 1;
      const vTo = s.indexOf(q, vFrom);
      raw.push({
        name: aName,
        value: decodeAttributeValue(s.slice(vFrom, vTo)),
        range: { from: aStart, to: vTo + 1 },
        valueRange: { from: vFrom, to: vTo },
      });
      i = vTo + 1;
    }
    const selfClosing = s[i] === '/';
    i += selfClosing ? 2 : 1;
    const startTag = { from: start, to: i };

    // Namespaces declared on this element.
    let scope = outer;
    for (const a of raw) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) {
        if (scope === outer) scope = { parent: outer, map: new Map() };
        scope.map.set(a.name === 'xmlns' ? '' : a.name.slice(6), a.value);
      }
    }
    const [prefix, local] = splitName(name);
    const el: XElement = {
      kind: 'element',
      name,
      prefix,
      local,
      ns: resolve(scope, prefix ?? '') ?? null,
      attrs: raw.map((a): XAttribute => {
        const [ap, al] = splitName(a.name);
        const ns = a.name === 'xmlns' || ap === 'xmlns' ? 'http://www.w3.org/2000/xmlns/' : ap ? resolve(scope, ap) ?? null : null;
        return { name: a.name, prefix: ap, local: al, ns, value: a.value, range: a.range, valueRange: a.valueRange };
      }),
      children: [],
      startTag,
      endTag: null,
      content: { from: i, to: i },
      range: { from: start, to: i },
      parent,
    };
    this.i = i;
    if (selfClosing) return el;

    while (!s.startsWith('</', this.i)) el.children.push(this.scanNode(el, scope));
    const contentEnd = this.i;
    const close = s.indexOf('>', contentEnd) + 1;
    el.content = { from: startTag.to, to: contentEnd };
    el.endTag = { from: contentEnd, to: close };
    el.range = { from: start, to: close };
    this.i = close;
    return el;
  }

  private nameEnd(i: number): number {
    const s = this.src;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x3e /* > */ || c === 0x2f /* / */ || c === 0x3d /* = */)
        break;
      i++;
    }
    return i;
  }

  private skipWs(i: number): number {
    const s = this.src;
    while (i < s.length) {
      const c = s.charCodeAt(i);
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) break;
      i++;
    }
    return i;
  }
}

interface Scope {
  parent: Scope | null;
  map: Map<string, string>;
}

function resolve(scope: Scope | null, prefix: string): string | undefined {
  for (let s = scope; s; s = s.parent) {
    const v = s.map.get(prefix);
    if (v !== undefined) return v === '' ? undefined : v;
  }
  return undefined;
}

function splitName(name: string): [string | null, string] {
  const c = name.indexOf(':');
  return c < 0 ? [null, name] : [name.slice(0, c), name.slice(c + 1)];
}

/** Decode the body of a reference (`amp`, `#160`, `#xA0`). Assumes it was validated. */
export function decodeReference(body: string): string {
  if (body.startsWith('#x') || body.startsWith('#X')) return String.fromCodePoint(parseInt(body.slice(2), 16));
  if (body.startsWith('#')) return String.fromCodePoint(parseInt(body.slice(1), 10));
  return PREDEFINED[body] ?? `&${body};`;
}

/** Attribute value normalization per XML 1.0 §3.3.3 (CDATA attributes). */
function decodeAttributeValue(raw: string): string {
  return raw
    .replace(/\r\n|[\r\n\t]/g, ' ')
    .replace(/&([^;]+);/g, (_m, body: string) => decodeReference(body));
}
