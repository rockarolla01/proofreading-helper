import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { xml } from '@codemirror/lang-xml';
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as CmDiagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, StateEffect, StateField, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, drawSelection, EditorView, type DecorationSet, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import type { Diagnostic } from '../../core/types.js';
import type { MessageKey, Translator } from '../../shared/i18n/index.js';

/**
 * CodeMirror 6 setup for the source pane (ARCHITECTURE §2, §6.3). The document is the single source of truth;
 * it is always read with `sliceDoc()`.
 */

/** The phrases CodeMirror shows (search panel, lint, announcements) → catalog keys (§4.1). `$` is CodeMirror's placeholder. */
const PHRASES: Record<string, MessageKey> = {
  Find: 'editor.find',
  Replace: 'editor.replace',
  next: 'editor.next',
  previous: 'editor.previous',
  all: 'editor.all',
  'match case': 'editor.matchCase',
  regexp: 'editor.regexp',
  'by word': 'editor.byWord',
  replace: 'editor.replaceOne',
  'replace all': 'editor.replaceAll',
  close: 'editor.close',
  'Go to line': 'editor.goToLine',
  go: 'editor.go',
  'current match': 'editor.currentMatch',
  'on line': 'editor.onLine',
  'replaced match on line $': 'editor.replacedOnLine',
  'replaced $ matches': 'editor.replacedMatches',
  Diagnostics: 'editor.diagnostics',
  'No diagnostics': 'editor.noDiagnostics',
  'Control character': 'editor.controlCharacter',
  'Selection deleted': 'editor.selectionDeleted',
};

export function phrases(t: Translator): Extension {
  const map: Record<string, string> = {};
  for (const [phrase, key] of Object.entries(PHRASES)) map[phrase] = t.t(key);
  return EditorState.phrases.of(map);
}

/** Holds the phrases, so a language switch reconfigures open documents without losing their history. */
export const phrasesCompartment = new Compartment();

/** `\r` is an ordinary character (lineSeparator `"\n"`); in CRLF files it is hidden instead of shown as a dot (§6.3). */
function renderSpecialChar(code: number, description: string | null, placeholder: string): HTMLElement {
  const span = document.createElement('span');
  if (code === 13) {
    span.className = 'cm-cr';
    return span;
  }
  span.className = 'cm-specialChar';
  span.textContent = placeholder;
  if (description) span.title = description;
  return span;
}

/** The source range of the visual editor's current block (§8): highlighted, mapped through edits. */
export const setCurrentBlock = StateEffect.define<{ from: number; to: number } | null>();

const currentBlockMark = Decoration.mark({ class: 'cm-current-block' });

const currentBlockField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setCurrentBlock)) continue;
      const len = tr.state.doc.length;
      const r = e.value;
      deco = r && r.to > r.from ? Decoration.set([currentBlockMark.range(Math.min(r.from, len), Math.min(r.to, len))]) : Decoration.none;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** The source of the word at the caret (§8): highlighted, mapped through edits. Empty clears it. */
export const setCaretWord = StateEffect.define<readonly { from: number; to: number }[]>();

const caretWordMark = Decoration.mark({ class: 'cm-caret-word' });

const caretWordField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setCaretWord)) continue;
      const len = tr.state.doc.length;
      const marks = e.value
        .map((r) => ({ from: Math.min(r.from, len), to: Math.min(r.to, len) }))
        .filter((r) => r.to > r.from)
        .map((r) => caretWordMark.range(r.from, r.to));
      deco = Decoration.set(marks, true);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--source-font-size, 13px)' },
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.45' },
  '.cm-cr': { display: 'none' },
  '.cm-current-block': { backgroundColor: 'rgba(255, 213, 79, 0.22)' },
  '.cm-caret-word': { backgroundColor: 'rgba(66, 133, 244, 0.25)', borderRadius: '2px' },
});

export function editorExtensions(t: Translator): Extension[] {
  return [
    EditorState.lineSeparator.of('\n'),
    phrasesCompartment.of(phrases(t)),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars({ render: renderSpecialChar, addSpecialChars: /\r/ }),
    history(),
    drawSelection(),
    highlightActiveLine(),
    bracketMatching(),
    // No auto-closing tags: what is typed is exactly what goes into the file.
    xml({ autoCloseTags: false }),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    search({ top: true }),
    highlightSelectionMatches(),
    lintGutter(),
    currentBlockField,
    caretWordField,
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
    theme,
  ];
}

/** Core diagnostics → CodeMirror diagnostics with translated messages (§7.8). */
export function diagnosticsSpec(state: EditorState, diagnostics: readonly Diagnostic[], t: Translator): TransactionSpec {
  const len = state.doc.length;
  const cm: CmDiagnostic[] = diagnostics.map((d) => {
    const from = Math.min(Math.max(0, d.from), len);
    return {
      from,
      to: Math.min(Math.max(from, d.to), len),
      severity: d.severity,
      message: t.core(d.code, d.params, d.message),
      source: d.code,
    };
  });
  return setDiagnostics(state, cm);
}
