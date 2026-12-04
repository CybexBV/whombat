/**
 * To do's documents in the order they had when a document was opened from To do, kept while the person steps from one
 * document to the next (Whombat finance.md). A decision moves a document in To do or takes it out of it; stepping by
 * the order To do has after each save would skip or repeat documents. Opening To do again starts afresh.
 */
const kept = new Map<string, readonly string[]>();

/**
 * The order kept for this To do (`scope`: the box and the business the address names), else To do's order now. A
 * document that isn't in the kept order but is in To do was opened afresh, so To do's order now is kept instead.
 * `settled` says the read of To do is current: a cached one that is being read again is never kept.
 */
export function keptTodoOrder(
  scope: string,
  now: readonly string[],
  current: string,
  settled: boolean,
): readonly string[] {
  const order = kept.get(scope);
  if (order && (order.includes(current) || !now.includes(current))) return order;
  if (settled) kept.set(scope, now);
  return now;
}

/** To do is open again: the next document opened from it steps through To do's order as it is then. */
export function forgetTodoOrder(): void {
  kept.clear();
}
