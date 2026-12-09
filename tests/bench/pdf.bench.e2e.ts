/**
 * Opt-in benchmark of the PDF pane with the real scan (PLAN Phase 5, next to the Phase 0 measurements):
 *
 *   EPW_BENCH_PDF=<pdf> EPW_BENCH_EPUB=<epub dir> npm run bench:pdf
 *
 * Drives the built app like the E2E tests (window off-screen, inactive, occlusion tracking off). Writes
 * `docs/bench/pdf-<date>.json` and prints a summary. Optional: EPW_BENCH_DPR (forces the device pixel ratio),
 * EPW_BENCH_SHOT (a screenshot path).
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core';
import { afterAll, describe, expect, test } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PDF = process.env.EPW_BENCH_PDF;
const EPUB = process.env.EPW_BENCH_EPUB;

interface ViewerHandle {
  pageCount: number;
  canvasBytes: number;
  currentPage(): number;
  isSharp(i: number): boolean;
  goTo(i: number): void;
  setZoom(z: number | string): void;
  currentView: { zoom: number | string };
  setMemoryBudget(bytes: number): void;
}
declare global {
  interface HTMLElement {
    epwViewer?: ViewerHandle;
  }
}

let app: ElectronApplication | undefined;
let page: Page;
let dir: string;

afterAll(async () => {
  await app?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const now = () => performance.now();
const ms = (t: number) => Math.round(t);

/** Wait until page `i` is the current page and drawn sharp at the current zoom. */
async function sharp(i: number, timeout = 30_000): Promise<void> {
  await page.waitForFunction(
    (n) => {
      const v = document.querySelector<HTMLElement>('.pdf-scroll')?.epwViewer;
      return !!v && v.currentPage() === n && v.isSharp(n);
    },
    i,
    { timeout, polling: 'raf' },
  );
}

async function memory(): Promise<Record<string, number>> {
  const m = await app!.evaluate(({ app: a }) => a.getAppMetrics().map((p) => ({ type: p.type, mb: Math.round((p.memory.privateBytes ?? p.memory.workingSetSize) / 1024) })));
  const out: Record<string, number> = {};
  for (const p of m) out[p.type] = (out[p.type] ?? 0) + p.mb;
  return out;
}

describe.runIf(PDF && EPUB)('PDF benchmark: EPW_BENCH_PDF', () => {
  test('open, page changes, zoom, memory over 60 sheets', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'epw-bench-'));
    const dpr = process.env.EPW_BENCH_DPR;
    app = await electron.launch({
      args: [ROOT, ...(dpr ? [`--force-device-scale-factor=${dpr}`] : [])],
      cwd: ROOT,
      env: { ...process.env, EPW_USER_DATA: path.join(dir, 'user-data'), EPW_E2E: '1', ELECTRON_RENDERER_URL: '' },
    });
    page = await app.firstWindow();
    await page.waitForSelector('.welcome');
    const r = await page.evaluate((input) => window.epw.createProject(input), { folder: path.join(dir, 'project'), name: 'Bench', pdfPath: PDF!, epubRoot: EPUB! });
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    const steps: { label: string; ms: number }[] = [];
    const step = async (label: string, fn: () => Promise<void>) => {
      const t = now();
      await fn();
      steps.push({ label, ms: ms(now() - t) });
    };

    const t0 = now();
    await page.reload();
    await page.waitForFunction(() => (document.querySelector<HTMLElement>('.pdf-scroll')?.epwViewer?.pageCount ?? 0) > 0, undefined, { timeout: 60_000 });
    steps.push({ label: 'reload → document open', ms: ms(now() - t0) });
    const budgetMB = Number(process.env.EPW_BENCH_BUDGET_MB) || 0;
    if (budgetMB) await page.evaluate((b) => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.setMemoryBudget(b * 2 ** 20), budgetMB);
    await sharp(0);
    steps.push({ label: 'reload → first page drawn', ms: ms(now() - t0) });
    const count = await page.evaluate(() => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.pageCount);

    for (let i = 1; i <= 5; i++) {
      await step(`next page → ${i + 1} drawn (Alt+PgDn)`, async () => {
        await page.keyboard.press('Alt+PageDown');
        await sharp(i);
      });
    }
    for (const f of [0.25, 0.5, 0.9]) {
      const target = Math.round(count * f) - 1;
      await step(`jump → page ${target + 1} drawn`, async () => {
        await page.evaluate((n) => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.goTo(n), target);
        await sharp(target);
      });
    }
    await page.evaluate(() => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.goTo(5));
    await sharp(5);
    const fitZoom = await page.$eval('.pdf-zoom', (e) => parseInt(e.textContent ?? '100', 10) / 100);
    await step('zoom to 300 % of fit width → sharp (incl. 150 ms settle)', async () => {
      await page.evaluate((z) => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.setZoom(z), fitZoom * 3);
      await page.waitForTimeout(0);
      await page.waitForFunction(() => {
        const v = document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!;
        return v.isSharp(v.currentPage());
      }, undefined, { polling: 'raf', timeout: 30_000 });
    });
    const tileInfo = await page.evaluate(() => {
      const v = document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!;
      const c = document.querySelector<HTMLCanvasElement>(`.pdf-page[data-index="${v.currentPage()}"] canvas`)!;
      return { width: c.width, height: c.height, megapixels: +((c.width * c.height) / 1e6).toFixed(1), cssWidth: c.style.width, cssHeight: c.style.height };
    });
    await step('step scroll ×10 at 300 % (Alt+↓)', async () => {
      for (let i = 0; i < 10; i++) await page.keyboard.press('Alt+ArrowDown');
    });
    await page.keyboard.press('Control+Alt+Digit0');
    await page.waitForTimeout(300);

    if (process.env.EPW_BENCH_SHOT) await page.screenshot({ path: process.env.EPW_BENCH_SHOT });

    // Soak: read 60 sheets one after another, like proofreading; memory every 10.
    const soak: { sheets: number; ms: number; memory: Record<string, number>; canvasMB: number }[] = [];
    const start = Math.min(20, count - 61);
    await page.evaluate((n) => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.goTo(n), start);
    await sharp(start);
    let t = now();
    for (let i = 1; i <= 60; i++) {
      await page.keyboard.press('Alt+PageDown');
      await sharp(start + i);
      if (i % 10 === 0) {
        const canvasMB = Math.round((await page.evaluate(() => document.querySelector<HTMLElement>('.pdf-scroll')!.epwViewer!.canvasBytes)) / 2 ** 20);
        soak.push({ sheets: i, ms: ms((now() - t) / 10), memory: await memory(), canvasMB });
        t = now();
      }
    }
    const stats = await page.evaluate(() => window.epw.pdfStats());
    const result = {
      date: new Date().toISOString(),
      pdf: path.basename(PDF!),
      electron: await app.evaluate(() => process.versions.electron),
      devicePixelRatio: await page.evaluate(() => window.devicePixelRatio),
      paneWidth: await page.$eval('.pdf-scroll', (e) => (e as HTMLElement).clientWidth),
      pages: count,
      canvasBudgetMB: budgetMB || 'default',
      steps,
      tileAt300: tileInfo,
      soak,
      read: { reads: stats!.reads, MB: +(stats!.bytesRead / 2 ** 20).toFixed(1), fileMB: +(stats!.size / 2 ** 20).toFixed(1) },
    };
    await mkdir(path.join(ROOT, 'docs', 'bench'), { recursive: true });
    const out = path.join(ROOT, 'docs', 'bench', `pdf-${result.date.slice(0, 10)}${dpr ? `-dpr${dpr}` : ''}${budgetMB ? `-budget${budgetMB}` : ''}.json`);
    await writeFile(out, JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify({ ...result, tileAt300: undefined }, null, 2));
    expect(stats!.bytesRead).toBeLessThan(stats!.size);
  }, 600_000);
});
