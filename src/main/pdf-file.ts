import { open, type FileHandle } from 'node:fs/promises';

/**
 * The scanned PDF, read in byte ranges for pdf.js's range transport (ARCHITECTURE §9). Opened with `'r'` only:
 * the PDF is never in any writable set (§6.1). The file is never read whole.
 */

/** The first range is sent together with the transport; pdf.js asks for 1 MiB chunks after that. */
export const INITIAL_RANGE = 1 << 20;
/** No single read is larger than this (pdf.js asks for 1 MiB chunks, merged at most a few at a time). */
export const MAX_RANGE = 32 << 20;

export interface PdfStats {
  reads: number;
  bytesRead: number;
}

export class PdfFile {
  private readonly stats: PdfStats = { reads: 0, bytesRead: 0 };
  private closed = false;

  private constructor(
    readonly path: string,
    private readonly handle: FileHandle,
    readonly size: number,
  ) {}

  static async open(path: string): Promise<PdfFile> {
    const handle = await open(path, 'r');
    try {
      const st = await handle.stat();
      if (!st.isFile()) throw new Error(`${path} is not a file`);
      return new PdfFile(path, handle, st.size);
    } catch (e) {
      await handle.close();
      throw e;
    }
  }

  /** Bytes `[begin, end)`, clamped to the file. */
  async read(begin: number, end: number): Promise<Uint8Array> {
    if (this.closed) throw new Error('the PDF is closed');
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin < 0 || end < begin) throw new Error(`bad range ${begin}-${end}`);
    const from = Math.min(begin, this.size);
    const to = Math.min(end, this.size);
    if (to - from > MAX_RANGE) throw new Error(`range too large: ${to - from} bytes`);
    const buf = new Uint8Array(to - from);
    let done = 0;
    while (done < buf.length) {
      const { bytesRead } = await this.handle.read(buf, done, buf.length - done, from + done);
      if (bytesRead === 0) break; // the file got shorter
      done += bytesRead;
    }
    this.stats.reads++;
    this.stats.bytesRead += done;
    return done === buf.length ? buf : buf.subarray(0, done);
  }

  getStats(): PdfStats {
    return { ...this.stats };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close();
  }
}
