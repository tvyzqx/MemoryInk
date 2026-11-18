// ============================================
// Per-hash locks (stage 6)
// ============================================
// Upload (put + owner row) and the cleanup job (reference check + file removal) of the same hash
// must not interleave in the API process, otherwise a just re-uploaded file could be deleted.

export class BlobLocks {
  private readonly tails = new Map<string, Promise<void>>();

  /** Run `fn` while holding the lock for `key` (FIFO per key) */
  async with<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => (release = resolve));
    const tail = previous.then(() => current);
    this.tails.set(key, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.tails.get(key) === tail) this.tails.delete(key);
    }
  }
}
