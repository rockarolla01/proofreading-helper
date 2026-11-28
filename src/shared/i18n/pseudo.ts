import type { Catalog } from './catalog.js';
import type { MessageKey } from './en.js';
import type { Message } from './types.js';

const ACCENTED: Record<string, string> = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ď', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ĺ', m: 'ɱ',
  n: 'ñ', o: 'ó', p: 'þ', q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ', u: 'ú', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ď', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Í', J: 'Ĵ', K: 'Ķ', L: 'Ĺ', M: 'Ṁ',
  N: 'Ñ', O: 'Ó', P: 'Þ', Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Ú', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

/**
 * Pseudo-localize one string (development builds, ARCHITECTURE §4.1): accented letters, about 40 % longer,
 * bracketed. Placeholders, `&` access keys, markup-like `<tag>` and entity references stay as they are.
 */
export function pseudoString(text: string): string {
  let out = '';
  let letters = 0;
  const keep = /\{\w+\}|<[^>]*>|&#?\w+;|&[\p{L}\p{N}&]/uy;
  for (let i = 0; i < text.length; ) {
    keep.lastIndex = i;
    const m = keep.exec(text);
    if (m) {
      out += m[0];
      i += m[0].length;
      continue;
    }
    const ch = text[i]!;
    if (/\p{L}/u.test(ch)) letters++;
    out += ACCENTED[ch] ?? ch;
    i++;
  }
  const pad = '~'.repeat(Math.max(1, Math.ceil(letters * 0.4)));
  return `[${out}${pad}]`;
}

function pseudoMessage(m: Message): Message {
  if (typeof m === 'string') return pseudoString(m);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(m)) out[k] = pseudoString(v);
  return out as Message;
}

export function pseudoCatalog(source: Catalog): Catalog {
  const out = {} as Record<MessageKey, Message>;
  for (const k of Object.keys(source) as MessageKey[]) out[k] = pseudoMessage(source[k]);
  return out;
}
