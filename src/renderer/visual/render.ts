import type { Block, Projection, Unit } from '../../core/projection/types.js';
import { inlinePath } from '../../core/projection/project.js';
import type { XElement } from '../../core/xhtml/tree.js';
import type { Translator } from '../../shared/i18n/index.js';

/**
 * Renders a projection (ARCHITECTURE §5) into a container: semantics only, with our own stylesheet, never the
 * book's CSS (D4). Imperative DOM, no framework (§2); Phase 2 renders read-only, Phase 4 makes it editable.
 */
export function renderProjection(container: HTMLElement, projection: Projection, t: Translator): void {
  const frag = document.createDocumentFragment();
  for (const block of projection.blocks) frag.append(renderBlock(block, t));
  container.replaceChildren(frag);
}

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function renderBlock(block: Block, t: Translator): HTMLElement {
  const el = document.createElement('div');
  el.className = 'block';
  el.dataset.index = String(block.index);
  el.dataset.tag = block.tag;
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
  const flush = () => {
    if (text) stack[stack.length - 1]!.dom.append(text);
    text = '';
  };
  for (const u of block.units) {
    const path = inlinePath(block, u);
    let depth = 0;
    while (depth < path.length && depth + 1 < stack.length && stack[depth + 1]!.node === path[depth]) depth++;
    if (depth + 1 < stack.length || depth < path.length) flush();
    stack.length = depth + 1;
    for (let i = depth; i < path.length; i++) {
      const dom = inlineElement(path[i]!);
      stack[stack.length - 1]!.dom.append(dom);
      stack.push({ node: path[i]!, dom });
    }
    if (u.kind === 'atom') {
      flush();
      stack[stack.length - 1]!.dom.append(...atom(u, t));
    } else {
      text += u.text;
    }
  }
  flush();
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
  return el;
}

function atom(u: Extract<Unit, { kind: 'atom' }>, t: Translator): Node[] {
  const el = document.createElement('span');
  el.className = `atom atom-${u.atom.type}`;
  el.contentEditable = 'false';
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
      return [el, document.createElement('br')];
    case 'image':
      el.textContent = `[${t.t('visual.image', { name: u.atom.label })}]`;
      return [el];
    default:
      el.textContent = `⟨${u.atom.label}⟩`;
      return [el];
  }
}
