# EPUB Proofreading Workbench

A Windows desktop tool for proofreading an OCR-produced EPUB against its scanned PDF. Design:
[`ARCHITECTURE.md`](ARCHITECTURE.md); phases: [`PLAN.md`](PLAN.md); changes: [`CHANGELOG.md`](CHANGELOG.md).

## Setup

Requires Node.js (developed with Node 26) and npm.

```sh
npm install
```

## Unit tests

```sh
npm test              # all unit tests, once
npm run test:watch    # re-run on every change
npm run typecheck     # TypeScript type check (no output = OK)
```

The unit tests live in `tests/core/`. Their fixtures in `tests/fixtures/` are chapters copied from the reference book
plus a trimmed mini EPUB. `npm test` also runs the property tests (400 random edit sequences). For a heavier run, set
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
source. It is opt-in, because it takes about 80 s on the reference book.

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
