import type { Range } from '../types.js';

export const XHTML_NS = 'http://www.w3.org/1999/xhtml';
export const SVG_NS = 'http://www.w3.org/2000/svg';
export const MATHML_NS = 'http://www.w3.org/1998/Math/MathML';
export const OPS_NS = 'http://www.idpf.org/2007/ops';
export const XML_NS = 'http://www.w3.org/XML/1998/namespace';

export type XNode = XElement | XText | XComment | XProcessingInstruction | XCData | XDoctype;

interface NodeBase {
  /** Whole node in the source. */
  range: Range;
  parent: XElement | null;
}

export interface XAttribute {
  /** Qualified name as written (`epub:type`). */
  name: string;
  prefix: string | null;
  local: string;
  /** Namespace URI, or null for unprefixed attributes. */
  ns: string | null;
  /** Decoded value. */
  value: string;
  /** `name="value"` in the source. */
  range: Range;
  /** The value between the quotes. */
  valueRange: Range;
}

export interface XElement extends NodeBase {
  kind: 'element';
  name: string;
  prefix: string | null;
  local: string;
  ns: string | null;
  attrs: XAttribute[];
  children: XNode[];
  startTag: Range;
  /** Null for a self-closing element (`<br/>`). */
  endTag: Range | null;
  /** Between the start and end tag (empty range at `startTag.to` for a self-closing element). */
  content: Range;
}

/**
 * One piece of a text node: a literal run of characters, or a single reference (`&amp;`, `&#160;`).
 * `value` is the decoded text.
 */
export interface TextSegment {
  from: number;
  to: number;
  value: string;
  isRef: boolean;
}

export interface XText extends NodeBase {
  kind: 'text';
  /** Decoded text. */
  value: string;
  segments: TextSegment[];
}

export interface XCData extends NodeBase {
  kind: 'cdata';
  value: string;
}

export interface XComment extends NodeBase {
  kind: 'comment';
}

export interface XProcessingInstruction extends NodeBase {
  kind: 'pi';
  target: string;
}

export interface XDoctype extends NodeBase {
  kind: 'doctype';
}

export interface XDocument {
  source: string;
  /** Top-level nodes: XML declaration (as a PI), doctype, comments, whitespace, the root element. */
  children: XNode[];
  root: XElement;
}

export function attr(el: XElement, name: string): string | undefined {
  for (const a of el.attrs) if (a.name === name) return a.value;
  return undefined;
}

export function attrNS(el: XElement, ns: string, local: string): string | undefined {
  for (const a of el.attrs) if (a.ns === ns && a.local === local) return a.value;
  return undefined;
}

export function isHtml(el: XElement, local?: string): boolean {
  return el.ns === XHTML_NS && (local === undefined || el.local === local);
}

export function childElements(el: XElement): XElement[] {
  return el.children.filter((c): c is XElement => c.kind === 'element');
}

/** Depth-first, document order. */
export function* walkElements(el: XElement): Generator<XElement> {
  yield el;
  for (const c of el.children) if (c.kind === 'element') yield* walkElements(c);
}

export function findElement(el: XElement, pred: (e: XElement) => boolean): XElement | undefined {
  for (const e of walkElements(el)) if (pred(e)) return e;
  return undefined;
}

/** Decoded text content of an element (CDATA included). */
export function textContent(node: XNode): string {
  switch (node.kind) {
    case 'text':
    case 'cdata':
      return node.value;
    case 'element':
      return node.children.map(textContent).join('');
    default:
      return '';
  }
}

/** Ancestors from the parent up to the root. */
export function ancestors(node: XNode): XElement[] {
  const out: XElement[] = [];
  for (let p = node.parent; p; p = p.parent) out.push(p);
  return out;
}

export function isXmlWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

export function isAllXmlWhitespace(s: string): boolean {
  for (let i = 0; i < s.length; i++) if (!isXmlWhitespace(s.charCodeAt(i))) return false;
  return true;
}
