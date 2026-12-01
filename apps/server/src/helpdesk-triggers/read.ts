/**
 * One cycle's part of a connection's list of tickets updated since its cursor (docs/decisions/freshworks.md). Each read
 * is bare first, and again with what the triggers need embedded only when a ticket on it may fire. Each ticket is
 * remembered with the update it was looked at for; one read within a second or two of that update is looked at once
 * more, as it could change again in that second unseen. The list stays until every ticket on it is looked at, however
 * many cycles that takes; then the cursor moves to the help desk's clock when the list's first page was read, so a
 * ticket that changed after its page was read is in the next list. A ticket that can't be finished now (the budget, a
 * failure, a group's name not known yet) isn't marked looked at, and its read comes again next time. How the reads go
 * on without passing a ticket by is in `paging.ts`.
 */
import { HELPDESK_PRODUCT_NAMES } from '@whombat/core';
import {
  type DeskListIncludes,
  type DeskPage,
  DeskProblem,
  type DeskTicket,
  listCredits,
  NO_INCLUDES,
  PAGE_CREDITS,
} from './client';
import type { HelpdeskNewItem } from './commands';
import {
  type Block,
  HELPDESK_OVERLAP_MS,
  lastPage,
  lookedAt,
  nextBlock,
  onward,
  orderOf,
  RESTARTS_MAX,
  TIE_CHECKS,
  type Ties,
  ticketMap,
  tiesOf,
  trimSeen,
} from './paging';
import { keepApart, retriesOf, retryApart, type ThreadRetry } from './retries';
import type { HelpdeskCursor, HelpdeskCursorWrite } from './store';
import { CutShort, isNew, listens, type TicketContext, threadOf, ticketItems, type Window } from './tickets';

/** Pages of the ticket list one cycle reads at most. */
export const PAGES_PER_CYCLE = 3;
/** A ticket read within this of its last update may change again in that second unseen: it is looked at once more. */
const SAME_SECOND_MS = 2_000;

/** Something a cycle couldn't do as it should, said in the cursor without counting as a failure. */
export interface Notice {
  /** `incomplete`: some tickets or answers were passed by; `clock`: nothing is signed until the clock is known. */
  code: 'incomplete' | 'clock';
  message: string;
}

/** The tickets the last lists showed with their embeds, by id, and when that read was (the help desk's clock). */
export type Embedded = Map<string, { ticket: DeskTicket; readAt: number }>;

/** What reading the list needs besides the ticket context. */
export interface ListContext extends TicketContext {
  /** What the list embeds now; `asked` hears what each read of it asked for. */
  include: DeskListIncludes;
  asked: (include: DeskListIncludes) => void;
  /** Kept between cycles while the list is read: a ticket unchanged since needs no second embedded read. */
  embedded: Embedded;
  /** The box's clock now. */
  now: number;
}

/** The cursor as a cycle leaves it. */
export type ListCursor = Pick<
  HelpdeskCursorWrite,
  | 'since'
  | 'seen'
  | 'done'
  | 'position'
  | 'nextSince'
  | 'listSince'
  | 'anchors'
  | 'restarts'
  | 'ties'
  | 'thread'
  | 'retries'
>;

/** What a cycle found: the items to sign, and where the cursor goes. */
export interface Found {
  items: HelpdeskNewItem[];
  /** Every ticket on the list was looked at: the next list starts. */
  complete: boolean;
  cursor: ListCursor;
  /** A read that failed part way: what came before it still counts. */
  problem: DeskProblem | null;
  notice: Notice | null;
}

export async function readList(ctx: ListContext, cursor: HelpdeskCursor, baseline: Date): Promise<Found> {
  const { id, desk, budget, collector, clocks, include, embedded: kept } = ctx;
  const { triggers } = ctx.listened;
  const name = HELPDESK_PRODUCT_NAMES[desk.product];
  const since = cursor.since;
  const w: Window = { windowStart: new Date(since.getTime() - HELPDESK_OVERLAP_MS), baseline };
  const seen: Record<string, string> = { ...(cursor.seen ?? {}) };
  // Where the list began; without it (a list begun before the poller kept it) the list is begun again.
  let listFrom = cursor.nextSince;
  let from = (listFrom && cursor.listSince) || w.windowStart;
  let position = listFrom ? Math.max(0, cursor.position) : 0;
  let anchors = listFrom ? ticketMap(cursor.anchors) : null;
  let restarts = listFrom ? Math.max(0, cursor.restarts) : 0;
  let ties: Ties | null = listFrom ? tiesOf(cursor.ties) : null;
  // The tickets looked at on the reads around the position, kept apart from `seen` (which keeps only the newest
  // updates): the work on a read is never forgotten before the list goes past it.
  let done: Record<string, string> = (listFrom && ticketMap(cursor.done)) || {};
  const state = { thread: listFrom ? threadOf(cursor.thread) : null };
  let retries: ThreadRetry[] = retriesOf(cursor.retries);
  // The tickets this cycle looked at, with their update: one to look at once more isn't looked at twice now.
  const handled = new Map<string, string>();
  const mark = (t: DeskTicket) => done[t.id] ?? seen[t.id];
  const fresh = (t: DeskTicket) => handled.get(t.id) !== lookedAt(t) && mark(t) !== lookedAt(t);
  const marks = (tickets: readonly DeskTicket[]): Record<string, string> =>
    Object.fromEntries(
      tickets.flatMap((t) => {
        const v = mark(t);
        return v ? [[t.id, v] as const] : [];
      }),
    );
  const mayFire = (t: DeskTicket) =>
    (isNew(t, w) && listens(id, triggers, 'ticket_created', t, undefined)) ||
    (!!t.requesterId && listens(id, triggers, 'requester_replied', t, undefined));
  // A kept ticket is used again only when it was read well after its last update: one read within a second or two of
  // it may have changed again in that second unseen (its stats as old as that read), and one to look at once more is
  // read again for the same reason.
  const unchanged = (t: DeskTicket) => {
    const k = kept.get(t.id);
    return k &&
      lookedAt(k.ticket) === lookedAt(t) &&
      t.updatedAt.getTime() < k.readAt - SAME_SECOND_MS &&
      !mark(t)?.startsWith('~')
      ? k.ticket
      : null;
  };
  let problem: DeskProblem | null = null;
  let notice: Notice | null = null;
  let complete = false;
  // A read of the list worked this cycle: a refusal after it is about one ticket, not the key.
  let listed = false;
  // The cycle's first ticket may borrow credits when the minute's share is spent: a ticket left unfinished comes
  // first again next time, so this way each cycle gets on.
  let borrow = true;

  /** Looks at the tickets of one read, `bare`: whether every one of them is looked at now. */
  const lookAt = async (block: Block, bare: DeskPage): Promise<boolean> => {
    const readAt = (bare.at ?? clocks.deskNow(id)).getTime();
    const remember = (t: DeskTicket) => {
      const v = t.updatedAt.getTime() >= readAt - SAME_SECOND_MS ? `~${lookedAt(t)}` : lookedAt(t);
      seen[t.id] = v;
      done[t.id] = v;
      handled.set(t.id, lookedAt(t));
    };
    const waiting = bare.tickets.filter((t) => fresh(t) && mayFire(t));
    for (const t of bare.tickets) if (fresh(t) && !waiting.includes(t)) remember(t);
    if (!waiting.length) return true;
    let tickets = waiting.map(unchanged).filter((t): t is DeskTicket => t !== null);
    if (tickets.length < waiting.length) {
      if (!budget.allows(listCredits(desk.product, include), borrow)) return false;
      ctx.asked(include);
      const full = await desk.tickets(from, block.page, include, block.perPage);
      const fullAt = (full.at ?? clocks.deskNow(id)).getTime();
      for (const t of full.tickets) kept.set(t.id, { ticket: t, readAt: fullAt });
      tickets = full.tickets.filter(fresh);
    }
    for (const ticket of tickets) {
      if (collector.full) return false;
      let looked: boolean;
      try {
        looked = await ticketItems(ctx, w, ticket, borrow, state);
      } catch (err) {
        if (err instanceof CutShort) {
          // Not shown in full (refused to the key, or a later page of its thread): the ticket is tried again apart,
          // so the list goes on.
          const dropped = keepApart(retries, ticket.id, err.page, w.windowStart, ctx.now);
          if (dropped) notice = cutNotice(name, dropped);
          looked = true;
        } else if (err instanceof DeskProblem && (err.code === 'not_found' || err.code === 'rejected')) {
          // Gone since it was listed, or a ticket the help desk won't show (archived): nothing to sign for it, and
          // no reason to stop the others.
          looked = true;
        } else throw err;
      }
      if (!looked) return false;
      remember(ticket);
      borrow = false;
    }
    // One the embedded read no longer showed (deleted, or moved on by a change) waits for the read's next time.
    return waiting.every((t) => {
      const h = handled.get(t.id);
      return h !== undefined && Date.parse(h) >= t.updatedAt.getTime();
    });
  };

  /** Tries at most `max` tickets kept apart that are due again; the first of the cycle may borrow, as a ticket may. */
  const retry = async (max?: number) => {
    const retried = await retryApart(ctx, baseline, retries, ctx.now, max, borrow);
    if (retried.tried) borrow = false;
    retries = retried.retries;
    const gaveUp = retried.gaveUp.at(-1);
    if (gaveUp) notice = cutNotice(name, gaveUp);
    if (retried.problem) throw retried.problem;
  };

  try {
    for (let read = 0; read < PAGES_PER_CYCLE; read++) {
      if (read > 0 && !budget.allows(PAGE_CREDITS)) break;
      const block = nextBlock(position, lastPage(desk.product));
      if (!block) {
        // Freshdesk shows no page of a list past its 300th, and more tickets than that changed within a second or two:
        // the list goes on from the next second, and says some were passed by.
        notice = {
          code: 'incomplete',
          message: `${name} shows only the first 30,000 tickets of a list, and more than that changed at the same moment: some of them weren’t looked at.`,
        };
        from = new Date(from.getTime() + 1000);
        position = 0;
        anchors = null;
        restarts = 0;
        ties = null;
        continue;
      }
      ctx.asked(NO_INCLUDES);
      const bare = await clocks.timed(id, () => desk.tickets(from, block.page, NO_INCLUDES, block.perPage));
      listFrom ??= bare.at ?? clocks.deskNow(id);
      // Without a narrow measure of the help desk's clock (just after a start, when its answers are slow), an item's
      // time could seem earlier than it was and miss an automation that began listening just before: nothing is
      // signed until a quicker answer.
      if (!clocks.good(id)) {
        notice = {
          code: 'clock',
          message: `${name} answered too slowly to tell the time there: new tickets wait for a quicker answer.`,
        };
        break;
      }
      // The oldest ticket kept apart that is due goes first, so a busy list doesn't starve it.
      if (!listed) {
        listed = true;
        await retry(1);
      }
      // Past the list's start, the read must show a ticket the last one showed, unchanged: then nothing between them
      // was passed by. Otherwise the list moved more than the reads overlap (tickets before it deleted), and it is
      // read again from its start; what was looked at is remembered, so that costs a bare read a page. A help desk
      // that lists tickets with the same time in another order on each page never shows one: after a few restarts the
      // list goes on without the proof, and gets another pass before it moves on.
      if (position > 0 && !bare.tickets.some((t) => anchors?.[t.id] === lookedAt(t))) {
        if (restarts < RESTARTS_MAX) {
          restarts++;
          position = 0;
          anchors = null;
          continue;
        }
        notice = {
          code: 'incomplete',
          message: `${name} kept listing tickets in another order, so the list was read on without proof that none was passed by.`,
        };
        if (!ties?.checks) ties = { checks: 0, open: true };
      }
      const freshHere = new Set(bare.tickets.filter(fresh).map((t) => t.id));
      if (!(await lookAt(block, bare))) break;
      // On Freshdesk's last page, a full page may have more after it that the help desk doesn't show.
      const more = bare.more || (block.page >= lastPage(desk.product) && bare.count >= block.perPage);
      // Freshdesk: on from the read's last update less a second, as the help desk's times are to the second; a read
      // that all changed within that second goes on by position instead.
      const last = bare.tickets.at(-1)?.updatedAt;
      const jump = desk.product === 'freshdesk' && more && last ? new Date(last.getTime() - 1000) : null;
      if (!more || (jump && jump > from)) {
        // Before moving past tickets that share one time and were read by position, another pass over the list
        // shows none of them was passed by.
        if (ties?.open && ties.checks < TIE_CHECKS) {
          position = 0;
          anchors = null;
          ties = { checks: ties.checks + 1, open: false };
          continue;
        }
        if (ties?.open)
          notice = {
            code: 'incomplete',
            message: `${name} kept listing tickets with the same time in another order: some of them may not have been looked at.`,
          };
        ties = null;
        if (!more || !jump) {
          complete = true;
          break;
        }
        // The next list starts with this read's last second.
        done = marks(bare.tickets);
        from = jump;
        position = 0;
        anchors = null;
        restarts = 0;
        continue;
      }
      const next = onward(desk.product, block, bare, position);
      if (next.tie !== null) {
        // On by position through tickets that share one time: on the first pass that needs another to show none was
        // passed by, and so does a later pass that still finds one of them new.
        const order = orderOf(desk.product);
        const newHere = bare.tickets.some((t) => order(t) === next.tie && freshHere.has(t.id));
        ties = { checks: ties?.checks ?? 0, open: !!ties?.open || !ties?.checks || newHere };
      }
      done = marks(bare.tickets);
      position = next.position;
      anchors = next.anchors;
    }
  } catch (err) {
    if (!(err instanceof DeskProblem)) throw err;
    problem = err;
  }

  // The other tickets kept apart that are due, with what the cycle has left.
  if (!problem && listed)
    await retry().catch((err: unknown) => {
      if (!(err instanceof DeskProblem)) throw err;
      problem = err;
    });

  // Signed oldest first, whichever ticket they are on.
  const items = collector.items.sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));
  if (complete) {
    // Every read done and every ticket on them looked at: the next list starts where this one began, so a ticket that
    // changed after its read is in it.
    const next = listFrom && listFrom > since ? listFrom : since;
    return {
      items,
      complete,
      cursor: {
        since: next,
        seen: trimSeen(seen, next),
        done: {},
        position: 0,
        nextSince: null,
        listSince: null,
        anchors: null,
        restarts: 0,
        ties: null,
        thread: null,
        retries,
      },
      problem,
      notice,
    };
  }
  return {
    items,
    complete,
    cursor: {
      since,
      seen: trimSeen(seen, since),
      done,
      position,
      nextSince: listFrom,
      listSince: from.getTime() !== w.windowStart.getTime() ? from : null,
      anchors,
      restarts,
      ties,
      thread: state.thread,
      retries,
    },
    problem,
    notice,
  };
}

/** The words when a ticket kept apart is given up. */
const cutNotice = (name: string, ticketId: string): Notice => ({
  code: 'incomplete',
  message: `${name} didn’t show ticket ${ticketId} in full after several tries, so it may not have started the automations it should have.`,
});
