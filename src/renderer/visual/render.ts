import type { Block, Projection, Unit } from '../../core/projection/types.js';
import { inlinePath } from '../../core/projection/project.js';
import type { XElement } from '../../core/xhtml/tree.js';
import type { Translator } from '../../shared/i18n/index.js';

/**
 * Renders a projection (ARCHITECTURE §5) into the visual editor: semantics only, with our own stylesheet, never
 * the book's CSS (D4). Imperative DOM, no framework (§2).
 *
 * Every displayed character lives in a **registered leaf**: a text node whose first unit index is recorded,
 * or an atomic marker element carrying `data-unit`. Everything else in a block (the `↵` line break element,
 * an empty block's placeholder, the held trailing space) is decoration that position mapping skips (dom.ts).
 */

/** Unit index of the first character of each rendered text node. */
export const TEXT_START = new WeakMap<Node, number>();

/** Characters drawn as visible marks when "show invisibles" is on (§8). */
const INVISIBLE = /[   ­​-‏⁠﻿]/u;
const ZERO_WIDTH = /[­​-‏⁠﻿]/u;
const INVISIBLE_NAMES: Record<string, string> = {
  ' ': 'NBSP',
  ' ': 'FIGURE SPACE',
  ' ': 'NARROW NBSP',
  '­': 'SHY',
  '​': 'ZWSP',
  '‌': 'ZWNJ',
  '‍': 'ZWJ',
  '⁠': 'WJ',
  '﻿': 'ZWNBSP',
};

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** Identifies a block's rendering: blocks with the same source text render the same. */
export function blockKey(block: Block, source: string): string {
  return `${block.kind}:${block.editable ? 1 : 0}:${source.slice(block.range.from, block.range.to)}`;
}

/** Structural label for the optional gutter (`p.letterSignature1`). */
export function blockLabel(block: Block): string {
  return block.tag + block.classes.map((c) => `.${c}`).join('') + (block.kind === 'fragment' ? '…' : '');
}

export function renderBlock(block: Block, t: Translator): HTMLElement {
  const el = document.createElement('div');
  el.className = 'block';
  el.dataset.index = String(block.index);
  el.dataset.tag = block.tag;
  el.dataset.label = blockLabel(block);
  if (HEADINGS.has(block.tag)) el.classList.add('heading', `heading-${block.tag}`);
  if (block.kind === 'fragment') el.classList.add('fragment');
  if (!block.editable) {
    el.classList.add('read-only');
    const r = block.readOnly;
    if (r) el.title = t.t('visual.readOnly', { reason: t.core(r.code, r.params) });
  }
  if (block.id !== undefined) el.dataset.id = block.id;

  // Units are grouped by their inline path, so `<i>a <b>b</b></i>` becomes nested wrappers.
  const stack: { node: XElement | null; dom: HTMLElement }[] = [{ node: null, dom: el }];
  let text = '';
  let textStart = 0;
  const top = () => stack[stack.length - 1]!.dom;
  const flush = () => {
    if (text) {
      const node = document.createTextNode(text);
      TEXT_START.set(node, textStart);
      top().append(node);
    }
    text = '';
  };
  block.units.forEach((u, i) => {
    const path = inlinePath(block, u);
    let depth = 0;
    while (depth < path.length && depth + 1 < stack.length && stack[depth + 1]!.node === path[depth]) depth++;
    if (depth + 1 < stack.length || depth < path.length) flush();
    stack.length = depth + 1;
    for (let j = depth; j < path.length; j++) {
      const dom = inlineElement(path[j]!);
      top().append(dom);
      stack.push({ node: path[j]!, dom });
    }
    if (u.kind === 'atom') {
      flush();
      top().append(...atom(u, i, t));
    } else if (u.kind === 'char' && INVISIBLE.test(u.text)) {
      flush();
      const mark = document.createElement('span');
      mark.className = ZERO_WIDTH.test(u.text) ? 'inv zero' : 'inv space';
      mark.dataset.name = INVISIBLE_NAMES[u.text] ?? '';
      const node = document.createTextNode(u.text);
      TEXT_START.set(node, i);
      mark.append(node);
      top().append(mark);
    } else {
      if (!text) textStart = i;
      text += u.text;
    }
  });
  flush();
  // An empty block still needs a line box for the caret.
  if (block.units.length === 0) el.append(decoration(document.createElement('br')));
  return el;
}

/** Marks an element as not holding displayed characters (skipped by position mapping). */
export function decoration<T extends HTMLElement>(el: T): T {
  el.dataset.deco = '';
  return el;
}

function inlineElement(x: XElement): HTMLElement {
  const name = x.local;
  let el: HTMLElement;
  if (name === 'i' || name === 'em' || name === 'cite') el = document.createElement('em');
  else if (name === 'b' || name === 'strong') el = document.createElement('strong');
  else if (name === 'sup' || name === 'sub' || name === 'small' || name === 'u' || name === 's') el = document.createElement(name);
  else el = document.createElement('span');
  if (name === 'a' && x.attrs.some((a) => a.name === 'href')) el.className = 'link';
  el.dataset.tag = x.name;
  // The source's classes, for the misprint highlight (a project setting, matched with `[data-classes~=…]`).
  const classes = x.attrs.find((a) => a.name === 'class')?.value.trim();
  if (classes) el.dataset.classes = classes;
  return el;
}

function atom(u: Extract<Unit, { kind: 'atom' }>, index: number, t: Translator): Node[] {
  const el = document.createElement('span');
  el.className = `atom atom-${u.atom.type}`;
  el.contentEditable = 'false';
  el.dataset.unit = String(index);
  switch (u.atom.type) {
    case 'page':
      el.textContent = `⟨${u.atom.label}⟩`;
      el.title = t.t('visual.pageMarker', { label: u.atom.label });
      return [el];
    case 'anchor':
      el.textContent = '⚓';
      el.title = t.t('visual.anchor', { id: u.atom.id ?? '' });
      return [el];
    case 'br':
      el.textContent = '↵';
      el.title = t.t('visual.lineBreak');
      return [el, decoration(document.createElement('br'))];
    case 'image':
      el.textContent = `[${t.t('visual.image', { name: u.atom.label })}]`;
      return [el];
    default:
      el.textContent = `⟨${u.atom.label}⟩`;
      return [el];
  }
}

/**
 * Bring the container's blocks up to date with a projection, re-rendering only the blocks whose source text
 * changed (§3.3 step 3): the unchanged prefix and suffix are kept, the middle is replaced. `force` re-renders
 * everything (a language switch, or a block whose DOM the browser changed during composition).
 */
export function syncBlocks(container: HTMLElement, projection: Projection, source: string, t: Translator, force: boolean): void {
  const blocks = projection.blocks;
  const keys = blocks.map((b) => blockKey(b, source));
  const old = [...container.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.classList.contains('block'));
  if (force || old.length === 0) {
    container.replaceChildren(...blocks.map((b) => keyed(renderBlock(b, t), keys[b.index]!)));
    return;
  }
  let prefix = 0;
  while (prefix < old.length && prefix < keys.length && old[prefix]!.dataset.key === keys[prefix]) prefix++;
  let suffix = 0;
  while (suffix < old.length - prefix && suffix < keys.length - prefix && old[old.length - 1 - suffix]!.dataset.key === keys[keys.length - 1 - suffix]) suffix++;
  const removed = old.slice(prefix, old.length - suffix);
  const added = blocks.slice(prefix, blocks.length - suffix).map((b) => keyed(renderBlock(b, t), keys[b.index]!));
  const before = old[old.length - suffix] ?? null;
  for (const el of removed) el.remove();
  for (const el of added) container.insertBefore(el, before);
  // Blocks after a split or merge moved.
  for (let i = blocks.length - suffix; i < blocks.length; i++) {
    const el = old[old.length - (blocks.length - i)]!;
    el.dataset.index = String(i);
  }
}

function keyed(el: HTMLElement, key: string): HTMLElement {
  el.dataset.key = key;
  return el;
}
