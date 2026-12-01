/**
 * One cycle's part of a connection's list of tickets updated since its cursor (docs/decisions/freshworks.md). Each read
 * is bare first, and again with what the triggers need embedded only when a ticket on it may fire; each ticket on it is
 * decided on the newest copy any read showed (`copies.ts`), read on its own when the cycle has none as new. Each ticket
 * is remembered with the update it was looked at for; one read within a second or two of that update is looked at
 * once more, as it could change again in that second unseen. The list stays until every ticket on it is looked at,
 * however many cycles that takes; then the cursor moves to the help desk's clock when the list's first page was read,
 * so a ticket that changed after its page was read is in the next list. A ticket that can't be finished now (the
 * budget, a failure, a group's name not known yet) isn't marked looked at, and its read comes again next time; one
 * the help desk won't show in full or as it is now (a page or the ticket refused, a group the key isn't let see, a
 * copy older than one seen) is kept apart (`retries.ts`), so the list goes on. How the reads go on without passing a
 * ticket by is in `paging.ts`.
 */
import { HELPDESK_PRODUCT_NAMES } from '@whombat/core';
import { BORROW_MAX, EVENTS_PER_CYCLE } from './budget';
import {
  type DeskListIncludes,
  type DeskPage,
  DeskProblem,
  type DeskTicket,
  listCredits,
  NO_INCLUDES,
  PAGE_CREDITS,
  TICKET_CREDITS,
  ticketCredits,
} from './client';
import type { HelpdeskNewItem } from './commands';
import { NewestCopies, newerCopy } from './copies';
import {
  type Block,
  HELPDESK_OVERLAP_MS,
  lastPage,
  lookedAt,
  nextBlock,
  onward,
  orderOf,
  RESTARTS_MAX,
  seenTime,
  TIE_CHECKS,
  type Ties,
  ticketMap,
  tiesOf,
  trimSeen,
} from './paging';
import { keepApart, retriesOf, retryApart, type ThreadRetry } from './retries';
import type { HelpdeskCursor, HelpdeskCursorWrite } from './store';
import {
  CutShort,
  isNew,
  listens,
  ownRead,
  type TicketContext,
  threadOf,
  ticketItems,
  type Window,
} from './tickets';

/** Pages of the ticket list one cycle reads at most. */
export const PAGES_PER_CYCLE = 3;
/** A ticket read within this of its last update may change again in that second unseen: it is looked at once more. */
const SAME_SECOND_MS = 2_000;
/** The items the ticket kept apart that goes first may sign at most: the list keeps the rest of the cycle's. */
const EARLY_RETRY_ITEMS = 5;
/** Tickets kept apart at once for a 403 that say the key itself may not be allowed to read them. */
const FORBIDDEN_MANY = 3;
/**
 * A ticket kept apart that has been due this long is overdue: it may borrow a little ahead of the list (its own read
 * and two pages of its thread, enough to get on by a page), so the list's new tickets can't keep it waiting for good.
 */
const RETRY_OVERDUE_MS = 3 * 60_000;
const RETRY_BORROW_MAX = TICKET_CREDITS + 2 * PAGE_CREDITS;

/** Something a cycle couldn't do as it should, said in the cursor for a day without counting as a failure. */
export interface Notice {
  /**
   * `incomplete`: some tickets or answers were passed by; `access`: the key's agent may not see several tickets;
   * `group`: it may not see the group of tickets an automation needs the group of.
   */
  code: 'incomplete' | 'access' | 'group';
  message: string;
  /** `access`, `group`: how many tickets. */
  count?: number;
}

/** That tickets were passed by says more than that the key may not see some or their group. */
export const noticeRank = (code: string | null | undefined) =>
  code === 'incomplete' ? 2 : code === 'access' || code === 'group' ? 1 : 0;

/** The tickets the last lists showed with their embeds, by id, and when that read was (the help desk's clock). */
export type Embedded = Map<string, { ticket: DeskTicket; readAt: number }>;

/** What reading the list needs besides the ticket context (whose copies come from the cursor). */
export interface ListContext extends Omit<TicketContext, 'copies'> {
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
  | 'newest'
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
  /** The words while the help desk's clock can't be told, so nothing is signed. */
  clock: string | null;
  /** A read of the list worked with the help desk's clock known: the cycle could sign. */
  usable: boolean;
}

export async function readList(list: ListContext, cursor: HelpdeskCursor, baseline: Date): Promise<Found> {
  // The newest update of each ticket seen, in this cycle and the ones before: every read takes its copies in, and
  // nothing is decided on an older copy (the help desk's copies catching up), whichever read it came from.
  const copies = new NewestCopies(cursor.newest);
  const ctx = { ...list, copies };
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
  // New to look at: newer than the copy looked at before, or that same one to look at once more (`~`), and not
  // looked at in this cycle.
  const fresh = (t: DeskTicket) => {
    const at = t.updatedAt.getTime();
    const h = handled.get(t.id);
    if (h !== undefined && Date.parse(h) >= at) return false;
    const m = mark(t);
    return !m || at > seenTime(m) || (at === seenTime(m) && m.startsWith('~'));
  };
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
  // What the cycle says: one of tickets passed by before one of what the key may not see; else the later.
  const raise = (n: Notice) => {
    if (!notice || noticeRank(n.code) >= noticeRank(notice.code)) notice = n;
  };
  let clock: string | null = null;
  let complete = false;
  // A read of the list worked this cycle: a refusal after it is about one ticket, not the key.
  let listed = false;
  // The cycle's first ticket may borrow credits when the minute's share is spent: a ticket left unfinished comes
  // first again next time, so this way each cycle gets on.
  let borrow = true;

  /**
   * Looks at one ticket by `read`: the copy it is done with now (the one decided on, or `ticket` when it is gone or
   * kept apart), or null when it goes on next time.
   */
  const settle = async (
    ticket: DeskTicket,
    read: () => Promise<DeskTicket | null>,
  ): Promise<DeskTicket | null> => {
    try {
      return await read();
    } catch (err) {
      if (err instanceof CutShort) {
        // Not shown in full or as it is now (refused to the key's agent, a later page of its thread, a copy older
        // than one seen): the ticket is tried again apart, so the list goes on.
        const dropped = keepApart(retries, ticket.id, err, w.windowStart, ctx.now);
        if (dropped) raise(cutNotice(name, dropped));
        return ticket;
      }
      // Gone since it was listed, or a ticket the help desk won't show (archived): nothing to sign for it, and no
      // reason to stop the others.
      if (err instanceof DeskProblem && (err.code === 'not_found' || err.code === 'rejected')) return ticket;
      throw err;
    }
  };

  /**
   * The copies with embeds of the tickets on one read, `bare`, when one of them may fire or shows a copy older than
   * one seen: read again with embeds, or kept from an earlier such read while the ticket is unchanged. Null when the
   * budget doesn't allow that read now.
   */
  const weigh = async (block: Block, bare: DeskPage): Promise<Map<string, DeskTicket> | null> => {
    const embedded = new Map<string, DeskTicket>();
    const waiting = bare.tickets.filter((t) => fresh(t) && (mayFire(t) || !copies.isNewest(t)));
    for (const t of waiting) {
      const k = unchanged(t);
      if (k) embedded.set(t.id, k);
    }
    if (waiting.every((t) => embedded.has(t.id))) return embedded;
    if (!budget.allows(listCredits(desk.product, include), borrow)) return null;
    ctx.asked(include);
    const full = await desk.tickets(from, block.page, include, block.perPage);
    const fullAt = (full.at ?? clocks.deskNow(id)).getTime();
    copies.see(full.tickets);
    for (const t of full.tickets) {
      kept.set(t.id, { ticket: t, readAt: fullAt });
      embedded.set(t.id, t);
    }
    return embedded;
  };

  /**
   * Looks at every ticket one read showed, the bare read's and then any only the read with embeds showed (its order
   * may differ, or its bare copy lag), so the list never moves past one a read showed: whether all are looked at now.
   * Each is decided on the newest copy the cycle has of it; two copies of one time that say different things are
   * looked at again next cycle. One older than a copy seen, or one that may fire with only the bare read's copy, is
   * read on its own, and kept apart when that read is older still, so the read goes on.
   */
  const decide = async (bare: DeskPage, embedded: ReadonlyMap<string, DeskTicket>): Promise<boolean> => {
    const readAt = (bare.at ?? clocks.deskNow(id)).getTime();
    const remember = (t: DeskTicket, again = false) => {
      handled.set(t.id, lookedAt(t));
      // Never back to an older update than one looked at before.
      const m = mark(t);
      if (m && seenTime(m) > t.updatedAt.getTime()) return;
      const v = again || t.updatedAt.getTime() >= readAt - SAME_SECOND_MS ? `~${lookedAt(t)}` : lookedAt(t);
      seen[t.id] = v;
      done[t.id] = v;
    };
    const onBare = new Set(bare.tickets.map((t) => t.id));
    const only = [...embedded.values()].filter((e) => !onBare.has(e.id));
    for (const t of [...bare.tickets, ...only]) {
      const e = embedded.get(t.id);
      const copy = e ? newerCopy(t, e) : t;
      if (!copy) {
        if (fresh(t)) remember(t, true);
        continue;
      }
      if (!fresh(copy)) continue;
      const newest = copies.isNewest(copy);
      if (newest && !mayFire(copy)) {
        remember(copy);
        continue;
      }
      if (collector.full) return false;
      let decided: DeskTicket | null;
      if (newest && copy === e) decided = await settle(copy, () => ticketItems(ctx, w, copy, borrow, state));
      else {
        if (!budget.allows(ticketCredits(include.stats), borrow)) return false;
        decided = await settle(copy, async () =>
          ticketItems(ctx, w, await ownRead(ctx, t.id, state, include.stats), borrow, state),
        );
      }
      if (!decided) return false;
      remember(decided);
      borrow = false;
    }
    return true;
  };

  /**
   * Tries at most `max` tickets kept apart that are due again; `lend`: which may borrow, as a ticket may. `takes`: one
   * that borrows takes the cycle's borrowing (the list is done with for the cycle).
   */
  const retry = async (max: number, lend: (r: ThreadRetry) => boolean, takes: boolean) => {
    const retried = await retryApart(ctx, baseline, retries, ctx.now, { max, lend });
    if (takes && retried.lent) borrow = false;
    retries = retried.retries;
    const gaveUp = retried.gaveUp.at(-1);
    if (gaveUp) raise(cutNotice(name, gaveUp));
    if (retried.problem) throw retried.problem;
  };
  const overdue = (r: ThreadRetry) => ctx.now - Date.parse(r.nextAt) >= RETRY_OVERDUE_MS;
  // The oldest ticket kept apart that is due goes first, so a busy list doesn't starve it; with a share of the cycle's
  // items (a long thread goes on next time) and only the credits there are, so it doesn't crowd the list out either:
  // a later page may have work this one doesn't show. An overdue one may borrow a little, leaving the list's first
  // ticket the rest. It runs once the first read's copies are weighed, so it isn't decided on one older than they
  // show, but on the budget as it was before that read with embeds (`spent`).
  let retriedFirst = false;
  const retryFirst = async (spent: number) => {
    if (retriedFirst) return;
    retriedFirst = true;
    collector.cap = EARLY_RETRY_ITEMS;
    budget.borrowMax = RETRY_BORROW_MAX;
    try {
      await budget.ahead(spent, () => retry(1, overdue, false));
    } finally {
      collector.cap = EVENTS_PER_CYCLE;
      budget.borrowMax = BORROW_MAX;
    }
  };
  // The tickets on a read the cycle hasn't finished: their newest copies are kept whatever the cap.
  let unfinished: string[] = [];

  try {
    // A list read can be too slow to tell the help desk's clock by (a big page, a busy help desk), and nothing is
    // signed without it: while it isn't known (after a start), the smallest read measures it first.
    if (!clocks.good(id)) await clocks.timed(id, async () => ({ at: await desk.now() }));
    for (let read = 0; read < PAGES_PER_CYCLE; read++) {
      if (read > 0 && !budget.allows(PAGE_CREDITS)) break;
      const block = nextBlock(position, lastPage(desk.product));
      if (!block) {
        // Freshdesk shows no page of a list past its 300th, and more tickets than that changed within a second or two:
        // the list goes on from the next second, and says some were passed by.
        raise({
          code: 'incomplete',
          message: `${name} shows only the first 30,000 tickets of a list, and more than that changed at the same moment: some of them weren’t looked at.`,
        });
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
      copies.see(bare.tickets);
      // Without a narrow measure of the help desk's clock (just after a start, when its answers are slow), an item's
      // time could seem earlier than it was and miss an automation that began listening just before: nothing is
      // signed until a quicker answer.
      if (!clocks.good(id)) {
        clock = `${name} answered too slowly to tell the time there: new tickets wait for a quicker answer.`;
        break;
      }
      listed = true;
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
        // Read on without that proof, the list gets another pass before it moves on while one is left; after the
        // last, it says some may have been passed by.
        if (!ties || ties.checks < TIE_CHECKS) ties = { checks: ties?.checks ?? 0, open: true };
        else
          raise({
            code: 'incomplete',
            message: `${name} kept listing tickets in another order, so the list was read on without proof that none was passed by.`,
          });
      }
      const freshHere = new Set(bare.tickets.filter(fresh).map((t) => t.id));
      unfinished = bare.tickets.map((t) => t.id);
      const before = budget.left;
      const embedded = await weigh(block, bare);
      if (embedded) unfinished = [...new Set([...unfinished, ...embedded.keys()])];
      await retryFirst(before - budget.left);
      if (!embedded || !(await decide(bare, embedded))) break;
      unfinished = [];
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
          raise({
            code: 'incomplete',
            message: `${name} kept listing tickets with the same time in another order: some of them may not have been looked at.`,
          });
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
    await retry(Number.POSITIVE_INFINITY, () => borrow, true).catch((err: unknown) => {
      if (!(err instanceof DeskProblem)) throw err;
      problem = err;
    });
  // Several tickets refused to the key's agent at once: more likely what the key may read than where tickets moved.
  const apart = (reason: ThreadRetry['reason']) => retries.filter((r) => r.reason === reason).length;
  const refusedApart = apart('forbidden');
  if (listed && refusedApart >= FORBIDDEN_MANY)
    raise({
      code: 'access',
      message: `${name} refused Whombat ${refusedApart} tickets: the API key may not be allowed to read them or their conversations, so their automations may not start.`,
      count: refusedApart,
    });
  // Tickets waiting on a group the key's agent isn't let see, for an automation that names a group.
  const groupless = apart('group');
  if (listed && groupless)
    raise({
      code: 'group',
      message: `${name} doesn’t let the API key see the group of ${groupless === 1 ? 'one ticket' : `${groupless} tickets`}, so automations for a group can’t tell whether to start for ${groupless === 1 ? 'it' : 'them'}.`,
      count: groupless,
    });

  const keep = () => [...retries.map((r) => r.ticketId), ...unfinished];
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
        newest: copies.kept(next, keep()),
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
      clock,
      usable: listed,
    };
  }
  return {
    items,
    complete,
    cursor: {
      since,
      seen: trimSeen(seen, since),
      done,
      newest: copies.kept(since, keep()),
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
    clock,
    usable: listed,
  };
}

/** The words when a ticket kept apart is given up. */
const cutNotice = (name: string, ticketId: string): Notice => ({
  code: 'incomplete',
  message: `${name} didn’t show ticket ${ticketId} in full, or as it is now, after several tries, so it may not have started the automations it should have.`,
});
