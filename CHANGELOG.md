# Changelog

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
