/**
 * Tickets the help desk wouldn't show in full or as they are now (docs/decisions/freshworks.md): when a later page of
 * a ticket's conversations keeps being refused, the key's agent is refused that one ticket or the group an automation
 * needs (a 403), or the help desk shows only a copy older than one already seen, the ticket is kept apart and tried
 * again later, backing off, so the list of tickets goes on meanwhile. After a few tries it is given up, and the poller
 * says so. A refused list, and a refused key (a 401), stay a problem of the whole connection.
 */
import { DeskProblem, PAGE_CREDITS, TICKET_CREDITS } from './client';
import { type CutReason, CutShort, ownRead, type Thread, type TicketContext, ticketItems } from './tickets';

/**
 * A ticket cut short: the page of its thread to go on from, the tries so far, the next one, its list's start, why it
 * was cut short the last time, and its newest update seen (no older copy is decided on, also once the list that showed
 * it is long past).
 */
export interface ThreadRetry {
  ticketId: string;
  page: number;
  tries: number;
  nextAt: string;
  windowStart: string;
  reason?: CutReason;
  newest?: string;
}

/** The wait after the first refusal, doubling after each; the tries before giving up; the most kept at once. */
const RETRY_FIRST_MS = 5 * 60_000;
export const RETRY_TRIES = 5;
const RETRIES_MAX = 20;
const REASONS: readonly string[] = ['forbidden', 'group', 'lagging'] satisfies CutReason[];

/** A retry as `cut` leaves it: from its page, with its reason. */
function cutTo(r: ThreadRetry, cut: CutShort): ThreadRetry {
  const { reason: _, ...rest } = r;
  return { ...rest, page: cut.page, ...(cut.reason ? { reason: cut.reason } : {}) };
}

/** The retries kept in a cursor. */
export function retriesOf(v: unknown): ThreadRetry[] {
  if (!Array.isArray(v)) return [];
  return v.filter(
    (r): r is ThreadRetry =>
      !!r &&
      typeof r.ticketId === 'string' &&
      Number.isSafeInteger(r.page) &&
      r.page >= 1 &&
      Number.isSafeInteger(r.tries) &&
      !Number.isNaN(Date.parse(r.nextAt)) &&
      !Number.isNaN(Date.parse(r.windowStart)) &&
      (r.reason === undefined || REASONS.includes(r.reason)) &&
      (r.newest === undefined || (typeof r.newest === 'string' && !Number.isNaN(Date.parse(r.newest)))),
  );
}

/** The newest update seen of a ticket kept apart, as a time (0: none kept). */
const newestOf = (r: ThreadRetry) => (r.newest ? Date.parse(r.newest) : 0);

/**
 * Keeps a ticket cut short apart, tried again in five minutes: one kept already keeps its tries, from the earlier page
 * and list start. `newest`: its newest update seen. Answers the ticket given up to make room, if one was.
 */
export function keepApart(
  retries: ThreadRetry[],
  ticketId: string,
  cut: CutShort,
  windowStart: Date,
  newest: number,
  now: number,
): string | null {
  const at = retries.findIndex((r) => r.ticketId === ticketId);
  const kept = retries[at];
  if (kept) {
    const earlier = windowStart.getTime() < Date.parse(kept.windowStart);
    retries[at] = {
      ...cutTo(kept, cut),
      page: Math.min(kept.page, cut.page),
      windowStart: earlier ? windowStart.toISOString() : kept.windowStart,
      newest: new Date(Math.max(newestOf(kept), newest)).toISOString(),
    };
    return null;
  }
  retries.push(
    cutTo(
      {
        ticketId,
        page: cut.page,
        tries: 1,
        nextAt: new Date(now + RETRY_FIRST_MS).toISOString(),
        windowStart: windowStart.toISOString(),
        newest: new Date(newest).toISOString(),
      },
      cut,
    ),
  );
  return retries.length > RETRIES_MAX ? (retries.shift()?.ticketId ?? null) : null;
}

/**
 * What a round of retries left: the retries still kept, the tickets given up, a read that failed, how many ran, and
 * whether one borrowed.
 */
export interface Retried {
  retries: ThreadRetry[];
  gaveUp: string[];
  problem: DeskProblem | null;
  tried: number;
  lent: boolean;
}

/** How a round of retries goes. */
export interface RetryRound {
  /** The most tried. */
  max: number;
  /** Whether this one may borrow, as the cycle's first ticket may (only the first tried does). */
  lend: (r: ThreadRetry) => boolean;
  /** The newest update of a ticket already seen: nothing is decided on an older copy, which is cut short again. */
  floor: (ticketId: string) => number;
}

/**
 * Tries the tickets kept apart that are due again, oldest first, while the round, the budget and the cycle's cap
 * allow: each from its own read and the list it was found in. Called only after a read of the list worked this cycle,
 * so a refusal is about the ticket. One read to its end is done; one stopped by the budget goes on from there next
 * time; one cut short again waits twice as long, and is given up after `RETRY_TRIES`.
 */
export async function retryApart(
  ctx: TicketContext,
  baseline: Date,
  retries: readonly ThreadRetry[],
  now: number,
  round: RetryRound,
): Promise<Retried> {
  const out: Retried = { retries: [], gaveUp: [], problem: null, tried: 0, lent: false };
  let stop = false;
  for (const r of retries) {
    const lend = !out.tried && round.lend(r);
    if (
      stop ||
      out.tried >= round.max ||
      Date.parse(r.nextAt) > now ||
      ctx.collector.full ||
      !ctx.budget.allows(TICKET_CREDITS + PAGE_CREDITS, lend)
    ) {
      out.retries.push(r);
      continue;
    }
    out.tried++;
    out.lent ||= lend;
    const state: { thread: Thread | null } = { thread: { ticketId: r.ticketId, page: r.page } };
    const newest = Math.max(round.floor(r.ticketId), newestOf(r));
    try {
      const ticket = await ownRead(ctx.desk, r.ticketId, state, newest);
      if (await ticketItems(ctx, { windowStart: new Date(r.windowStart), baseline }, ticket, lend, state))
        continue;
      out.retries.push({ ...r, page: state.thread?.page ?? r.page });
      stop = true;
    } catch (err) {
      if (err instanceof CutShort) {
        const tries = r.tries + 1;
        if (tries >= RETRY_TRIES) out.gaveUp.push(r.ticketId);
        else
          out.retries.push({
            ...cutTo(r, err),
            tries,
            nextAt: new Date(now + RETRY_FIRST_MS * 2 ** (tries - 1)).toISOString(),
            newest: new Date(newest).toISOString(),
          });
        continue;
      }
      // Gone, or a ticket the help desk won't show any more: nothing more to read on it.
      if (err instanceof DeskProblem && (err.code === 'not_found' || err.code === 'rejected')) continue;
      if (!(err instanceof DeskProblem)) throw err;
      out.retries.push({ ...r, page: state.thread?.page ?? r.page });
      out.problem = err;
      stop = true;
    }
  }
  return out;
}
