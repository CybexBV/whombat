/**
 * The newest update of each ticket any read showed (docs/decisions/freshworks.md): the list's reads, bare and with
 * embeds, a ticket's own read and the reads of tickets kept apart, in this cycle and the ones before, kept in the
 * cursor. The help desk's copies of a ticket can lag behind one another, and what decides an automation (the
 * priority, group, type and requester) comes from the newest, so nothing is decided on a copy older than this.
 */
import type { DeskTicket } from './client';
import { HELPDESK_OVERLAP_MS, SEEN_MAX, ticketMap } from './paging';

/**
 * The newer of two copies of one ticket; of two with the same time, the second when they say the same about what
 * decides an automation, else null: the help desk changed it twice within that second and neither copy shows which
 * came last, so it is looked at again later.
 */
export function newerCopy(a: DeskTicket, b: DeskTicket): DeskTicket | null {
  if (a.updatedAt.getTime() !== b.updatedAt.getTime()) return a.updatedAt > b.updatedAt ? a : b;
  const same =
    a.priority === b.priority &&
    a.requesterId === b.requesterId &&
    (a.partial || b.partial || (a.groupId === b.groupId && a.type === b.type));
  return same ? b : null;
}

export class NewestCopies {
  readonly #at = new Map<string, number>();

  /** From what a cursor kept: tickets by id with their newest update. */
  constructor(kept: unknown) {
    for (const [id, at] of Object.entries(ticketMap(kept) ?? {})) {
      const time = Date.parse(at);
      if (!Number.isNaN(time)) this.#at.set(id, time);
    }
  }

  /** Takes in the copies a read showed. */
  see(tickets: readonly DeskTicket[]): void {
    for (const t of tickets) this.#at.set(t.id, Math.max(this.#at.get(t.id) ?? 0, t.updatedAt.getTime()));
  }

  /** Whether this copy is as new as any seen of its ticket. */
  isNewest(t: DeskTicket): boolean {
    return t.updatedAt.getTime() >= (this.#at.get(t.id) ?? 0);
  }

  /** Takes in a copy read now: whether it is as new as any seen of its ticket before. */
  take(t: DeskTicket): boolean {
    const newest = this.isNewest(t);
    this.see([t]);
    return newest;
  }

  /**
   * What the cursor keeps: the tickets updated within the overlap before `since` or later (no list shows an older
   * copy), the newest `SEEN_MAX` of them, and every ticket in `keep` whatever the cap: one kept apart, read on its own
   * whenever it is, and one on a read the cycle didn't finish, read again next time.
   */
  kept(since: Date, keep: Iterable<string>): Record<string, string> {
    const from = since.getTime() - HELPDESK_OVERLAP_MS;
    const recent = [...this.#at]
      .filter(([, at]) => at >= from)
      .sort(([, a], [, b]) => b - a)
      .slice(0, SEEN_MAX);
    const out = Object.fromEntries(recent.map(([id, at]) => [id, new Date(at).toISOString()]));
    for (const id of keep) {
      const at = this.#at.get(id);
      if (at !== undefined) out[id] = new Date(at).toISOString();
    }
    return out;
  }
}
