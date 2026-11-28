/** A line diff for previews (the recovery dialog shows a draft against the file on disk, §6.4). */

export type DiffLine = { kind: 'same' | 'added' | 'removed'; text: string };

/** A run of changed lines with some unchanged context; `skipped` unchanged lines come before it. */
export interface DiffHunk {
  skipped: number;
  lines: DiffLine[];
}

/** Above this many cells the middle part is shown as removed + added instead of a minimal diff. */
const MAX_CELLS = 4_000_000;

/** Lines split on LF only (like the editor, §6.3); `\r` stays part of the line. */
const splitLines = (s: string) => s.split('\n');

export function lineDiff(a: string, b: string): DiffLine[] {
  const x = splitLines(a);
  const y = splitLines(b);
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let endX = x.length;
  let endY = y.length;
  while (endX > start && endY > start && x[endX - 1] === y[endY - 1]) {
    endX--;
    endY--;
  }
  const out: DiffLine[] = x.slice(0, start).map((text) => ({ kind: 'same', text }));
  out.push(...middle(x.slice(start, endX), y.slice(start, endY)));
  out.push(...x.slice(endX).map((text): DiffLine => ({ kind: 'same', text })));
  return out;
}

/** Longest common subsequence by dynamic programming; the inputs are trimmed already. */
function middle(x: string[], y: string[]): DiffLine[] {
  const n = x.length;
  const m = y.length;
  if (n === 0) return y.map((text) => ({ kind: 'added', text }));
  if (m === 0) return x.map((text) => ({ kind: 'removed', text }));
  if (n * m > MAX_CELLS) return [...x.map((text): DiffLine => ({ kind: 'removed', text })), ...y.map((text): DiffLine => ({ kind: 'added', text }))];
  // lcs[i][j] = LCS length of x[i..] and y[j..], stored row by row.
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ kind: 'same', text: x[i]! });
      i++;
      j++;
    } else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) {
      out.push({ kind: 'removed', text: x[i++]! });
    } else {
      out.push({ kind: 'added', text: y[j++]! });
    }
  }
  while (i < n) out.push({ kind: 'removed', text: x[i++]! });
  while (j < m) out.push({ kind: 'added', text: y[j++]! });
  return out;
}

/** Group a diff into hunks with `context` unchanged lines around each change. */
export function diffHunks(lines: DiffLine[], context = 2): DiffHunk[] {
  const changed = lines.map((l) => l.kind !== 'same');
  const keep = changed.map((_, i) => {
    for (let k = Math.max(0, i - context); k <= Math.min(lines.length - 1, i + context); k++) if (changed[k]) return true;
    return false;
  });
  const hunks: DiffHunk[] = [];
  let skipped = 0;
  let current: DiffHunk | null = null;
  lines.forEach((line, i) => {
    if (!keep[i]) {
      current = null;
      skipped++;
      return;
    }
    if (!current) {
      current = { skipped, lines: [] };
      hunks.push(current);
      skipped = 0;
    }
    current.lines.push(line);
  });
  return hunks;
}
