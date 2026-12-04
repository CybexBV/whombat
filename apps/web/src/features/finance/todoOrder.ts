/**
 * To do's documents in the order To do showed them when a document was opened from it, kept while the person steps from
 * one document to the next (Whombat finance.md). A decision moves a document in To do or takes it out of it; stepping
 * by the order To do has after each save would skip or repeat documents. To do keeps the rows it shows, section by
 * section; the document page's first read of To do adds each section's documents past those rows, once. A page opened
 * without To do (a reload) keeps the order of its own first read.
 */

/** Documents per To do section (ready, choice, look), in To do's order. */
export type TodoSections = readonly (readonly string[])[];

interface Kept {
  sections: TodoSections;
  /** Whether the page's own read added what To do's shown rows left out. */
  read: boolean;
}

const kept = new Map<string, Kept>();

/** Which To do an order belongs to: the box and the business the address names. */
export function todoOrderScope(burrow: string, admin: string | undefined): string {
  return `${burrow}|${admin ?? ''}`;
}

/** The sections' documents one after another, each once. */
export function todoFlat(sections: TodoSections): string[] {
  return [...new Set(sections.flat())];
}

/** To do shows these documents in these sections: a document opened from it steps through them. */
export function keepTodoOrder(scope: string, shown: TodoSections): void {
  kept.clear();
  kept.set(scope, { sections: shown, read: false });
}

/**
 * The order kept for this To do, else To do's order `now` (the page's read, section by section; null while it hasn't
 * read To do). A document that isn't in the kept order but is in To do was opened afresh, so To do's order now is kept
 * instead. `settled` says the read is current: a cached one that is being read again is never kept or added.
 */
export function keptTodoOrder(
  scope: string,
  now: TodoSections | null,
  current: string,
  settled: boolean,
): string[] | null {
  let entry = kept.get(scope);
  if (entry && !entry.read && now && settled) {
    const shown = new Set(entry.sections.flat());
    entry = {
      sections: now.map((section, i) => [
        ...(entry?.sections[i] ?? []),
        ...section.filter((id) => !shown.has(id)),
      ]),
      read: true,
    };
    kept.set(scope, entry);
  }
  const order = entry ? todoFlat(entry.sections) : null;
  const nowFlat = now ? todoFlat(now) : null;
  if (order && (order.includes(current) || !nowFlat?.includes(current))) return order;
  if (!now || !nowFlat) return null;
  if (settled) kept.set(scope, { sections: now, read: true });
  return nowFlat;
}

/** To do is open again: what it shows next is the order to keep. */
export function forgetTodoOrder(): void {
  kept.clear();
}
