/**
 * Opt-in corpus test over a real extracted EPUB: `EPW_CORPUS=<epub dir> npm run test:corpus`.
 * Without EPW_CORPUS it runs over the fixtures only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { lintPageAnchors, loadPackage, openDocument, type DocumentAnchors } from '../../src/core/index.js';
import { FIXTURE_DIR } from '../helpers.js';
import { checkDocument, type CorpusFailure } from './check.js';

const corpus = process.env.EPW_CORPUS;

describe('corpus round-trip: fixtures', () => {
  const dir = join(FIXTURE_DIR, 'xhtml');
  for (const f of readdirSync(dir)) {
    test(f, () => {
      // The retype check samples every 5th block here; the full corpus run checks all of them.
      const r = checkDocument(f, readFileSync(join(dir, f), 'utf8'), 5);
      expect(r.failures).toEqual([]);
    });
  }
});

describe.runIf(corpus)('corpus round-trip: EPW_CORPUS', () => {
  test('every XHTML file of the book', async () => {
    const root = corpus!;
    const pkg = await loadPackage((p) => readFile(join(root, p), 'utf8'));
    const failures: CorpusFailure[] = [];
    let blocks = 0;
    let edits = 0;
    const anchors: DocumentAnchors[] = [];
    for (const path of pkg.xhtmlPaths) {
      const source = await readFile(join(root, path), 'utf8');
      const r = checkDocument(path, source);
      failures.push(...r.failures);
      blocks += r.blocks;
      edits += r.edits;
      const d = openDocument(path, source);
      if (d.valid) anchors.push({ href: path, source, anchors: d.context.projection.pageAnchors });
    }
    const pageLint = lintPageAnchors(
      pkg.spine.flatMap((s) => anchors.filter((a) => a.href === s.path)),
    );
    console.log(
      `corpus: ${pkg.xhtmlPaths.length} files, ${blocks} blocks, ${edits} insert+delete and delete-word+retype checks, ` +
        `${anchors.reduce((n, a) => n + a.anchors.length, 0)} page anchors, ${pageLint.length} page-anchor warnings`,
    );
    for (const w of pageLint.slice(0, 20)) console.log(`  ${w.href}:${w.line}: ${w.message}`);
    expect(failures.slice(0, 20)).toEqual([]);
  }, 600_000);
});
