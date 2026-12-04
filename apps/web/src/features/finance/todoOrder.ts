/**
 * To do's documents in the order To do had them when a document was opened from it, kept while the person steps from
 * one document to the next (Whombat finance.md). A decision moves a document in To do or takes it out of it; stepping
 * by the order To do has after each save would skip or repeat documents, and a count that grows would move the place.
 * To do keeps its order: each section's first 200 as it reads them for this, with any row it shows past them. A page
 * opened without To do (a reload) keeps the order of its own first read. Nothing is added to a kept order.
 */

/** Documents per To do section (ready, choice, look), in To do's order. */
export type TodoSections = readonly (readonly string[])[];

const kept = new Map<string, readonly string[]>();

/** Which To do an order belongs to: the box and the business the address names. */
export function todoOrderScope(burrow: string, admin: string | undefined): string {
  return `${burrow}|${admin ?? ''}`;
}

/** The sections' documents one after another, each once. */
export function todoFlat(sections: TodoSections): string[] {
  return [...new Set(sections.flat())];
}

/** To do's order: each section's first 200 (`read`), then the rows it shows past them (`shown`, after Show more). */
export function todoOrderOf(shown: TodoSections, read: TodoSections): string[] {
  const sections = Math.max(shown.length, read.length);
  return todoFlat(
    Array.from({ length: sections }, (_, i) => {
      const first = read[i] ?? [];
      return [...first, ...(shown[i] ?? []).filter((id) => !first.includes(id))];
    }),
  );
}

/** To do has these documents in this order: a document opened from it steps through them. */
export function keepTodoOrder(scope: string, order: readonly string[]): void {
  kept.clear();
  kept.set(scope, order);
}

/**
 * The order kept for this To do, else To do's order `now` (the page's read, section by section; null while it hasn't
 * read To do). A document that isn't in the kept order but is in To do was opened afresh, so To do's order now is kept
 * instead. `settled` says the read is current: a cached one that is being read again is never kept.
 */
export function keptTodoOrder(
  scope: string,
  now: TodoSections | null,
  current: string,
  settled: boolean,
): readonly string[] | null {
  const order = kept.get(scope);
  const nowFlat = now ? todoFlat(now) : null;
  if (order && (order.includes(current) || !nowFlat?.includes(current))) return order;
  if (!nowFlat) return null;
  if (settled) kept.set(scope, nowFlat);
  return nowFlat;
}

/** To do is open again: the order it has is the one to keep. */
export function forgetTodoOrder(): void {
  kept.clear();
}
