# EPUB Proofreading Workbench — Architecture

Status: Phases 0–5 done (spike, core library, shell and localization, source editor and save pipeline, visual
editor, PDF viewer). Requirements: [`plan_draft.md`](plan_draft.md). Phases: [`PLAN.md`](PLAN.md).

This document records the technology choices, the core design, and the exact editing rules. The editing rules are the part
most likely to be got wrong, so they are specified precisely and every rule has a test (see §10).

---

## 1. Context and assumptions

- Single user, Windows 10/11, fully offline.
- Input: an **extracted EPUB directory** + a **scanned PDF** (raster page images). Reference project:
  `../lovecraft-selected-letters-epub/lovecraft-selected-letters-1/` (`src/` = EPUB, `pdf_source/` = PDFs).
- The EPUB files are **not edited by any other tool while the app is open**. We still detect on-disk changes before writing
  (cheap hash check), but there is no live file watching or merging.
- Content documents are well-formed **EPUB 3 XHTML**, UTF-8. The reference book (Sigil 2.7):
  - 198 XHTML files, largest 35 KB; one `<p>` per source line; LF line endings; no BOM.
  - Entities: only `&amp;` and `&#160;`. No DTD-dependent named entities.
  - Inline markup: `i`, `b`, `a`, `span class=…`, `sup`, `br`, `img`. Block classes carry the layout (`letterSignature1`,
    `poemLeft`, `errataItem`, …).
  - **Printed page anchors inside paragraphs**: `…wearing <a id="page30"></a>shockingly…` (387 anchors, arabic and roman,
    e.g. `pagexxviii`; counted in Phase 1).
  - Footnotes: `<aside epub:type="footnote">` with back-links.
  - PDF: 590 MB high-resolution JPEG scans (and a 48 MB compressed copy).

Documents are small, so **performance of the document layer is a non-issue**: re-parsing a whole chapter after every
edit takes a few milliseconds. The PDF is the only large-data concern.

## 2. Technology stack

| Concern | Choice | Rationale |
|---|---|---|
| Desktop shell | **Electron** (current stable) + **electron-vite** | One language (TypeScript) end to end; direct Node `fs`; mature on Windows. Binary size is irrelevant for a personal tool. |
| Language | **TypeScript**, `strict` | Required by the draft; the core library depends on precise types for offsets/positions. |
| PDF rendering | **pdf.js** (`pdfjs-dist`) with its web worker | Robust JPEG/JBIG2/CCITT decoding, range loading for huge files, full control of canvas rendering. |
| Source editor | **CodeMirror 6** + `@codemirror/lang-xml`, `@codemirror/lint`, `@codemirror/search` | Highlighting, line numbers, search, diagnostics, and a history that also serves visual edits. **Its document is the single source of truth.** |
| XML parsing | **saxes** (strict, namespace-aware) for well-formedness + a small **range scanner** | saxes is the authority on validity and reports line/column. Its events don't carry the ranges of tags, attributes and references, so a scanner that may assume well-formed input builds the tree with exact source ranges (D14). |
| Visual editor | **Custom module**, imperative DOM (no framework inside it) | No WYSIWYG library preserves markup byte-for-byte (see §3.3). |
| UI chrome | **React** (toolbars, dialogs, bookmark list, status bar) | Familiar and simple; it never owns editor DOM. |
| Persistence | **JSON files**, written atomically: `app-state.json` in `%APPDATA%\EpubProofreader\`, `project.json` in each project's folder | The data is tiny. SQLite would only add native-module build friction. |
| Logging | `electron-log` → `%APPDATA%\EpubProofreader\logs\` | |
| Tests | **Vitest** (core + main), **fast-check** (property tests), **Playwright for Electron** (E2E smoke) | |
| Lint | **oxlint** (`.oxlintrc.json`) | typescript-eslint needs the TypeScript JS API, which TypeScript 7 doesn't have (D18). |
| Packaging | **electron-builder** — per-user NSIS installer (main), portable `.exe` (extra) | The portable format unpacks itself on every start (~10 s, Phase 0). |

Rejected:
- **Tauri**: smaller binary, but file/save logic would live in Rust behind an IPC layer — a second language with no benefit here.
- **WPF/WinUI (AvalonEdit + PDFium)**: good PDF and code editing, but no rich-text control that round-trips XHTML;
  FlowDocument/RichTextBox normalize markup.
- **Qt / PySide6**: `QTextEdit` HTML import normalizes markup — same problem.
- **ProseMirror / TipTap / TinyMCE / Quill**: schema-based parse → serialize round trip; drops or rewrites unknown
  markup and whitespace. Incompatible with byte-level preservation.

## 3. Core design: one buffer, one source of truth

### 3.1. The principle

For each open XHTML document there is exactly **one piece of state: the source text**, held in a CodeMirror
`EditorState`. Everything else is derived from it:

```
                      ┌──────────────────────────────┐
  source edit  ─────► │  CodeMirror document (string) │ ◄───── visual edit = ChangeSpec[]
                      └──────────────┬───────────────┘        (minimal splices on the source)
                                     │ parse (saxes, ~ms)
                                     ▼
                      ┌──────────────────────────────┐
                      │  Projection (read-only model) │  blocks, inline runs, offset maps
                      └──────────────┬───────────────┘
                                     │ render (changed blocks only)
                                     ▼
                              Visual editor DOM
```

Consequences:
- **No synchronization problem and no editor-vs-editor conflicts**: there is nothing to reconcile.
- **No serialization ever.** Visual edits are computed as `{from, to, insert}` splices on the source string. Bytes
  outside the splice — whitespace, attribute order, quoting, the XML declaration, line endings — are never touched.
- **Opening and saving an unchanged document is byte-identical** by construction.
- **Undo/redo** is CodeMirror history; visual and source edits share one stack (each visual edit = one transaction, so
  undo granularity is the same as in a normal editor).

### 3.2. Invalid source

When the source is not well-formed:
- Diagnostics appear in the source editor (lint gutter + underline) and in the status bar.
- The visual editor keeps showing the **last valid projection**, marked read-only, with the banner
  *"Source has errors (line N) — visual editing paused"*.
- Autosave **does not write** the file (an invalid file is never written to the EPUB). The draft is kept in memory and
  in the recovery journal (§6.4).
- As soon as the source parses again, the projection is rebuilt and visual editing resumes.

### 3.3. Why the visual editor intercepts input instead of using a library

A raw `contenteditable` mutates the DOM unpredictably (`<span style>`, `<br>`, merged nodes), and WYSIWYG libraries
normalize markup. So the visual editor:
1. Renders the projection into a `contenteditable` root (the browser draws the caret and selection).
2. Handles `beforeinput`, calls `preventDefault()`, and maps the event (`insertText`, `deleteContentBackward`,
   `deleteContentForward`, `deleteWordBackward`, `insertFromPaste` as plain text, `insertReplacementText`,
   `insertParagraph`) to a core edit operation. **Ctrl+Z / Ctrl+Y / Ctrl+I / Ctrl+B are handled on `keydown`**:
   in Phase 0 Chromium sent no `historyUndo`/`historyRedo` events (its own undo history stays empty because every
   native edit is cancelled). It does send `formatItalic`/`formatBold`; those are cancelled too, so every shortcut has one
   code path. Any `beforeinput` type that is not handled is cancelled and refused.
   **All letter shortcuts are layout-independent**: use `e.key` if it is a Latin letter, otherwise the physical key
   from `e.code` (`KeyZ` → `z`). With the Russian layout Ctrl+Z gives `e.key === "я"` (found in Phase 0).
3. Applies the resulting `ChangeSpec[]` to CodeMirror, re-parses, re-renders the affected block, and restores the caret
   from the logical position the operation returned.

**Composition input** (IME, and on Windows also **dead keys**) is the one case where `beforeinput` cannot be cancelled.
During composition the DOM is allowed to change. On `compositionend` the composed text is read, the block is
re-rendered from the projection (reverting the DOM), and the text is applied as a normal `insertText`. Verified in the
Phase 0 spike with simulated composition (see `docs/spike-results.md` §2), and in Phase 4 in the real app through
Chromium's IME input (E2E).

Details settled in Phase 4:
- **Clipboard**: `paste` is handled as plain text (§7.4); `copy` and `cut` put the displayed text on the clipboard
  without markers (a `br` becomes a line break, paragraphs are separated by line breaks); `cut` then deletes the
  selection like Delete. Drag and drop is refused.
- `insertReplacementText` (spellcheck, autocorrect) uses the event's target range, not the selection.
- Each visual edit is one CodeMirror transaction with a `userEvent`: typing (`input.type`) and deleting (`delete`)
  group into one undo step like in any editor; format, split, merge and paste are steps of their own. Caret linking
  and the current-block highlight are dispatched with `addToHistory: false`, so they never break that grouping.
- The edit is parsed once: the editor applies the operation's changes to the text, parses the result, renders it
  and hands that parse to the session (`adoptParse`), so the debounced re-parse has nothing left to do. Before an
  edit the editor asks for a parse of the current text (`parseNow`), since the source may have changed within the
  250 ms debounce.
- The text pane renders only the blocks whose source text changed (the common prefix and suffix of blocks are kept,
  D23).
- **Editing shortcuts** (Ctrl+Z/Y/I/B, Ctrl+↑/↓, Ctrl+L, Ctrl+=/−/0, Ctrl+Shift+8) are handled in the renderer,
  layout-independently. The Edit, Go and View menus show them with `registerAccelerator: false`, so the native menu
  doesn't take the key away from the focused editor; clicking a menu item sends the command to the renderer (D25).

## 4. Modules and processes

```
src/
  core/            Pure TypeScript. No DOM, no Node. 100% unit-tested.
    epub/          container.xml, OPF (manifest, spine), nav/NCX titles
    xhtml/         position-tracking parser, validation, lint (empty inline elements, etc.)
    projection/    blocks, inline runs, display text, offset maps, page anchors
    edit/          edit operations → ChangeSpec[] + new logical caret
    position/      logical positions (doc, block, offset), stable across re-parse
    pagemap/       page labels (arabic, roman) ↔ PDF pages: segments, calibration (§9)
  main/            Electron main process
    project-store  app-state.json, projects/<id>.json
    epub-fs        reading the EPUB dir; write guard; atomic save; backups; recovery journal
    pdf-file       the PDF opened read-only, read in byte ranges for pdf.js's range transport (§9)
    ipc            typed IPC handlers (single shared interface in src/shared/ipc.ts)
  preload/         contextBridge exposing the typed IPC API (contextIsolation on, nodeIntegration off)
  renderer/
    shell/         layout, splitters, toolbars, status bar, dialogs (React); SideToolbar.tsx (the vertical
                   toolbar at the right: menu commands and view switches; a click keeps the editor's focus)
    pdf/           PDF viewer (imperative, canvas): viewer.ts (pdf.js, rendering, zoom, pan), layout.ts (pure
                   geometry: view state ↔ scroll, fit, tiles; unit-tested), cache.ts (LRU memory budget),
                   PdfPane.tsx (toolbar, reading guide), anchors.ts (the page anchor of a caret)
    visual/        visual editor (imperative, beforeinput): editor.ts (events, caret), intent.ts (pure: what an
                   input does — pending marks, held spaces, deletion point; unit- and corpus-tested), dom.ts
                   (DOM points ↔ display offsets), render.ts (blocks; changed blocks only), keys.ts
    source/        CodeMirror setup, lint, caret linking
    session/       open documents, dirty/valid state, autosave scheduling, view-state capture/restore
  shared/          types shared by main and renderer
    i18n/          message catalogs (en.ts, ru.ts, …), formatter, locale resolution (§4.1)
tests/
  fixtures/        XHTML fixtures taken from the reference book + a mini EPUB directory
  core/ main/ shared/   unit tests (Vitest)
  e2e/             smoke tests against the built app (`npm run test:e2e`)
```

Type checking uses one config per environment, so the core can't use the DOM by accident: `tsconfig.json` (core,
shared, main, preload, unit tests: ES2022 + Node types), `src/renderer/tsconfig.json` (DOM, JSX) and
`tests/e2e/tsconfig.json`. The main process is ESM. The preload script is built as CommonJS (`index.cjs`), because
Electron runs a **sandboxed** preload only as CommonJS (D19). The renderer gets a Content-Security-Policy on build
(`script-src 'self'`); it can't navigate or open windows.

The project, the document list and the current document live in main (`ProjectService`, no Electron dependency, so it
is unit-tested). The renderer reads a document through `readDocument(href)`, which accepts only spine documents of the
open book and never leaves the EPUB folder. It parses and projects the document with the core itself.

The **main process owns every filesystem write**. The renderer never gets a generic "write file" call — only
`saveDocument(projectId, href, content, expectedHash)`, which goes through the write guard (§6.1).

### 4.1. UI localization

The UI supports several languages. **A language is data**: adding one means adding one catalog file and listing it.
No code, IPC or architecture change is needed. The first languages are **English** (the source language) and
**Russian**.

- **No user-visible string literals in UI code.** Every string that main, preload or renderer shows comes from a
  message catalog in `src/shared/i18n/`. This includes native menus, file-dialog titles, the close / recovery /
  external-change dialogs, the status bar, tooltips and the window title. Main and renderer share the catalogs.
- **Catalogs** are typed TypeScript modules. `en.ts` is the source of truth and defines the keys (`status.saved`,
  `dialog.externalChange.title`, …). Each other locale is typed against it, so a missing or extra key fails the type
  check. At runtime a missing string falls back to English, so the app never shows a raw key.
- **Message format**: named placeholders (`Page {label}`) and plural forms chosen with `Intl.PluralRules`
  (`{ one, few, many, other }`; Russian needs `few`/`many`). A small formatter of our own handles this; no i18n
  library (D17). Dates and numbers use `Intl.DateTimeFormat` / `Intl.NumberFormat` with the UI locale.
- **The core stays language-neutral.** Refusals and diagnostics carry a stable `code` (e.g. `edit/empty-link`,
  `lint/empty-inline`) and `params`, plus an English `message` for logs and tests. The UI shows the catalog entry for
  `core.<code>`. For an unknown code, such as a saxes error text we don't map, it shows the English message with its
  line/column. All codes and their English templates are listed in `src/core/messages.ts` (`CORE_MESSAGES`); a test
  checks that every catalog has an entry for each of them.
- **Glyph-only labels** (`◀`, `×`) are not language text; they are named constants (`GLYPH`) and always carry a
  translated `aria-label`.
- **Language setting** (Settings → Language): `uiLanguage: 'system' | <locale>` in `app-state.json`. `'system'` picks the best available
  catalog from the OS preferred languages, otherwise English. Changing it takes effect **without a restart**: the
  renderer re-renders through a React context, and main rebuilds the menu and window title.
- **Not localized**:
  - book content and the XHTML source;
  - log files (English, so that they can be read when diagnosing problems);
  - file names and state-file contents;
  - key names in shortcut labels (`Ctrl+J`); shortcuts themselves are already layout-independent (§3.3).
- **Layout**: no fixed-width text controls. Strings may be about 40 % longer than English. Right-to-left languages
  are not planned, but styles use CSS logical properties, so they are not ruled out.
- **Tests**:
  - every catalog has exactly the English keys and the same placeholders per key;
  - plural entries cover the plural categories of their locale;
  - a lint rule (oxlint `react/jsx-no-literals`) forbids string literals in JSX text in `src/renderer`, and a unit
    test forbids them in user-facing props (`title`, `aria-label`, `placeholder`, `alt`, `label`);
  - the E2E test switches English → Russian → pseudo-locale and checks every visible string and menu label;
  - a **pseudo-locale** in development builds (accented, about 40 % longer, bracketed) shows any hard-coded string
    and any clipped label at a glance.

## 5. The projection model

### 5.1. Blocks

A **block** is a paragraph-like element: one unit for navigation ("paragraph N of M") and display.

- Block elements: `p`, `h1`–`h6`, `li`, `dt`, `dd`, `td`, `th`, `figcaption`, `caption`, `pre`, and **leaf** containers
  (`div`, `blockquote`, `aside`, `section`, `figure`, `nav`, `header`, `footer`) — leaf meaning no block children.
- A container with **both** block children and direct non-whitespace text is a mixed block. Its direct text is shown
  **read-only** with the note "edit in source". This is rare, and it is safer than guessing. Each run of inline content
  between block children becomes one read-only **fragment** block. This also covers a paragraph-like element with
  block children (`<li>text <p>…</p></li>`, found in the errata pages) and atomic content outside paragraphs (a page
  anchor directly in `<body>`, an `<img>` in a `<figure>`: "outside a paragraph — edit in source").
- Structure-only elements (`ul`, `ol`, `dl`, `table`, `tr`, …) are never blocks; their children are.
- Also read-only: `pre` (its whitespace is significant), a block containing CDATA, and a leaf whose inline content
  contains a block element (`<span><p>…</p></span>`).
- Everything under `<head>` is ignored by the visual editor (source editor only).
- Block identity: `(documentHref, blockIndex)` plus the element `id` when present. Saved positions use both. On restore,
  the `id` is preferred and the index is the fallback.

### 5.2. Inline content and display text

Each block becomes a sequence of **inline runs**:

| Source | Display | Editable? |
|---|---|---|
| Text node | Text (whitespace collapsed, §5.3) | Yes |
| `i`, `em` | Italic | Contents yes |
| `b`, `strong` | Bold | Contents yes |
| `sup`, `sub`, `span`, `small`, `u`, `q`, `abbr`, other inline | Rendered semantically (`sup` raised, others plain) | Contents yes |
| `a[href]` | Underlined link | Contents yes (link text), the tag no |
| `a[id]` with no content — **page anchor** (`id` matches `^page(.+)$`) or any element with `epub:type="pagebreak"` (label: the pattern's group, else `title`, else its text) | **Atomic marker** `⟨30⟩` | No — atomic |
| Other empty elements with an `id` (plain anchors) | Small atomic marker `⚓` | No — atomic |
| `br` | `↵` glyph + line break | No — atomic (Enter inside a block does not create `br`, §7.6) |
| `img`, `svg` | `[image: file.jpg]` placeholder | No — atomic |
| Comments, processing instructions | Hidden; preserved | — |

Book CSS is **not** loaded. It can hide text (`display:none`, `.hidden`) or change the layout. The visual editor shows
semantics only, using its own small stylesheet. Optional per-block gutter label (`p.letterSignature1`) can be toggled
to check the structure.

### 5.3. Whitespace

- XML whitespace (`\x20 \t \r \n`) runs inside a block display as **one space**. Leading and trailing whitespace of a
  block is not displayed.
- Each displayed collapsed space maps to its **entire source run**.
- Whitespace runs separated only by inline tags (`word <i> next</i>`) collapse into **one** displayed space. It maps
  to the first run; the later runs are attached to it, are deleted with it, and text typed after the space goes after
  the last of them.
- Whitespace right after a `br` is not displayed.
- `U+00A0`, `U+00AD`, `U+200B`, and other non-XML-whitespace characters are **not** collapsed. Neither is a character
  reference (`&#32;`). With "show invisibles" on, they are drawn as visible marks.

### 5.4. Offset maps

Every displayed character maps to a source range `[from, to)`:
- A plain character maps to its 1–4 UTF-16 code units in the source.
- An entity (`&amp;`, `&#160;`) maps the single displayed character to the whole reference.
- A collapsed space maps to the whole whitespace run.

A **display position** (a caret between two displayed characters, or next to an atomic marker) maps to a *set* of
candidate source offsets, because several tag boundaries can sit at the same visual point (`Some |<i>|important`). The
insertion rules (§7.1) choose one.

### 5.5. Positions

`LogicalPosition = { href, blockIndex, blockId?, offset, affinity: 'before' | 'after' }`, where `offset` is in display
characters. Positions are what gets stored (session, bookmarks) and what the edit operations return. They survive
re-parsing because they don't refer to DOM nodes or source offsets.

A **display character** is one Unicode code point, one collapsed space, or one atomic marker (`U+FFFC` in the block's
display string). The visual editor converts to and from DOM (UTF-16) offsets. `affinity` chooses between the source
candidates of §5.4: `after` sticks to the end of the character on the left, `before` to the start of the one on the
right.

## 6. Files, saving and recovery

### 6.1. Write guard

The main process computes the writable set when a project is opened: the manifest items with media-type
`application/xhtml+xml`, resolved with `realpath` and required to lie under the EPUB root. Any other write request is
rejected and logged. The PDF is opened with `fs.open(path, 'r')` only. It is never in any writable set.

### 6.2. Save pipeline

Triggered by: 1.5 s after the last change (debounce), switching document, closing the window/app, explicit Ctrl+S.
Skipped when the buffer is invalid or equals the last saved content.

**Autosave can be switched off** (Settings → Save automatically, a global setting, §6.5; D30). Then only explicit
saves write into the EPUB: Ctrl+S (the shown document), Ctrl+Shift+S *Save all*, and *Save* in the close dialog
(§6.4). Nothing is written 1.5 s after a change or on a document switch: the draft stays in memory. A document whose
content differs from the file is marked `*` in the document list and, when it is the one shown, at the start of the
window title. The recovery journal (§6.4) runs either way. Switching autosave on saves every waiting draft at once.
Ctrl+S and Ctrl+Shift+S are matched in the renderer like the editing shortcuts (§3.3, D25); the File menu only
shows them.

1. Renderer sends `{href, content, expectedHash}`. `expectedHash` is the SHA-256 of the bytes on disk when loaded or
   last saved.
2. Main: write guard check (§6.1).
3. Main: hash the current file on disk. If it differs from `expectedHash`, this is an **external change**. Nothing is
   written. The UI offers *Reload from disk* / *Overwrite* / *Save my version as a copy in the backups folder*.
4. **First modification of this file in this project**: copy the original to
   `<project folder>\backups\originals\<relative path>` (once, never overwritten).
5. Copy the current on-disk version to `<project folder>\backups\history\<relative path>\<timestamp>.xhtml` (keep the last 10).
6. Write `<dir>\.<name>.epw-tmp` in the **same directory** (needed for an atomic rename on the same volume), `fsync`,
   then `rename` over the target. Retry on `EPERM`/`EBUSY` (antivirus, indexer): 5 tries, backoff from 50 ms.
7. Return the new hash. The status bar shows *Saving… / Saved / Error: …*.

On project open, stray `.*.epw-tmp` files from a crash are removed. Only files matching that exact pattern are touched.

Details settled in Phase 3:
- Main refuses content that is not well-formed (`save/invalid`), whatever the renderer sends. Content whose bytes
  equal the file on disk is not written again (no backup, no new history entry).
- `expectedHash` is `null` when the renderer believes the file is absent; a deleted file is an external change too.
- The three choices: *Reload from disk* replaces the draft (a new editor state, so the undo history starts again).
  *Overwrite* saves again with the hash the conflict reported, so a second external change is still caught; the
  replaced version goes to the history as usual. *Save my version as a copy* writes it to
  `<project folder>\backups\copies\<relative path>\<timestamp>.xhtml` and then reloads from disk. Until one is chosen,
  autosave of that document is paused and the status bar says *Changed on disk — not saved*.
- Main runs the operations on one file (save, copy, snapshot, discard) one after another, so a snapshot sent after a
  save is never deleted by it.

### 6.3. Encoding and line endings

- Bytes → string with a UTF-8 decoder. A BOM, if present, is remembered and written back.
- **Line endings**: CodeMirror normalizes line separators by default, which would rewrite CRLF files. We always set
  `EditorState.lineSeparator.of("\n")`: CM then splits only on LF and keeps `\r` as an ordinary character, so LF, CRLF
  and mixed files all round-trip byte-identically and **CM positions equal string offsets** (verified in Phase 0).
  The document is always read with `state.sliceDoc()`, never `doc.toString()`. In CRLF files the `\r` characters are
  hidden from display (`highlightSpecialChars` configuration).
- Characters typed in the visual editor are written as UTF-8 literals, except `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`.
  **NBSP is written as `&#160;`**, matching the reference book's convention and staying visible in the source.

### 6.4. Recovery journal

While a document has unsaved changes (valid or not), the renderer sends a snapshot to main every 2 s. Main writes it to
`<project folder>\recovery\<relative path>.json` as `{content, baseHash, savedAt}`. The snapshot is deleted after a
successful save of that content. On startup, any remaining snapshots are offered for restore or discard, per file, with
a diff preview against disk.

Closing the app while some document holds an **invalid** draft: the dialog asks *keep the draft for the next session /
discard it / cancel close*. An invalid draft is never written into the EPUB.

With autosave off, closing (or switching the project) with drafts that could be saved asks *Save / Keep for the next
session / Discard / Cancel*. *Save* saves every draft; if some still can't be written (XML errors, a failed save, an
unresolved external change), the usual keep / discard / cancel dialog follows for those.

How closing works (D20): the window's `close` (and `before-quit`) is held by main, which sends `closeRequested` to the
renderer. The renderer saves every valid draft, writes snapshots of the rest, and if some drafts are still not in
the EPUB (invalid, a failed save, or an unresolved external change) it asks main to show the native
keep / discard / cancel dialog. Then it calls `closeWindow()`, or nothing on *cancel*. If the renderer is gone or
doesn't answer within 15 s, the window closes anyway: the journal is at most 2 s old. Closing or switching the
project goes through the same steps (menu commands that change the project are sent to the renderer first).

A restored draft keeps the hash of the file it was based on. If the file changed on disk since, its first save
reports an external change instead of overwriting it.

### 6.5. State files

`%APPDATA%\EpubProofreader\`:
- `app-state.json` (schema version 2): window bounds and maximized state, splitter sizes (global, = the preferred
  layout), `lastProject` and `recentProjects` (project folders, most recent first, at most 10), UI language (§4.1), global view settings `view: { epubScale, sourceScale, layout: 'multi' | 'single',
  showInvisibles, blockLabels, linkToSource, linkToVisual, highlightWord, pdfStep, readingGuide, followCaret, toolbar }`
  (`src/shared/view.ts`). Main owns them (the View menu
  shows them); the renderer asks for a change with `setViewSettings` and gets `viewChanged`. Global settings
  `settings: { autosave }` (`src/shared/settings.ts`), shown in the Settings menu, the same way: `setSettings` /
  `settingsChanged`.

**A project is a folder** the person chooses (D34): *New project…* asks for it (created if missing; it must not hold a
project already, and must be outside the EPUB folder), *File → Open project…* opens one, *File → Open recent* lists
them. The folder holds:
- `project.json`:
  ```ts
  { schemaVersion: 3, id, name, epubRoot,
    pdfs: {                       // the book's scans, in the order they were added (§9)
      id, path,
      view:    { pageIndex, topFraction, leftFraction, zoom: number | 'fit-width' | 'fit-page' },
      pageMap: { anchorPattern: string, segments: { fromLabel: string, pdfIndexOffset: number, pagesPerSheet?: 2 }[] },
    }[],
    currentPdfId: string | null,  // the scan shown
    settings: {                                                         // Settings → Project settings…
      newTags: { italic: 'i' | 'em', bold: 'b' | 'strong' },              // Markup tab
      ocrCheck: { enabled: boolean, className: string, color: '#rrggbb' },  // misprint highlight; on, 'ocrCheck', '#ffc8d2'
      textWidth: number | null,  // dragged in the text pane: paragraph width, px at 100 % scale (200–4000); null = 812 px at any scale (§8)
      textLeft: number | null,   // dragged in the text pane: where the text starts, px from the pane's left (not scaled); null = centred
    },
    epubView: { position: LogicalPosition, scrollTopFraction },
    bookmarks: Bookmark[],
    progress?: { [href]: number[] /* checked block indices */ } }
  ```
  `id` is random. IPC calls that change the project name it, so a late call after a switch is refused.
- `backups\` (§6.2) and `recovery\` (§6.4).

*File → Save project as…* asks for a new folder (not one holding a project, not in the EPUB folder). The renderer
settles its drafts as for any project switch, then main copies `backups\` and `recovery\`, writes `project.json`
there with a new `id`, and opens the copy. The original folder is left as it was, and both stay in the recent list.

- **Which settings are global and which belong to a project** (D31): a setting about how the person works
  (autosave, UI language, view settings) is global; a setting about the book's markup conventions (the elements
  Ctrl+I / Ctrl+B insert) is per project, since two books can follow different conventions. The project's settings
  come with `OpenedProject.settings`; the renderer changes them with `setProjectSettings` and gets
  `projectSettingsChanged`. A new project starts with `<i>` / `<b>`.
- All of them are written with the same temp-and-rename routine, debounced 1 s. Each file carries a schema version so
  later migrations are possible. (Projects kept in `%APPDATA%\EpubProofreader\projects\<id>.json` before
  version 3 are not read; the one in use was moved to its folder by hand.)
- Reading is forgiving: each field is checked on its own and an invalid one falls back to its default. A file that is
  not valid JSON is renamed to `*.corrupt-<time>` and kept. A file with a **newer** schema version is used read-only
  and never overwritten (a downgrade doesn't destroy newer data).
- Window bounds are restored only if the title bar is still on a display (monitors change between sessions).

## 7. Editing rules (the specification)

Every operation is a pure function `(source, projection, input) → { changes: ChangeSpec[], caret: LogicalPosition }`
or a refusal with a reason (a code with params, shown translated, §4.1). A refusal changes nothing and is shown in the
status bar. Two other results
change nothing either: **select** (the editor selects an atomic marker, §7.2) and **confirm** (the operation lists what
it would drop and is repeated with `confirmed`, §7.5).

### 7.1. Insertion point at a boundary

When the caret has several candidate source offsets (§5.4):

1. **Replacing a selection**: insert at the start of the first selected text run, inside its elements.
   `Some <i>[important]</i>` + "very important" → `Some <i>very important</i>`.
2. **Collapsed caret**: insert at the **end of the text run to the left**, inside its elements (Word-like "inherit from
   the left"). `<i>word</i>| next` + "s" → `<i>words</i> next`. After a collapsed space, "the end" is the end of the
   last whitespace run collapsed into it (§5.3). At the end of a block the text goes **before** hidden trailing
   whitespace (`<p>\n  word\n</p>`), so typing never makes existing source whitespace visible. Consequently a space
   typed at the very end of a block would be invisible: the **visual editor keeps it pending** and sends it together
   with the next typed text (`" x"`), like a pending format (rule 6).
3. **Never extend into or out of a link**: if the left run is inside an `<a>` and the right one isn't, insert after
   `</a>`. Typing never extends a link's text unless the caret is strictly inside it.
4. **Atomic element on the left** (page marker, `br`, image): insert immediately after that element, at its level.
   A caret just before an atomic element follows rule 2 (end of the run on the left). With the source
   `wearing <a id="page30"></a>shockingly` (displayed `wearing ⟨30⟩shockingly`):
   - caret after the marker, type "x" → `wearing <a id="page30"></a>xshockingly`;
   - caret before the marker, type "x" → `wearing x<a id="page30"></a>shockingly`.
5. **Start of block** (no left run): insert at the start of the first text run, inside its elements, except that rule 3
   still applies to links.
6. **Pending format**: Ctrl+I / Ctrl+B with a collapsed caret toggles a pending mark. The next insertion is wrapped
   in (or split out of) `<i>`/`<b>`. The pending mark is cleared when the caret moves. Exception: with the caret
   strictly inside an italic / bold element (marked text on both sides), the key removes that element instead, as if it
   were selected whole (a nested mark or an element with an `id` is refused as for a selection). Otherwise, with the
   caret strictly inside a word (word characters on both sides, as for the word at the caret, §8: apostrophes join,
   hyphens split), the key formats that word as if it were selected. Only at the edges of words and formatting does
   the pending mark apply, so typing can continue in or out of the formatting. The caret stays where it was.

**Rule 2a — no invisible whitespace from typing** (Phase 4, D24). Displayed spaces collapse whitespace runs (§5.3),
so typing next to a space could write whitespace nobody can see, and the next letters would land after it:
`Dear| Sir` + ` old` → `Dear  oldSir`. The visual editor therefore:
- does not write a space typed right after a displayed space or at the start of a block (it would be invisible);
- holds a space typed just before a displayed space: the caret steps over the existing space, and the next text is
  inserted *before* that run with a space of its own (`Dear old Sir`). Backspace steps back;
- holds a space typed at the very end of a block (rule 2);
- remembers where a deletion happened: deleting `ol` from `Dear ol Sir` leaves `Dear  Sir` (two runs shown as one
  space), and text typed next at the same caret goes **between** the runs (`Dear an Sir`), not after them;
- when a deletion would leave a displayed space at the very start or end of its block (where it would become
  hidden whitespace), deletes that space too; at the end it is held, so the next Backspace removes it.

In the core this is one option: `insertText(…, { at })` takes a source offset within the whitespace collapsed into
the space left of a collapsed caret, and deletions report `insertAt`, the source offset where the text was removed.
Anywhere else `at` is ignored and rule 2 applies. The corpus test deletes a word in every editable block of the
reference book with Ctrl+Backspace and retypes it key by key: the source comes back byte-identical.

### 7.2. Deletion

- Deletion inside one text run removes the source range of the deleted display characters. An entity or a collapsed
  whitespace run is deleted whole.
- Deletion across inline boundaries **within one block** removes the text in each affected run. Tags stay.
- **Empty-element cleanup**: after a deletion, an inline formatting element (`i`, `em`, `b`, `strong`, `u`, `small`, and
  `span` *without* attributes) whose content became empty is removed together with its tags. Elements that carry any
  attribute other than `class` (an `id` especially), `a`, `sup`, `sub`, and atomic elements are **never** removed by
  cleanup. A `span class=…` (or `sup`, `sub`) that becomes empty is kept, and a lint warning is shown for it.
  If an element left in place would become empty, and it is an `a` or has an `id`, the deletion is **refused** ("would
  leave an empty link — edit in source"). An emptied footnote reference would be a dead link, and an emptied
  element with an `id` would turn into an anchor marker (found by the property tests, D15). Replacing the text
  (selection + typing) keeps the element non-empty and is allowed.
- An element whose remaining content is only whitespace is **unwrapped** (its tags are removed, the whitespace stays),
  so the displayed space is not lost.
- A range deletion removes text only: atomic markers inside the range **stay**.
- Backspace/Delete next to an atomic marker selects it first (highlighted). A second keypress deletes it — except page
  anchors and `id`-anchors, which **cannot be deleted from the visual editor** (refusal: "anchor — edit in source").
- A selection spanning **several blocks** is refused for deletion/replacement ("cross-paragraph edit — use merge or the
  source editor"). Merges are explicit (§7.5).

### 7.3. Bold / italic toggle on a selection

The selection must be within one block. "Italic" means `i` or `em`; "bold" means `b` or `strong`. New wrappers
(here and for pending marks, §7.1 rule 6) use the project's setting: `<i>` or `<em>`, `<b>` or `<strong>`, by default
`<i>`/`<b>` (the reference book's convention). The core takes it as a parameter (`NewTags`); recognising and
removing italic or bold doesn't depend on it.

- **All selected text already italic → remove**:
  - selection covers the whole element's content → unwrap (remove the start and end tags, keep the content);
  - partial → split: `<i>a[b]c</i>` → `<i>a</i>b<i>c</i>`. Copies of the element keep its attributes except `id`
    (the `id` stays on the first part). When the first part is empty the original start tag, with its `id`, goes to
    the last part. Elements between the italic element and the split point are closed and reopened (minus `id`),
    without leaving empty halves: `<i>a<b>[b]c</b></i>` → `<i>a</i><b>b</b><i><b>c</b></i>`.
  - A part holding only whitespace counts as empty (no whitespace-only element is left behind).
  - Refused: nested italic inside italic, and unwrapping a whole element that has an `id`.
- **Otherwise → add**: wrap each maximal selected range of sibling nodes separately so no tag crosses another:
  `x[y<b>z]w</b>` → `x<i>y</i><b><i>z</i>w</b>`. Already-italic parts are skipped (no italic inside italic), and
  whitespace at the edges of the selection and of each run stays outside: `x <em>y</em> z` → `<i>x</i> <em>y</em> <i>z</i>`.
- An operation that would produce an empty element doesn't produce it. Adjacent identical wrappers are **not**
  merged (that would rewrite existing markup). The display text never changes.

**Removing a possible-misprint mark** (*Edit → Remove misprint mark*, Ctrl+M, toolbar): the tool that made the EPUB may wrap a
dubious word in an element with a class (`<span class="ocrCheck">`, the project setting of §6.5). The core's
`unwrapClass` takes that class: every element with it that the selection touches is removed whole, even when the
selection covers only part of it; with a collapsed caret, the one the caret is in or at the edge of (the left one
first). A selection may span paragraphs; read-only ones are skipped. A bare `<span class=…>` is unwrapped (content
kept); any other element only loses the class token (`<i class=…>` stays italic, an `id` stays). Nothing marked there
is refused. The display text doesn't change, so the selection stays; it is one undo step.

### 7.4. Escaping

Inserted text is escaped as in §6.3. Pasted content is always taken as **plain text**. Line breaks in pasted text
become spaces (multi-paragraph paste is refused, with a message suggesting the source editor).

### 7.5. Merge blocks

Backspace at the start of block N+1, or Delete at the end of block N, when both are **siblings with the same tag**:
- Delete the source from block N's end tag through block N+1's start tag (`</p>\n    <p class="x">`), including the
  inter-block whitespace.
- If the junction has no whitespace on either side, insert one space. The result is visible immediately and can be
  undone.
- If block N+1 has attributes different from block N's (another `class`, an `id`), a confirmation lists exactly what will
  be dropped. Nothing is dropped silently.
- Inline elements open at the end of N or the start of N+1 are left as they are (they are closed and opened within
  their own blocks, so the result is still well-formed).
- Different tags or non-sibling blocks → refusal.

### 7.6. Split block

Enter at a caret inside block B:
- At the caret, close the open inline elements, close B, copy B's leading source whitespace (newline + indentation),
  open a new element with B's tag and attributes **minus `id`**, and reopen the inline elements (minus `id`).
- An inline element is not reopened if the caret is at its end, and not closed-and-left-empty if the caret is at its start
  — no empty elements.
- A displayed space at the split point is removed (it would only be hidden leading/trailing whitespace).
- The split point is the insertion point of §7.1, so a caret before a page marker moves the marker into the new block.
- Enter at the very end or start of a block creates no empty paragraph (refusal: "empty paragraph — use the source
  editor"). Shift+Enter (`br`) is not supported in the visual editor.
- `td`, `th`, `caption` and `figcaption` are not split (that would change table/figure structure).

### 7.7. Source edits

Any change typed in CodeMirror is just a source change. After a 250 ms debounce the document is re-parsed. If it is
valid, the projection is rebuilt and the visual editor re-renders the blocks whose source text changed. The visual
caret is kept by logical position.

### 7.8. Lint (warnings, never blocking)

- Empty inline formatting elements (`<i></i>`, `<b> </b>`, …) — the draft's explicit verification need.
- Named entities other than the five predefined ones (invalid in EPUB 3 without a DTD). They also make the document
  not well-formed, so the parser rejects it; the lint runs on the raw text and lists every occurrence at once, with a
  hint (`&#160;` instead of `&nbsp;`).
- Page anchors out of order or duplicated within the book (useful for the page map). Arabic and roman labels are two
  separate sequences, each checked in spine order.

## 8. Visual editor details

- The whole document is rendered at once (documents are small; no virtualization).
- **Multi-line mode**: normal wrapping. **Single-line mode**: each block `white-space: pre` on one line
  (whitespace still collapsed by the projection), the container scrolls horizontally, and the caret is kept in view with
  some context on both sides.
- **Display scale**: CSS `font-size` on the container only (steps from 70 % to 300 %). It never touches book files.
- **Text column** (multi-line mode, per project): by default 812 px of text at any scale, centred. A project can set
  the width in px at 100 % scale; it is multiplied by the display scale, so the lines break at the same words at any
  scale and can be matched to the scan once. It is a maximum: a narrower pane still wraps at its own width. It can
  also set where the text starts (px from the pane's left, not scaled); the column is then no longer centred. Set by
  dragging the column's edges: grips outside the editable root, each edge on its
  own (the other stays put; `text-box.ts`), stored when the drag ends. A double-click on the left edge centres the
  column, on the right edge gives the default width.
- **Position kept on mode/scale change**: capture the caret's logical position and the current block's viewport-relative
  top, re-layout, restore the selection, then restore the scroll so that block stays at the same height.
- **Current block** is highlighted, and so is its source range in CodeMirror.
- **Caret linking**: visual caret → CodeMirror selection at the mapped source offset, scrolled into view (focus stays in
  the visual editor). CodeMirror caret → highlight and scroll to the containing block. Each direction can be switched off.
- **Word at the caret** (*View → Highlight the word at the caret*, on by default): the caret of either pane, as a source
  offset, picks a word (`core/projection/word.ts`: letters, digits and marks; apostrophes, soft hyphens and zero-width
  joiners inside a word; the word on the right of the caret first; none inside a tag). It is highlighted in both
  panes: in the text pane with the CSS Custom Highlight API (`::highlight(caret-word)`, no DOM change), in CodeMirror
  by a decoration per source piece (a word across `<i>` has several), mapped through edits. While the text pane's
  parse lags behind source edits, both highlights stay put until the new parse is shown, then follow the caret.
- **Show invisibles** toggle: NBSP (and figure / narrow NBSP) are shaded; soft hyphens and zero-width characters
  get a thin mark. Tabs never display: they are XML whitespace and collapse into spaces (§5.3).
- **Block labels** (optional): each block's element and classes (`p.letterSignature1`) in the margin.
- **Refusals** (§7) are shown translated in the status bar for 8 s. The merge confirmation (§7.5) is a dialog that
  names the attributes the merge would drop.
- **Paragraph N / M** and pending marks are shown in the status bar. Ctrl+↑ / Ctrl+↓ put the caret at the start of
  the previous / next block.
- The current block's source range is highlighted in CodeMirror by a decoration mapped through edits.

### 8.1. Errata list

A list of misprints noted while reading, kept in the project file (`projects/<id>.json`, `errata`). It never changes
the EPUB; it is a record the proofreader can copy into an errata page.

- **Adding**: select a word or a few words in either pane, or just put the caret in a word, and press **Ctrl+E**
  (*Edit → Add to errata list*, or right-click → *Add to errata list*). The pane with the focus decides which
  selection counts (the source while it has the focus, else the text pane). The right-click menu is native (main,
  `showEditMenu`): *Cut / Copy / Paste / Add to errata list*, the last disabled when there is no text to add.
- **The text** (`core/errata/errata.ts`, `erratumTextAt`): the selection's source offsets are mapped to display
  positions; spaces and markers at its edges are dropped, page markers inside it are not text, a selection across
  blocks joins them with one space. An empty selection takes the word at the caret (§8, `wordAtSource`). Nothing to
  add (only spaces, inside a tag), or a text pane behind the source (§3.2): a message in the status bar instead.
  At most 500 characters.
- **The page**: the printed page of the anchor before the text's first character, in its document or an earlier one
  (the same rule as Ctrl+J, §9). It is shown in the dialog and can be changed or cleared.
- **The dialog** shows the document, the text with up to three words of context on each side (the spacing next to
  the text is kept: `Venus` + `! Even the`), the page, the **corrected text** (prefilled with the original, selected,
  focused, so typing replaces it) and an optional note. Enter adds the entry; Esc cancels; the focus goes back to
  where it was.
- **The list** (**Ctrl+Shift+E**, *Edit → Errata list…*): entries in book order (spine, then position), each with
  *Go to* (switches to its document and selects the text in the text pane; caret linking selects it in the source),
  *Edit* (page, correction, note) and *Remove*. *Copy as text* puts one line per entry on the clipboard,
  grouped by document (`Page 8: over past [granduer] ⇒ grandeur`). There is deliberately no markup export: how an
  errata page is structured (grouping, wording, links) is the proofreader's decision. The clipboard is written by main (`writeClipboard`), which works when the window is not
  focused.
- **Stored position**: the start and end as logical positions (§5.5, block `id` first, then index), so *Go to* still
  finds the text after edits elsewhere in the document; an entry whose document has left the book says so.

## 9. PDF viewer details

- **Scans** (D33): a project has a list of scans (`pdfs`), any number, none included; the PDF pane shows one
  (`currentPdfId`), chosen in the list at the left of its toolbar or in the PDF menu. **+** (*PDF → Add scan…*) adds a
  file and shows it; a file already in the list (paths compared case-insensitively on Windows) is only shown. **×**
  (*PDF → Remove scan…*) asks first, since the scan's page map goes with it, then takes it out of the project and shows
  the next scan, else the previous one; the file is closed, never deleted. With none, the pane offers *Add scan…*. A
  new project starts with the scan chosen in *New project…*. Each scan has its **own view state and page map**: two
  scans of a book seldom number their sheets alike. Main opens a scan the first time it is shown and keeps it open
  until it is removed or the project closes; IPC calls name the scan (`openPdf(projectId, pdfId)`, `readPdf`,
  `setPdfView`, `setPageMap`). The renderer keeps the views of this session, so a switch back opens a scan where it
  was left.
- **File access**: pdf.js gets the PDF through a **`PDFDataRangeTransport` fed by IPC**. Main reads the requested
  `[begin, end)` byte range with `fs` (file opened read-only) and sends it back. The first 1 MiB goes with the
  transport; then pdf.js requests 1 MiB chunks (`disableAutoFetch: true`, `disableStream: true`), so the 590 MB file is
  never read whole into memory. A custom protocol was rejected in Phase 0: pdf.js only issues range requests for
  `http(s):` URLs and downloads the whole file over any other scheme.
- **Freeing**: `page.cleanup()` for every page that leaves the render window (without it the renderer grows ~10 MB per
  page read); canvases come from a small pool and a released one is set to zero size, so its memory goes back at once.
  The PDF file is opened with `fs.open(path, 'r')` when the pane asks for it and closed with the project.
- **Layout**: continuous vertical scroll, pages centred. Page placeholders are sized like the page shown first (the
  restored one), corrected as each page's real viewport becomes known; a correction never moves the view, because the
  view state is page-relative. Page sizes are learned lazily: asking pdf.js for all of them up front would read the
  page objects scattered through the 590 MB file.
- **Rendering**: only pages intersecting the viewport (± 1 page) are rendered, one at a time, visible pages first, at
  `zoom × devicePixelRatio`, into a canvas from a small pool, which then replaces the page's old canvas. Canvases
  above a pixel cap (24 MP) are rendered as the **visible tile only** (plus half a viewport around it), re-rendered
  when the visible part leaves it. Rendered canvases go into an LRU cache with a memory budget (400 MB); pages on
  screen are never evicted. During zoom the existing canvases are CSS-scaled (they are positioned in percent of the
  page), and a sharp re-render follows after 150 ms. pdf.js keeps its own animation-frame scheduling (Phase 0 §5);
  nothing depends on a render having finished.
- **Memory** (Phase 5 benchmark, docs/spike-results.md §7): the renderer stays at 730–900 MB over 60 sheets; the
  GPU process swings between 1.3 and 2.5 GB and drops again on garbage collection, whatever the canvas budget (128 MB
  and 400 MB measured the same), so the budget stays at 400 MB.
- **View state** = `(pageIndex, topFraction, leftFraction, zoom)`: independent of the pane size, stored in the
  project (debounced). `pageIndex` is the page at the top edge, `topFraction` how far down it the edge is. Resizing the
  pane keeps the **top edge** anchored; a fit zoom is measured again on the page at the top edge. Zooming keeps the
  point under the mouse cursor (Ctrl+wheel) or the viewport centre (keys, toolbar). In a fit mode the page is
  centred horizontally (the scan's sheets differ in width by a few percent, so a wider one makes the content scroll).
  The **current page** (toolbar, Calibrate) is the most visible one.
- **Panning**: drag with the left or the middle button. A press on the PDF does not take the focus: the editors
  keep it, so proofreading continues from the keyboard (D28). Wheel scrolls; Ctrl+wheel zooms.
- **Keys** (D27): handled in the renderer on `window` in the capture phase, so they work whichever editor has the focus
  and the editors never see them (CodeMirror would move a line on Alt+↑). Matched by the physical key (`e.code`), so
  every layout works (Alt+[ is Alt+х on the Russian layout); not with AltGr, which Windows reports as Ctrl+Alt and
  which types characters on many layouts. Alt+↑/↓ step scroll, Alt+PgUp/PgDn previous/next page (back to the
  current page's top first when it starts above the pane), Alt+Home/End, Alt+[ / Alt+] step size, Ctrl+Alt+= / − / 0
  zoom in, out, fit width, Ctrl+J the caret's page. The PDF menu shows them (`registerAccelerator: false`, D25).
  *Go to page…* puts the focus in the toolbar's page box; Enter or Escape gives it back to the editor.
- **Reading guide** (optional): a translucent band at 30 % of the viewport height, one step high. **Step scroll**
  (Alt+↑/↓) moves by a step in heights of the current page (default 2.5 %); Alt+[ / Alt+] change it by 10 %, so it can
  be set to about one printed line, which the guide then shows. Step, guide and follow mode are global view settings.
- **Page map**: EPUB page labels (from page anchors) ↔ PDF page indices via `pageMap.segments`
  (`fromLabel`, `pdfIndexOffset`, `pagesPerSheet`), separately for roman and arabic labels (`src/core/pagemap`). A
  segment covers its sequence from `fromLabel` to the next segment's start: `pdfIndex = floor(value / pagesPerSheet)
  + pdfIndexOffset`. **The reference scan is two-page spreads** (Phase 5): 210 sheets, most of them two printed
  pages, even pages on the left as in any printed book; plates and a few pages scanned alone are portrait sheets
  (D26). Labels that are not numbers (`12a`) can't be placed.
  - **Calibrate here**: *the PDF page shown now is the printed page of the last page anchor before the caret* — adds a
    segment there, or updates the one that starts there; nothing is added when the map is already right. A sheet
    wider than tall is a spread (the scan's spreads are cropped 1.02 to 1.37 times as wide as tall). A single page
    calibrated among spreads (a page scanned alone next to a plate) also starts spreads again with the next page on the
    next sheet, unless a segment already starts there (D29). The page map dialog lists the segments; a row's sheet
    layout can be switched (its first page stays put) or the row removed.
  - **The page of the caret** is the last anchor before it (a caret right after a marker is on that page). Before
    the first anchor of a document, the last anchor of the nearest earlier document in spine order (a chapter often
    starts mid-page); earlier documents are read and parsed only then. The caret is the text pane's or the source
    pane's, whichever moved last.
  - **Ctrl+J** shows that page from its top; on a spread wider than the pane it scrolls to the page's half. Not
    calibrated, past the end of the PDF, no anchor: a message in the status bar says so.
  - **Follow mode**: when the caret crosses a page anchor within a document, the PDF moves to that page (quietly: no
    messages when it can't).
  - With the reference book: 6 calibrations place every anchor of the book (387), checked for the 209 whose page
    number the scan's OCR layer shows unambiguously (`tests/corpus/pagemap.test.ts`, §10).
  - This is not text alignment. It uses anchors that already exist in the markup.

## 10. Testing strategy

- **Core (Vitest)**, heaviest coverage:
  - Every rule in §7 has named fixture tests asserting the **exact output markup** and the resulting caret.
  - The draft's 15 cases (§5.5 of `plan_draft.md`) are included verbatim.
  - Fixtures are copied from the reference book: Section0019 (long paragraph, `&amp;`, italics, mid-paragraph page
    anchor), the footnote section, errata spans, signatures with `br`, a poem block.
- **Corpus test** (opt-in, with `EPW_CORPUS=<epub dir>`): for every XHTML file of a real book, check that
  parse → project → no-op round-trips byte-identically, and that in every block *insert one character then delete it*
  gives back byte-identical source.
- **Property tests (fast-check)**: random sequences of insert/delete/toggle/split/merge on fixtures. Invariants:
  - the result is well-formed;
  - the display text equals the same edits applied to a plain string model;
  - no empty formatting elements are created;
  - every element with an `id` and every `a`/`img`/`br` is still present (unless explicitly deleted through a
    confirmation);
  - bytes outside the reported change ranges are unchanged.
- **Main (Vitest, temp dirs)**: write guard, atomic save, external-change detection, backups, recovery journal,
  temp-file cleanup, retry on locked files, BOM/CRLF preservation.
- **E2E (Playwright + Electron)**, a few smoke tests: open a fixture project, edit a word, check the file on disk;
  restart, check the session is restored; check that the PDF and unrelated files have the same hashes before and after.
  The test window is shown **inactive and off-screen, with Chromium's occlusion tracking disabled**: pdf.js draws
  through `requestAnimationFrame`, which Chromium pauses or throttles for hidden or covered windows (Phase 0).
  The PDF tests use a generated PDF (`tests/e2e/pdf-fixture.ts`) whose pages each have their own colour, with a
  portrait cover, spreads and a portrait plate, so a test reads from the canvas pixels which page is drawn.
- **PDF benchmark** (opt-in, `EPW_BENCH_PDF=<pdf> EPW_BENCH_EPUB=<dir> npm run bench:pdf`): the built app with the
  real scan; open, page changes, jumps, zoom, a 60-sheet soak with memory per process; results in `docs/bench/`.
- **Page map against the scan** (opt-in, `EPW_CORPUS=<epub dir> EPW_PAGEMAP_PDF=<pdf> npm run test:corpus`): the
  truth is the scan's OCR layer (page numbers in the running heads, on which half of the sheet); a simulated
  proofreader presses Ctrl+J at every anchor and calibrates where it is wrong; then every anchor with a known page
  must land on its sheet and half.
- **Manual checklist** with the reference book (see `PLAN.md`, Phase 7).

## 11. Key risks

| Risk | Mitigation |
|---|---|
| `beforeinput` coverage / composition (dead keys) on Windows | Phase 0 spike; composition fallback (§3.3); any event type not handled is refused, never passed through. |
| Caret restore after re-render feels wrong | Re-render only the changed block; restore by logical position; tested in the spike. |
| Boundary ambiguity (§7.1) surprises the user | Deterministic rules + visible atomic markers + caret linking to source. |
| 590 MB PDF memory/latency | Range loading, visible-only rendering, tiles at high zoom, LRU memory budget; benchmarked in Phase 0 and 5. |
| CodeMirror line-separator normalization | `lineSeparator` always `"\n"` (byte-transparent, verified); corpus round-trip test. |
| Windows file locks | Retry with backoff; clear error status; recovery journal keeps the content. |
| Silent data loss | Single buffer, recovery journal, write guard, original backups, external-change check. |

## 12. Decision log

| # | Decision | Reason |
|---|---|---|
| D1 | Electron + TypeScript | Single language; HTML-native visual editor; mature PDF and code editor libraries. |
| D2 | Source string is the only document state | Removes synchronization and conflicts; byte-level preservation by construction. |
| D3 | Custom `beforeinput`-driven visual editor | WYSIWYG libraries normalize markup. |
| D4 | Book CSS not applied in the visual editor | It can hide or rearrange text; proofreading needs semantics, not looks. |
| D5 | Cross-block edits limited to explicit split/merge | Keeps every edit's effect predictable. |
| D6 | JSON state files instead of SQLite | Tiny data; no native modules. |
| D7 | Backups and recovery in the project folder (`%APPDATA%` until D34), never in the EPUB folder | Nothing extra ends up in the rebuilt EPUB. Only short-lived temp files touch the EPUB folder. |
| D8 | Page-anchor-based PDF jump instead of alignment | Uses existing markup; no OCR or text matching; in scope. |
| D9 | Bookmarks don't store zoom, scale or layout mode | Those are global view settings; a bookmark is a pair of positions. |
| D10 | PDF loaded through an IPC `PDFDataRangeTransport`, not a custom protocol | pdf.js range-loads only `http(s):` URLs (Phase 0). |
| D11 | CodeMirror `lineSeparator` always `"\n"` | Byte-transparent for every line-ending style, positions = string offsets (Phase 0). |
| D12 | Undo/redo and bold/italic shortcuts on `keydown`, layout-independent | Chromium sends no undo/redo `beforeinput` events when every edit is cancelled; one code path for all shortcuts; Russian layout gives Cyrillic `e.key` (Phase 0). |
| D13 | NSIS installer as the main package format | Portable `.exe` adds ~10 s to every start (Phase 0). |
| D14 | saxes validates; an own scanner builds the ranged tree | saxes events don't carry tag/attribute/reference ranges. The scanner only runs on input saxes accepted, so it stays small (Phase 1). |
| D15 | Refuse deletions that would empty a link or an element with an `id` | A dead footnote reference or a new anchor marker is a structural change the user didn't ask for (Phase 1, property tests). |
| D16 | Text typed at the end of a block goes before hidden trailing whitespace; a trailing typed space is held by the visual editor | Otherwise typing at the end of a pretty-printed `<p>\n  text\n</p>` would make the newline a visible space (Phase 1, corpus test). |
| D17 | UI localization through typed catalogs in `src/shared/i18n` and a small own formatter; the core returns codes, not text | A language becomes one data file; the type check catches missing keys; placeholders and plurals (`Intl.PluralRules`) are all that is needed, so a library would add little. The core stays independent of any UI language. |
| D18 | oxlint instead of ESLint | typescript-eslint requires TypeScript < 6.1 through its JS API; the project uses TypeScript 7 (native, no JS API). oxlint parses TSX itself and has `react/jsx-no-literals`. User-facing props are checked by a unit test instead of lint options (Phase 2). |
| D19 | Sandboxed renderer; preload built as CommonJS | `sandbox: true` + `contextIsolation`; Electron loads a sandboxed preload only as CommonJS, and the package is `"type": "module"`, hence `index.cjs` (Phase 2). |
| D20 | Closing and project changes go through the renderer (`closeRequested` → `closeWindow()`) | Only the renderer holds the drafts; main waits for it to save and ask, with a time-out so a hung renderer can't block closing (Phase 3). |
| D21 | No auto-closing tags or other input helpers in the source editor | What is typed is exactly what goes into the file; a proofreader fixes text, not structure (Phase 3). |
| D22 | The session layer (`renderer/session/session.ts`) has no DOM or React | Save and recovery scheduling is tested with fake timers against an in-memory main process (Phase 3). |
| D23 | The text pane re-renders only the blocks whose source text changed; DOM positions come only from registered leaves (text nodes with their first unit index, markers with `data-unit`) | Decorations (the `↵` line break, an empty block's placeholder, the held space) can be added without breaking position mapping; typing in a long chapter re-renders one block (Phase 4). |
| D24 | The visual editor never writes whitespace that can't be seen; text typed after a deletion goes where the text was (§7.1 rule 2a) | Collapsed spaces made "delete a word, retype it" produce `Dear  dearSir`, found by the first E2E run; it is the most common proofreading edit (Phase 4). |
| D25 | Editing shortcuts are handled in the renderer; the menu shows them with `registerAccelerator: false`; view settings are owned by main | Shortcuts stay layout-independent (D12) and reach the focused editor; the View menu's check marks and the stored settings can't disagree (Phase 4). |
| D26 | Page-map segments carry `pagesPerSheet` (1, or 2 for two-page spreads, even pages on the left); a sheet wider than tall is a spread | The reference scan turned out to be spreads (210 sheets for about 390 printed pages), cropped 1.02–1.37 times as wide as tall; `pdfIndex = value + offset` could not place it (Phase 5). |
| D27 | PDF keys are handled on `window` in the capture phase, by physical key, never with AltGr | They must work while either editor has the focus, and CodeMirror binds Alt+↑/↓; AltGr arrives as Ctrl+Alt and types characters on many layouts (Phase 5). |
| D28 | Pressing on the PDF (to pan) does not move the focus | The text keeps the focus, so proofreading continues from the keyboard; the PDF is controlled by its keys (Phase 5). |
| D29 | Calibrating a single page among spreads also starts spreads again at the next page on the next sheet | In the reference scan pages scanned alone (99, 303) sit next to plates and spreads resume right after them; this halves the calibrations there, and a wrong guess is corrected by calibrating again (Phase 5, page-map check). |
| D30 | Autosave can be switched off; then documents with unsaved changes are marked `*` and closing offers *Save* | Some people want to decide when the EPUB is written. The recovery journal still runs, so switching autosave off costs no crash safety (Settings). |
| D31 | Global settings for how the person works, project settings for the book's markup conventions | Autosave and the language are personal; `<i>` vs `<em>` depends on the book, and a person may proofread books with different conventions (Settings). |
| D32 | The errata list is project data, never EPUB content; it is copied as plain text only | Writing an errata page is an edit the proofreader makes deliberately (the visual and source editors), structured as they choose; the app generates no errata markup, and the EPUB keeps one write path (§6.2) (Errata list). |
| D34 | A project is a folder the person chooses, holding `project.json`, its backups and its recovery drafts; it must be outside the EPUB folder | The person knows where the work is, can keep it next to the book, back it up, or move it with *Save project as*; nothing about the project is hidden in the app data folder (Project folders). |
| D33 | A project holds a list of scans, one shown at a time, each with its own page map and view; the errata page stays a printed page | Books get scanned more than once (editions, plates apart), and sheets are numbered differently in each scan, so one shared page map could not place both. The printed page of an erratum belongs to the book, not to a scan (Several scans). |
