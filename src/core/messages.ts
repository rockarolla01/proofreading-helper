/**
 * Stable message codes of the core (ARCHITECTURE §4.1). The core stays language-neutral: refusals, read-only
 * reasons, confirmations and diagnostics carry a `code` and `params`. The UI shows the catalog entry
 * `core.<code>`; the English text here is only for logs and tests.
 */
export const CORE_MESSAGES = {
  // Edit refusals (§7).
  'edit/no-block': 'no paragraph here',
  'edit/cross-block': 'cross-paragraph edit — use merge or the source editor',
  'edit/start-of-document': 'start of document',
  'edit/end-of-document': 'end of document',
  'edit/nothing-selected': 'nothing selected',
  'edit/anchor': 'anchor — edit in source',
  'edit/nothing-to-delete': 'nothing to delete — markers are kept',
  'edit/nothing-to-insert': 'nothing to insert',
  'edit/nothing-to-format': 'nothing to format',
  'edit/nested-mark': 'nested {mark} — edit in source',
  'edit/mark-has-id': '{mark} element has an id — edit in source',
  'edit/empty-link': 'would leave an empty link — edit in source',
  'edit/empty-id-element': 'would leave an empty <{element} id> — edit in source',
  'edit/multi-paragraph-paste': 'multi-paragraph paste — use the source editor',
  'edit/split-selection': 'selection — collapse it before splitting',
  'edit/unsplittable': "can't split <{tag}> — use the source editor",
  'edit/empty-paragraph': 'empty paragraph — use the source editor',
  'edit/no-merge-target': 'no paragraph to merge with',
  'edit/merge-different': 'different kinds of paragraphs — use the source editor',
  'edit/merge-not-adjacent': 'paragraphs are not adjacent — use the source editor',
  'edit/no-misprint': 'no possible misprint (class {className}) here',
  // Confirmations.
  'confirm/merge-drops': 'Merging drops {attributes} from the second paragraph.',
  // Read-only blocks (§5.1).
  'readonly/generic': 'read-only — edit in source',
  'readonly/pre': 'preformatted text — edit in source',
  'readonly/nested-blocks': 'nested blocks — edit in source',
  'readonly/mixed': 'text mixed with blocks — edit in source',
  'readonly/outside-paragraph': 'outside a paragraph — edit in source',
  'readonly/cdata': 'CDATA section — edit in source',
  // Diagnostics (§3.2, §7.8).
  'xml/not-well-formed': '{detail}',
  'xml/undefined-entity':
    'Undefined entity &{name}; — XHTML without a DTD only knows &amp; &lt; &gt; &quot; &apos;; use a character reference such as &#160;',
  'lint/empty-inline': 'Empty <{element}> element',
  'lint/whitespace-inline': 'Whitespace-only <{element}> element',
  'lint/undefined-entity': 'Undefined entity &{name}; — use a character reference (for example &#160; instead of &nbsp;)',
  'lint/page-duplicate': 'Page {label} already has an anchor (in {otherHref})',
  'lint/page-order': 'Page {label} comes after page {previous}',
} as const;

export type CoreCode = keyof typeof CORE_MESSAGES;
export type CoreParams = Record<string, string | number>;

/** The English text of a core message (for logs and tests). Unknown placeholders are left as they are. */
export function coreMessage(code: CoreCode, params: CoreParams = {}): string {
  return CORE_MESSAGES[code].replace(/\{(\w+)\}/g, (m, name: string) => (name in params ? String(params[name]) : m));
}
