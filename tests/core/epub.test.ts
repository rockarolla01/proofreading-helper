import { readFile } from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { loadPackage, ncxTitles, documentTitle, resolveHref, normalize } from '../../src/core/index.js';
import { FIXTURE_DIR, fixture } from '../helpers.js';

const read = (p: string) => readFile(FIXTURE_DIR + 'mini-epub/' + p, 'utf8');

describe('EPUB package', () => {
  test('container.xml → OPF → manifest and spine', async () => {
    const pkg = await loadPackage(read);
    expect(pkg.opfPath).toBe('OEBPS/content.opf');
    expect(pkg.title).toBe('Selected Letters I, 1911-1924');
    expect(pkg.spine.map((s) => s.path)).toEqual([
      'OEBPS/Text/cover.xhtml',
      'OEBPS/Text/Section0001.xhtml',
      'OEBPS/Text/Section0002.xhtml',
      'OEBPS/Text/Section0019.xhtml', // href was URL-encoded (Section%30019.xhtml)
      'OEBPS/Text/nav.xhtml',
    ]);
    expect(pkg.spine.map((s) => s.linear)).toEqual([true, true, true, true, false]);
    expect(pkg.navPath).toBe('OEBPS/Text/nav.xhtml');
    expect(pkg.ncxPath).toBe('OEBPS/ncx/toc.ncx');
  });

  test('writable set is the XHTML manifest items only', async () => {
    const pkg = await loadPackage(read);
    expect(pkg.xhtmlPaths).toHaveLength(5);
    expect(pkg.xhtmlPaths.every((p) => p.endsWith('.xhtml'))).toBe(true);
    expect(pkg.manifest.find((m) => m.mediaType === 'image/jpeg')!.properties).toEqual(['cover-image']);
  });

  test('titles come from the nav document (whitespace normalised, fragment ignored)', async () => {
    const pkg = await loadPackage(read);
    const titles = Object.fromEntries(pkg.spine.map((s) => [s.path.split('/').pop(), s.title]));
    expect(titles['Section0001.xhtml']).toBe('1. TO SARAH PHILLIPS LOVECRAFT');
    expect(titles['Section0019.xhtml']).toBe('19. TO RHEINHART KLEINER');
    // Landmarks are not the toc nav.
    expect(titles['cover.xhtml']).toBeUndefined();
  });

  test('NCX titles (fallback for EPUB 2)', async () => {
    const t = ncxTitles(await read('OEBPS/ncx/toc.ncx'), 'OEBPS/ncx/toc.ncx');
    expect(t.get('OEBPS/Text/Section0002.xhtml')).toBe('2. TO MAURICE W. MOE (NCX)');
  });

  test('falls back to NCX when there is no nav document', async () => {
    const opf = (await read('OEBPS/content.opf')).replace(' properties="nav"', '');
    const pkg = await loadPackage((p) => (p === 'OEBPS/content.opf' ? Promise.resolve(opf) : read(p)));
    expect(pkg.navPath).toBeUndefined();
    expect(pkg.spine[1]!.title).toBe('1. TO SARAH PHILLIPS LOVECRAFT (NCX)');
  });

  test('missing rootfile is an error', async () => {
    await expect(loadPackage(async () => '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"/>')).rejects.toThrow(/rootfile/);
  });

  test('document title fallback', () => {
    expect(documentTitle(fixture('xhtml/Section0019.xhtml'))).toBe('19. TO RHEINHART KLEINER');
  });

  test('path helpers', () => {
    expect(resolveHref('OEBPS/Text/a.xhtml', '../Images/x%20y.jpg#f')).toEqual({ path: 'OEBPS/Images/x y.jpg', fragment: 'f' });
    expect(resolveHref('OEBPS/Text/a.xhtml', '#n')).toEqual({ path: 'OEBPS/Text/a.xhtml', fragment: 'n' });
    expect(normalize('a/./b/../c')).toBe('a/c');
  });
});
