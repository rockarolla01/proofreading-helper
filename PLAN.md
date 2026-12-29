# Proofreading Helper — Implementation Plan

Requirements: [`plan_draft.md`](plan_draft.md). Design and editing rules: [`ARCHITECTURE.md`](ARCHITECTURE.md).
Reference project for fixtures and manual testing: `../lovecraft-selected-letters-epub/lovecraft-selected-letters-1/`.

## Goal

A Windows desktop tool for proofreading an OCR-produced EPUB against its scanned PDF:
PDF on top, visual text editor in the middle, XHTML source at the bottom, with draggable splitters. The editor fixes
text without disturbing existing markup.

**Success criterion**: comfortable side-by-side proofreading, and every save changes only the bytes the user
intended to change.

## Changes relative to the draft

- **Single source of truth**: the XHTML source string. The visual editor is a projection that edits it through minimal
  splices. This removes the sync and conflict design from draft §5.4.
- **Added**:
  - PDF control from the keyboard while the text editor keeps focus;
  - continuous PDF scrolling and a reading guide;
  - caret linking between the visual and source editors;
  - explicit paragraph split/merge (fixes typical OCR paragraph breaks);
  - **page-anchor → PDF page jump** using the book's existing `<a id="pageN">` markers, with a calibrated page map;
  - external-change check before saving;
  - **UI localization**: English and Russian from the start. Further languages are one catalog file each
    (ARCHITECTURE §4.1).
- **Simplified**:
  - bookmarks are two positions plus a title and note (no zoom, scale or mode);
  - splitter sizes stored once, globally;
  - JSON state files instead of a database;
  - backups and recovery live in `%APPDATA%`, never in the EPUB folder;
  - only light E2E tests for viewport behaviour.
- **Removed**: editor-vs-editor conflict resolution (no longer possible).
- Out of scope stays as in draft §14.

## Phases

Each phase ends with a runnable app (from Phase 2 on), passing tests, and a short entry in `CHANGELOG.md`.

### Phase 0 — Spike (throwaway, answers the risky questions)

Small Electron app in `spike/` (plain JavaScript, no build step), not kept as production code (removed after commit 456fe65; still in git history).
Results: [`docs/spike-results.md`](docs/spike-results.md).

- [x] pdf.js opens the **590 MB** reference PDF with range loading. Measured time to first page, page-change latency
      at fit-width and at 300% zoom, and process memory. → IPC range transport; custom protocol rejected.
- [x] `contenteditable` paragraph with `beforeinput` interception: typing, Backspace/Delete, word deletion, selection
      replacement, paste, caret restore, simulated composition (22/22 automated checks).
- [x] Manual check with real Windows layouts **EN-US, RU, and US-International (dead keys)**. Found: Ctrl+Z/Y didn't
      work with the Russian layout → shortcuts now matched layout-independently; re-checked by hand, all work.
- [x] CodeMirror 6 round-trip: LF, CRLF and mixed files byte-identical with `lineSeparator` `"\n"`; 198/198 files of the
      reference book.
- [x] `electron-builder` portable build starts on Windows 11 (Windows 10 not available).
- [x] Explain the sporadic first-render stall in unattended runs → Chromium pauses animation frames for hidden or fully
      covered windows; harmless in real use; automated runs use an off-screen, unfocused window (spike-results §5).

**Exit criteria**: written notes in `docs/spike-results.md` with measurements. Go/no-go on the custom-protocol vs.
`PDFDataRangeTransport` choice. Any change to `ARCHITECTURE.md` this requires.

### Phase 1 — `core` library (no UI)

The most important phase. Pure TypeScript in `src/core/`, Vitest.

- [x] Position-tracking parser on top of saxes: elements, attributes, text, entities, comments, PIs with exact source
      ranges. Well-formedness errors with line/column.
- [x] EPUB package: `container.xml` → OPF → manifest, spine (with `linear`), titles from nav/NCX.
- [x] Projection: blocks (ARCHITECTURE §5.1), inline runs, atomic elements, whitespace collapsing, offset maps, page
      anchors (configurable pattern, default `^page(.+)$`, plus `epub:type="pagebreak"`).
- [x] Logical positions (§5.5), with mapping to and from source offsets.
- [x] Edit operations (§7): insert (boundary rules), delete (with empty-element cleanup), replace, toggle
      italic/bold, split, merge, plain-text paste. Each returns `ChangeSpec[]` + caret, or a refusal.
- [x] Lint: empty inline formatting elements, undefined named entities, page-anchor order/duplicates.
- [x] Tests:
  - fixtures from the reference book (`tests/fixtures/`);
  - the draft's 15 cases;
  - one named test per rule in ARCHITECTURE §7;
  - fast-check property tests (§10);
  - opt-in corpus test over all 198 XHTML files of the reference book (`EPW_CORPUS=…`).

**Exit criteria**: all tests pass. The corpus round-trip and insert-then-delete tests are byte-identical for every file and
block of the reference book.

**Result**: met. 139 tests. Corpus: 198 files, 3,474 blocks, 10,154 insert-then-delete checks (start, middle and end of
every editable block), all byte-identical; `EPW_CORPUS=<epub dir> npm run test:corpus`, about 80 s. The property tests
(30,000 random edit sequences while developing, 400 per normal run) found three bugs, now covered by named tests. Rules
added or made precise are in ARCHITECTURE §5 and §7 (D14–D16).

### Phase 2 — Shell, projects, EPUB navigation

- [x] electron-vite project structure (ARCHITECTURE §4), strict TS, a linter (oxlint instead of ESLint, D18), typed
      IPC in `src/shared/ipc.ts`.
- [x] Main window with three vertical panes and two splitters. Window bounds and splitter sizes persisted.
- [x] New project (choose PDF + EPUB folder, name). Open a recent project. Reopen the last project on start.
- [x] Project store (`app-state.json`, `projects/<id>.json`) with atomic writes and a schema version.
- [x] Document list in spine order (title + file name), next/previous document.
- [x] Middle pane shows the projection **read-only** (rendering only). Bottom pane shows the source **read-only**.
- [x] Logging to `%APPDATA%\EpubProofreader\logs\`.
- [x] UI localization infrastructure (ARCHITECTURE §4.1):
  - `src/shared/i18n/` with typed catalogs `en.ts` and `ru.ts`, the formatter (placeholders, `Intl.PluralRules`), and
    a pseudo-locale for development builds;
  - React context + `t()` in the renderer; the same catalogs in main for the menu, dialogs and window title;
  - `uiLanguage` setting (`system` / a locale) in `app-state.json`, with a language menu; switching needs no restart;
  - every Phase 2 string goes through the catalogs;
  - tests: same keys and placeholders in every catalog, plural categories complete; a lint rule against string
    literals in renderer UI code.
- [x] Core messages become language-neutral: refusals get a stable `code` + `params` (the English text stays for logs
      and tests); the Phase 1 tests assert codes. Diagnostics already have codes; add their `params`.

**Exit criteria**: open the reference book, browse every spine document in both panes, restart → the same document and
layout come back. Switching the UI language between English and Russian changes every visible string at once, with no
restart; the pseudo-locale shows no untranslated text.

**Result**: met. All 198 spine documents of the reference book open in both panes (about 20 ms each). An E2E smoke
test (`npm run test:e2e`) checks the exit criteria on the mini EPUB: browsing, restart with the same document and pane
sizes, English → Russian with no English left in the window or the menu, and no untranslated text in the
pseudo-locale. ESLint was replaced by oxlint, because typescript-eslint cannot run with TypeScript 7 (D18).

### Phase 3 — Source editor and save pipeline

- [x] CodeMirror 6: XML highlighting, line numbers, search/replace within the document, lint diagnostics from `core`
      (errors and warnings), `lineSeparator` `"\n"` (always read with `sliceDoc()`), BOM kept.
- [x] Session layer: open documents kept in memory (dirty / valid / saved-hash), switching documents keeps drafts.
- [x] Main-process save pipeline (§6.2): write guard, external-change check with the three-choice dialog, original
      backup, rolling history (10), temp + fsync + rename with retry, cleanup of stray temp files.
- [x] Autosave (1.5 s debounce, valid only), save on document switch and on close, Ctrl+S. Status bar *Saving / Saved /
      Error / Invalid — not saved*.
- [x] Recovery journal (§6.4) and the restore dialog on startup. Close dialog when invalid drafts exist.
- [x] Main-process tests in temp dirs (§10).

**Exit criteria**: source editing is safe on its own. Kill the process mid-edit → the draft is offered on the next start.
An invalid draft is never written. Files outside the writable set cannot be written (tested).

**Result**: met. `npm run test:e2e` covers the criteria with the built app: an edit is autosaved and only that file
changes (the PDF and every other file keep their hashes); the process tree is killed while a document holds an
invalid draft, and the next start offers it with a diff, restores it, still doesn't write it, and saves it once fixed;
the write guard refuses the OPF, `mimetype`, `container.xml` and paths outside the book; an external change stops
the save and the *copy* and *overwrite* choices work; closing with an invalid draft asks, *cancel* keeps the window,
*keep* leaves the draft for the next start. The pipeline itself is unit-tested in temp folders (backups, history
limit, BOM/CRLF, retry on a locked file, temp-file clean-up), and the session layer with fake timers. Choices made
where the plan was silent are in ARCHITECTURE §6.2, §6.4 and D20–D22.

### Phase 4 — Visual editor

- [x] Render the projection editable (`contenteditable` root, our stylesheet, atomic markers incl. page markers `⟨30⟩`).
- [x] `beforeinput` → `core` edit operations → CodeMirror transaction → block re-render → caret restore. Composition
      handling. Event types not handled are refused, never passed through.
- [x] Undo/redo routed to CodeMirror history.
- [x] Ctrl+I / Ctrl+B on a selection and as a pending mark. Enter = split, Backspace/Delete at a block edge = merge
      (with the attribute confirmation).
- [x] Read-only banner while the source is invalid.
- [x] Single-line / multi-line modes, display scale; position kept on change (§8).
- [x] Current-block highlight, paragraph N/M indicator, next/previous paragraph, caret linking with the source (both
      directions, can be switched off).
- [x] Show invisibles. Optional block gutter labels.
- [x] E2E smoke test: edit a word inside `<i>` in a fixture project → exact bytes on disk.

**Exit criteria**: a full chapter of the reference book can be proofread with visual editing only. `git diff` of the
EPUB folder shows only the intended changes.

**Result**: met. The hands-on pass with a real keyboard found no problems (2026-11-28). `npm run test:e2e` drives the
built app with real keyboard input through Chromium (15 new tests): an edit inside `<i>` writes exactly that change
and every other file and the PDF keep their hashes; typing, Backspace, Ctrl+Backspace, undo/redo in the shared
history (also with the Russian layout's key values), Ctrl+I on a selection and as a pending mark, the held trailing
space, split and merge (with the confirmation and *Cancel*), anchor protection, Shift+Enter and multi-paragraph paste
refused, IME composition, caret linking in both directions, Ctrl+↑/↓, view settings from the keyboard stored in
`app-state.json`, and the read-only banner; at the end the file differs from the original by exactly the intended
edits. The first run found that collapsed spaces made "delete a word, retype it" write `Dear  dearSir`; the fix is
§7.1 rule 2a (D24), and the corpus test now also deletes and retypes a word in every editable block of the reference
book (198 files, 11,916 checks, all byte-identical). How a key becomes an edit is a pure module
(`renderer/visual/intent.ts`) with its own unit tests. Choices made where the plan was silent are in ARCHITECTURE
§3.3, §7.1, §8 and D23–D25.

### Phase 5 — PDF viewer
- [x] pdf.js through the IPC range transport (Phase 0), worker enabled, `page.cleanup()` for pages left behind, canvas pool.
- [x] Continuous scroll, visible-only rendering, high-zoom tiles, LRU memory budget (§9).
- [x] Zoom in/out, fit page, fit width, zoom display, Ctrl+wheel around the cursor, drag pan, go to page.
- [x] View state `(pageIndex, topFraction, leftFraction, zoom)`; resizing the pane keeps the top edge anchored.
      Persisted per project.
- [x] Keyboard control while focus stays in the editors: Alt+↑/↓ step scroll, Alt+PgUp/PgDn page, Alt+Home/End, step
      adjust Alt+[ / Alt+]. Optional reading guide band.
- [x] Page map: segments, **Calibrate here**, Ctrl+J (PDF to the caret's printed page), optional follow mode.
- [x] Benchmark with the 590 MB PDF; record the results next to the Phase 0 measurements.

**Exit criteria**: proofreading a chapter needs no mouse for the PDF. After calibration, Ctrl+J lands on the right page
across the whole reference book, including after the illustration plates.

**Result**: met in the automated checks; the hands-on pass with a real keyboard and the reference scan is still to
do. The reference scan turned out to be **two-page spreads** (210 sheets, even pages on the left, plates and a few
pages scanned alone as portrait sheets), so page-map segments carry `pagesPerSheet` and a sheet wider than tall
counts as a spread (D26). Checked against the scan's OCR layer (`tests/corpus/pagemap.test.ts`): a simulated
proofreader who presses Ctrl+J at every anchor and calibrates where the PDF is wrong needs **6 calibrations** for the
whole book, after which all 209 anchors whose page the OCR shows unambiguously land on the right sheet and half,
after every plate (D29 saves the calibrations right after the pages scanned alone). Benchmark
(docs/spike-results.md §7): a page change is drawn in 66–165 ms, a jump in 98–250 ms; the renderer stays at
730–900 MB over 60 sheets; 216 MB of the 564 MB file read for 76 sheets. `npm run test:e2e` has 9 new tests with a
generated PDF (a colour per page, so the canvas shows which page is drawn): range loading, keys from both editors
with the focus kept and the source unchanged (Alt+↑ would move a line in CodeMirror), step size, zoom keys, a tile
under the pixel cap at 800 %, the top edge kept on resize, Go to page with the focus given back, calibration on a
spread and Ctrl+J across a plate, follow mode, the caret's page from the previous document, and the view and page
map after a restart with the PDF's hash unchanged. Choices made where the plan was silent are in ARCHITECTURE §9 and
D26–D29.

### Phase 6 — Bookmarks and full session restore

- [ ] Bookmarks: title, note, EPUB `LogicalPosition` + scroll, PDF view state, created/updated time. Create (Ctrl+D),
      edit, delete, list panel, go to.
- [ ] Session restore on startup: project, document, caret, scroll positions in both panes, PDF view, layout, modes.
- [ ] Tests: store round-trip, restoring a position by `id` and by index fallback after the document changed.

**Exit criteria**: restart the app in the middle of a chapter → you are exactly where you left off.

### Phase 7 — Polish and verification

- [ ] Keyboard map review (below). Status bar polish, error messages for every refusal (in both languages).
- [ ] Localization pass: review the Russian texts in context, check every pane and dialog in Russian and in the
      pseudo-locale for clipped or overflowing labels, and check dates and numbers in both locales.
- [ ] Final E2E: hash every file in the EPUB folder and the PDF before a session. Edit a few documents. Check that
      only those documents changed and the PDF hash is identical.
- [ ] Manual checklist with the reference book:
  - long paragraphs (Section0019) in both modes and at several scales;
  - the footnote section (`aside`, back-links);
  - errata pages (`span.errataPage`);
  - signatures with `br`;
  - poems;
  - the contents page with links;
  - illustration pages;
  - merge of a paragraph split at a page anchor;
- [ ] Packaging: per-user NSIS installer (+ portable `.exe` as an extra), app icon, version shown in About.
- [ ] Short `README.md`: installing, creating a project, the keyboard map, where backups and recovery data live.

**Exit criteria**: the reference book can be proofread end to end in daily use.

### Phase 8 — Optional extras (only if wanted after real use)

- Proofreading progress: mark a block/document as checked, "next unchecked", per-chapter counters.
- Highlight mixed-script words (e.g. Latin/Cyrillic homoglyphs) and other suspicious characters.
- Book-wide find with manual *replace next* (each replacement confirmed — no automatic correction).
- Spellcheck through Electron's built-in Windows spellchecker (offline).
- PDF image filters: contrast and invert.

## Default keyboard map (to be refined in Phase 7)

| Keys | Action |
|---|---|
| Ctrl+S | Save now |
| Ctrl+Z / Ctrl+Y | Undo / redo (shared by both editors) |
| Ctrl+I / Ctrl+B | Italic / bold |
| Alt+↑ / Alt+↓ | PDF step scroll (focus stays in the editor) |
| Alt+PgUp / Alt+PgDn | PDF previous / next page |
| Alt+[ / Alt+] | Smaller / larger PDF step |
| Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0 | PDF zoom in / out / fit width |
| Ctrl+J | PDF to the caret's printed page |
| Ctrl+↑ / Ctrl+↓ | Previous / next paragraph |
| Ctrl+PgUp / Ctrl+PgDn | Previous / next document |
| Ctrl+= / Ctrl+- / Ctrl+0, Ctrl+wheel | Text or source display scale (separate): larger / smaller / 100 % |
| Ctrl+L | Toggle single-line / multi-line |
| Ctrl+D | New bookmark |
| Ctrl+E, right-click | Add the selection (or the word at the caret) to the errata list |
| Ctrl+Shift+E | Errata list |
| Ctrl+Shift+8 | Show invisibles |
| F6 | Cycle focus PDF → visual → source |

## Working agreements for implementation

- Keep the app runnable after every phase. Commit per completed checklist item or a coherent group of items.
- No document-manipulation logic in UI code. It belongs in `src/core/` with tests.
- No user-visible string literals in UI code. A new string goes into `en.ts` **and** every other shipped catalog in the
  same commit (the type check enforces it). The core returns codes, never UI text (ARCHITECTURE §4.1).
- A behaviour not covered by ARCHITECTURE §7 is **refused** until a rule is written down and tested.
- Any deviation from `ARCHITECTURE.md` updates that document (and its decision log) in the same commit.
- Don't add features from the draft's out-of-scope list.
