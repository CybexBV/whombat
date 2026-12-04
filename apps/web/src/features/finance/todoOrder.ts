/**
 * To do's documents in the order To do had them when a document was opened from it, kept while the person steps from
 * one document to the next (Whombat finance.md). A decision moves a document in To do or takes it out of it; stepping
 * by the order To do has after each save would skip or repeat documents, and a count that grows would move the place.
 * To do keeps its order: each section's first 200 as it reads them for this, with any row it shows past them. A page
 * opened without To do (a reload) keeps the order of its own first read. A section To do was still reading when the
 * document was opened is filled in once, from the page's first read, after everything already kept; nothing else is
 * ever added to a kept order, so a place once shown never moves.
 * Only a read of every section in full can say a document left To do: one missing from a section's first 200 may only
 * have moved past them. A decision on the page that takes a document out says so too.
 */

/** Documents per To do section (ready, choice, look), in To do's order. */
export type TodoSections = readonly (readonly string[])[];

interface Kept {
  order: readonly string[];
  /** Sections (by index) To do hadn't read yet: the page's first read adds their documents. */
  pending: readonly number[];
  /** How many answers each of the page's reads of To do has had, as last drawn. */
  answers: readonly number[];
  /** Documents a decision on the page took out of To do, with the reads' answers when its save was done. */
  finished: Map<string, readonly number[]>;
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

/**
 * To do has these documents in this order: a document opened from it steps through them. `pending` names the sections
 * (by index) To do was still reading.
 */
export function keepTodoOrder(
  scope: string,
  order: readonly string[],
  pending: readonly number[] = [],
): void {
  kept.clear();
  kept.set(scope, { order, pending, answers: [], finished: new Map() });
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
  const entry = kept.get(scope);
  const nowFlat = now ? todoFlat(now) : null;
  if (entry && (entry.order.includes(current) || !nowFlat?.includes(current))) {
    if (entry.pending.length > 0 && now && settled) {
      const more = todoFlat(entry.pending.map((i) => now[i] ?? [])).filter((id) => !entry.order.includes(id));
      entry.order = [...entry.order, ...more];
      entry.pending = [];
    }
    return entry.order;
  }
  if (!nowFlat) return null;
  if (settled) kept.set(scope, { order: nowFlat, pending: [], answers: [], finished: new Map() });
  return nowFlat;
}

/** How many answers each of the page's reads of To do has had now, section by section. */
export function noteTodoAnswers(scope: string, answers: readonly number[]): void {
  const entry = kept.get(scope);
  if (entry) entry.answers = answers;
}

/**
 * The documents of `order` still in To do. One a decision on the page took out is gone until every section has been read
 * again since that save and shows it; otherwise what the page's read `now` shows is in To do, and one it doesn't left
 * only when `now` holds every section in full (`complete`).
 */
export function todoOpen(
  scope: string,
  order: readonly string[],
  now: TodoSections | null,
  complete: boolean,
): string[] {
  const entry = kept.get(scope);
  const live = now ? new Set(now.flat()) : null;
  const readSince = (before: readonly number[]) =>
    before.length > 0 && before.every((n, i) => (entry?.answers[i] ?? 0) > n);
  return order.filter((id) => {
    const finished = entry?.finished.get(id);
    if (finished && !(live?.has(id) && readSince(finished))) return false;
    if (live?.has(id)) return true;
    return !(live && complete);
  });
}

/** A decision on the page took this document out of To do; its save is done. */
export function finishTodoDocument(scope: string, id: string): void {
  const entry = kept.get(scope);
  entry?.finished.set(id, entry.answers.length > 0 ? entry.answers : [0, 0, 0]);
}

/** To do is open again: the order it has is the one to keep. */
export function forgetTodoOrder(): void {
  kept.clear();
}
