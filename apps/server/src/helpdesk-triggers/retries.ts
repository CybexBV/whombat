/**
 * Tickets the help desk wouldn't show in full (docs/decisions/freshworks.md): when a later page of a ticket's
 * conversations keeps being refused, or the key is refused that one ticket, the ticket is kept apart and tried again
 * later, backing off, so the list of tickets goes on meanwhile. After a few tries it is given up, and the poller says
 * so. A refused list stays a problem of the whole connection.
 */
import { DeskProblem, PAGE_CREDITS, TICKET_CREDITS } from './client';
import { CutShort, type Thread, type TicketContext, ticketItems } from './tickets';

/** A ticket cut short: the page of its thread to go on from, the tries so far, the next one, and its list's start. */
export interface ThreadRetry {
  ticketId: string;
  page: number;
  tries: number;
  nextAt: string;
  windowStart: string;
}

/** The wait after the first refusal, doubling after each; the tries before giving up; the most kept at once. */
const RETRY_FIRST_MS = 5 * 60_000;
export const RETRY_TRIES = 5;
const RETRIES_MAX = 20;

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
      !Number.isNaN(Date.parse(r.windowStart)),
  );
}

/**
 * Keeps a ticket cut short apart, tried again in five minutes: one kept already keeps its tries, from the earlier page
 * and list start. Answers the ticket given up to make room, if one was.
 */
export function keepApart(
  retries: ThreadRetry[],
  ticketId: string,
  page: number,
  windowStart: Date,
  now: number,
): string | null {
  const kept = retries.find((r) => r.ticketId === ticketId);
  if (kept) {
    kept.page = Math.min(kept.page, page);
    if (windowStart.getTime() < Date.parse(kept.windowStart)) kept.windowStart = windowStart.toISOString();
    return null;
  }
  retries.push({
    ticketId,
    page,
    tries: 1,
    nextAt: new Date(now + RETRY_FIRST_MS).toISOString(),
    windowStart: windowStart.toISOString(),
  });
  return retries.length > RETRIES_MAX ? (retries.shift()?.ticketId ?? null) : null;
}

/** What a round of retries left: the retries still kept, the tickets given up, a read that failed, and how many ran. */
export interface Retried {
  retries: ThreadRetry[];
  gaveUp: string[];
  problem: DeskProblem | null;
  tried: number;
}

/**
 * Tries at most `max` of the tickets kept apart that are due again, oldest first, while the budget and the cycle's cap
 * allow: each from its own read and the list it was found in. Called only after a read of the list worked this cycle,
 * so a refusal is about the ticket. One read to its end is done; one stopped by the budget goes on from there next
 * time; one refused again waits twice as long, and is given up after `RETRY_TRIES`. `borrow` lets the first borrow,
 * as the cycle's first ticket may.
 */
export async function retryApart(
  ctx: TicketContext,
  baseline: Date,
  retries: readonly ThreadRetry[],
  now: number,
  max = Number.POSITIVE_INFINITY,
  borrow = false,
): Promise<Retried> {
  const out: Retried = { retries: [], gaveUp: [], problem: null, tried: 0 };
  let stop = false;
  for (const r of retries) {
    const lend = borrow && !out.tried;
    if (
      stop ||
      out.tried >= max ||
      Date.parse(r.nextAt) > now ||
      ctx.collector.full ||
      !ctx.budget.allows(TICKET_CREDITS + PAGE_CREDITS, lend)
    ) {
      out.retries.push(r);
      continue;
    }
    out.tried++;
    const state: { thread: Thread | null } = { thread: { ticketId: r.ticketId, page: r.page } };
    try {
      const ticket = await ctx.desk.ticket(r.ticketId).catch((err: unknown) => {
        throw err instanceof DeskProblem && err.code === 'refused' ? new CutShort(r.page) : err;
      });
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
            ...r,
            page: err.page,
            tries,
            nextAt: new Date(now + RETRY_FIRST_MS * 2 ** (tries - 1)).toISOString(),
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
