import { TEXT_START } from './render.js';

/**
 * DOM points ↔ display offsets in a rendered block (ARCHITECTURE §5.5). A display offset counts units (code
 * points, collapsed spaces, atomic markers); DOM text offsets are UTF-16. Only registered leaves count (see
 * render.ts); decorations are skipped.
 */

export interface Leaf {
  node: Node;
  /** Unit index of the first character. */
  start: number;
  /** Number of units. */
  length: number;
  atom: boolean;
}

export function blockElementOf(node: Node | null, root: HTMLElement): HTMLElement | null {
  for (let n: Node | null = node; n && n !== root; n = n.parentNode) {
    if (n instanceof HTMLElement && n.classList.contains('block') && n.parentNode === root) return n;
  }
  return null;
}

const codePoints = (s: string) => {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdbff || i + 1 >= s.length) n++;
  }
  return n;
};

/** UTF-16 offset of the n-th code point. */
function utf16At(s: string, n: number): number {
  let i = 0;
  for (let k = 0; k < n && i < s.length; k++) {
    const c = s.charCodeAt(i);
    i += c >= 0xd800 && c <= 0xdbff && i + 1 < s.length ? 2 : 1;
  }
  return i;
}

export function leaves(blockEl: HTMLElement): Leaf[] {
  const out: Leaf[] = [];
  const walk = (n: Node) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === Node.TEXT_NODE) {
        const start = TEXT_START.get(c);
        if (start !== undefined) out.push({ node: c, start, length: codePoints((c as Text).data), atom: false });
      } else if (c instanceof HTMLElement) {
        if (c.dataset.unit !== undefined) out.push({ node: c, start: Number(c.dataset.unit), length: 1, atom: true });
        else if (c.dataset.deco === undefined) walk(c);
      }
    }
  };
  walk(blockEl);
  return out;
}

/** The display offset of a DOM point inside a block. */
export function domToOffset(blockEl: HTMLElement, node: Node, offset: number, total: number): number {
  const all = leaves(blockEl);
  // Inside a registered text node.
  const text = all.find((l) => !l.atom && l.node === node);
  if (text) return text.start + codePoints((node as Text).data.slice(0, offset));
  // Inside an atomic marker: before it.
  const inAtom = all.find((l) => l.atom && l.node !== node && l.node.contains(node));
  if (inAtom) return inAtom.start;
  // A boundary between nodes: the first leaf at or after it.
  const r = document.createRange();
  r.setStart(node, offset);
  for (const l of all) {
    if (r.comparePoint(l.node, 0) >= 0) return l.start;
  }
  return total;
}

/** A DOM point for a display offset. `after` prefers the end of the text on the left, `before` the start of the text on the right. */
export function offsetToDom(blockEl: HTMLElement, offset: number, affinity: 'before' | 'after'): { node: Node; offset: number } {
  const all = leaves(blockEl);
  const texts = all.filter((l) => !l.atom);
  const left = texts.find((l) => l.start < offset && offset <= l.start + l.length);
  const right = texts.find((l) => l.start <= offset && offset < l.start + l.length);
  const pick = affinity === 'after' ? (left ?? right) : (right ?? left);
  if (pick) return { node: pick.node, offset: utf16At((pick.node as Text).data, offset - pick.start) };
  // Next to atomic markers only.
  const atRight = all.find((l) => l.atom && l.start === offset);
  if (atRight) return before(atRight.node);
  const atLeft = all.find((l) => l.atom && l.start + 1 === offset);
  if (atLeft) return after(atLeft.node);
  return { node: blockEl, offset: 0 };
}

function before(n: Node): { node: Node; offset: number } {
  const p = n.parentNode!;
  return { node: p, offset: Array.prototype.indexOf.call(p.childNodes, n) as number };
}
function after(n: Node): { node: Node; offset: number } {
  const b = before(n);
  return { node: b.node, offset: b.offset + 1 };
}
