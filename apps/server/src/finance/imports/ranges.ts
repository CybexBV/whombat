/**
 * Chunks of an import that compares itself with what is posted (an opening balance): the keys the file names are
 * sorted and cut into ranges of a few hundred, and each chunk covers everything from its first key up to the next
 * chunk's first key. A key that was posted before but that the file no longer names falls in one of the ranges too,
 * so the chunk that covers it takes it back. Pure.
 *
 * Keys sort as Postgres sorts text under the "C" collation (by their UTF-8 bytes), so a range read in SQL holds the
 * same keys as the range cut here.
 */

/** Compares two strings by their UTF-8 bytes, as Postgres's "C" collation does. */
export function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** A key of an open item: its account and its item reference. */
export interface ItemKey {
  code: string;
  ref: string;
}

export function compareItemKeys(a: ItemKey, b: ItemKey): number {
  return compareBytes(a.code, b.code) || compareBytes(a.ref, b.ref);
}

/** A chunk's share of the keys: from `lo` (included) up to `hi` (left out); null is open-ended. */
export interface KeyRange<K, T> {
  lo: K | null;
  hi: K | null;
  items: T[];
}

/**
 * Cuts sorted items into ranges of at most `size`. The first range starts open and the last ends open, so together
 * they cover every key; no items at all still gives one range, which covers everything.
 */
export function cutRanges<K, T>(sorted: readonly T[], size: number, keyOf: (item: T) => K): KeyRange<K, T>[] {
  if (sorted.length === 0) return [{ lo: null, hi: null, items: [] }];
  const ranges: KeyRange<K, T>[] = [];
  for (let start = 0; start < sorted.length; start += size) {
    const next = start + size;
    ranges.push({
      lo: start === 0 ? null : keyOf(sorted[start] as T),
      hi: next < sorted.length ? keyOf(sorted[next] as T) : null,
      items: sorted.slice(start, next),
    });
  }
  return ranges;
}

/** Whether a key falls in a range, by the same comparison that cut it. */
export function inRange<K>(key: K, range: { lo: K | null; hi: K | null }, compare: (a: K, b: K) => number) {
  return (
    (range.lo === null || compare(key, range.lo) >= 0) && (range.hi === null || compare(key, range.hi) < 0)
  );
}
