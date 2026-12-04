/**
 * *Book all*'s run, apart from the screen: each ready draft in turn, and right after each the payments the box books
 * with it. A draft that needs a look is skipped with its reason, and so is one an earlier booking of the run made again;
 * one that can't be booked stops the run. A payment that gets a reason to look once its receipt is booked, or can't be
 * booked, is named with its reason, and the run goes on.
 */
import type { BookAllFollower } from './receiptModel';

/** One ready draft as To do lists it. */
export interface BookAllStep {
  key: string;
  name: string;
  proposal: { id: string; version: number };
}

export interface BookAllOutcome {
  booked: number;
  /** The draft that stopped the run (at most one), then payments that couldn't be booked. */
  failed: { name: string; reason: string }[];
  /** Ready drafts that need a look: they stay in To do with their reason. */
  skipped: { key: string; reason: string }[];
  /** Payments left for the owner because booking their receipt gave them a reason to look. */
  looked: { name: string; reason: string }[];
}

export async function runBookAll(
  steps: readonly BookAllStep[],
  followersOf: (id: string) => readonly BookAllFollower[],
  deps: {
    approve: (proposal: { id: string; version: number }) => Promise<unknown>;
    /** The words of a refusal that asks for a look, else null. */
    lookWords: (error: unknown) => string | null;
    /** The words of a refusal of a draft made again meanwhile, else null (a ready draft's is skipped). */
    outdatedWords?: (error: unknown) => string | null;
    /** The words of any other refusal. */
    words: (error: unknown) => string;
  },
): Promise<BookAllOutcome> {
  const out: BookAllOutcome = { booked: 0, failed: [], skipped: [], looked: [] };
  for (const step of steps) {
    try {
      await deps.approve(step.proposal);
      out.booked += 1;
    } catch (error) {
      const look = deps.lookWords(error) ?? deps.outdatedWords?.(error) ?? null;
      if (look !== null) {
        out.skipped.push({ key: step.key, reason: look });
        continue;
      }
      out.failed.push({ name: step.name, reason: deps.words(error) });
      break;
    }
    for (const next of followersOf(step.proposal.id)) {
      try {
        await deps.approve({ id: next.id, version: next.version });
        out.booked += 1;
      } catch (error) {
        const look = deps.lookWords(error);
        if (look !== null) out.looked.push({ name: next.description, reason: look });
        else out.failed.push({ name: next.description, reason: deps.words(error) });
      }
    }
  }
  return out;
}
