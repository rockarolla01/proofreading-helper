/** A half-open range of UTF-16 code unit offsets into a source string. */
export interface Range {
  from: number;
  to: number;
}

/** One splice on the source string. Offsets refer to the source *before* any change of the same set. */
export interface ChangeSpec {
  from: number;
  to: number;
  insert: string;
}

import { coreMessage, type CoreCode, type CoreParams } from './messages.js';

export type Severity = 'error' | 'warning' | 'info';

export interface Diagnostic {
  severity: Severity;
  /** Stable machine-readable code, e.g. `xml/not-well-formed`, `lint/empty-inline`. */
  code: CoreCode;
  /** Values for the placeholders of the code's message (ARCHITECTURE §4.1). */
  params: CoreParams;
  /** English text, for logs and tests. The UI shows the catalog entry `core.<code>`. */
  message: string;
  from: number;
  to: number;
  /** 1-based line and column (column in UTF-16 code units, like CodeMirror). */
  line: number;
  column: number;
  /** Set for book-level diagnostics. */
  href?: string;
}

/** Apply a set of non-overlapping changes (offsets relative to the original string). */
export function applyChanges(source: string, changes: readonly ChangeSpec[]): string {
  const sorted = [...changes].sort((a, b) => a.from - b.from || a.to - b.to);
  let out = '';
  let pos = 0;
  for (const c of sorted) {
    if (c.from < pos) throw new Error(`overlapping changes at ${c.from}`);
    out += source.slice(pos, c.from) + c.insert;
    pos = c.to;
  }
  return out + source.slice(pos);
}

/** 1-based line/column of an offset. */
export function lineColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  const end = Math.min(offset, source.length);
  for (let i = 0; i < end; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: end - lineStart + 1 };
}

export function makeDiagnostic(
  source: string,
  severity: Severity,
  code: CoreCode,
  params: CoreParams,
  from: number,
  to: number,
): Diagnostic {
  const { line, column } = lineColumn(source, from);
  return { severity, code, params, message: coreMessage(code, params), from, to, line, column };
}

/**
 * The smallest single change that turns `a` into `b` (common prefix and suffix removed).
 * Used to compose multi-step edits into one splice.
 */
export function diffToChange(a: string, b: string): ChangeSpec[] {
  if (a === b) return [];
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return [{ from: start, to: endA, insert: b.slice(start, endB) }];
}
