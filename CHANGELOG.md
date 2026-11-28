# Changelog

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
