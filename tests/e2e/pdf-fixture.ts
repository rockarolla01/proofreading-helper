/**
 * Small, valid PDFs for the E2E tests: each page is filled with its own colour, so a test can tell from the
 * canvas pixels which page is drawn. Sizes in points; a landscape page stands for a two-page spread.
 */

export interface FixturePage {
  width: number;
  height: number;
}

/** The fill colour of page `i` (0-based), as 0–255 RGB. Distinct for the first 200 pages. */
export function pageColor(i: number): [number, number, number] {
  return [(37 * i + 40) % 256, (91 * i + 120) % 256, (53 * i + 200) % 256];
}

export function makePdf(pages: readonly FixturePage[]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) - 1 + 1; // 1-based object number
  const catalog = add('');
  const tree = add('');
  const kids: number[] = [];
  pages.forEach((p, i) => {
    const [r, g, b] = pageColor(i).map((c) => (c / 255).toFixed(4));
    // The fill, plus a dark band near the top so the orientation is visible.
    const stream = `${r} ${g} ${b} rg 0 0 ${p.width} ${p.height} re f 0 0 0 rg 20 ${p.height - 40} ${p.width - 40} 10 re f`;
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${p.width} ${p.height}] /Contents ${content} 0 R /Resources << >> >>`));
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;

  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
