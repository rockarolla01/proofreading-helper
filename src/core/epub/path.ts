/** POSIX-style paths inside the EPUB, relative to its root (`OEBPS/Text/Section0001.xhtml`). */

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Resolve an href (URL-encoded, possibly with a fragment) against the directory of `base`. */
export function resolveHref(baseFile: string, href: string): { path: string; fragment?: string } {
  const hash = href.indexOf('#');
  const raw = hash < 0 ? href : href.slice(0, hash);
  const fragment = hash < 0 ? undefined : decode(href.slice(hash + 1));
  const path = raw === '' ? baseFile : normalize(joinPath(dirname(baseFile), decode(raw)));
  return fragment === undefined ? { path } : { path, fragment };
}

export function joinPath(dir: string, rel: string): string {
  if (rel.startsWith('/')) return rel.slice(1);
  return dir === '' ? rel : `${dir}/${rel}`;
}

export function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
