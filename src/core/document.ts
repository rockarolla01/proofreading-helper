import type { Diagnostic } from './types.js';
import type { EditContext } from './edit/common.js';
import { project } from './projection/project.js';
import type { ProjectionOptions } from './projection/types.js';
import { lintEmptyInline, lintEntities } from './xhtml/lint.js';
import { parseXml } from './xhtml/parse.js';

export type OpenDocument =
  | { valid: true; context: EditContext; diagnostics: Diagnostic[] }
  /** Not well-formed: show the errors, keep the last valid projection (§3.2). */
  | { valid: false; diagnostics: Diagnostic[] };

/** Parse, project and lint one content document. */
export function openDocument(href: string, source: string, projectionOptions?: ProjectionOptions): OpenDocument {
  const entities = lintEntities(source);
  const parsed = parseXml(source);
  if (!parsed.ok) {
    // An undefined entity is reported once, by the lint (it lists all of them); keep the parser's other errors.
    const errors = parsed.errors.filter((e) => !(entities.length > 0 && /^Undefined entity/.test(e.message)));
    return { valid: false, diagnostics: [...errors, ...entities] };
  }
  const context: EditContext = { href, source, projection: project(parsed.doc, projectionOptions) };
  if (projectionOptions) context.projectionOptions = projectionOptions;
  return { valid: true, context, diagnostics: [...lintEmptyInline(parsed.doc), ...entities] };
}
