// Phase 0 spike — automated checks of the beforeinput approach in real Electron/Chromium.
// Keyboard events come from Playwright (real input pipeline: keydown → beforeinput);
// composition (IME / dead keys) is simulated through the Chrome DevTools Protocol.
import { _electron as electron } from 'playwright-core';

// Display positions in the spike paragraph:
// "Some "0-5 | <i>important</i>5-14 | " words, wearing "14-30 | ⟨30⟩30-31 | "shockingly & "31-44 |
// <b>bold</b>44-48 | " and "48-53 | <b><i>both</i></b>53-57 | " — see note"57-68 | <a>*</a>68-69 | " end."69-74
const app = await electron.launch({ args: ['.', '--page=input', '--hidden'] });
const win = await app.firstWindow();
await win.waitForFunction(() => !!window.__spike);
const cdp = await win.context().newCDPSession(win);

const S = (fn, ...a) => win.evaluate(([f, args]) => window.__spike[f](...args), [fn, a]);
const results = [];
async function check(name, fn, expectInSource, { notInSource = [], expectStatus = null } = {}) {
  await S('reset');
  let error = null;
  try {
    await fn();
  } catch (e) {
    error = String(e);
  }
  await win.waitForTimeout(50);
  const src = await S('source');
  const display = await S('display');
  const dom = await S('domText');
  const status = await S('status');
  const mut = await S('unexpectedMutations');
  const problems = [];
  if (error) problems.push(`error: ${error}`);
  for (const s of [].concat(expectInSource)) if (!src.includes(s)) problems.push(`missing ${JSON.stringify(s)}`);
  for (const s of notInSource) if (src.includes(s)) problems.push(`unexpected ${JSON.stringify(s)}`);
  if (display !== dom) problems.push(`DOM ≠ model: ${JSON.stringify(dom)} vs ${JSON.stringify(display)}`);
  if (expectStatus && !status.includes(expectStatus)) problems.push(`status ${JSON.stringify(status)}`);
  if (mut) problems.push(`${mut} unexpected DOM mutations`);
  results.push({ name, ok: problems.length === 0, problems, src });
}

const type = (t) => win.keyboard.type(t);
const press = (k) => win.keyboard.press(k);

await check('type at end of italic (left inherit)', async () => {
  await S('setCaret', 14);
  await type('s');
}, '<i>importants</i>');

await check('replace selected italic word', async () => {
  await S('setSelection', 5, 14);
  await type('very important');
}, 'Some <i>very important</i> words');

await check('type before italic (caret at boundary, left inherit)', async () => {
  await S('setCaret', 5);
  await type('very ');
}, 'Some very <i>important</i>');

await check('type right after page anchor', async () => {
  await S('setCaret', 31);
  await type('x');
}, '<a id="page30"></a>xshockingly');

await check('type right before page anchor', async () => {
  await S('setCaret', 30);
  await type('y');
}, 'wearing y<a id="page30"></a>');

await check('backspace after page anchor is refused', async () => {
  await S('setCaret', 31);
  await press('Backspace');
}, ' words, wearing <a id="page30"></a>shockingly', { expectStatus: 'Refused' });

await check('delete whole bold word removes <b>', async () => {
  await S('setSelection', 44, 48);
  await press('Backspace');
}, '&amp;  and', { notInSource: ['<b></b>'] });

await check('cross-tag deletion keeps tags', async () => {
  await S('setSelection', 12, 17); // "nt" + " wo"
  await press('Delete');
}, 'Some <i>importa</i>rds,');

await check('typing after link goes outside <a>', async () => {
  await S('setCaret', 69);
  await type('z');
}, '<a href="#note1">*</a>z end.');

await check('ampersand and < are escaped', async () => {
  await S('setCaret', 0);
  await type('A&B<C ');
}, '<p>A&amp;B&lt;C Some ');

await check('Cyrillic text', async () => {
  await S('setCaret', 0);
  await type('Привет, ');
}, '<p>Привет, Some ');

await check('composition (dead key ´ + e → é)', async () => {
  await S('setCaret', 0);
  await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'é' });
}, '<p>éSome ', { notInSource: ['´'] });

await check('composition inside italic', async () => {
  await S('setCaret', 10);
  await cdp.send('Input.imeSetComposition', { text: '^', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.imeSetComposition', { text: 'ê', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'ê' });
}, '<i>imporêtant</i>');

await check('composition replacing a selection', async () => {
  await S('setSelection', 0, 4);
  await cdp.send('Input.imeSetComposition', { text: '`', selectionStart: 1, selectionEnd: 1 });
  await cdp.send('Input.insertText', { text: 'à' });
}, '<p>à <i>important</i>');

await check('undo restores, redo reapplies', async () => {
  await S('setCaret', 14);
  await type('s');
  await press('Control+z');
  await press('Control+y');
}, '<i>importants</i>');

await check('undo after edit', async () => {
  await S('setCaret', 14);
  await type('s');
  await press('Control+z');
}, '<i>important</i> words', { notInSource: ['importants'] });

await check('Ctrl+I on a selection', async () => {
  await S('setSelection', 49, 52); // "and"
  await press('Control+i');
}, '<i>and</i>');

await check('Ctrl+B pending mark then type', async () => {
  await S('setCaret', 0);
  await press('Control+b');
  await type('New');
}, '<p><b>New</b>Some ');

await check('paste plain text with newline', async () => {
  await app.evaluate(({ clipboard }) => clipboard.writeText('one\ntwo'));
  await S('setCaret', 0);
  await press('Control+v');
}, '<p>one twoSome ');

await check('Ctrl+Backspace (word delete) inside italic', async () => {
  await S('setCaret', 14);
  await press('Control+Backspace');
}, 'Some  words', { notInSource: ['<i></i>'] });

await check('Enter is intercepted (no DOM change)', async () => {
  await S('setCaret', 3);
  await press('Enter');
}, '<p>Some <i>important</i>', { expectStatus: 'Split paragraph' });

await check('arrow keys move the caret natively across the anchor', async () => {
  await S('setCaret', 29);
  await press('ArrowRight');
  await press('ArrowRight');
  await type('Q');
}, '<a id="page30"></a>Qshockingly');

// Russian layout: Ctrl+Z arrives as key "я" with code "KeyZ" (likewise Y → "н", I → "ш", B → "и").
async function ctrlRu(key, code, vk) {
  for (const type of ['rawKeyDown', 'keyUp']) {
    await cdp.send('Input.dispatchKeyEvent', { type, modifiers: 2, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
}

await check('RU layout: Ctrl+Z undoes', async () => {
  await S('setCaret', 14);
  await type('s');
  await ctrlRu('я', 'KeyZ', 90);
}, '<i>important</i> words', { notInSource: ['importants'] });

await check('RU layout: Ctrl+Z then Ctrl+Y redoes', async () => {
  await S('setCaret', 14);
  await type('s');
  await ctrlRu('я', 'KeyZ', 90);
  await ctrlRu('н', 'KeyY', 89);
}, '<i>importants</i>');

await check('RU layout: Ctrl+I on a selection', async () => {
  await S('setSelection', 49, 52);
  await ctrlRu('ш', 'KeyI', 73);
}, '<i>and</i>');

await check('RU layout: Ctrl+B on a selection', async () => {
  await S('setSelection', 0, 4);
  await ctrlRu('и', 'KeyB', 66);
}, '<p><b>Some</b> ');

const pass = results.filter((r) => r.ok).length;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${r.problems.join('\n      ')}\n      src: ${r.src}`}`);
}
console.log(`\n${pass}/${results.length} passed`);
const evs = await S('events');
console.log('\ninputTypes seen:', [...new Set(evs.map((e) => `${e.type}:${e.inputType}`))].join(', '));
await app.close();
process.exit(pass === results.length ? 0 : 1);
