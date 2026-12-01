/**
 * What one cycle of the help desk poller may spend and sign (docs/decisions/freshworks.md): the account's per-minute
 * limit counts API credits, so a connection earns a few a minute, and a cycle signs at most a handful of new items.
 */
import type { HelpdeskNewItem } from './commands';

/** New tickets and answers one cycle signs at most; the rest come next time. */
export const EVENTS_PER_CYCLE = 20;
/**
 * API credits a connection earns a minute, and the most it may save up for a busy minute: a quiet minute costs one (the
 * bare list), a busy one the list again with its embeds (up to seven) and a credit or two a ticket.
 */
export const CREDITS_PER_MINUTE = 6;
export const CREDITS_BURST = 30;
/**
 * The most a cycle's first ticket may borrow from the next minutes when the minute's share is spent: enough for its
 * list with embeds, its own read, its group and a page of its conversations, so each cycle gets on, and no more.
 */
export const BORROW_MAX = 15;

/** API credits left to spend in one cycle. */
export class Budget {
  /** The most a borrower may owe now: lowered for a while so one part of the cycle borrows only a little. */
  borrowMax = BORROW_MAX;
  constructor(public left: number) {}
  /** Whether a read of `credits` fits; `borrow` lets it owe up to `borrowMax` to the next minutes. */
  allows(credits: number, borrow = false): boolean {
    return this.left - credits >= (borrow ? -Math.min(this.borrowMax, BORROW_MAX) : 0);
  }
  spend(credits: number): void {
    this.left -= credits;
  }
  /**
   * Runs `part` on the budget as it was before the last `credits` were spent: a part that goes first though it runs
   * after those reads. What it spends counts all the same.
   */
  async ahead<T>(credits: number, part: () => Promise<T>): Promise<T> {
    this.left += credits;
    try {
      return await part();
    } finally {
      this.left -= credits;
    }
  }
}

/** The new items a cycle signs: at most `EVENTS_PER_CYCLE`, and none signed before. */
export class Collector {
  readonly items: HelpdeskNewItem[] = [];
  /** The most it takes now: lowered for a while so one part of the cycle leaves the rest room. */
  cap = EVENTS_PER_CYCLE;
  readonly #keys = new Set<string>();
  readonly #known: (keys: string[]) => Promise<Set<string>>;
  constructor(known: (keys: string[]) => Promise<Set<string>>) {
    this.#known = known;
  }
  get full(): boolean {
    return this.items.length >= Math.min(this.cap, EVENTS_PER_CYCLE);
  }
  /** Takes the new ones of `candidates`, in their order, while there is room: whether every new one fit. */
  async add(candidates: readonly HelpdeskNewItem[]): Promise<boolean> {
    const fresh = candidates.filter((c) => !this.#keys.has(c.key));
    if (!fresh.length) return true;
    const known = await this.#known(fresh.map((c) => c.key));
    for (const c of fresh) {
      if (known.has(c.key)) continue;
      if (this.full) return false;
      this.items.push(c);
      this.#keys.add(c.key);
    }
    return true;
  }
}
