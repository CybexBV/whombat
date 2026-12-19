/**
 * Bounded Map that prunes expired entries and evicts the oldest keys once full, preventing long-lived module-level
 * caches from growing without limit over weeks of uptime.
 */
export class BoundedMap<K, V> extends Map<K, V> {
  readonly #maxEntries: number;
  readonly #isExpired?: (value: V, now: number) => boolean;

  constructor(maxEntries: number, isExpired?: (value: V, now: number) => boolean) {
    super();
    this.#maxEntries = maxEntries;
    this.#isExpired = isExpired;
  }

  override set(key: K, value: V, now = Date.now()): this {
    if (this.has(key)) super.delete(key);
    else if (this.size >= this.#maxEntries) {
      if (this.#isExpired) {
        for (const [k, v] of this) {
          if (this.#isExpired(v, now)) super.delete(k);
        }
      }
      while (this.size >= this.#maxEntries) {
        const oldest = this.keys().next().value;
        if (oldest === undefined) break;
        super.delete(oldest);
      }
    }
    return super.set(key, value);
  }
}
