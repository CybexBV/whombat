/**
 * Which of a bank account's statements starts first and which ends last (docs/architecture/finance.md, Imports): by
 * their days, then by the bank's times where every one of them on that day gives one, then by their balances (one opens
 * where the other closed). When that still leaves statements with other figures, the order can't be told: nothing is
 * guessed from where the file or the list happens to put them. The statement before another (`lastBefore`) is chosen
 * the same way, by the import's preview and the Bank route alike: of those that end before it starts (`endsBefore`).
 */

/** What ordering a statement needs. Times in milliseconds, null when its file gave only days. */
export interface Bounds {
  fromDate: string;
  toDate: string;
  fromAt: number | null;
  toAt: number | null;
  opening: number | null;
  closing: number | null;
}

/** Whether `a` runs into `b`: `b` opens where `a` closed, and not the other way round. */
const runsInto = (a: Bounds, b: Bounds): boolean =>
  a.closing !== null && a.closing === b.opening && a.opening !== b.closing;

/**
 * The statement that ends last: of those ending on the last day, the one ending latest by the bank's times, else the
 * one no other runs on from. `known` is false when statements with other closing balances are left.
 */
export function lastOf<T extends Bounds>(items: readonly T[]): { item: T | undefined; known: boolean } {
  const day = items.reduce<string | null>((d, i) => (d === null || i.toDate > d ? i.toDate : d), null);
  let left = items.filter((i) => i.toDate === day);
  if (left.length > 1 && left.every((i) => i.toAt !== null)) {
    const at = Math.max(...left.map((i) => i.toAt as number));
    left = left.filter((i) => i.toAt === at);
  }
  const ends = left.filter((c) => !left.some((o) => o !== c && runsInto(c, o)));
  const pick = ends.length > 0 ? ends : left;
  const [item] = pick;
  return { item, known: pick.every((c) => c.closing === item?.closing) };
}

/**
 * The statement that starts first: of those starting on the first day, the one starting earliest by the bank's times,
 * else the one that runs on from no other. `known` is false when statements with other opening balances are left.
 */
export function firstOf<T extends Bounds>(items: readonly T[]): { item: T | undefined; known: boolean } {
  const day = items.reduce<string | null>((d, i) => (d === null || i.fromDate < d ? i.fromDate : d), null);
  let left = items.filter((i) => i.fromDate === day);
  if (left.length > 1 && left.every((i) => i.fromAt !== null)) {
    const at = Math.min(...left.map((i) => i.fromAt as number));
    left = left.filter((i) => i.fromAt === at);
  }
  const starts = left.filter((c) => !left.some((o) => o !== c && runsInto(o, c)));
  const pick = starts.length > 0 ? starts : left;
  const [item] = pick;
  return { item, known: pick.every((c) => c.opening === item?.opening) };
}

/**
 * Whether `item` ends before `of` starts: on an earlier day, or on its first day when both give times and `item` ends
 * at or before its start (a morning export before the afternoon's). Without both times, a statement of the same day is
 * never before it: which part of the day each holds isn't known.
 */
export function endsBefore(item: Bounds, of: Pick<Bounds, 'fromDate' | 'fromAt'>): boolean {
  if (item.toDate < of.fromDate) return true;
  return item.toDate === of.fromDate && item.toAt !== null && of.fromAt !== null && item.toAt <= of.fromAt;
}

/**
 * The statement before another: of those that end before it starts (`endsBefore`), the one that ends last (`lastOf`),
 * whose closing balance it should open at. `known` is false when statements of that last day with other closing
 * balances are left; with none before it, there is none and that is known.
 */
export function lastBefore<T extends Bounds>(
  items: readonly T[],
  of: Pick<Bounds, 'fromDate' | 'fromAt'>,
): { item: T | undefined; known: boolean } {
  return lastOf(items.filter((i) => endsBefore(i, of)));
}

/** A stored statement as ordering weighs it, beside the row it came from (`row`): its times in milliseconds. */
export function rowBounds<
  T extends {
    fromDate: string;
    toDate: string;
    fromAt: Date | null;
    toAt: Date | null;
    openingBalance: number;
    closingBalance: number;
  },
>(row: T): Bounds & { row: T } {
  return {
    row,
    fromDate: row.fromDate,
    toDate: row.toDate,
    fromAt: row.fromAt?.getTime() ?? null,
    toAt: row.toAt?.getTime() ?? null,
    opening: row.openingBalance,
    closing: row.closingBalance,
  };
}
