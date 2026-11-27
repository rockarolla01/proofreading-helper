// Phase 0 spike — Electron main process.
// Throwaway code: answers the questions in PLAN.md Phase 0, not production quality.
//
// Usage:
//   electron . --page=pdf   --pdf="<path>" [--transport=protocol|ipc] [--bench] [--dpr=2]
//   electron . --page=input
import { app, BrowserWindow, protocol, ipcMain } from 'electron';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name, def = undefined) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return def;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
}

const page = arg('page', 'pdf');
const pdfPath = arg('pdf', null);
const transport = arg('transport', 'protocol');
const bench = !!arg('bench', false);
const cleanup = !!arg('cleanup', false);
const noImageDecoder = !!arg('no-imagedecoder', false);
const noGpu = !!arg('no-gpu', false);
if (noGpu) app.disableHardwareAcceleration();
// --hidden: for unattended runs — never show the window, keep rendering anyway.
const hidden = !!arg('hidden', false);
if (hidden || arg('no-occlusion', false)) {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}
const dpr = arg('dpr', null);

if (dpr) app.commandLine.appendSwitch('force-device-scale-factor', String(dpr));

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
]);

// ---- stats: proves that the PDF is range-loaded, not read whole ----
const startedAt = performance.now();
const stats = { requests: 0, rangeRequests: 0, fullRequests: 0, bytesRead: 0, ipcReads: 0 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
};

// Reads [start, end] (inclusive) lazily in 1 MiB pieces, counting bytes actually read from disk.
function fileRangeStream(file, start, end) {
  let fh = null;
  let pos = start;
  return new ReadableStream({
    async pull(ctrl) {
      fh ??= await fsp.open(file, 'r');
      const n = Math.min(1 << 20, end + 1 - pos);
      if (n <= 0) {
        await fh.close();
        ctrl.close();
        return;
      }
      const buf = Buffer.allocUnsafe(n);
      const { bytesRead } = await fh.read(buf, 0, n, pos);
      pos += bytesRead;
      stats.bytesRead += bytesRead;
      if (bytesRead === 0) {
        await fh.close();
        ctrl.close();
        return;
      }
      ctrl.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
    },
    async cancel() {
      await fh?.close();
    },
  });
}

async function servePdf(req) {
  stats.requests++;
  const { size } = await fsp.stat(pdfPath);
  const base = { 'Content-Type': 'application/pdf', 'Accept-Ranges': 'bytes' };
  const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (m) {
    stats.rangeRequests++;
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    return new Response(fileRangeStream(pdfPath, start, end), {
      status: 206,
      headers: { ...base, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` },
    });
  }
  stats.fullRequests++;
  return new Response(fileRangeStream(pdfPath, 0, size - 1), {
    status: 200,
    headers: { ...base, 'Content-Length': String(size) },
  });
}

async function serveStatic(url) {
  process.stdout.write(`[static] ${Math.round(performance.now() - startedAt)} ms ${url.pathname}
`);
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(here, rel);
  if (!file.startsWith(here + path.sep)) return new Response('forbidden', { status: 403 });
  try {
    const data = await fsp.readFile(file);
    return new Response(data, { headers: { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' } });
  } catch {
    return new Response('not found', { status: 404 });
  }
}

function metrics() {
  return app.getAppMetrics().map((m) => ({
    type: m.type,
    name: m.name ?? '',
    workingSetMB: Math.round(m.memory.workingSetSize / 1024),
    privateMB: Math.round((m.memory.privateBytes ?? 0) / 1024),
  }));
}

ipcMain.handle('spike:config', () => ({
  page,
  transport,
  bench,
  cleanup,
  noImageDecoder,
  pdfName: pdfPath ? path.basename(pdfPath) : null,
  hasPdf: !!pdfPath,
}));
ipcMain.handle('spike:stats', () => ({ ...stats }));
ipcMain.handle('spike:metrics', () => metrics());
ipcMain.handle('pdf:size', async () => (await fsp.stat(pdfPath)).size);
ipcMain.handle('pdf:read', async (_e, begin, end) => {
  // end is exclusive (pdf.js convention)
  stats.ipcReads++;
  const t0 = performance.now();
  const fh = await fsp.open(pdfPath, 'r');
  try {
    const buf = Buffer.allocUnsafe(end - begin);
    const { bytesRead } = await fh.read(buf, 0, end - begin, begin);
    stats.bytesRead += bytesRead;
    (stats.reads ??= []).push({ at: Math.round(t0 - startedAt), begin, len: bytesRead, ms: Math.round(performance.now() - t0) });
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  } finally {
    await fh.close();
  }
});
ipcMain.on('spike:bench-done', async (_e, result) => {
  result.mainStats = { ...stats };
  result.processes = metrics();
  const dir = app.isPackaged ? path.join(app.getPath('temp'), 'epw-spike-results') : path.join(here, 'results');
  await fsp.mkdir(dir, { recursive: true });
  const name = `bench-${transport}-${path.basename(pdfPath ?? 'none', '.pdf').replace(/[^\w.-]+/g, '_')}${dpr ? `-dpr${dpr}` : ''}${cleanup ? '-cleanup' : ''}${noImageDecoder ? '-noimgdec' : ''}${noGpu ? '-nogpu' : ''}.json`;
  await fsp.writeFile(path.join(dir, name), JSON.stringify(result, null, 2));
  process.stdout.write(`BENCH_RESULT ${name}\n${JSON.stringify(result, null, 2)}\n`);
  app.quit();
});
ipcMain.on('spike:log', (_e, line) => process.stdout.write(`[renderer] ${line}\n`));

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const url = new URL(req.url);
    if (url.pathname === '/pdf') return servePdf(req);
    return serveStatic(url);
  });

  const win = new BrowserWindow({
    width: 1400,
    height: 1000,
    // Hidden windows get ~1 animation frame per second, which slows pdf.js rendering to ~1 s per page.
    // For unattended runs the window is therefore shown without focus, outside the visible desktop.
    show: false,
    paintWhenInitiallyHidden: true,
    skipTaskbar: hidden,
    ...(hidden ? { x: -4000, y: 0 } : {}),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  if (hidden) win.showInactive();
  else win.show();
  win.loadURL(`app://local/renderer/${page}.html`);
});

app.on('window-all-closed', () => app.quit());
