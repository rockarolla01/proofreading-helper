import { useEffect, useState } from 'react';
import { openDocument, type OpenDocument } from '../../core/document.js';
import type { AppError, LoadedDocument } from '../../shared/ipc.js';
import { api, logError } from '../shell/api.js';

export type DocumentState =
  | { status: 'loading'; href: string }
  | { status: 'error'; href: string; error: AppError }
  | { status: 'ready'; href: string; loaded: LoadedDocument; doc: OpenDocument };

/** Load a document from main and parse/project it with the core. Read-only in Phase 2. */
export function useDocument(href: string): DocumentState {
  const [result, setResult] = useState<Exclude<DocumentState, { status: 'loading' }> | null>(null);
  useEffect(() => {
    let alive = true;
    api.readDocument(href).then(
      (r) => {
        if (!alive) return;
        if (!r.ok) setResult({ status: 'error', href, error: r.error });
        else setResult({ status: 'ready', href, loaded: r.value, doc: openDocument(href, r.value.content) });
      },
      (e: unknown) => {
        logError(`read ${href}`, e);
        if (alive) setResult({ status: 'error', href, error: { code: 'unknown', params: { detail: String(e) } } });
      },
    );
    return () => {
      alive = false;
    };
  }, [href]);
  // A result for another document means this one is still loading.
  return result && result.href === href ? result : { status: 'loading', href };
}
