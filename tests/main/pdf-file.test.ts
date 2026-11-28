import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { MAX_RANGE, PdfFile } from '../../src/main/pdf-file.js';

let dir: string;
let file: string;
const bytes = Uint8Array.from({ length: 3000 }, (_, i) => i % 251);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'epw-pdf-'));
  file = path.join(dir, 'scan.pdf');
  await writeFile(file, bytes);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('PDF file', () => {
  test('reads byte ranges, clamped to the file, and counts them', async () => {
    const f = await PdfFile.open(file);
    expect(f.size).toBe(3000);
    expect(await f.read(100, 110)).toEqual(bytes.subarray(100, 110));
    expect(await f.read(2990, 4000)).toEqual(bytes.subarray(2990));
    expect(await f.read(5000, 6000)).toEqual(new Uint8Array(0));
    expect(f.getStats()).toEqual({ reads: 3, bytesRead: 20 });
    await f.close();
    await expect(f.read(0, 1)).rejects.toThrow(/closed/);
  });

  test('refuses bad and oversized ranges', async () => {
    const f = await PdfFile.open(file);
    await expect(f.read(-1, 5)).rejects.toThrow(/bad range/);
    await expect(f.read(10, 5)).rejects.toThrow(/bad range/);
    await expect(f.read(0.5, 5)).rejects.toThrow(/bad range/);
    await writeFile(file, new Uint8Array(MAX_RANGE + 10));
    const big = await PdfFile.open(file);
    await expect(big.read(0, MAX_RANGE + 1)).rejects.toThrow(/too large/);
    await f.close();
    await big.close();
  });

  test('opened read-only: the file is never written', async () => {
    const f = await PdfFile.open(file);
    // A handle opened with 'r' cannot write.
    await expect((f as unknown as { handle: { write(b: Uint8Array): Promise<unknown> } }).handle.write(new Uint8Array([1]))).rejects.toThrow();
    await f.close();
  });
});
