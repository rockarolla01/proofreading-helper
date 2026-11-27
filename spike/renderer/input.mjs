// Phase 0 spike — beforeinput-driven editing of one paragraph. Throwaway code.
//
// The model is a flat list of segments (a simplification of the real projection):
//   { kind: 'text', text, marks: ['i'] | ['b','i'] | ['a'] | [] }   ('a' = link)
//   { kind: 'atom', label }                                         (page anchor)
// A display position counts text characters; an atom counts as 1.
// Rules implemented are those of ARCHITECTURE.md §7.1/§7.2 as far as this model allows.

const editor = document.getElementById('editor');
const sourceEl = document.getElementById('source');
const statusEl = document.getElementById('status');
const logEl = document.getElementById('log');

const INITIAL = [
  { kind: 'text', text: 'Some ', marks: [] },
  { kind: 'text', text: 'important', marks: ['i'] },
  { kind: 'text', text: ' words, wearing ', marks: [] },
  { kind: 'atom', label: '30' },
  { kind: 'text', text: 'shockingly & ', marks: [] },
  { kind: 'text', text: 'bold', marks: ['b'] },
  { kind: 'text', text: ' and ', marks: [] },
  { kind: 'text', text: 'both', marks: ['b', 'i'] },
  { kind: 'text', text: ' — see note', marks: [] },
  { kind: 'text', text: '*', marks: ['a'] },
  { kind: 'text', text: ' end.', marks: [] },
];

let model = structuredClone(INITIAL);
let undoStack = [];
let redoStack = [];
let pendingMark = null; // 'i' | 'b' | null
let composition = null; // { from, to } captured at compositionstart
const events = [];

// ---------- model helpers ----------
const segLen = (s) => (s.kind === 'atom' ? 1 : s.text.length);
function starts(m = model) {
  const out = [];
  let p = 0;
  for (const s of m) {
    out.push(p);
    p += segLen(s);
  }
  return out;
}
const totalLen = () => model.reduce((n, s) => n + segLen(s), 0);
const hasLink = (s) => s?.kind === 'text' && s.marks.includes('a');
const escapeXml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function serialize(m = model) {
  return (
    '<p>' +
    m
      .map((s) => {
        if (s.kind === 'atom') return `<a id="page${s.label}"></a>`;
        let x = escapeXml(s.text);
        for (const mk of [...s.marks].reverse()) x = mk === 'a' ? `<a href="#note1">${x}</a>` : `<${mk}>${x}</${mk}>`;
        return x;
      })
      .join('') +
    '</p>'
  );
}

function displayText(m = model) {
  return m.map((s) => (s.kind === 'atom' ? '' : s.text)).join('');
}

// ---------- rendering ----------
function render() {
  editor.textContent = '';
  model.forEach((s, i) => {
    const outer = document.createElement('span');
    outer.dataset.seg = String(i);
    if (s.kind === 'atom') {
      outer.className = 'atom';
      outer.contentEditable = 'false';
      outer.dataset.label = s.label;
    } else {
      let inner = outer;
      for (const mk of s.marks) {
        const el = document.createElement(mk === 'a' ? 'a' : mk);
        if (mk === 'a') el.className = 'link';
        inner.appendChild(el);
        inner = el;
      }
      inner.appendChild(document.createTextNode(s.text));
    }
    editor.appendChild(outer);
  });
  sourceEl.textContent = serialize();
}

// ---------- DOM <-> position ----------
function segIndexOf(node) {
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const seg = el?.closest('[data-seg]');
  return seg && editor.contains(seg) ? Number(seg.dataset.seg) : -1;
}

function domToPos(node, offset) {
  const st = starts();
  if (node === editor) {
    if (offset >= editor.childNodes.length) return totalLen();
    return st[Number(editor.childNodes[offset].dataset.seg)];
  }
  const i = segIndexOf(node);
  if (i < 0) return 0;
  if (node.nodeType === Node.TEXT_NODE) return st[i] + offset;
  // element inside a segment: offset 0 → start, otherwise end of the segment
  return offset === 0 ? st[i] : st[i] + segLen(model[i]);
}

// Left affinity: prefer the end of the text run on the left.
function posToDom(p) {
  const st = starts();
  for (let i = 0; i < model.length; i++) {
    const s = model[i];
    if (s.kind === 'text' && s.text.length > 0 && st[i] < p && p <= st[i] + s.text.length) {
      return textPoint(i, p - st[i]);
    }
  }
  for (let i = 0; i < model.length; i++) {
    const s = model[i];
    if (st[i] === p) {
      if (s.kind === 'text' && s.text.length > 0) return textPoint(i, 0);
      if (s.kind === 'atom') return { node: editor, offset: i };
    }
  }
  return { node: editor, offset: editor.childNodes.length };
}

function textPoint(i, off) {
  const outer = editor.querySelector(`[data-seg="${i}"]`);
  const walker = document.createTreeWalker(outer, NodeFilter.SHOW_TEXT);
  return { node: walker.nextNode(), offset: off };
}

function getSel() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return { from: 0, to: 0 };
  const r = sel.getRangeAt(0);
  const a = domToPos(r.startContainer, r.startOffset);
  const b = domToPos(r.endContainer, r.endOffset);
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

function setSel(from, to = from) {
  const a = posToDom(from);
  const b = posToDom(to);
  const sel = window.getSelection();
  const r = document.createRange();
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  sel.removeAllRanges();
  sel.addRange(r);
}

function rangeToPos(sr) {
  const a = domToPos(sr.startContainer, sr.startOffset);
  const b = domToPos(sr.endContainer, sr.endOffset);
  return { from: Math.min(a, b), to: Math.max(a, b) };
}

// ---------- edit operations ----------
class Refusal extends Error {}

function snapshot() {
  undoStack.push({ model: structuredClone(model), sel: getSel() });
  redoStack = [];
}

function cleanup() {
  // remove empty text segments, except empty links (never removed by cleanup)
  model = model.filter((s) => s.kind === 'atom' || s.text.length > 0 || s.marks.includes('a'));
}

// Removes display range [from, to); refuses if it contains an atom.
function deleteRange(from, to, { keepSeg = -1 } = {}) {
  const st = starts();
  model.forEach((s, i) => {
    const a = Math.max(from, st[i]);
    const b = Math.min(to, st[i] + segLen(s));
    if (a >= b) return;
    if (s.kind === 'atom') throw new Refusal('Page anchor — edit it in the source editor');
  });
  model.forEach((s, i) => {
    if (s.kind !== 'text') return;
    const a = Math.max(from, st[i]) - st[i];
    const b = Math.min(to, st[i] + s.text.length) - st[i];
    if (a < b) s.text = s.text.slice(0, a) + s.text.slice(b);
  });
  if (keepSeg < 0) cleanup();
}

// Finds where text typed at a collapsed caret goes (ARCHITECTURE §7.1 rules 2–5).
function insertionTarget(p) {
  const st = starts();
  let left = -1;
  let right = -1;
  for (let i = 0; i < model.length; i++) {
    const s = model[i];
    const end = st[i] + segLen(s);
    if (s.kind === 'text' && st[i] < p && p < end) return { seg: i, off: p - st[i] }; // strictly inside
    if (end === p && segLen(s) > 0) left = i;
    if (st[i] === p && right < 0 && segLen(s) > 0) right = i;
  }
  const L = model[left];
  const R = model[right];
  if (L?.kind === 'text' && !(hasLink(L) && !hasLink(R))) return { seg: left, off: L.text.length }; // rule 2
  if (L?.kind === 'text' && hasLink(L)) return { newAfter: left, marks: L.marks.filter((m) => m !== 'a') }; // rule 3
  if (L?.kind === 'atom') {
    if (R?.kind === 'text' && R.marks.length === 0) return { seg: right, off: 0 }; // rule 4
    return { newAfter: left, marks: [] };
  }
  if (R?.kind === 'text' && !hasLink(R)) return { seg: right, off: 0 }; // rule 5
  if (R) return { newBefore: right, marks: R.marks.filter((m) => m !== 'a') };
  return { newAfter: model.length - 1, marks: [] };
}

function insertAt(p, text, targetOverride = null) {
  let t = targetOverride ?? insertionTarget(p);
  if (pendingMark) {
    // pending format: put the text into its own segment with the mark toggled
    const base = t.seg !== undefined ? model[t.seg].marks : t.marks;
    const marks = base.includes(pendingMark) ? base.filter((m) => m !== pendingMark) : [...base, pendingMark];
    if (t.seg !== undefined) {
      const s = model[t.seg];
      const tail = { kind: 'text', text: s.text.slice(t.off), marks: s.marks };
      s.text = s.text.slice(0, t.off);
      model.splice(t.seg + 1, 0, { kind: 'text', text, marks }, tail);
    } else {
      const at = t.newAfter !== undefined ? t.newAfter + 1 : t.newBefore;
      model.splice(at, 0, { kind: 'text', text, marks });
    }
    pendingMark = null;
  } else if (t.seg !== undefined) {
    const s = model[t.seg];
    s.text = s.text.slice(0, t.off) + text + s.text.slice(t.off);
  } else {
    const at = t.newAfter !== undefined ? t.newAfter + 1 : t.newBefore;
    model.splice(at, 0, { kind: 'text', text, marks: t.marks });
  }
  cleanup();
  return p + text.length;
}

// Replacing a selection: insert at the start of the first selected text run, inside its elements (rule 1).
function replaceRange(from, to, text) {
  if (from === to) return insertAt(from, text);
  const st = starts();
  const first = model.findIndex((s, i) => s.kind === 'text' && st[i] + s.text.length > from && st[i] < to);
  const target = first >= 0 ? { seg: first, off: Math.max(0, from - st[first]) } : null;
  deleteRange(from, to, { keepSeg: first });
  const r = insertAt(from, text, target);
  return r;
}

function toggleMark(mark, from, to) {
  if (from === to) {
    pendingMark = pendingMark === mark ? null : mark;
    return { caret: from, status: pendingMark ? `pending ${mark}` : '' };
  }
  const st = starts();
  const next = [];
  model.forEach((s, i) => {
    if (s.kind !== 'text') return next.push(s);
    const a = Math.max(from, st[i]) - st[i];
    const b = Math.min(to, st[i] + s.text.length) - st[i];
    if (a >= b) return next.push(s);
    const toggled = s.marks.includes(mark) ? s.marks.filter((m) => m !== mark) : [...s.marks, mark];
    if (a > 0) next.push({ ...s, text: s.text.slice(0, a) });
    next.push({ ...s, text: s.text.slice(a, b), marks: toggled });
    if (b < s.text.length) next.push({ ...s, text: s.text.slice(b) });
  });
  model = next;
  return { caret: to, keepSelection: [from, to] };
}

// ---------- event handling ----------
function log(e, extra = {}) {
  const entry = {
    t: Math.round(performance.now()),
    type: e.type,
    inputType: e.inputType ?? '',
    data: e.data ?? '',
    isComposing: e.isComposing ?? false,
    cancelable: e.cancelable,
    ...extra,
  };
  events.push(entry);
  const div = document.createElement('div');
  div.className = extra.prevented ? 'prevented' : extra.passed ? 'passed' : '';
  div.textContent = JSON.stringify(entry);
  logEl.prepend(div);
}

function apply(fn) {
  const before = structuredClone(model);
  snapshot();
  try {
    const r = fn();
    statusEl.textContent = r?.status ?? '';
    render();
    if (r?.keepSelection) setSel(...r.keepSelection);
    else setSel(typeof r === 'number' ? r : r.caret);
  } catch (err) {
    undoStack.pop();
    model = before;
    render();
    if (!(err instanceof Refusal)) throw err;
    statusEl.textContent = `Refused: ${err.message}`;
  }
}

editor.addEventListener('beforeinput', (e) => {
  if (e.isComposing || e.inputType === 'insertCompositionText') {
    log(e, { passed: true, note: 'composition — DOM allowed to change' });
    return;
  }
  e.preventDefault();
  const tr = e.getTargetRanges?.()[0];
  const range = tr ? rangeToPos(tr) : getSel();
  log(e, { prevented: true, range });
  const plain = (s) => (s ?? '').replace(/\r?\n/g, ' ');

  switch (e.inputType) {
    case 'insertText':
    case 'insertReplacementText': {
      const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      return apply(() => replaceRange(range.from, range.to, text));
    }
    case 'insertFromPaste':
    case 'insertFromDrop':
      return apply(() => replaceRange(range.from, range.to, plain(e.dataTransfer?.getData('text/plain'))));
    case 'deleteContentBackward':
    case 'deleteContentForward':
    case 'deleteWordBackward':
    case 'deleteWordForward':
    case 'deleteSoftLineBackward':
    case 'deleteSoftLineForward':
    case 'deleteHardLineBackward':
    case 'deleteHardLineForward':
    case 'deleteByCut':
    case 'deleteContent': {
      let { from, to } = range;
      if (from === to) {
        if (e.inputType.endsWith('Backward')) from = Math.max(0, from - 1);
        else to = Math.min(totalLen(), to + 1);
      }
      return apply(() => {
        deleteRange(from, to);
        return from;
      });
    }
    case 'formatItalic':
      return apply(() => toggleMark('i', range.from, range.to));
    case 'formatBold':
      return apply(() => toggleMark('b', range.from, range.to));
    case 'historyUndo':
      return undo();
    case 'historyRedo':
      return redo();
    case 'insertParagraph':
      statusEl.textContent = 'Split paragraph — not part of the spike (Phase 1 rule §7.6)';
      return;
    default:
      statusEl.textContent = `Refused: unsupported input "${e.inputType}"`;
  }
});

editor.addEventListener('compositionstart', (e) => {
  composition = getSel();
  log(e, { range: composition });
});
editor.addEventListener('compositionupdate', (e) => log(e));
editor.addEventListener('compositionend', (e) => {
  const { from, to } = composition ?? getSel();
  composition = null;
  log(e, { range: { from, to } });
  // The browser has mutated the DOM during composition: throw that away and apply the result to the model.
  render();
  if (e.data) apply(() => replaceRange(from, to, e.data));
  else setSel(from);
});

// Ctrl+Z / Ctrl+Y do not always produce beforeinput (e.g. when the browser's own undo stack is empty),
// so handle them on keydown as well.
editor.addEventListener('keydown', (e) => {
  if (!e.ctrlKey || e.altKey) return;
  // Layout-independent shortcut letter: the typed letter on Latin layouts (so AZERTY's Ctrl+Z still means "z"),
  // the physical key on non-Latin layouts (Russian Ctrl+Z gives e.key "я", e.code "KeyZ").
  const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : '';
  if (k === 'z' && !e.shiftKey) (e.preventDefault(), log(e, { key: 'Ctrl+Z' }), undo());
  else if (k === 'y' || (k === 'z' && e.shiftKey)) (e.preventDefault(), log(e, { key: 'Ctrl+Y' }), redo());
  else if (k === 'i' || k === 'b') {
    e.preventDefault();
    const r = getSel();
    log(e, { key: `Ctrl+${k.toUpperCase()}` });
    apply(() => toggleMark(k, r.from, r.to));
  }
});

function undo() {
  const u = undoStack.pop();
  if (!u) return;
  redoStack.push({ model: structuredClone(model), sel: getSel() });
  model = u.model;
  render();
  setSel(u.sel.from, u.sel.to);
}
function redo() {
  const r = redoStack.pop();
  if (!r) return;
  undoStack.push({ model: structuredClone(model), sel: getSel() });
  model = r.model;
  render();
  setSel(r.sel.from, r.sel.to);
}

document.getElementById('clear').onclick = () => {
  logEl.textContent = '';
  events.length = 0;
};

// Mutation watchdog: outside composition, nobody but render() may change the editor DOM.
let rendering = false;
const origRender = render;
// eslint-disable-next-line no-func-assign
render = function () {
  rendering = true;
  origRender();
  observer.takeRecords();
  rendering = false;
};
const unexpected = [];
const observer = new MutationObserver((recs) => {
  if (rendering || composition) return;
  unexpected.push(recs.length);
  statusEl.textContent = `WARNING: DOM changed outside render (${recs.length} mutations)`;
});
observer.observe(editor, { childList: true, subtree: true, characterData: true });

// ---------- test hooks ----------
window.__spike = {
  source: () => serialize(),
  display: () => displayText(),
  domText: () =>
    [...editor.querySelectorAll('[data-seg]')].map((el) => (el.classList.contains('atom') ? '' : el.textContent)).join(''),
  caret: () => getSel(),
  setCaret: (p) => (editor.focus(), setSel(p)),
  setSelection: (a, b) => (editor.focus(), setSel(a, b)),
  status: () => statusEl.textContent,
  events: () => events.slice(),
  unexpectedMutations: () => unexpected.length,
  reset: () => {
    model = structuredClone(INITIAL);
    undoStack = [];
    redoStack = [];
    pendingMark = null;
    statusEl.textContent = '';
    render();
  },
};

render();
editor.focus();
setSel(0);
