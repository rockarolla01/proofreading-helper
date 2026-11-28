/**
 * LRU cache of rendered pages with a memory budget (ARCHITECTURE §9). Generic and DOM-free, so it is
 * unit-tested; the viewer stores canvases in it and releases an evicted one back to its canvas pool.
 */
export class LruBudget<K, V> {
  private readonly entries = new Map<K, { value: V; bytes: number }>();
  private used = 0;

  constructor(
    private budget: number,
    private readonly evict: (key: K, value: V) => void,
  ) {}

  /** Change the budget; entries over it are evicted now (except `keep`). */
  setBudget(bytes: number, keep: ReadonlySet<K> = new Set()): void {
    this.budget = bytes;
    this.trim(keep);
  }

  get bytes(): number {
    return this.used;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: K): V | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    // Most recently used goes last.
    this.entries.delete(key);
    this.entries.set(key, e);
    return e.value;
  }

  peek(key: K): V | undefined {
    return this.entries.get(key)?.value;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  /**
   * Add or replace an entry, then evict least recently used entries until the total fits the budget. Keys in
   * `keep` (the pages on screen) are never evicted, even if that leaves the cache over budget.
   */
  set(key: K, value: V, bytes: number, keep: ReadonlySet<K> = new Set()): void {
    const old = this.entries.get(key);
    if (old) {
      this.entries.delete(key);
      this.used -= old.bytes;
      if (old.value !== value) this.evict(key, old.value);
    }
    this.entries.set(key, { value, bytes });
    this.used += bytes;
    this.trim(new Set([...keep, key]));
  }

  delete(key: K): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.used -= e.bytes;
    this.evict(key, e.value);
  }

  clear(): void {
    for (const k of [...this.entries.keys()]) this.delete(k);
  }

  private trim(keep: ReadonlySet<K>): void {
    for (const [k, e] of this.entries) {
      if (this.used <= this.budget) return;
      if (keep.has(k)) continue;
      this.entries.delete(k);
      this.used -= e.bytes;
      this.evict(k, e.value);
    }
  }
}
