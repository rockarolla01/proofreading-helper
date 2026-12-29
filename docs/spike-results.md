# Phase 0 spike — results

Date: 2026-11-27. Machine: the development PC (Windows 11, 10.0.26300). Electron 45.5.0 (Chromium bundled),
pdf.js (`pdfjs-dist`) 6.5.438, CodeMirror `@codemirror/state` 6.7.6, Node 26.13.1, electron-builder 26.18.0.

Spike code: `spike/` (throwaway, not production code; removed from the tree after commit 456fe65; `git checkout 456fe65 -- spike` brings it back). How to re-run: see [§6](#6-how-to-re-run). The production
viewer was measured again in Phase 5: [§7](#7-phase-5-the-production-viewer-measured-again).

## Summary

| Question (PLAN.md Phase 0) | Answer |
|---|---|
| pdf.js on the 590 MB scan PDF | **Go**, using the **IPC range transport** (`PDFDataRangeTransport`). Opens in ~150 ms, renders a page in 25–130 ms, reads only what it needs (35 MB for 12 pages). The custom-protocol path is **not viable** (§1.2). |
| Memory | Plateaus at ~700–740 MB in the renderer **only if `page.cleanup()` is called** for pages left behind; otherwise it grows ~10 MB per page read. The GPU process swings 0.9–2 GB (one new canvas per render) — Phase 5 must reuse canvases (§1.4). |
| `beforeinput` editing | **Go.** 26/26 automated checks pass in real Electron: typing, deletion, selection replacement, boundary rules, page anchors, links, escaping, Cyrillic, paste, undo/redo, Ctrl+I/B (incl. simulated Russian layout), and simulated IME/dead-key composition. No unexpected DOM mutations (§2). Manual check with EN-US, RU and US-International layouts: all fine after fixing Russian-layout Ctrl+Z/Y (§2.3). |
| CodeMirror byte round-trip | **Go**, with `EditorState.lineSeparator.of("\n")` set explicitly: byte-transparent for LF, CRLF **and mixed** files, and CM positions = string offsets. 198/198 files of the reference book round-trip byte-identically (§3). |
| Packaging | **Go**, with a caveat: portable `.exe` (123 MB) builds and runs, but unpacks itself on every start (~10 s). Prefer the NSIS installer (§4). |
| Render stalls in test runs | **Explained, harmless for real use**: pdf.js draws through `requestAnimationFrame`, which Chromium pauses for windows it considers hidden (incl. fully covered ones). Automated runs must use the off-screen `--hidden` mode (§5). |

## 1. PDF (pdf.js)

### 1.1. Reference files

| File | Size | Pages | Page images |
|---|---|---|---|
| `01 - Selected Letters I (1911-1924) 01.pdf` | 590 MB | 210 | JPEG, page 1: 1736×2520 px for a 546×792 pt page → **≈ 229 dpi** |
| `01 - Selected Letters I (1911-1924) 02 - compressed.pdf` | 48 MB | 374 | JPEG, page 1: 467×793 px for 468×792 pt → **≈ 72 dpi — too low for proofreading** |

The compressed copy is not usable for proofreading at any zoom; all measurements below use the 590 MB file.

### 1.2. Loading: custom protocol vs. IPC

- A custom `app://` protocol with HTTP `Range` support works (XHR and `fetch` both get correct `206` responses), **but
  pdf.js only issues range requests for `http(s):` URLs** (`PDFNetworkStream`: `isHttp = /https?:/.test(url.protocol)`).
  Over any other scheme it downloads the whole file in one request (observed: 1 full request, 46 MB of 48 MB read on open).
- **`PDFDataRangeTransport` fed by IPC** (`main` reads `[begin, end)` from the file with `fs`) works as intended: the
  first 1 MiB is sent with the transport, pdf.js then requests 1 MiB chunks. Opening the 590 MB file read 9.6 MB; 12
  pages read 35 MB in total; 34 IPC reads, each ≤ 5 ms.

**Decision**: IPC range transport (update ARCHITECTURE.md §9). Intercepting `https:` to fake a web origin would also
work but is a global hack with no benefit.

### 1.3. Rendering latency (dev mode, 590 MB file, fit-width at 1384 px window, DPR 1 and 2)

| Step | DPR 1 | DPR 2 |
|---|---|---|
| Open document | 146–161 ms | 147–153 ms |
| First page render | 45–56 ms | 45–49 ms |
| Next page (5 consecutive pages) | 29–85 ms | 24–84 ms |
| Jump to pages 53 / 105 / 189 | 65–129 ms | 64–116 ms |
| Re-render of a decoded page | 6–12 ms | 6–7 ms |
| Page at 300% of fit-width, full canvas (23 MP) | 11–16 ms | 16 ms |
| Page at 300%, viewport-sized tile only | 12–15 ms | 12–15 ms |

Rendering is fast enough that page changes feel instant; no pre-rendering is needed beyond the neighbouring page.

### 1.4. Memory (private bytes per process type)

60-page soak (reading pages 20–79 in sequence), sampled every 10 pages:

| Pages read | Renderer, no cleanup | Renderer, `page.cleanup()` | GPU process |
|---|---|---|---|
| 10 | 803 MB | 713 MB | 933–944 MB |
| 30 | 993 MB | 709 MB | 1644 MB |
| 50 | 1195 MB | 729 MB | 987–998 MB |
| 60 | 1311 MB | 733 MB | 1341–1375 MB |

- Without cleanup the renderer grows ~10 MB per page → ~3 GB for the whole book. **Call `page.cleanup()` for pages that
  leave the render window.**
- The GPU process saw-tooths (1–2 GB, dropping on garbage collection) because the spike creates a new canvas for every
  render. **Phase 5: keep a small pool of canvases and reuse them**; measure again.
- The ~700 MB renderer baseline is high and worth one investigation in Phase 5 (pdf.js caches, worker heap).

## 2. `beforeinput`-driven editing

### 2.1. What was tested

`spike/renderer/input.html` renders one paragraph from a small segment model (a simplification of the real projection)
into a `contenteditable` root. All `beforeinput` events are cancelled and turned into model edits; the paragraph is then
re-rendered and the caret restored. A `MutationObserver` reports any DOM change that did not come from the renderer.

`spike/tests/input-auto.mjs` drives the real Electron window with Playwright (real keyboard pipeline: keydown →
beforeinput) and simulates composition with the Chrome DevTools Protocol (`Input.imeSetComposition` +
`Input.insertText`, which is what a dead key or an IME produces).

### 2.2. Results — 22/22 pass

- Typing at the end of an italic run joins it (left inheritance); selecting "important" and typing gives
  `<i>very important</i>`; typing before the italic stays outside it.
- Page anchor `⟨30⟩` (atomic, `contenteditable=false`): typing just after → `<a id="page30"></a>x…`; just before →
  `…y<a id="page30"></a>`; Backspace after it is refused; **arrow keys move across it natively** (one press).
- Deleting a whole bold word removes the `<b>` (no `<b></b>`); deletion across `</i>` keeps the tags; Ctrl+Backspace
  (word delete) inside italic removes the emptied `<i>`.
- Typing after a link goes outside `</a>`. `&` and `<` are escaped. Cyrillic input works.
- Composition: dead key `´`+`e` → `é` inserted once; composition inside italic and over a selection work; the DOM
  matches the model afterwards.
- Undo/redo, Ctrl+I on a selection, Ctrl+B as a pending mark, paste of multi-line plain text (newlines → spaces), Enter
  intercepted with no DOM change.

### 2.3. Findings that change the design

- **Editing shortcuts must be handled on `keydown`**, not left to Chromium's `beforeinput` events. What the evidence
  shows (from the Russian-layout check below, where the `keydown` handler missed the keys and Chromium's own handling
  became visible):
  - Ctrl+Z / Ctrl+Y produced **no** `historyUndo`/`historyRedo` events, most likely because the page cancels every
    native edit, so Chromium's own undo history is empty.
  - Ctrl+I / Ctrl+B **did** produce `formatItalic`/`formatBold` events, which the page handled.

  The first version of this note claimed that none of the four arrive. That was not tested: the `keydown` handler had
  intercepted them from the start.
- `beforeinput` events seen: `insertText`, `deleteContentBackward`, `deleteContentForward`, `deleteWordBackward`,
  `insertFromPaste`, `insertParagraph`, `insertCompositionText` (not cancelable, as expected).
- `getTargetRanges()` gives the exact range for word deletions, so the editor does not need its own word-boundary logic.
- **Manual check with real Windows keyboard layouts** (EN-US, RU, US-International with dead keys, Win+. panel): all
  fine except **Ctrl+Z / Ctrl+Y with the Russian layout**. The shortcut handler compared `e.key`, which is the
  Cyrillic letter there (`я`, `н`; Ctrl+I/B give `ш`, `и`). Ctrl+I/B still worked, through Chromium's
  `formatItalic`/`formatBold` events (see above); undo/redo had no such fallback. Fix: use `e.key` when it is a Latin
  letter (keeps AZERTY and other Latin layouts correct), otherwise the physical key from `e.code` (`KeyZ` → `z`).
  **Re-checked by hand: Ctrl+Z/Y/I/B all work with the Russian layout.** Four regression checks simulate the Russian
  key events (26/26 pass), but they reproduce the original bug only partly: on the old code just the Ctrl+Y check
  failed, because with simulated keys Chromium also handled Ctrl+Z itself. Real-keyboard checks remain necessary for
  shortcuts.

## 3. CodeMirror line endings and byte round-trip

`spike/tests/cm-line-separator.mjs` — 20/20 pass.

- Default configuration **normalizes CRLF to LF** (`doc.toString()` and `sliceDoc()`): would silently rewrite CRLF files.
- With `EditorState.lineSeparator.of("\r\n")`, `sliceDoc()` round-trips but CM positions no longer equal string offsets
  (a line break counts as one position), and `doc.toString()` still joins with LF.
- **With `EditorState.lineSeparator.of("\n")` set explicitly, CM splits only on LF and keeps `\r` as an ordinary
  character**: LF, CRLF and mixed files all round-trip byte-identically, and positions equal string offsets — so `core`
  offsets can be used as CM positions directly. The only cost is cosmetic: CR characters must be hidden from display
  (configure `highlightSpecialChars`) in CRLF files.
- `TextDecoder` strips a UTF-8 BOM by default → remember it on load and write it back (as planned).
- **Corpus**: all 198 XHTML files of the reference book (all LF, no BOM) round-trip byte-identically.

**Decision**: always set `lineSeparator` to `"\n"`; drop the "mixed line endings → read-only" rule (update ARCHITECTURE.md §6.3).

## 4. Packaging

- `electron-builder --win portable` → `EPW Spike 1.0.0.exe`, 123 MB, unsigned. Starts and runs the benchmark on Windows 11.
- The portable format unpacks itself to `%TEMP%` on **every** start: ~10 s added to each launch (total run time 22–38 s
  vs. 11 s for the same app unpacked).
- Packaged apps cannot write next to their code (`app.asar`); all writable data must go to `%APPDATA%` (as planned).

**Decision**: ship the **NSIS installer** (per-user, no admin rights needed) as the main format; the portable build can
stay as an extra.

Windows 10 was not available for testing.

## 5. Open issue: sporadic first-render stall

**Symptom.** In unattended benchmark runs, about one run in three froze on the first page render for 16 s to over
4 minutes, then sometimes continued. It happened in dev mode and in the packaged app alike.

**What it was not** (each ruled out by experiment):
- file I/O: no range request was pending during a stall, all of page 1's data had arrived;
- the GPU: same rate with `app.disableHardwareAcceleration()`;
- WebCodecs `ImageDecoder`: same rate with `isImageDecoderSupported: false` (which also makes rendering ~6× slower);
- pdf.js WebAssembly modules: none were requested;
- the benchmark's own `getOperatorList()` call: same rate after moving it.

**What it was.** During a stall every process was idle (no CPU time used). The render had drawn its first chunk of
operations and was waiting for the next one. pdf.js schedules each further chunk of an on-screen (`intent: "display"`)
render with `window.requestAnimationFrame`, and Chromium stops or slows animation frames for a window it considers
not visible. On Windows that includes a window fully covered by other windows (native occlusion tracking). The test
windows were opening in the background while other windows were in use.

Evidence:
- A **hidden** window never stalled, but every render took **~1 s** instead of 50–100 ms: animation frames throttled to
  about one per second.
- A window **shown without focus, outside the visible desktop, with occlusion tracking disabled**
  (`--disable-features=CalculateNativeWinOcclusion`, `--disable-backgrounding-occluded-windows`,
  `--disable-renderer-backgrounding`): **0 stalls in 15 runs** (vs. ~1 in 3 before), normal timings (page 1 in 73–95 ms).

**Consequences.**
- **Real use is not affected**: the window is on screen while proofreading. A minimized or fully covered window simply
  finishes rendering when it becomes visible again, which is acceptable and saves work.
- **Phase 5**: keep pdf.js's default animation-frame scheduling. Don't render pages ahead of time while the window is
  hidden. The PDF view state must not depend on a render having finished (a pending render can take arbitrarily long).
- **Automated tests** (E2E, benchmarks) must run the window the way the spike's `--hidden` mode does: shown inactive,
  off-screen, occlusion tracking disabled. That also keeps test windows off the user's screen.

## 6. How to re-run

Restore the folder first: `git checkout 456fe65 -- spike`.

```
cd spike
npm install
node node_modules/electron/install.js            # downloads the Electron binary on first use
npx electron . --page=pdf --pdf="<path>.pdf" --transport=ipc               # viewer
npx electron . --page=input                       # manual input test page
# unattended (window off-screen, no focus):
npx electron . --page=pdf --pdf="<path>.pdf" --transport=ipc --bench --hidden [--cleanup] [--dpr=2]   # → spike/results/
node tests/input-auto.mjs                         # automated input checks (uses --hidden)
node tests/cm-line-separator.mjs <epub src dir>   # CodeMirror + corpus round-trip
npx electron-builder --win portable               # packaging
```

Diagnostic flags used for §5: `--no-gpu`, `--no-imagedecoder`, `--no-occlusion`; `tests/stall-probe.sh` samples CPU
time during a stall.

## 7. Phase 5: the production viewer, measured again

Date: 2026-11-28, same machine and file (590 MB, 210 sheets), Electron 45.5.0, pdf.js 6.5.438, display scale 125 %
(DPR 1.25), PDF pane 1265 px wide, fit width. The built app, driven like the E2E tests (off-screen, inactive window,
occlusion tracking off): `EPW_BENCH_PDF=… EPW_BENCH_EPUB=… npm run bench:pdf`. Raw results: `docs/bench/`.
Times are until the page is **drawn sharp** at the current zoom, measured by polling once per animation frame,
so they include one or two frames that the Phase 0 numbers didn't.

| Step | Phase 0 spike (DPR 1 / 2) | Phase 5 (DPR 1.25) |
|---|---|---|
| Open document | 146–161 ms | 424–496 ms from page reload (includes reloading the app page and opening the project) |
| First page drawn | 45–56 ms after open | 591–676 ms from page reload |
| Next page (Alt+PgDn, 5 pages) | 24–85 ms | 66–165 ms |
| Jump to sheets 53 / 105 / 189 | 64–129 ms | 98–250 ms |
| Zoom to 300 % of fit width, sharp | 11–16 ms (render only) | 221–240 ms (includes the 150 ms pause before the sharp re-render) |
| 10 step scrolls (Alt+↓) at 300 % | — | 51 ms |
| Read from the file | 35 MB for 12 pages | 216 MB after 76 sheets (2.8 MB per sheet, the size of its JPEG); never the whole file |

Most sheets are two-page spreads (§1.1 described page 1, the single-page cover): about 738 × 612 pt, about 4400 × 3600
device pixels at 300 %, 16 MP, under the 24 MP tile cap; the E2E tests cover tiles (at 800 %).

**Memory over 60 sheets** read one after another (private MB per process type, every 10 sheets):

| Sheets | Renderer (Tab) | GPU | Canvas cache |
|---|---|---|---|
| 10 | 730 | 1452 | 184 |
| 20 | 758 | 1914 | 260 |
| 30 | 763 | 2198 | 341 |
| 40 | 801 | 2535 | 396 |
| 50 | 843 | 1597 | 394 |
| 60 | 894 | 1800 | 396 |

- The renderer stays flat (Phase 0 with `page.cleanup()`: 709–733 MB at DPR 1). `page.cleanup()` runs for every page
  that leaves the render window.
- The GPU process still saw-tooths (1.3–2.5 GB, dropping on garbage collection), as in Phase 0. It is **not** the
  canvas cache: with a 128 MB budget instead of 400 MB it measured the same (1.33–2.28 GB). Most likely the decoded
  images pdf.js hands to the canvas (`ImageBitmap`), released only on GC. Harmless on this machine; the budget stays
  at 400 MB (ARCHITECTURE §9).
- Pooled canvases are set to zero size on release, so their memory goes back at once.

**Page map** with the same scan (ARCHITECTURE §9, `tests/corpus/pagemap.test.ts`): 6 calibrations (vi, 6, 64, 99,
200, 303) place all 387 anchors of the book; the 209 whose page number the OCR layer shows unambiguously all land on
the right sheet and half, after the plates too.
