import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

/** pdf.js loads these at run time (image decoders, standard fonts, CMaps, colour profiles), from `pdfjs/<dir>/`. */
const PDFJS_DIRS = ['wasm', 'standard_fonts', 'cmaps', 'iccs'];
const pdfjsRoot = path.resolve(import.meta.dirname, 'node_modules/pdfjs-dist');

/** Copies pdf.js's data files next to the built page; serves them from node_modules in dev. */
const pdfjsAssets = (): Plugin => ({
  name: 'epw-pdfjs-assets',
  configureServer(server) {
    server.middlewares.use('/pdfjs/', (req, res, next) => {
      const rel = decodeURIComponent((req.url ?? '').split('?')[0]!).replace(/^\/+/, '');
      const [dir] = rel.split('/');
      const file = path.resolve(pdfjsRoot, rel);
      if (!dir || !PDFJS_DIRS.includes(dir) || !file.startsWith(pdfjsRoot + path.sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) return next();
      res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
      res.end(readFileSync(file));
    });
  },
  generateBundle() {
    for (const dir of PDFJS_DIRS) {
      for (const name of readdirSync(path.join(pdfjsRoot, dir))) {
        const file = path.join(pdfjsRoot, dir, name);
        if (statSync(file).isFile()) this.emitFile({ type: 'asset', fileName: `pdfjs/${dir}/${name}`, source: readFileSync(file) });
      }
    }
  },
});

/** Content-Security-Policy for the built page (dev needs Vite's inline preamble, so it is added on build only). */
const csp = (): Plugin => ({
  name: 'epw-csp',
  apply: 'build',
  transformIndexHtml: (html) =>
    html.replace(
      '<meta charset="utf-8" />',
      `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'" />`,
    ),
});

export default defineConfig({
  main: {
    build: { externalizeDeps: true },
  },
  preload: {
    // A sandboxed preload must be CommonJS; the package is "type": "module", hence the .cjs name.
    build: { rolldownOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    plugins: [react(), csp(), pdfjsAssets()],
  },
});
