import type { Range } from '../types.js';
import {
  OPS_NS,
  attr,
  attrNS,
  isAllXmlWhitespace,
  isHtml,
  isXmlWhitespace,
  XHTML_NS,
  type XDocument,
  type XElement,
  type XNode,
  type XText,
} from '../xhtml/tree.js';
import {
  DEFAULT_PAGE_ANCHOR_PATTERN,
  type AtomInfo,
  type Block,
  type PageAnchor,
  type Projection,
  type ProjectionOptions,
  type Unit,
} from './types.js';

/** Paragraph-like elements (ARCHITECTURE §5.1). A block when it has no block children. */
const LEAF_BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'dt', 'dd', 'td', 'th', 'figcaption', 'caption', 'pre']);
/** Containers: a block only when they have no block children (a "leaf container"). */
const CONTAINER_TAGS = new Set([
  'body', 'div', 'blockquote', 'aside', 'section', 'figure', 'nav', 'header', 'footer', 'article', 'main',
  'address', 'hgroup', 'details', 'summary', 'fieldset', 'form', 'center',
]);
/** Structure only: never a block, the children are processed. */
const STRUCTURAL_TAGS = new Set(['ul', 'ol', 'dl', 'menu', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'col', 'hr']);
/** Never displayed. */
const HIDDEN_TAGS = new Set(['head', 'script', 'style', 'template', 'noscript']);
/** Void or replaced elements shown as an atomic placeholder. */
const ATOMIC_TAGS = new Set(['img', 'image', 'svg', 'math', 'video', 'audio', 'iframe', 'object', 'embed', 'canvas', 'input', 'wbr', 'hr']);

export const OBJECT_REPLACEMENT = '￼';

export function isBlockish(el: XElement): boolean {
  return el.ns === XHTML_NS && (LEAF_BLOCK_TAGS.has(el.local) || CONTAINER_TAGS.has(el.local) || STRUCTURAL_TAGS.has(el.local));
}

/** Build the read-only display model of a document (ARCHITECTURE §5). */
export function project(doc: XDocument, options: ProjectionOptions = {}): Projection {
  const builder = new Builder(options.pageAnchorPattern ?? DEFAULT_PAGE_ANCHOR_PATTERN);
  const body = doc.root.children.find((c): c is XElement => c.kind === 'element' && isHtml(c, 'body'));
  if (body) builder.blockLevel(body);
  return { doc, blocks: builder.blocks, pageAnchors: builder.pageAnchors };
}

class Builder {
  blocks: Block[] = [];
  pageAnchors: PageAnchor[] = [];

  constructor(private readonly pagePattern: RegExp) {}

  blockLevel(el: XElement): void {
    if (el.ns === XHTML_NS && HIDDEN_TAGS.has(el.local)) return;
    const structural = el.ns === XHTML_NS && STRUCTURAL_TAGS.has(el.local);
    const hasBlockChild = el.children.some((c) => c.kind === 'element' && isBlockish(c));
    if (!structural && !hasBlockChild) {
      this.leaf(el);
      return;
    }
    // Container with block children: inline runs between them become read-only fragments.
    let run: XNode[] = [];
    const flush = () => {
      if (run.some(hasVisibleContent)) this.fragment(el, run);
      run = [];
    };
    for (const c of el.children) {
      if (c.kind === 'element' && (isBlockish(c) || (c.ns === XHTML_NS && HIDDEN_TAGS.has(c.local)))) {
        flush();
        if (!(c.ns === XHTML_NS && c.local === 'hr')) this.blockLevel(c);
      } else {
        run.push(c);
      }
    }
    flush();
  }

  private leaf(el: XElement): void {
    const block = this.newBlock('leaf', el, el.children, el.range, el.content);
    if (el.local === 'pre') readOnly(block, 'preformatted text — edit in source');
    else if (containsBlockishDescendant(el)) readOnly(block, 'nested blocks — edit in source');
    this.finish(block);
  }

  private fragment(container: XElement, nodes: XNode[]): void {
    const range = { from: nodes[0]!.range.from, to: nodes[nodes.length - 1]!.range.to };
    const block = this.newBlock('fragment', container, nodes, range, range);
    const hasText = nodes.some((n) => (n.kind === 'text' || n.kind === 'cdata') && !isAllXmlWhitespace(n.value));
    readOnly(block, hasText ? 'text mixed with blocks — edit in source' : 'outside a paragraph — edit in source');
    this.finish(block);
  }

  private newBlock(kind: Block['kind'], el: XElement, nodes: XNode[], range: Range, content: Range): Block {
    const id = attr(el, 'id');
    const cls = attr(el, 'class');
    const block: Block = {
      index: this.blocks.length,
      kind,
      element: el,
      tag: el.local,
      classes: cls ? cls.split(/\s+/).filter(Boolean) : [],
      editable: true,
      range,
      content,
      nodes,
      units: [],
      text: '',
    };
    if (kind === 'leaf' && id !== undefined) block.id = id;
    return block;
  }

  private finish(block: Block): void {
    const inline = new InlineBuilder(this.pagePattern);
    for (const n of block.nodes) inline.node(n);
    inline.end();
    block.units = inline.units;
    block.text = inline.units.map((u) => u.text).join('');
    if (inline.hasCData) readOnly(block, 'CDATA section — edit in source');
    this.blocks.push(block);
    block.units.forEach((u, offset) => {
      if (u.kind === 'atom' && u.atom.type === 'page') {
        const a: PageAnchor = { label: u.atom.label, blockIndex: block.index, offset, range: { from: u.from, to: u.to } };
        if (u.atom.id !== undefined) a.id = u.atom.id;
        this.pageAnchors.push(a);
      }
    });
  }
}

function readOnly(block: Block, reason: string): void {
  if (!block.editable) return;
  block.editable = false;
  block.readOnlyReason = reason;
}

function hasVisibleContent(n: XNode): boolean {
  if (n.kind === 'text' || n.kind === 'cdata') return !isAllXmlWhitespace(n.value);
  return n.kind === 'element';
}

function containsBlockishDescendant(el: XElement): boolean {
  for (const c of el.children) {
    if (c.kind !== 'element') continue;
    if (isBlockish(c) || containsBlockishDescendant(c)) return true;
  }
  return false;
}

/** Collects display units for the inline content of one block, collapsing whitespace (§5.3). */
class InlineBuilder {
  units: Unit[] = [];
  hasCData = false;
  /** Whitespace runs seen since the last displayed non-space unit. */
  private pending: { range: Range; node: XText }[] = [];

  constructor(private readonly pagePattern: RegExp) {}

  node(n: XNode): void {
    switch (n.kind) {
      case 'text':
        this.text(n);
        break;
      case 'cdata':
        this.hasCData = true;
        for (const ch of n.value) this.push({ kind: 'char', text: ch, from: n.range.from, to: n.range.to, node: n as unknown as XText, isRef: false });
        break;
      case 'element': {
        if (n.ns === XHTML_NS && HIDDEN_TAGS.has(n.local)) return;
        const atom = this.atomInfo(n);
        if (atom) {
          this.push({ kind: 'atom', text: OBJECT_REPLACEMENT, from: n.range.from, to: n.range.to, node: n, atom });
          return;
        }
        for (const c of n.children) this.node(c);
        break;
      }
      default:
        break; // comments, PIs: hidden, preserved
    }
  }

  private text(t: XText): void {
    for (const seg of t.segments) {
      if (seg.isRef) {
        this.push({ kind: 'char', text: seg.value, from: seg.from, to: seg.to, node: t, isRef: true });
        continue;
      }
      const s = seg.value;
      let i = 0;
      while (i < s.length) {
        if (isXmlWhitespace(s.charCodeAt(i))) {
          const start = i;
          while (i < s.length && isXmlWhitespace(s.charCodeAt(i))) i++;
          this.pending.push({ range: { from: seg.from + start, to: seg.from + i }, node: t });
        } else {
          const cp = s.codePointAt(i)!;
          const len = cp > 0xffff ? 2 : 1;
          this.push({ kind: 'char', text: s.slice(i, i + len), from: seg.from + i, to: seg.from + i + len, node: t, isRef: false });
          i += len;
        }
      }
    }
  }

  /** Push a non-space unit, first emitting a collapsed space for pending whitespace when it is displayed. */
  private push(u: Unit): void {
    const prev = this.units[this.units.length - 1];
    const first = this.pending[0];
    if (first && prev && !(prev.kind === 'atom' && prev.atom.type === 'br')) {
      this.units.push({
        kind: 'space',
        text: ' ',
        from: first.range.from,
        to: first.range.to,
        node: first.node,
        extra: this.pending.slice(1).map((p) => p.range),
      });
    }
    this.pending = [];
    this.units.push(u);
  }

  /** Trailing whitespace of the block is not displayed. */
  end(): void {
    this.pending = [];
  }

  private atomInfo(el: XElement): AtomInfo | null {
    const id = attr(el, 'id');
    const withId = (info: AtomInfo): AtomInfo => (id !== undefined ? { ...info, id } : info);
    const epubType = attrNS(el, OPS_NS, 'type');
    if (epubType && epubType.split(/\s+/).includes('pagebreak')) {
      const m = id !== undefined ? this.pagePattern.exec(id) : null;
      const label = m?.[1] ?? attr(el, 'title') ?? (el.children.length ? collectText(el).trim() : '') ?? '';
      return withId({ type: 'page', label: label || id || '?' });
    }
    if (el.ns !== XHTML_NS) return withId({ type: 'image', label: el.local });
    if (el.local === 'br') return withId({ type: 'br', label: 'br' });
    if (ATOMIC_TAGS.has(el.local)) {
      const src = attr(el, 'src') ?? attr(el, 'href') ?? attr(el, 'xlink:href') ?? attr(el, 'data');
      const type = el.local === 'img' || el.local === 'image' || el.local === 'svg' ? 'image' : 'other';
      return withId({ type, label: src ? (src.split('/').pop() ?? src) : el.local });
    }
    if (id !== undefined && isEmptyContent(el)) {
      const m = this.pagePattern.exec(id);
      if (m) return withId({ type: 'page', label: m[1] ?? id });
      return withId({ type: 'anchor', label: id });
    }
    return null;
  }
}

function isEmptyContent(el: XElement): boolean {
  return el.children.every((c) => c.kind === 'comment' || c.kind === 'pi' || (c.kind === 'text' && isAllXmlWhitespace(c.value)));
}

function collectText(n: XNode): string {
  if (n.kind === 'text' || n.kind === 'cdata') return n.value;
  if (n.kind === 'element') return n.children.map(collectText).join('');
  return '';
}

/** Inline elements between a unit's node and the block (outermost first), excluding the block element itself. */
export function inlinePath(block: Block, u: Unit): XElement[] {
  const path: XElement[] = [];
  const startEl = u.kind === 'atom' ? u.node.parent : u.node.parent;
  for (let p = startEl; p && p !== block.element; p = p.parent) path.unshift(p);
  return path;
}
