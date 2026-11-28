/**
 * Escape text typed in the visual editor for insertion into XHTML text content (ARCHITECTURE §6.3):
 * UTF-8 literals, except `&`, `<`, `>`, and NBSP written as `&#160;`.
 * Characters not allowed in XML 1.0 are dropped.
 */
export function escapeText(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (!isXmlChar(cp)) continue;
    if (ch === '&') out += '&amp;';
    else if (ch === '<') out += '&lt;';
    else if (ch === '>') out += '&gt;';
    else if (cp === 0xa0) out += '&#160;';
    else out += ch;
  }
  return out;
}

export function isXmlChar(cp: number): boolean {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}
