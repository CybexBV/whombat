/**
 * To do's documents in the order To do showed them when a document was opened from it, kept while the person steps from
 * one document to the next (Whombat finance.md). A decision moves a document in To do or takes it out of it; stepping
 * by the order To do has after each save would skip or repeat documents. To do keeps the order it shows; a document page
 * opened without it (a reload) keeps the order of its own first read of To do.
 */
const kept = new Map<string, readonly string[]>();

/** Which To do an order belongs to: the box and the business the address names. */
export function todoOrderScope(burrow: string, admin: string | undefined): string {
  return `${burrow}|${admin ?? ''}`;
}

/** To do shows these documents in this order: a document opened from it steps through them. */
export function keepTodoOrder(scope: string, shown: readonly string[]): void {
  kept.clear();
  kept.set(scope, shown);
}

/**
 * The order kept for this To do, else To do's order `now` (null while the page hasn't read it). A document that isn't
 * in the kept order but is in To do was opened afresh, so To do's order now is kept instead. `settled` says the read of
 * To do is current: a cached one that is being read again is never kept.
 */
export function keptTodoOrder(
  scope: string,
  now: readonly string[] | null,
  current: string,
  settled: boolean,
): readonly string[] | null {
  const order = kept.get(scope);
  if (order && (order.includes(current) || !now?.includes(current))) return order;
  if (!now) return null;
  if (settled) kept.set(scope, now);
  return now;
}

/** To do is open again: what it shows next is the order to keep. */
export function forgetTodoOrder(): void {
  kept.clear();
}
