import type { CoreCode, CoreParams } from '../messages.js';
import type { Range } from '../types.js';
import type { XDocument, XElement, XNode, XText } from '../xhtml/tree.js';

export type AtomType = 'page' | 'anchor' | 'br' | 'image' | 'other';

export interface AtomInfo {
  type: AtomType;
  /** Page label (`30`, `xxviii`), image file name, or element name. */
  label: string;
  id?: string;
}

/**
 * One displayed character. The display offset of a block is an index into `Block.units`, so one unit is one
 * displayed character: a Unicode code point, a collapsed space, or an atomic marker.
 */
export type Unit = CharUnit | SpaceUnit | AtomUnit;

interface UnitBase {
  /** Source range this displayed character maps to. */
  from: number;
  to: number;
}

export interface CharUnit extends UnitBase {
  kind: 'char';
  /** The displayed character (one code point). */
  text: string;
  node: XText;
  /** True for an entity or character reference (`&amp;`, `&#160;`). */
  isRef: boolean;
}

/** A displayed space: one source whitespace run, plus runs in later text nodes that collapse into it. */
export interface SpaceUnit extends UnitBase {
  kind: 'space';
  text: ' ';
  node: XText;
  /** Further whitespace runs (after inline tags) that collapsed into this space. They are not displayed. */
  extra: Range[];
}

export interface AtomUnit extends UnitBase {
  kind: 'atom';
  text: '￼';
  node: XElement;
  atom: AtomInfo;
}

export type BlockKind = 'leaf' | 'fragment';

export interface Block {
  index: number;
  /**
   * `leaf`: a paragraph-like element with no block children; `element` is that element.
   * `fragment`: text mixed in among block children of `element` (always read-only).
   */
  kind: BlockKind;
  element: XElement;
  /** Local name of the block element (`p`, `li`, `div`, …). */
  tag: string;
  id?: string;
  classes: string[];
  editable: boolean;
  /** Why the block is read-only: a core message code with params (§4.1). */
  readOnly?: { code: CoreCode; params: CoreParams };
  /** The whole block in the source. */
  range: Range;
  /** The content between the tags (for a fragment, the same as `range`). */
  content: Range;
  /** The content nodes. */
  nodes: XNode[];
  units: Unit[];
  /** Display text; atomic markers appear as U+FFFC. Indexed by code point, like `units`. */
  text: string;
}

export interface PageAnchor {
  label: string;
  id?: string;
  blockIndex: number;
  /** Display offset of the marker in its block. */
  offset: number;
  range: Range;
}

export interface Projection {
  doc: XDocument;
  blocks: Block[];
  pageAnchors: PageAnchor[];
}

export interface ProjectionOptions {
  /** Matches the `id` of a page anchor; group 1 is the page label. Default `^page(.+)$`. */
  pageAnchorPattern?: RegExp;
}

export const DEFAULT_PAGE_ANCHOR_PATTERN = /^page(.+)$/;
