import { promises as fs } from 'node:fs';
import path from 'node:path';

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

export interface RetryOptions {
  tries?: number;
  /** Delay before the second try; doubled each time. */
  initialDelayMs?: number;
}

/** Retry an operation that can fail while antivirus or the indexer holds the file (ARCHITECTURE §6.2). */
export async function withRetry<T>(op: () => Promise<T>, { tries = 5, initialDelayMs = 50 }: RetryOptions = {}): Promise<T> {
  let delay = initialDelayMs;
  for (let attempt = 1; ; attempt++) {
    try {
      return await op();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= tries || !code || !RETRY_CODES.has(code)) throw e;
      await new Promise((r) => setTimeout(r, delay));
      delay *= 2;
    }
  }
}

/**
 * Write a file atomically: temp file in the same directory (so the rename stays on one volume), fsync, rename
 * over the target, with retry. A crash leaves either the old or the new content, never a mix.
 */
export interface AtomicOptions extends RetryOptions {
  /** The temp file; it must be in the target's directory. Default: a unique name next to the target. */
  tmpPath?: string;
  /** For tests: the rename used (to simulate a locked file). */
  rename?: (from: string, to: string) => Promise<void>;
}

export async function writeFileAtomic(target: string, data: string | Uint8Array, options: AtomicOptions = {}): Promise<void> {
  const dir = path.dirname(target);
  await fs.mkdir(dir, { recursive: true });
  const tmp = options.tmpPath ?? path.join(dir, `.${path.basename(target)}.${process.pid}.${Date.now().toString(36)}.tmp`);
  const rename = options.rename ?? fs.rename;
  const handle = await fs.open(tmp, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await withRetry(() => rename(tmp, target), options);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export async function writeJsonAtomic(target: string, value: unknown, options?: RetryOptions): Promise<void> {
  await writeFileAtomic(target, JSON.stringify(value, null, 2) + '\n', options);
}

/** Calls `fn` once, `delayMs` after the last `schedule()`; `flush()` runs a pending call now. */
export class Debouncer {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly fn: () => Promise<void>,
    private readonly delayMs: number,
    private readonly onError: (e: unknown) => void,
  ) {}

  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), this.delayMs);
  }

  get pending(): boolean {
    return this.timer !== undefined;
  }

  async flush(): Promise<void> {
    if (this.timer) await this.run();
    else await this.running;
  }

  private run(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    // Runs are chained so two writes of the same file never overlap.
    this.running = this.running.then(() => this.fn().catch(this.onError));
    return this.running;
  }
}
