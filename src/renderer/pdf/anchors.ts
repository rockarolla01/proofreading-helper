import { anchorBefore, type PageAnchor } from '../../core/index.js';
import type { DocumentEntry } from '../../shared/ipc.js';

/**
 * The printed page of a caret (ARCHITECTURE §9): the last page anchor before it in its document, else the
 * last anchor of the nearest earlier document in spine order (a chapter often starts mid-page). Earlier
 * documents are read only when needed, through `anchorsOf`.
 */
export async function pageAnchorAt(
  documents: readonly DocumentEntry[],
  href: string,
  sourceOffset: number,
  anchorsOf: (href: string) => Promise<readonly PageAnchor[] | null>,
): Promise<{ label: string; href: string; id?: string } | null> {
  const here = await anchorsOf(href);
  const a = here ? anchorBefore(here, sourceOffset) : null;
  if (a) return withId({ label: a.label, href }, a.id);
  for (let i = documents.findIndex((d) => d.href === href) - 1; i >= 0; i--) {
    const h = documents[i]!.href;
    const last = (await anchorsOf(h))?.at(-1);
    if (last) return withId({ label: last.label, href: h }, last.id);
  }
  return null;
}

const withId = (a: { label: string; href: string }, id: string | undefined) => (id === undefined ? a : { ...a, id });
