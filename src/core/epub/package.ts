import { parseXml } from '../xhtml/parse.js';
import { attr, attrNS, childElements, OPS_NS, textContent, walkElements, type XElement } from '../xhtml/tree.js';
import { resolveHref } from './path.js';

export interface ManifestItem {
  id: string;
  /** Path relative to the EPUB root. */
  path: string;
  mediaType: string;
  properties: string[];
}

export interface SpineItem {
  idref: string;
  path: string;
  mediaType: string;
  linear: boolean;
  /** From the nav document or the NCX; undefined if the file has no TOC entry. */
  title?: string;
}

export interface EpubPackage {
  /** Path of the OPF relative to the EPUB root. */
  opfPath: string;
  title?: string;
  manifest: ManifestItem[];
  spine: SpineItem[];
  navPath?: string;
  ncxPath?: string;
  /** Content documents the app may write (manifest items with media type application/xhtml+xml). */
  xhtmlPaths: string[];
}

/** Reads a text file by its path relative to the EPUB root. Supplied by the caller (the core has no file system). */
export type ReadText = (path: string) => Promise<string>;

export class EpubError extends Error {}

export const XHTML_MEDIA_TYPE = 'application/xhtml+xml';
const NCX_MEDIA_TYPE = 'application/x-dtbncx+xml';

/** container.xml → OPF → manifest and spine, with titles from the nav document (or NCX). */
export async function loadPackage(read: ReadText): Promise<EpubPackage> {
  const container = parseOrThrow(await read('META-INF/container.xml'), 'META-INF/container.xml');
  const rootfile = [...walkElements(container)].find((e) => e.local === 'rootfile' && attr(e, 'media-type') !== 'application/pdf');
  const opfPath = rootfile && attr(rootfile, 'full-path');
  if (!opfPath) throw new EpubError('META-INF/container.xml has no rootfile');
  const pkg = parsePackage(await read(opfPath), opfPath);

  let titles = new Map<string, string>();
  try {
    if (pkg.navPath) titles = navTitles(await read(pkg.navPath), pkg.navPath);
    if (titles.size === 0 && pkg.ncxPath) titles = ncxTitles(await read(pkg.ncxPath), pkg.ncxPath);
  } catch {
    // A broken nav/NCX only costs the titles.
  }
  for (const s of pkg.spine) {
    const t = titles.get(s.path);
    if (t !== undefined) s.title = t;
  }
  return pkg;
}

function parseOrThrow(source: string, path: string): XElement {
  const r = parseXml(source);
  if (!r.ok) throw new EpubError(`${path}: ${r.errors[0]!.message} (line ${r.errors[0]!.line})`);
  return r.doc.root;
}

export function parsePackage(source: string, opfPath: string): EpubPackage {
  const root = parseOrThrow(source, opfPath);
  const find = (local: string) => childElements(root).find((e) => e.local === local);
  const metadata = find('metadata');
  const manifestEl = find('manifest');
  const spineEl = find('spine');
  if (!manifestEl || !spineEl) throw new EpubError(`${opfPath}: no manifest or spine`);

  const manifest: ManifestItem[] = childElements(manifestEl)
    .filter((e) => e.local === 'item')
    .map((e) => ({
      id: attr(e, 'id') ?? '',
      path: resolveHref(opfPath, attr(e, 'href') ?? '').path,
      mediaType: attr(e, 'media-type') ?? '',
      properties: (attr(e, 'properties') ?? '').split(/\s+/).filter(Boolean),
    }));
  const byId = new Map(manifest.map((m) => [m.id, m]));
  const spine: SpineItem[] = [];
  for (const ref of childElements(spineEl).filter((e) => e.local === 'itemref')) {
    const idref = attr(ref, 'idref') ?? '';
    const item = byId.get(idref);
    if (!item) continue;
    spine.push({ idref, path: item.path, mediaType: item.mediaType, linear: attr(ref, 'linear') !== 'no' });
  }
  const pkg: EpubPackage = {
    opfPath,
    manifest,
    spine,
    xhtmlPaths: manifest.filter((m) => m.mediaType === XHTML_MEDIA_TYPE).map((m) => m.path),
  };
  const title = metadata && childElements(metadata).find((e) => e.local === 'title');
  if (title) pkg.title = textContent(title).trim();
  const nav = manifest.find((m) => m.properties.includes('nav'));
  if (nav) pkg.navPath = nav.path;
  const tocId = attr(spineEl, 'toc');
  const ncx = (tocId ? byId.get(tocId) : undefined) ?? manifest.find((m) => m.mediaType === NCX_MEDIA_TYPE);
  if (ncx) pkg.ncxPath = ncx.path;
  return pkg;
}

/** File path → title of its first entry in the EPUB 3 nav document's `toc` nav. */
export function navTitles(source: string, navPath: string): Map<string, string> {
  const root = parseOrThrow(source, navPath);
  const navs = [...walkElements(root)].filter((e) => e.local === 'nav');
  const toc = navs.find((n) => (attrNS(n, OPS_NS, 'type') ?? '').split(/\s+/).includes('toc')) ?? navs[0];
  const out = new Map<string, string>();
  if (!toc) return out;
  for (const a of walkElements(toc)) {
    if (a.local !== 'a') continue;
    const href = attr(a, 'href');
    if (!href) continue;
    const { path } = resolveHref(navPath, href);
    const label = textContent(a).replace(/\s+/g, ' ').trim();
    if (label && !out.has(path)) out.set(path, label);
  }
  return out;
}

/** File path → title of its first navPoint in an EPUB 2 NCX. */
export function ncxTitles(source: string, ncxPath: string): Map<string, string> {
  const root = parseOrThrow(source, ncxPath);
  const out = new Map<string, string>();
  for (const np of walkElements(root)) {
    if (np.local !== 'navPoint') continue;
    const content = childElements(np).find((e) => e.local === 'content');
    const label = childElements(np).find((e) => e.local === 'navLabel');
    const src = content && attr(content, 'src');
    if (!src || !label) continue;
    const { path } = resolveHref(ncxPath, src);
    const text = textContent(label).replace(/\s+/g, ' ').trim();
    if (text && !out.has(path)) out.set(path, text);
  }
  return out;
}

/** The `<title>` of a content document, as a fallback label. */
export function documentTitle(source: string): string | undefined {
  const r = parseXml(source);
  if (!r.ok) return undefined;
  const t = [...walkElements(r.doc.root)].find((e) => e.local === 'title');
  return t ? textContent(t).replace(/\s+/g, ' ').trim() || undefined : undefined;
}
