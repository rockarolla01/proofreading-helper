/**
 * Opt-in check of the page map against a real scan (PLAN Phase 5 exit criterion: after calibration Ctrl+J
 * lands on the right page across the whole book, including after the plates):
 *
 *   EPW_CORPUS=<epub dir> EPW_PAGEMAP_PDF=<scan.pdf> npm run test:corpus
 *
 * The truth comes from the scan's OCR text layer: a page number near the top of a sheet (the running head)
 * says which printed page is on that sheet and on which half. A simulated proofreader goes through the page
 * anchors in spine order, presses Ctrl+J at each, and calibrates whenever the PDF shows the wrong sheet. The
 * test reports how many calibrations that takes, then checks that the final map puts every anchor whose page
 * the OCR found on that sheet and half.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { calibrate, loadPackage, openDocument, parseLabel, pdfIndexOf, XHTML_MEDIA_TYPE, type PageMap } from '../../src/core/index.js';
import { isSpread } from '../../src/renderer/pdf/layout.js';

const EPUB = process.env.EPW_CORPUS;
const PDF = process.env.EPW_PAGEMAP_PDF;

interface Seen {
  sheet: number;
  half: 0 | 1 | undefined;
}

/** Printed page numbers in the running heads: value → where it was seen. Spreads: left or right half. */
async function runningHeads(file: string): Promise<{ heads: Map<string, Seen[]>; spread: boolean[]; count: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await readFile(file));
  const doc = await pdfjs.getDocument({ data, verbosity: 0 }).promise;
  const heads = new Map<string, Seen[]>();
  const spread: boolean[] = [];
  for (let i = 0; i < doc.numPages; i++) {
    const page = await doc.getPage(i + 1);
    const vp = page.getViewport({ scale: 1 });
    const twoPages = isSpread(vp);
    spread.push(twoPages);
    const tc = await page.getTextContent();
    for (const item of tc.items) {
      if (!('str' in item)) continue;
      const s = item.str.trim();
      const label = parseLabel(s);
      if (!label) continue;
      // Viewport coordinates: y grows downwards. Running heads are in the top 12 % of the sheet.
      const [x, y] = vp.convertToViewportPoint(item.transform[4] as number, item.transform[5] as number) as [number, number];
      if (y > vp.height * 0.12) continue;
      const key = `${label.kind}:${label.value}`;
      const seen = heads.get(key) ?? [];
      seen.push({ sheet: i, half: twoPages ? (x < vp.width / 2 ? 0 : 1) : undefined });
      heads.set(key, seen);
    }
    page.cleanup();
  }
  const count = doc.numPages;
  await doc.loadingTask.destroy();
  return { heads, spread, count };
}

describe.runIf(EPUB && PDF)('page map against the scan: EPW_PAGEMAP_PDF', () => {
  test('Ctrl+J after calibration', async () => {
    const pkg = await loadPackage((href) => readFile(path.join(EPUB!, ...href.split('/')), 'utf8'));
    const labels: string[] = [];
    for (const item of pkg.spine.filter((s) => s.mediaType === XHTML_MEDIA_TYPE)) {
      const d = openDocument(item.path, await readFile(path.join(EPUB!, ...item.path.split('/')), 'utf8'));
      if (d.valid) for (const a of d.context.projection.pageAnchors) labels.push(a.label);
    }
    const { heads, spread, count } = await runningHeads(PDF!);

    /** The OCR's answer for a label, when it is unambiguous. Numbers near the top are also found in tables of
     * contents and indexes, so only a value seen exactly once, at the expected half for its parity, counts. */
    const candidate = (label: string): Seen | null => {
      const l = parseLabel(label);
      if (!l) return null;
      const seen = heads.get(`${l.kind}:${l.value}`) ?? [];
      const plausible = seen.filter((s) => s.half === undefined || s.half === (l.value % 2 === 0 ? 0 : 1));
      return plausible.length === 1 ? plausible[0]! : null;
    };
    // Pages follow the sheets in order: a candidate out of order with its neighbours is an OCR stray (a "101"
    // in the index at the end of the book) and is dropped.
    const truths = new Map<string, Seen>();
    const ordered = labels.map((l) => ({ l, c: candidate(l) })).filter((x): x is { l: string; c: Seen } => x.c !== null);
    for (let i = 0; i < ordered.length; i++) {
      const near = [...ordered.slice(Math.max(0, i - 3), i), ...ordered.slice(i + 1, i + 4)].map((x) => x.c.sheet).sort((a, b) => a - b);
      const median = near[Math.floor(near.length / 2)] ?? ordered[i]!.c.sheet;
      if (Math.abs(ordered[i]!.c.sheet - median) <= 4) truths.set(ordered[i]!.l, ordered[i]!.c);
    }
    const truth = (label: string): Seen | null => truths.get(label) ?? null;

    // The proofreader: Ctrl+J at every anchor; calibrate where the PDF is wrong (and the page is known).
    let map: PageMap = { anchorPattern: '^page(.+)$', segments: [] };
    const calibrations: string[] = [];
    for (const label of labels) {
      const want = truth(label);
      if (!want) continue;
      const got = pdfIndexOf(map, label);
      if (got.kind === 'page' && got.pdfIndex === want.sheet) continue;
      map = calibrate(map, label, want.sheet, spread[want.sheet] ? 2 : 1) ?? map;
      calibrations.push(`${label}→${want.sheet + 1}`);
    }

    // With the final map, every anchor whose page the OCR found lands on that sheet and half.
    let checked = 0;
    const wrong: string[] = [];
    for (const label of labels) {
      const want = truth(label);
      if (!want) continue;
      checked++;
      const got = pdfIndexOf(map, label);
      // The half matters only where the map knows the sheet is a spread.
      if (got.kind !== 'page' || got.pdfIndex !== want.sheet || (want.half !== undefined && got.half !== undefined && got.half !== want.half)) wrong.push(`${label}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
      else expect(got.pdfIndex).toBeLessThan(count);
    }
    console.log(
      JSON.stringify(
        { anchors: labels.length, withOcrTruth: checked, calibrations: calibrations.length, calibrationPoints: calibrations, segments: map.segments, wrong },
        null,
        1,
      ),
    );
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(labels.length / 2);
  }, 600_000);
});
