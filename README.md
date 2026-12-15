# EPUB Proofreading Workbench

**#vibeCoded**

A Windows desktop tool for proofreading an OCR-produced EPUB against its scanned PDF. Design:
[`ARCHITECTURE.md`](ARCHITECTURE.md); phases: [`PLAN.md`](PLAN.md); changes: [`CHANGELOG.md`](CHANGELOG.md).

## Setup

Requires Node.js (developed with Node 26) and npm.

```sh
npm install
```

## Run the app

```sh
npm run dev           # development: hot reload, View → Developer tools, the pseudo-locale in Settings → Language
npm run build         # build into out/
npm start             # run the built app
```

The first start shows *No project open*. *New project…* asks for a name, the scanned PDF, the **extracted** EPUB
folder (the one that contains `META-INF/container.xml`) and a **project folder**. For the reference book that is
`..\lovecraft-selected-letters-epub\lovecraft-selected-letters-1\src` with a PDF from `pdf_source\`.

The project folder holds `project.json` (the scans, page maps, errata list, settings and where you were) with the
backups and recovery drafts; it must be outside the EPUB folder. *File → Open project…* (Ctrl+O) opens a project
folder, *File → Open recent* the last ten. *File → Save project as…* copies the open project to a new folder and goes
on there; the old folder is left as it was.

A project can hold several scans of the book (another edition, the plates scanned apart). The list at the left of
the PDF toolbar chooses the one shown; **+** adds a scan, **×** removes the one shown from the project (the file is
never deleted). The *PDF* menu has the same. Each scan keeps its own place and its own page map.

Both the text pane (middle) and the source pane (bottom) are editable. They edit the same text: the text pane turns
each keystroke into a minimal change of the XHTML source, so markup it doesn't touch stays byte for byte, and the two
panes share one undo history. Edits are saved automatically 1.5 s after you stop typing, when you switch documents,
on *File → Save* (Ctrl+S) and on close. A document with XML errors is never written into the EPUB: its draft is kept
in memory and in the recovery journal, and offered again after a crash; the text pane pauses editing until the
errors are fixed in the source.

Keys in the text pane:

| Keys | Action |
|---|---|
| Ctrl+Z / Ctrl+Y | Undo / redo (shared with the source pane) |
| Ctrl+I / Ctrl+B | Italic / bold on the selection; with no selection, for the next text you type |
| Ctrl+M | Remove the possible-misprint mark at the caret or in the selection |
| Enter | Split the paragraph |
| Backspace at the start / Delete at the end of a paragraph | Merge with the previous / next one (asks if attributes would be dropped) |
| Backspace / Delete next to a marker | Select the marker; again to delete it (page anchors and `id` anchors only in the source) |
| Ctrl+↑ / Ctrl+↓ | Previous / next paragraph |
| Ctrl+L | Single-line / multi-line paragraphs |
| Ctrl+= / Ctrl+- / Ctrl+0 | Larger / smaller / normal text in the pane with the focus (text or source) |
| Ctrl+wheel | Larger / smaller text in the pane under the mouse (text, source; zooms the PDF) |
| Ctrl+Shift+8 | Show invisible characters (NBSP, soft hyphen, zero-width) |
| Ctrl+PgUp / Ctrl+PgDn | Previous / next document |

Shortcuts work with any keyboard layout (Ctrl+Z is the same key with the Russian layout).

The **vertical toolbar** at the right of the panes (*View → Toolbar*, shown by default) has the commands used most:
Save, Undo, Redo; Italic, Bold, *Remove the possible-misprint mark*; *Add to errata list*, *Errata list*; the switches *Single-line paragraphs*, *Show
invisible characters*, *Show paragraph tags*, *Highlight the word at the caret*, the PDF's *Follow the caret* and
*Reading guide*; and *Project settings* (Ctrl+,) at the bottom. A pressed switch is on. Clicking a button leaves the caret
and the selection where they were, so Italic or *Add to errata list* apply to what you selected.

*Settings* menu:

- **Save automatically** (for all projects, on by default). Off: nothing is written into the EPUB until you press
  Ctrl+S (this document) or Ctrl+Shift+S (*File → Save all*). Documents with unsaved changes are marked `*` in the
  document list and in the window title; their drafts stay when you switch documents, and closing asks whether to
  save them. The recovery journal still protects them against a crash.
- **Italic (Ctrl+I) / Bold (Ctrl+B) in this project**: whether new italic text gets `<i>` or `<em>`, bold `<b>` or
  `<strong>` (stored with the project, `<i>` / `<b>` for a new one). Existing `<i>`, `<em>`, `<b>` and `<strong>`
  all count as italic or bold either way, so Ctrl+I still removes an `<em>`.
- **Language**. *View* also has paragraph
tags in the margin, the two caret-linking switches (text caret → source, source caret → text) and *Highlight the
word at the caret*: the word under the caret of either pane is highlighted in both the text and the source.

Backups (`backups\originals`, `history`, `copies`) and the recovery journal live in the project folder; app state
(window, layout, view settings, recent projects) and logs in `%APPDATA%\EpubProofreader\`. The only files written
into the EPUB folder are the XHTML documents you edit (through a short-lived `.<name>.epw-tmp` file next to each).

## Checks

```sh
npm run check         # type check + lint + unit tests (run this before committing)
npm run lint          # oxlint
npm run test:e2e      # builds, then drives the real app with Playwright (an off-screen window, about 30 s)
```

## Unit tests

```sh
npm test              # all unit tests, once
npm run test:watch    # re-run on every change
npm run typecheck     # TypeScript type check: node, renderer and e2e configs (no output = OK)
```

The unit tests live in `tests/core/` (the editing core), `tests/main/` (state files and projects, in temp folders),
`tests/renderer/` (the session layer, and how the text pane turns keys into edits) and `tests/shared/` (message
catalogs, the menu, no literal UI strings). Their fixtures in `tests/fixtures/` are chapters
copied from the reference book plus a trimmed mini EPUB. `npm test` also runs the property tests (400 random edit sequences). For a heavier run, set
`EPW_PROP_RUNS`:

```powershell
$env:EPW_PROP_RUNS = 5000; npx vitest run tests/core/property.test.ts; Remove-Item Env:EPW_PROP_RUNS
```

```sh
EPW_PROP_RUNS=5000 npx vitest run tests/core/property.test.ts     # Git Bash
```

When a property test fails, fast-check prints a shrunk `Counterexample` (a list of edit operations) and a `seed`.

## Corpus test

The corpus test runs over every XHTML file of a real book (an extracted EPUB directory, the folder that contains
`META-INF/`). For each file it checks that opening it leaves the source unchanged. For every editable paragraph it
also checks that typing one character at the start, middle and end, then deleting it, gives back byte-identical
source, and that deleting a word with Ctrl+Backspace and typing it again key by key does too. It is opt-in, because
it takes about two minutes on the reference book.

PowerShell:

```powershell
$env:EPW_CORPUS = "..\lovecraft-selected-letters-epub\lovecraft-selected-letters-1\src"
npm run test:corpus
Remove-Item Env:EPW_CORPUS
```

Git Bash:

```sh
EPW_CORPUS=../lovecraft-selected-letters-epub/lovecraft-selected-letters-1/src npm run test:corpus
```

The summary line looks like this (to see it, add `-- --silent=false`):

```
corpus: 198 files, 3474 blocks, 10154 insert+delete checks, 387 page anchors, 0 page-anchor warnings
```

The test fails with the first 20 problems (file, block, offset and what went wrong). Without `EPW_CORPUS`,
`npm run test:corpus` checks only the fixture files and skips the book test.
