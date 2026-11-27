// Phase 0 spike — PDF viewer + benchmark. Throwaway code.
import * as pdfjs from '../node_modules/pdfjs-dist/build/pdf.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = '../node_modules/pdfjs-dist/build/pdf.worker.mjs';

const cfg = await window.spike.config();
const $ = (id) => document.getElementById(id);
const view = $('view');
const canvas = $('canvas');
const status = (s) => ($('status').textContent = s);

if (!cfg.hasPdf) {
  status('Start with --pdf="<path to pdf>"');
  throw new Error('no pdf');
}

// ---------- loading: custom protocol (XHR + Range) or IPC range transport ----------
const rangeLog = [];
let lastBreakdown = null;
class IpcRangeTransport extends pdfjs.PDFDataRangeTransport {
  requestDataRange(begin, end) {
    const t0 = performance.now();
    const key = `${begin}-${end}`;
    pendingRanges.set(key, Math.round(t0));
    window.spike.pdfRead(begin, end).then(
      (chunk) => {
        pendingRanges.delete(key);
        rangeLog.push({ at: Math.round(t0), begin, end, got: chunk.byteLength, roundTripMs: Math.round(performance.now() - t0) });
        this.onDataRange(begin, chunk);
      },
      (err) => window.spike.log(`range ${key} FAILED: ${err}`),
    );
  }
}
const pendingRanges = new Map();

const common = {
  disableAutoFetch: true,
  disableStream: true,
  rangeChunkSize: 1 << 20,
  wasmUrl: '../node_modules/pdfjs-dist/wasm/',
  isEvalSupported: false,
  isImageDecoderSupported: !cfg.noImageDecoder,
};

async function openDocument() {
  if (cfg.transport === 'ipc') {
    const size = await window.spike.pdfSize();
    const initial = await window.spike.pdfRead(0, Math.min(size, 1 << 20));
    return pdfjs.getDocument({ ...common, range: new IpcRangeTransport(size, initial) }).promise;
  }
  return pdfjs.getDocument({ ...common, url: 'app://local/pdf' }).promise;
}

// ---------- rendering ----------
const state = { doc: null, pageNo: 1, zoom: 'fit-width', renderTask: null };

function fitScale(page, mode) {
  const vp = page.getViewport({ scale: 1 });
  const availW = view.clientWidth - 16 - 20; // margins + scrollbar
  const availH = view.clientHeight - 16;
  return mode === 'fit-page' ? Math.min(availW / vp.width, availH / vp.height) : availW / vp.width;
}

function scaleFor(page) {
  return typeof state.zoom === 'number' ? state.zoom : fitScale(page, state.zoom);
}

async function renderPage(pageNo, { keepAnchor = null } = {}) {
  state.renderTask?.cancel();
  const b = { start: Math.round(performance.now()) };
  const mark = (k) => (b[k] = Math.round(performance.now()) - b.start);
  const page = await state.doc.getPage(pageNo);
  mark('getPage');
  const scale = scaleFor(page);
  const dpr = window.devicePixelRatio || 1;
  const vp = page.getViewport({ scale });
  const off = document.createElement('canvas');
  off.width = Math.floor(vp.width * dpr);
  off.height = Math.floor(vp.height * dpr);
  const pixels = off.width * off.height;
  const ctx = off.getContext('2d');
  mark('getContext');
  let ops = 0;
  const task = page.render({
    canvasContext: ctx,
    viewport: vp,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
  });
  // onContinue is called by pdf.js between operator-list chunks; it tells us whether drawing progresses.
  task.onContinue = (cont) => {
    ops++;
    if (!b.firstContinue) mark('firstContinue');
    cont();
  };
  state.renderTask = task;
  const heartbeat = setInterval(() => window.spike.log(`page ${pageNo} still rendering after ${Math.round(performance.now()) - b.start} ms (continues: ${ops}; visibility: ${document.visibilityState}; focus: ${document.hasFocus()}; pending ranges: ${JSON.stringify([...pendingRanges])}; last 3 done: ${JSON.stringify(rangeLog.slice(-3))})`), 5000);
  try {
    await task.promise;
  } catch (e) {
    if (e instanceof pdfjs.RenderingCancelledException) return null;
    throw e;
  } finally {
    clearInterval(heartbeat);
  }
  mark('rendered');
  lastBreakdown = { ...b, continues: ops };
  canvas.width = off.width;
  canvas.height = off.height;
  canvas.style.width = `${Math.floor(vp.width)}px`;
  canvas.style.height = `${Math.floor(vp.height)}px`;
  canvas.getContext('2d').drawImage(off, 0, 0);
  off.width = off.height = 0; // release the offscreen backing store now
  if (cfg.cleanup && pageNo !== 1) page.cleanup(); // free decoded images of pages we left
  if (keepAnchor) {
    view.scrollLeft = keepAnchor.fx * canvas.offsetWidth - keepAnchor.vx;
    view.scrollTop = keepAnchor.fy * canvas.offsetHeight - keepAnchor.vy;
  }
  state.pageNo = pageNo;
  $('pageNo').value = pageNo;
  $('zoomLabel').textContent = `${Math.round(scale * 100)}%`;
  return { page, scale, pixels };
}

// ---------- interactive viewer ----------
function anchorAt(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  const vr = view.getBoundingClientRect();
  return {
    fx: (clientX - r.left) / r.width,
    fy: (clientY - r.top) / r.height,
    vx: clientX - vr.left,
    vy: clientY - vr.top,
  };
}

async function setZoom(z, anchor) {
  const page = await state.doc.getPage(state.pageNo);
  const cur = scaleFor(page);
  state.zoom = typeof z === 'function' ? z(cur) : z;
  if (typeof state.zoom === 'number') state.zoom = Math.max(0.1, Math.min(8, state.zoom));
  const vr = view.getBoundingClientRect();
  await renderPage(state.pageNo, { keepAnchor: anchor ?? anchorAt(vr.left + vr.width / 2, vr.top + vr.height / 2) });
}

function goto(n) {
  n = Math.max(1, Math.min(state.doc.numPages, n));
  return renderPage(n).then(() => view.scrollTo(0, 0));
}

function wireUi() {
  $('prev').onclick = () => goto(state.pageNo - 1);
  $('next').onclick = () => goto(state.pageNo + 1);
  $('pageNo').onchange = (e) => goto(Number(e.target.value));
  $('zoomIn').onclick = () => setZoom((s) => s * 1.25);
  $('zoomOut').onclick = () => setZoom((s) => s / 1.25);
  $('fitWidth').onclick = () => setZoom('fit-width');
  $('fitPage').onclick = () => setZoom('fit-page');

  view.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((s) => s * (e.deltaY < 0 ? 1.15 : 1 / 1.15), anchorAt(e.clientX, e.clientY));
    },
    { passive: false },
  );

  let drag = null;
  view.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    drag = { x: e.clientX, y: e.clientY, l: view.scrollLeft, t: view.scrollTop };
    view.setPointerCapture(e.pointerId);
    view.classList.add('dragging');
    e.preventDefault();
  });
  view.addEventListener('pointermove', (e) => {
    if (!drag) return;
    view.scrollLeft = drag.l - (e.clientX - drag.x);
    view.scrollTop = drag.t - (e.clientY - drag.y);
  });
  view.addEventListener('pointerup', () => {
    drag = null;
    view.classList.remove('dragging');
  });

  window.addEventListener('keydown', (e) => {
    if (!e.altKey) return;
    const step = 40;
    if (e.key === 'ArrowDown') view.scrollTop += step;
    else if (e.key === 'ArrowUp') view.scrollTop -= step;
    else if (e.key === 'PageDown') goto(state.pageNo + 1);
    else if (e.key === 'PageUp') goto(state.pageNo - 1);
    else return;
    e.preventDefault();
  });

  // Keep the top edge anchored when the pane is resized (fit-width rescales).
  let lastW = view.clientWidth;
  new ResizeObserver(() => {
    if (view.clientWidth === lastW || typeof state.zoom === 'number') return;
    lastW = view.clientWidth;
    const fy = view.scrollTop / Math.max(1, canvas.offsetHeight);
    renderPage(state.pageNo).then(() => (view.scrollTop = fy * canvas.offsetHeight));
  }).observe(view);
}

// ---------- benchmark ----------
const now = () => performance.now();
const ms = (t) => Math.round(t);

async function imageInfo(page) {
  const ops = await page.getOperatorList();
  const imgs = [];
  ops.fnArray.forEach((fn, i) => {
    if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) {
      const a = ops.argsArray[i];
      imgs.push(a.length >= 3 ? { w: a[1], h: a[2] } : {});
    }
  });
  return imgs;
}

async function timed(label, fn, out) {
  const before = await window.spike.stats();
  const t = now();
  const r = await fn();
  const entry = { label, startAt: ms(t), ms: ms(now() - t), diskMB: +((((await window.spike.stats()).bytesRead - before.bytesRead) / 2 ** 20).toFixed(2)) };
  if (r?.pixels) entry.megapixels = +(r.pixels / 1e6).toFixed(1);
  if (r?.pixels && lastBreakdown) entry.breakdown = lastBreakdown;
  out.push(entry);
  window.spike.log(JSON.stringify(entry));
  return r;
}

async function runBench() {
  const steps = [];
  const result = { pdf: cfg.pdfName, transport: cfg.transport, devicePixelRatio: window.devicePixelRatio, viewWidth: view.clientWidth, steps };
  await timed('open document', async () => (state.doc = await openDocument()), steps);
  const n = state.doc.numPages;
  result.numPages = n;
  const p1 = await state.doc.getPage(1);
  const vp1 = p1.getViewport({ scale: 1 });
  result.page1 = { widthPt: Math.round(vp1.width), heightPt: Math.round(vp1.height) };

  await timed('page 1 fit-width (first render)', () => renderPage(1), steps);
  for (let i = 2; i <= 6; i++) await timed(`page ${i} fit-width (next page)`, () => renderPage(i), steps);
  for (const f of [0.25, 0.5, 0.9]) {
    const p = Math.max(1, Math.round(n * f));
    await timed(`page ${p} fit-width (jump)`, () => renderPage(p), steps);
  }
  await timed('page 1 again (re-render)', () => renderPage(1), steps);

  // 300% of fit-width, full page canvas (what a naive viewer would do)
  const fw = fitScale(p1, 'fit-width');
  state.zoom = fw * 3;
  await timed('page 1 at 300% full canvas', () => renderPage(1), steps);

  // 300%: visible tile only (viewport-sized canvas)
  await timed(
    'page 1 at 300% visible tile only',
    async () => {
      const dpr = window.devicePixelRatio || 1;
      const vp = p1.getViewport({ scale: fw * 3, offsetX: -vp1.width * fw * 0.8, offsetY: -vp1.height * fw * 1.2 });
      const c = document.createElement('canvas');
      c.width = Math.floor(view.clientWidth * dpr);
      c.height = Math.floor(view.clientHeight * dpr);
      await p1.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
      return { pixels: c.width * c.height };
    },
    steps,
  );
  state.zoom = 'fit-width';

  // Memory after touching ~12 pages without cleanup, then after cleanup.
  if (!cfg.noOpList) {
    result.page1.images = await imageInfo(p1);
    if (result.page1.images[0]?.w) result.page1.approxDpi = Math.round(result.page1.images[0].w / (vp1.width / 72));
  }
  result.memoryBeforeCleanup = await window.spike.metrics();
  await state.doc.cleanup();
  await new Promise((r) => setTimeout(r, 1500));
  result.memoryAfterCleanup = await window.spike.metrics();

  // Soak: read through 60 consecutive pages like a proofreader would; sample memory every 10 pages.
  const sum = (m) => Object.fromEntries(m.map((p) => [p.type, p.privateMB]));
  result.soak = [];
  const soakStart = Math.min(20, n);
  for (let i = 0; i < 60 && soakStart + i <= n; i++) {
    await renderPage(soakStart + i);
    if (i % 10 === 9) result.soak.push({ pagesRead: i + 1, ...sum(await window.spike.metrics()) });
  }
  result.rangeLog = rangeLog;
  window.spike.benchDone(result);
}

// ---------- start ----------
if (cfg.bench) {
  status('benchmark running…');
  runBench().catch((e) => {
    window.spike.log(`BENCH ERROR ${e?.stack ?? e}`);
    window.spike.benchDone({ error: String(e?.stack ?? e) });
  });
} else {
  const t = now();
  state.doc = await openDocument();
  $('pageCount').textContent = state.doc.numPages;
  await renderPage(1);
  status(`${cfg.pdfName} — ${cfg.transport} — opened in ${ms(now() - t)} ms`);
  wireUi();
}
