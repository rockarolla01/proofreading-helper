import type { Message } from './types.js';

/**
 * English: the source language. It defines the keys; every other catalog is typed against it (ARCHITECTURE §4.1).
 * `&` in menu labels marks the access key (Windows); it is removed elsewhere.
 */
export const en = {
  'app.name': 'EPUB Proofreader',
  'window.title': '{project} — {app}',
  'window.titleDocument': '{document} — {project} — {app}',

  // Native menu (main process).
  'menu.file': '&File',
  'menu.file.newProject': '&New project…',
  'menu.file.openRecent': 'Open &recent',
  'menu.file.noRecent': 'No recent projects',
  'menu.file.closeProject': '&Close project',
  'menu.file.exit': 'E&xit',
  'menu.go': '&Go',
  'menu.go.nextDocument': '&Next document',
  'menu.go.previousDocument': '&Previous document',
  'menu.view': '&View',
  'menu.view.language': '&Language',
  'menu.view.languageSystem': '&System default',
  'menu.view.reload': '&Reload window',
  'menu.view.devTools': '&Developer tools',
  'menu.help': '&Help',
  'menu.help.openLogs': 'Open &log folder',
  'menu.help.about': '&About EPUB Proofreader',

  // Native dialogs (main process).
  'dialog.ok': 'OK',
  'dialog.cancel': 'Cancel',
  'dialog.about.message': '{app} {version}',
  'dialog.about.detail': 'Proofreading an OCR-produced EPUB against its scanned PDF.',
  'dialog.choosePdf.title': 'Choose the scanned PDF',
  'dialog.choosePdf.filter': 'PDF documents',
  'dialog.chooseEpub.title': 'Choose the extracted EPUB folder',
  'dialog.error.title': 'Something went wrong',

  // Errors reported by the main process (code → message).
  'error.project/name-required': 'Enter a name for the project.',
  'error.project/pdf-missing': 'The PDF file was not found: {path}',
  'error.project/not-pdf': 'This is not a PDF file: {path}',
  'error.project/epub-missing': 'The EPUB folder was not found: {path}',
  'error.project/not-epub': 'This folder is not an extracted EPUB (META-INF/container.xml is missing): {path}',
  'error.project/epub-invalid': 'The EPUB package could not be read: {detail}',
  'error.project/no-documents': 'The EPUB has no XHTML documents in its spine.',
  'error.project/not-found': 'The project no longer exists.',
  'error.project/no-project': 'No project is open.',
  'error.document/not-in-book': 'This document is not part of the book: {href}',
  'error.document/read-failed': 'Could not read {href}: {detail}',
  'error.document/not-utf8': '{href} is not valid UTF-8.',
  'error.io': 'File error: {detail}',
  'error.unknown': 'Unexpected error: {detail}',

  // Start screen.
  'welcome.title': 'No project open',
  'welcome.intro': 'A project pairs a scanned PDF with the extracted EPUB folder made from it.',
  'welcome.newProject': 'New project…',
  'welcome.recent': 'Recent projects',
  'welcome.noRecent': 'No recent projects yet.',
  'welcome.remove': 'Remove from the list',
  'welcome.removeNamed': 'Remove {name} from the list',
  'welcome.opening': 'Opening {name}…',

  // New-project dialog.
  'newProject.title': 'New project',
  'newProject.name': 'Name',
  'newProject.pdf': 'Scanned PDF',
  'newProject.epub': 'EPUB folder',
  'newProject.choose': 'Choose…',
  'newProject.notChosen': 'Not chosen',
  'newProject.hint': 'The EPUB must be extracted into a folder that contains META-INF/container.xml.',
  'newProject.create': 'Create',
  'newProject.creating': 'Opening…',

  // Toolbar and document list.
  'toolbar.document': 'Document',
  'toolbar.previousDocument': 'Previous document',
  'toolbar.nextDocument': 'Next document',
  'toolbar.documentPosition': '{index} / {count}',
  'documentList.entry': '{title} — {file}',
  'documentList.nonLinear': '{entry} (outside the reading order)',

  // Panes.
  'pane.pdf': 'PDF',
  'pane.visual': 'Text',
  'pane.source': 'Source',
  'pane.resize': 'Resize panes',
  'pane.pdf.notYet': 'The PDF viewer is not available yet.',
  'pane.loading': 'Loading…',
  'visual.empty': 'This document has no text blocks.',
  'visual.readOnly': 'Read-only: {reason}',
  'visual.image': 'image: {name}',
  'visual.invalid': 'Source has errors (line {line}) — fix them in the source editor.',
  'visual.pageMarker': 'Page {label}',
  'visual.anchor': 'Anchor {id}',
  'visual.lineBreak': 'Line break',

  // Status bar.
  'status.readOnly': 'Read-only preview',
  'status.blocks': { one: '{count} paragraph', other: '{count} paragraphs' },
  'status.pageAnchors': { one: '{count} page anchor', other: '{count} page anchors' },
  'status.errors': { one: '{count} error', other: '{count} errors' },
  'status.warnings': { one: '{count} warning', other: '{count} warnings' },
  'status.diagnostic': 'Line {line}: {message}',

  // Core messages (src/core/messages.ts). Every core code needs an entry here.
  'core.edit/no-block': 'There is no paragraph here.',
  'core.edit/cross-block': 'This edit spans several paragraphs. Merge them first, or use the source editor.',
  'core.edit/start-of-document': 'Start of the document.',
  'core.edit/end-of-document': 'End of the document.',
  'core.edit/nothing-selected': 'Nothing is selected.',
  'core.edit/anchor': 'Anchors can only be removed in the source editor.',
  'core.edit/nothing-to-delete': 'Nothing to delete: markers are kept.',
  'core.edit/nothing-to-insert': 'Nothing to insert.',
  'core.edit/nothing-to-format': 'Nothing to format.',
  'core.edit/nested-mark': 'The formatting is nested inside the same formatting — use the source editor.',
  'core.edit/mark-has-id': 'This formatting element has an id — use the source editor.',
  'core.edit/empty-link': 'This would leave an empty link — use the source editor.',
  'core.edit/empty-id-element': 'This would leave an empty <{element}> with an id — use the source editor.',
  'core.edit/multi-paragraph-paste': 'Text with several paragraphs can only be pasted in the source editor.',
  'core.edit/split-selection': 'Collapse the selection before splitting the paragraph.',
  'core.edit/unsplittable': 'A <{tag}> cannot be split — use the source editor.',
  'core.edit/empty-paragraph': 'This would create an empty paragraph — use the source editor.',
  'core.edit/no-merge-target': 'There is no paragraph to merge with.',
  'core.edit/merge-different': 'These are different kinds of paragraphs — use the source editor.',
  'core.edit/merge-not-adjacent': 'These paragraphs are not next to each other — use the source editor.',
  'core.confirm/merge-drops': 'Merging drops {attributes} from the second paragraph.',
  'core.readonly/generic': 'edit it in the source editor.',
  'core.readonly/pre': 'preformatted text — edit it in the source editor.',
  'core.readonly/nested-blocks': 'nested blocks — edit them in the source editor.',
  'core.readonly/mixed': 'text mixed with blocks — edit it in the source editor.',
  'core.readonly/outside-paragraph': 'outside a paragraph — edit it in the source editor.',
  'core.readonly/cdata': 'CDATA section — edit it in the source editor.',
  'core.xml/not-well-formed': 'XML error: {detail}',
  'core.xml/undefined-entity':
    'Undefined entity &{name}; — XHTML without a DTD only knows &amp; &lt; &gt; &quot; &apos;. Use a character reference such as &#160;.',
  'core.lint/empty-inline': 'Empty <{element}> element',
  'core.lint/whitespace-inline': '<{element}> element holding only whitespace',
  'core.lint/undefined-entity': 'Undefined entity &{name}; — use a character reference (for example &#160; instead of &nbsp;).',
  'core.lint/page-duplicate': 'Page {label} already has an anchor (in {otherHref}).',
  'core.lint/page-order': 'Page {label} comes after page {previous}.',
} as const satisfies Record<string, Message>;

export type MessageKey = keyof typeof en;
