# Changelog

## Redrawn toolbar icons (2026-12-16)

- Every icon of the vertical toolbar is drawn on the same **32 × 32 px box**, centred in its button by what is
  visible (the letters by their height, not their baseline), so the icons fill the button evenly. The small arrows left
  too much empty space in the button; the line icons are larger, with 2.25 px lines.
- **Single-line paragraphs** shows a wrapped paragraph merging into one line; **PDF: follow the caret** shows a page
  with the caret's line lit and an arrow up and down.
- **Italic** and **Bold** keep Georgia, with thicker serifs and rounded corners. The other letters (*teh* / *the*,
  *ab*, *p*) are all in the UI font, semibold; the angle brackets of *Show paragraph tags* are drawn, as the UI font
  has none.
- The **+** and list marks of the errata icons stand clear of the word; in *Remove misprint mark* the cross sits
  right under the mark.
- The **gear** (*Project settings*) has lighter lines and teeth with gaps between them.

## Italic / bold for the word or formatting at the caret; a visible mouse pointer (2026-12-15)

- **Italic** / **Bold** (toolbar buttons, Edit menu, Ctrl+I / Ctrl+B) with the caret **inside** italic or bold text,
  with no selection, now remove that formatting: the whole `<i>`/`<em>` or `<b>`/`<strong>` around the caret is
  unwrapped and the caret stays where it was. One undo step.
- With the caret **in the middle of a plain word**, they make that one word italic / bold (with the element chosen in
  *Project settings*). Apostrophes belong to the word (`don't`), hyphens split it (`well-known` is two words). The
  caret stays put, so pressing the key again takes the formatting off.
- At the very start or end of a word or of formatted text, or between words, the key still sets how the next typed
  text is formatted, as before.
- Over the text pane and the source pane the mouse pointer is a larger, thick black I-beam with a white outline instead of the system's
  thin one, so it can be seen over text.
- **Tests**: unit tests for removing italic and bold at the caret (also italic inside bold) and for formatting the
  word at the caret (hyphens, apostrophes, a partly italic word, the edge of a word).

## UI tweaks: bars, settings, toolbar icons (2026-12-15)

- The two bars at the top are swapped: the **PDF** bar (scan list, pages, zoom, Caret's page…) comes first, the
  **EPUB** bar (document list) second. Each starts with its name, *PDF* or *EPUB*.
- *Project settings → General* no longer has the **Text pane** section (paragraph width, where the text starts). Both
  are still set by dragging the edges of the text in the text pane, and double-clicking an edge resets it.
- The **Project settings** toolbar button is a drawn gear instead of the ⚙ character.
- The vertical toolbar's buttons are **square**: 45 × 45 px (they were 45 × 42).
- The word icons (Remove misprint mark, Add to errata list, Errata list) are square too (36 × 36), and their corner
  remark (×, +, list) hangs below the word instead of beside it. The list remark has three lines, and Remove misprint
  mark shows *the* on the mark instead of *teh*.
- *Project settings* is a fixed size: both tabs take the taller one's height, so nothing moves when the tab changes.
  It has a **×** at the top right, on the title's line, that closes it. Its list of scans has no *Show* button any
  more (the scan is chosen in the PDF bar); the shown one is still marked *Shown*.
- **Ctrl+,** opens *Project settings* (any keyboard layout: the physical key), as in most applications.
- Undo, Redo, *Single-line paragraphs*, *Show invisible characters* and *PDF: follow the caret* are drawn icons with
  heavier lines instead of the font's thin arrows and pilcrow.
- **Tests**: the text-column E2E test sets the width through the API and checks the fields are gone from the dialog; the dialog's size on both tabs, the × and Ctrl+, are checked too.

## Remove a possible-misprint mark (2026-12-15)

- **Edit → Remove misprint mark** and a toolbar button (after Bold; a word in a dashed frame, crossed out) remove the
  mark the tool that made the EPUB put around a dubious word, with the class set in *Project settings → Markup*
  (`ocrCheck` by default). With the caret in or next to a marked word, that mark goes; with a selection, every mark the
  selection touches, also across paragraphs. A bare `<span class="ocrCheck">` is unwrapped (the word stays); any other
  element only loses the class (`<i class="ocrCheck">` stays italic). The selection stays where it was.
- Shortcut: **Ctrl+M** (in the text pane; any keyboard layout).
- It is **one undo step**: Undo (Ctrl+Z, menu or toolbar) puts the mark back, Redo removes it again.
- Nothing marked at the caret or in the selection: the status bar says so and nothing changes.
- **Tests**: 7 new unit tests (core `unwrapClass`), 1 new E2E test (toolbar, Ctrl+M, Undo / Redo, Edit menu, nothing marked).

## Vertical toolbar (2026-12-15)

- A **toolbar at the right of the panes**, top to bottom: Save, Undo, Redo | Italic, Bold | Add to errata list, Errata
  list | Single-line paragraphs, Show invisible characters, Show paragraph tags, Highlight the word at the caret | PDF:
  follow the caret, PDF: reading guide | (at the bottom) Project settings. Each button does what its menu item does;
  its tooltip names the key. The switches show their state (pressed = on). Save is enabled when the document has
  unsaved changes, Undo / Redo when there is something to undo or redo.
- A click doesn't take the focus from the editor, so the caret and selection stay and the command applies to the pane
  you were working in.
- Button faces made of letters are translated (Russian: К / Ж for italic / bold, as in Russian Word).
- **View → Toolbar** shows or hides it (global, `view.toolbar` in `app-state.json`, on by default).
- **Tests**: 1 new E2E test (Italic, Undo / Redo keep the focus; a switch's state; View → Toolbar hides and shows it).

## Text column of the text pane: width and position (2026-12-14)

- In multi-line mode the text pane's paragraphs had a fixed width, which could be narrower than a printed line at the
  chosen scale. The column's width and where it starts are now **project settings**, kept in `project.json`
  (`settings.textWidth`, `settings.textLeft`):
  - **drag the left or right edge of the text** in the text pane (the pointer turns into ↔; the position and width
    are shown while dragging). Each edge moves on its own; the other stays put. A double-click on the left edge
    centres the text again, on the right edge gives the default width;
  - or type them in **Project settings → General → Text pane**: *Paragraph width* (with a *Default* button) and
    *Text starts at* (empty, or the *Centre* button: centred).
- The width is in pixels at 100 % scale and grows and shrinks with the text scale, so once the lines break as on the
  scan they keep doing so at any scale. Where the text starts is not scaled. A pane narrower than the column still
  wraps at its own width. The default is the old layout (812 px of text at any scale, centred); single-line mode
  ignores both settings.
- Project files without the settings get the defaults.
- **Tests**: the project-settings unit test covers both settings (limits, rounding, reset, stored per project); a new
  unit test for dragging an edge; 1 new E2E test (typed in the dialog, scaled with the text, each edge dragged on its
  own, double-click resets, no grips in single-line mode).

## Project settings dialog (2026-12-14)

- **Settings → Project settings…** opens a dialog with two tabs. Changes apply at once; the dialog only closes.
  - **General**: the project's name, the project file (`project.json`), the working folder (the extracted EPUB), and
    the scans with their full paths. A scan can be shown, removed (after asking) or added from there.
  - **Markup**: the elements Ctrl+I / Ctrl+B insert, and the **highlight of possible misprints**: the tool that made
    the EPUB may wrap doubtful words in `<span class="ocrCheck">…</span>`; the text pane shows them on a coloured
    background. On/off, the class (`ocrCheck` by default) and the colour (light pink by default) are per project.
- The *Italic / Bold in this project* submenus are gone from the Settings menu: those settings are in the dialog.
- `OpenedProject` carries `projectFile`, the absolute path of `project.json`. Project settings gain `ocrCheck`; older
  project files get the defaults.
- **Tests**: 2 new E2E tests (General tab: paths, scans, tabs, removing a scan; Markup tab: the highlight on/off,
  class and colour, stored in the project); the tag test now goes through the dialog.

## Project folders (2026-12-09)

- **A project is a folder you choose.** *New project…* asks for a project folder, which is created if needed; it
  holds `project.json` and the project's `backups\` and `recovery\` folders. It must be outside the EPUB folder,
  and must not hold a project already. Nothing about a project is kept in `%APPDATA%` any more. Only the app state
  (window, layout, view settings, language, recent projects) and logs stay there.
- **File → Open project…** (Ctrl+O) opens a project folder. *Open recent* and the start page list projects by folder.
- **File → Save project as…** copies the open project (with its backups and recovery drafts) to a new folder and
  goes on working there. The old folder is left as it was.
- Project files move to schema version 3 and `app-state.json` to version 2. Projects in the old place
  (`%APPDATA%\EpubProofreader\projects\`) are no longer read. The project in use was moved to its folder once, by hand.
- **Tests**: 334 unit tests (folders, *Save as*, refused folders), 40 E2E tests (1 new: *Save as*, restart into the
  copy).

## Several scans (2026-12-03)

- **A project can have several scans** of the book. The list at the left of the PDF toolbar chooses the one shown;
  **+** adds a PDF (*PDF → Add scan…*), **×** removes the one shown from the project after asking (*PDF → Remove
  scan…*); the file itself is never deleted. The scans are also listed at the top of the *PDF* menu.
- **Each scan has its own page map and its own place**: calibrating one scan doesn't change another, and switching
  back to a scan shows it where it was left. The scan shown is remembered between sessions.
- A project with no scan left opens with *Add scan…* in the PDF pane.
- **Project files** move to schema version 2 (`pdfs`, `currentPdfId`). Existing projects are read as they are: their
  PDF, view and page map become the first scan.
- **Tests**: 331 unit tests (adding, choosing, removing scans; version 1 files; the PDF menu's list), 39 E2E tests
  (1 new: add, switch, add the same file again, remove after asking, none left, restart).

## Errata list (2026-11-29)

- **Add to errata list**: select a word or a few words in the text or the source (or just put the caret in a word)
  and press **Ctrl+E**, or right-click and choose *Add to errata list* (the panes now have a context menu with Cut,
  Copy, Paste too). A dialog shows the text with a little context, the **printed page** found from the page anchor
  before it (you can change it), and the **corrected text**, prefilled with the original so you just type the fix;
  an optional note. Enter adds it.
- **Errata list** (**Ctrl+Shift+E**, *Edit → Errata list…*): every entry in book order, with *Go to* (opens the
  document and selects the text), *Edit* and *Remove*. *Copy as text* puts the whole list on the clipboard, one
  line per entry, to arrange in an errata page as you like.
- The list is kept in the project file between sessions. The EPUB is never changed by it.
- **Tests**: 327 unit tests (selection text and context, storage, book order, copying, keys, the context menu), 38 E2E
  tests (1 new: both panes, right-click, the list, edit, go to, copy, remove, restart).

## Word at the caret (2026-11-29)

- **The word at the caret is highlighted in both panes**: put the caret on a word in the text and the same word is
  highlighted there and in the source; put it on a word in the source and it is highlighted in the text too. Words
  split by markup (`w<i>or</i>d`) and character references (`caf&#233;`) are found whole; a caret inside a tag
  highlights nothing. *View → Highlight the word at the caret* switches it (on by default; kept in `app-state.json`,
  `view.highlightWord`).
- **Tests**: 312 unit tests (word finding), 37 E2E tests (1 new: both directions, inside a tag, the switch).

## Text and source size (2026-11-29)

- **Ctrl+wheel** over the text pane or the source pane makes that pane's text larger or smaller (over the PDF it
  zooms, as before). The source pane has its own size now, stored in `app-state.json` (`view.sourceScale`) and shown
  in the status bar when it is not 100 %.
- **Ctrl+= / Ctrl+- / Ctrl+0** and *View → Larger / Smaller / Actual text size* change the pane with the focus: the
  source while you type there, otherwise the text pane.

## Settings (2026-11-29)

A new *Settings* menu; the settings are kept between sessions.

- **Save automatically** (global, on by default). Off: only Ctrl+S, Ctrl+Shift+S (*File → Save all*, new) and *Save*
  in the close dialog write into the EPUB. Documents with unsaved changes are marked `*` in the document list and the
  window title, keep their drafts across document switches, and closing asks *Save / Keep for the next session /
  Discard / Cancel*. The recovery journal runs as before.
- **Italic / bold element, per project**: Ctrl+I inserts `<i>` or `<em>`, Ctrl+B `<b>` or `<strong>` (on a selection
  and as a pending mark). Existing elements of either kind are recognised as before.
- **Language** moved from *View* to *Settings*.
- Ctrl+S is now matched layout-independently in the renderer, like the other editing shortcuts.
- **Tests**: 302 unit tests, 35 E2E tests (3 new: autosave off with the `*` marks, switching documents, Ctrl+S with the
  Russian layout and the close dialog; the project's elements through the menu).

## Phase 5 — PDF viewer (2026-11-28)

The top pane shows the scanned PDF, and it can be driven from the keyboard while you keep typing in the text.

- **Viewer**: pdf.js reads the PDF in 1 MiB ranges through main (opened read-only), so the 590 MB scan is never read
  whole. Continuous scrolling; only the pages near the screen are drawn, sharp for the display's pixel density; at
  high zoom only the visible part (a tile). Pages that scroll away free their decoded data; rendered pages are kept
  within a 400 MB budget.
- **Toolbar**: page number box (type a page, Enter), previous / next, zoom − / + with the percentage, *Width* and
  *Page* fit modes, *Caret's page*, *Calibrate*, *Page map*. Ctrl+wheel zooms around the mouse; drag with the left
  or middle button to pan — the text keeps the focus.
- **Keys, from either editor**: Alt+↑ / Alt+↓ scroll one step, Alt+[ / Alt+] make the step smaller / larger (set it
  to about one printed line), Alt+PgUp / Alt+PgDn previous / next page, Alt+Home / Alt+End first / last page,
  Ctrl+Alt+= / Ctrl+Alt+- zoom, Ctrl+Alt+0 fit width, Ctrl+J the caret's page. They work with any keyboard layout;
  a new *PDF* menu lists them, with *Go to page…*, *Reading guide* and *Follow the caret*.
- **Reading guide**: a translucent band one step high at a fixed height of the pane, for keeping your place line by
  line.
- **Where you were**: page, position on it and zoom are stored in the project and come back after a restart;
  resizing the pane keeps the top edge where it was.
- **Page map**: show the PDF page of a page anchor and press *Calibrate* (the anchor is the last one before the
  caret); from then on Ctrl+J shows the printed page of the caret, on the right half of a two-page spread. Plates
  shift the pages after them: calibrate again there. The *Page map* dialog lists the rows and lets you remove one or
  switch it between single pages and spreads. With *Follow the caret* the PDF moves whenever the caret crosses a page
  anchor. The reference book needs 6 calibrations in all.
- **Tests**: 294 unit tests (page map, viewer geometry, memory budget, PDF keys), 32 E2E tests (9 new, with a
  generated PDF); opt-in benchmark `npm run bench:pdf` (results in `docs/spike-results.md` §7) and an opt-in check of
  the page map against the scan's OCR layer.

## Phase 4 — Visual editor (2026-11-28)

The text pane is editable. It edits the XHTML source through minimal changes, so markup it doesn't touch stays byte
for byte; both panes share one undo history.

- **Typing**: every input is intercepted (`beforeinput`) and turned into a core edit, applied to the source as one
  CodeMirror transaction; only the changed paragraphs are rendered again and the caret is put back. IME and dead
  keys (composition) are applied once when they finish. Anything not handled is refused with a message in the status
  bar, never passed through. Paste is plain text; copy gives the displayed text without markers.
- **Editing**: Ctrl+Z / Ctrl+Y (shared with the source pane), Ctrl+I / Ctrl+B on a selection or for the next text
  you type, Enter splits a paragraph, Backspace / Delete at its edge merges (a dialog names the attributes a merge
  would drop), Backspace next to a marker selects it first; page and `id` anchors can only be removed in the source.
- **Spaces**: the text pane never writes whitespace you can't see. A space typed before a space steps over it, a
  space at the end of a paragraph is held until text follows, and a word deleted between two spaces is retyped
  between them (`Dear ol Sir` → delete `ol` → type `an` → `Dear an Sir`). Core: `insertText(…, { at })` and
  `insertAt` on deletions (ARCHITECTURE §7.1 rule 2a).
- **While the source has errors** the text pane is read-only under the banner and resumes as soon as it parses.
- **View** (stored in `app-state.json`): single-line paragraphs (Ctrl+L), text size (Ctrl+= / Ctrl+- / Ctrl+0), show
  invisible characters (Ctrl+Shift+8), paragraph tags in the margin; the current paragraph keeps its place on screen
  when the mode or size changes.
- **Navigation and linking**: the current paragraph is highlighted in both panes; *Paragraph N / M* in the status
  bar; Ctrl+↑ / Ctrl+↓; the text caret selects the same place in the source, and the source caret shows its paragraph
  in the text pane (each direction can be switched off in *View*).
- **Menus**: new *Edit* menu; *Go* has previous / next paragraph; *View* has the view settings. Shortcuts are handled
  in the editors, so they work with any keyboard layout. All new strings in English and Russian.
- **Tests**: 257 unit tests (25 new for the input planning and shortcuts, named core tests for rule 2a) + 23 E2E
  tests (15 new, with real keyboard input); the corpus test also deletes and retypes a word in every editable block
  (198 files, 11,916 checks, byte-identical).

## Phase 3 — Source editor and save pipeline (2026-11-28)

Source editing is safe on its own; the text pane is still read-only (Phase 4).

- **Source editor**: CodeMirror 6 with XML highlighting, line numbers, search and replace (Ctrl+F), undo per
  document, and the core's diagnostics in the gutter and as underlines. Line separator `"
"` only, so LF, CRLF and
  mixed files round-trip byte for byte; `
` is hidden. A BOM is kept. No auto-closing tags (D21). The editor's
  phrases are translated.
- **Session**: every opened document keeps its editor state (draft and undo history) in memory while you switch.
  The source is re-parsed 250 ms after a change; while it has errors the text pane keeps the last valid projection
  under a banner.
- **Saving**: autosave 1.5 s after the last change, on document switch, *File → Save* (Ctrl+S) and on close; only
  valid content, never an invalid draft. Status bar: *Unsaved changes / Saving… / Saved / Invalid — not saved /
  Changed on disk / Error*.
- **Save pipeline** in main: write guard (XHTML manifest items inside the EPUB, by real path), well-formedness check,
  external-change check by SHA-256 with *Reload / Overwrite / Save my version as a copy*, the original backed up once
  per project, the last 10 replaced versions kept, temp file + fsync + rename with retry on locked files, stray
  `.*.epw-tmp` files removed on open. Backups live in `%APPDATA%\EpubProofreaderackups\<project>\`.
- **Recovery journal**: unsaved drafts are snapshotted every 2 s to `recovery\<project>\`. On open, leftover drafts
  are offered one by one with a diff against the file on disk (restore / discard). Closing, quitting or switching
  projects saves what it can and asks *keep for the next session / discard / cancel* about the rest (D20).
- **Fix**: a mistake in the *New project* dialog no longer closes the open project.
- **Tests**: 229 unit tests (save pipeline in temp folders, session with fake timers, line diff) + 8 E2E tests
  (5 new: autosave, write guard, kill → recovery, external change, close dialog).

## Phase 2 — Shell, projects, EPUB navigation (2026-11-28)

The app runs: `npm run build` then `npm start` (or `npm run dev`).

- **Window**: three vertical panes (PDF placeholder, text, source) with two splitters, draggable or moved with ↑/↓
  when focused. Window bounds and pane sizes are kept between sessions.
- **Projects**: *New project* (name, scanned PDF, extracted EPUB folder; checked before it is stored), recent projects
  on the start screen and in *File → Open recent*, the last project reopens on start, *Close project*.
- **Navigation**: document list in spine order (TOC title + file name; non-linear items marked), previous/next buttons,
  Ctrl+PgUp / Ctrl+PgDn. The current document is remembered per project.
- **Read-only panes**: the text pane renders the projection (paragraphs, italics, bold, links, page markers `⟨30⟩`,
  `↵` for `br`, image placeholders; read-only blocks are greyed with the reason as a tooltip). The source pane shows
  the exact file with line numbers. Not well-formed documents show their errors. Status bar: paragraph and page-anchor
  counts, errors and warnings, the first diagnostic.
- **State files**: `%APPDATA%\EpubProofreader\app-state.json` and `projects\<id>.json`, atomic writes (temp + fsync
  + rename with retry), debounced 1 s, schema version, corrupt files moved aside.
- **Logging**: `%APPDATA%\EpubProofreader\logs\main.log` (*Help → Open log folder*).
- **Localization**: English and Russian, switched in *View → Language* without a restart (menu, window title,
  dialogs and all panes). Typed catalogs in `src/shared/i18n/`, own formatter with `Intl.PluralRules`, a pseudo-locale
  in development builds. Core refusals, read-only reasons and diagnostics now carry a stable `code` + `params`
  (`src/core/messages.ts`); the UI translates them.
- **Tooling**: electron-vite, React for the chrome, oxlint (`npm run lint`), `npm run check` (types + lint + tests),
  `npm run test:e2e` (Playwright smoke test against the built app).
- **Tests**: 193 unit tests (core, main-process store and projects in temp folders, catalogs, menu, no literal UI
  strings) + 3 E2E tests.

## Phase 1 — `core` library (2026-11-28)

Pure TypeScript in `src/core/` (no DOM, no Node), tested with Vitest and fast-check. No UI yet.

- **XML parser** with exact source ranges for every element, tag, attribute, text segment, entity, comment and PI.
  saxes decides well-formedness and gives line/column errors; undefined entities such as `&nbsp;` get a specific hint.
- **EPUB package**: `container.xml` → OPF → manifest, spine (`linear`), chapter titles from the nav document, NCX as
  fallback. The writable set is the XHTML manifest items.
- **Projection**: paragraph-like blocks, read-only fragments for mixed content, inline display units with offset maps,
  whitespace collapsing, atomic markers for page anchors (`<a id="page30"/>`, `epub:type="pagebreak"`), id anchors,
  `br` and images.
- **Logical positions** that survive re-parsing (by block id, then index) and map to and from source offsets.
- **Edit operations**: insert, replace, delete (char/word, with empty-element cleanup), bold/italic toggle (including
  pending marks), paste as plain text, split and merge paragraphs. Each returns minimal source splices plus the new
  caret, or a refusal with a reason.
- **Lint**: empty inline formatting elements, undefined named entities, page anchors out of order or duplicated.
- **Tests**: 139 — one named test per editing rule, the draft's 15 cases on fixtures from the reference book,
  property tests, and an opt-in corpus test (`EPW_CORPUS=<epub dir> npm run test:corpus`) that is byte-identical over
  all 198 files of the reference book.

## Phase 0 — Spike

See [`docs/spike-results.md`](docs/spike-results.md).
