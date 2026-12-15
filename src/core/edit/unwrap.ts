import type { ChangeSpec } from '../types.js';
import { inlinePath } from '../projection/project.js';
import { resolvePosition } from '../position/position.js';
import type { Block, Unit } from '../projection/types.js';
import { isXmlWhitespace, type XElement } from '../xhtml/tree.js';
import { positionIn, refuse, requireEditable, type EditContext, type EditResult, type Selection } from './common.js';

const classTokens = (el: XElement): string[] => el.attrs.find((a) => a.name === 'class')?.value.split(/\s+/).filter(Boolean) ?? [];

/** The elements around unit `u` that have class `className`, outermost first. */
function classed(block: Block, u: Unit, className: string): XElement[] {
  return inlinePath(block, u).filter((e) => classTokens(e).includes(className));
}

/**
 * Remove the mark of a possible misprint (a project setting: the tool that made the EPUB wrapped a dubious word
 * in `<span class="ocrCheck">`). Every element with class `className` that the selection touches is dropped,
 * whole, even when the selection covers only part of it; with a collapsed caret, the one the caret is in or at the
 * edge of. A bare `<span class=…>` is unwrapped (its content stays); any other element only loses the class, so an
 * `<i class=…>` stays italic and an id is kept. The display text does not change, so the selection stays.
 *
 * A selection may span paragraphs; read-only ones are skipped.
 */
export function unwrapClass(ctx: EditContext, sel: Selection, className: string): EditResult {
  const a = resolvePosition(ctx.projection, sel.anchor);
  const h = resolvePosition(ctx.projection, sel.head);
  if (!a || !h) return refuse('edit/no-block');
  const [start, end] = a.block.index < h.block.index || (a.block === h.block && a.offset <= h.offset) ? [a, h] : [h, a];
  const collapsed = start.block === end.block && start.offset === end.offset;

  const elements: XElement[] = [];
  const add = (els: readonly XElement[]) => {
    for (const e of els) if (!elements.includes(e)) elements.push(e);
  };
  if (collapsed) {
    const ro = requireEditable(start.block);
    if (ro) return ro;
    const { block, offset } = start;
    const left = block.units[offset - 1];
    const right = block.units[offset];
    const fromLeft = left ? classed(block, left, className) : [];
    add(fromLeft.length > 0 ? fromLeft : right ? classed(block, right, className) : []);
  } else {
    for (let i = start.block.index; i <= end.block.index; i++) {
      const block = ctx.projection.blocks[i]!;
      if (start.block === end.block) {
        const ro = requireEditable(block);
        if (ro) return ro;
      } else if (!block.editable) continue;
      const from = i === start.block.index ? start.offset : 0;
      const to = i === end.block.index ? end.offset : block.units.length;
      for (const u of block.units.slice(from, to)) add(classed(block, u, className));
    }
  }
  if (elements.length === 0) return refuse('edit/no-misprint', { className });

  const changes = elements.flatMap((e) => unmark(ctx.source, e, className));
  changes.sort((x, y) => x.from - y.from);
  return {
    kind: 'change',
    changes,
    caret: positionIn(ctx, h.block, h.offset),
    selection: { anchor: positionIn(ctx, a.block, a.offset), head: positionIn(ctx, h.block, h.offset) },
  };
}

function unmark(src: string, el: XElement, className: string): ChangeSpec[] {
  const attr = el.attrs.find((x) => x.name === 'class')!;
  const rest = src
    .slice(attr.valueRange.from, attr.valueRange.to)
    .split(/[ \t\r\n]+/)
    .filter((t) => t !== '' && t !== className);
  if (el.local === 'span' && el.attrs.length === 1 && rest.length === 0) {
    // A bare wrapper: keep only its content.
    const tags: ChangeSpec[] = [{ from: el.startTag.from, to: el.startTag.to, insert: '' }];
    if (el.endTag) tags.push({ from: el.endTag.from, to: el.endTag.to, insert: '' });
    return tags;
  }
  if (rest.length > 0) return [{ from: attr.valueRange.from, to: attr.valueRange.to, insert: rest.join(' ') }];
  // The class was the only one: drop the attribute and the whitespace before it.
  let from = attr.range.from;
  while (from > el.startTag.from && isXmlWhitespace(src.charCodeAt(from - 1))) from--;
  return [{ from, to: attr.range.to, insert: '' }];
}
