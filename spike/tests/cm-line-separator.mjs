// Phase 0 spike — does CodeMirror 6 round-trip XHTML sources byte-identically, and how do its
// positions relate to string offsets when the file uses CRLF?
//   node tests/cm-line-separator.mjs [epubDir]
import { EditorState } from '@codemirror/state';
import fs from 'node:fs';
import path from 'node:path';

const results = [];
const ok = (name, cond, detail = '') => results.push({ name, ok: !!cond, detail });

function detectSeparator(text) {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/(?<!\r)\n/g) ?? []).length;
  const cr = (text.match(/\r(?!\n)/g) ?? []).length;
  const kinds = [crlf && 'crlf', lf && 'lf', cr && 'cr'].filter(Boolean);
  if (kinds.length > 1) return { mixed: true, crlf, lf, cr };
  return { mixed: false, sep: crlf ? '\r\n' : cr ? '\r' : '\n' };
}

const lf = '<p>one</p>\n<p>two</p>\n';
const crlf = '<p>one</p>\r\n<p>two</p>\r\n';
const mixed = '<p>one</p>\r\n<p>two</p>\n';

// 1. Default config: toString() and sliceDoc() normalize CRLF to LF.
{
  const s = EditorState.create({ doc: crlf });
  ok('default: CRLF is normalized by doc.toString()', s.doc.toString() !== crlf, JSON.stringify(s.doc.toString()));
  ok('default: CRLF is normalized by sliceDoc()', s.sliceDoc() !== crlf);
}
// 2. lineSeparator set to the detected separator: sliceDoc() round-trips, doc.toString() does not.
{
  const s = EditorState.create({ doc: crlf, extensions: EditorState.lineSeparator.of('\r\n') });
  ok('lineSeparator=CRLF: sliceDoc() round-trips', s.sliceDoc() === crlf);
  ok('lineSeparator=CRLF: doc.toString() still joins with LF', s.doc.toString() !== crlf, 'must always use sliceDoc()');
  ok(
    'lineSeparator=CRLF: positions differ from string offsets',
    s.doc.length !== crlf.length,
    `doc.length=${s.doc.length} vs string length=${crlf.length} (a line break counts as 1 position)`,
  );
}
// 3. Mixed line endings cannot round-trip with any single separator.
{
  const det = detectSeparator(mixed);
  ok('mixed endings detected', det.mixed, JSON.stringify(det));
  const crlfSep = EditorState.create({ doc: mixed, extensions: EditorState.lineSeparator.of('\r\n') }).sliceDoc() === mixed;
  // Observed: an explicit separator makes CM treat every other line-break character as ordinary text.
  ok('mixed endings: lineSeparator=CRLF also round-trips (lone \\n kept as a character)', crlfSep);
}
// 3b. lineSeparator explicitly "\n": CM splits only on LF, keeps \r as a normal character → byte-transparent.
for (const [name, text] of [['LF', lf], ['CRLF', crlf], ['mixed', mixed]]) {
  const s = EditorState.create({ doc: text, extensions: EditorState.lineSeparator.of('\n') });
  ok(`lineSeparator="\\n": ${name} round-trips, positions = string offsets`, s.sliceDoc() === text && s.doc.length === text.length);
  const e = s.update({ changes: { from: 3, to: 6, insert: 'ONE' } }).state.sliceDoc();
  ok(`lineSeparator="\\n": ${name} edit keeps other bytes`, e === text.slice(0, 3) + 'ONE' + text.slice(6));
}
// 4. Proposed approach: normalize to LF internally; convert back on save when the file was uniformly CRLF.
{
  const det = detectSeparator(crlf);
  const internal = crlf.replace(/\r\n/g, '\n');
  const s = EditorState.create({ doc: internal });
  ok('LF-internal: positions equal string offsets', s.doc.length === internal.length);
  const out = s.sliceDoc().replace(/\n/g, det.sep);
  ok('LF-internal: CRLF file restored byte-identically on save', out === crlf);
  const s2 = s.update({ changes: { from: 3, to: 6, insert: 'ONE' } }).state;
  ok('LF-internal: edit + restore keeps CRLF', s2.sliceDoc().replace(/\n/g, det.sep) === '<p>ONE</p>\r\n<p>two</p>\r\n');
}
// 5. LF file with default config is identical.
ok('LF file round-trips with default config', EditorState.create({ doc: lf }).sliceDoc() === lf);
// 6. BOM is kept as a character (U+FEFF) by the decoder unless stripped; check TextDecoder behaviour.
{
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(lf)]);
  const dec = new TextDecoder('utf-8').decode(bytes);
  const decKeep = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  ok('TextDecoder strips BOM by default', dec === lf);
  ok('TextDecoder ignoreBOM:true keeps it', decKeep.charCodeAt(0) === 0xfeff);
}

// 7. Corpus: every XHTML file of a real book round-trips through EditorState (bytes → string → CM → bytes).
const corpus = process.argv[2];
if (corpus) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.x?html?$/i.test(e.name)) files.push(p);
    }
  };
  walk(corpus);
  let identical = 0;
  const seps = {};
  let bom = 0;
  const bad = [];
  for (const f of files) {
    const bytes = fs.readFileSync(f);
    const hasBom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    if (hasBom) bom++;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); // strips BOM
    const det = detectSeparator(text);
    const key = det.mixed ? 'mixed' : JSON.stringify(det.sep);
    seps[key] = (seps[key] ?? 0) + 1;
    if (det.mixed) {
      bad.push(`${path.basename(f)} (mixed)`);
      continue;
    }
    const internal = det.sep === '\n' ? text : text.split(det.sep).join('\n');
    const out = EditorState.create({ doc: internal }).sliceDoc().split('\n').join(det.sep);
    const outBytes = Buffer.concat([hasBom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(out, 'utf-8')]);
    if (outBytes.equals(bytes)) identical++;
    else bad.push(path.basename(f));
  }
  ok(`corpus: ${identical}/${files.length} files byte-identical`, identical === files.length, `separators ${JSON.stringify(seps)}, BOM ${bom}${bad.length ? `, failing: ${bad.join(', ')}` : ''}`);
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  — ${r.detail}` : ''}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
