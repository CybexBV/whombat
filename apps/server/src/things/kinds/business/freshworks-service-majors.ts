/**
 * How Freshservice's page knows every open major incident, the one check that starts on. When more tickets are
 * unresolved than the filter's pages hold, the filter can't ask for a ticket's type, so two more reads cover them: the
 * unresolved tickets nobody changed in half a year (the filter, by date), then the major incidents changed since a day
 * before that (a list of their own, by type). Read in that order, a ticket changed between the two is in one or the
 * other. Every unresolved ticket read must also say its type: a read of every workspace returns only the global fields,
 * and the guide doesn't say whether the type is one, so a ticket without it is read on its own. Anything less and the
 * page says it couldn't tell, never that none is open (`freshworks-service.ts`).
 */
import {
  type Counted,
  type FreshTicket,
  isMajor,
  isoSecond,
  isUnresolved,
  LIST_PAGE,
  mergeTickets,
  ticketIn,
  utcDay,
} from './freshworks';

const DAY = 86_400_000;
/**
 * How far back the major incidents' own list reaches: a company has far fewer than the list's 100 in half a year, and a
 * full list counts as not read whole. What is still unresolved but nobody changed in that time is read by the filter.
 */
const MAJOR_DAYS = 183;
/** How long a ticket's type read on its own is kept: it changes only with the ticket, which then reads as a new key. */
export const TYPE_KEEP_MS = DAY;

/** The day up to which the filter reads unresolved tickets nobody changed since: half a year ago, in UTC. */
export const staleDay = (now: Date) => utcDay(new Date(now.getTime() - MAJOR_DAYS * DAY));

/**
 * Where the major incidents' own list starts: the day before `staleDay` begins. The filter compares a date by day, as
 * its start or the whole of it, and the list by the second, so the two overlap by a day or more either way.
 */
export const majorsFrom = (now: Date) => new Date(Date.parse(staleDay(now)) - DAY);

/** The filter of unresolved tickets nobody changed since `staleDay` (`:<` includes the day). */
export const staleQuery = (now: Date) => `(status:2 OR status:3) AND updated_at:<'${staleDay(now)}'`;

/**
 * The major incidents' own list. The filter can't ask for a ticket's type; the list takes `type`, which its guide shows
 * with `Incident` and `Service Request`, and “Major Incident” is the type Freshservice gives a promoted ticket. That
 * value isn't in the guide, so `majorList` trusts an answer only once this connection's list has been seen to work. The
 * list has no state to ask for: it reads those changed since `majorsFrom`, resolved ones too, of every workspace.
 */
export function majorsQuery(now: Date): Record<string, string> {
  return {
    type: 'Major Incident',
    updated_since: isoSecond(majorsFrom(now)),
    per_page: String(LIST_PAGE),
    workspace_id: '0',
  };
}

/** What one answer of the list shows about it: that it works, that it ignored the type, or nothing. */
export type ListShows = 'works' | 'ignored' | null;

/**
 * Connections whose major incidents' list was seen to answer with major incidents only, at least one: until then an
 * empty answer proves nothing, since the guide doesn't list the value and Freshservice might ignore it or match
 * nothing. Kept in memory: after a restart the check says it couldn't tell until a major incident shows in the list
 * again (a resolved one of the last half year will do).
 */
const majorsListWorks = new Set<string>();

/** Whether this connection's major incidents' list was seen to work. */
export const majorsListTrusted = (key: string) => majorsListWorks.has(key);

/** Remembers what one answer of the list showed. */
export function learnMajorsList(key: string, shows: ListShows): void {
  if (shows === 'ignored') majorsListWorks.delete(key);
  else if (shows === 'works') {
    majorsListWorks.add(key);
    if (majorsListWorks.size > 2000) majorsListWorks.delete(majorsListWorks.values().next().value as string);
  }
}

/**
 * The major incidents from their own list (`rows`) and from the unresolved tickets nobody changed since it starts
 * (`stale`). Together they hold every unresolved one (`whole`) only when the list is known to work on this connection
 * (`trusted`, or this answer shows it), isn't full, has each unresolved one the other reads saw (`seen`), and every
 * stale ticket was read. A row without its type tells nothing about the list; one of another type shows it ignored
 * the type. The tickets kept are the major incidents and those whose type no read told yet, so the page sees them.
 */
export function majorList(
  rows: readonly FreshTicket[],
  p: { seen: readonly FreshTicket[]; stale: Counted | null; trusted: boolean; now: Date },
): { tickets: FreshTicket[]; whole: boolean; shows: ListShows } {
  const ids = new Set(rows.map((t) => t.id));
  const from = majorsFrom(p.now).getTime();
  const missed = p.seen.some(
    (t) =>
      isMajor(t) &&
      isUnresolved(t) &&
      !ids.has(t.id) &&
      (t.updatedAt === null || t.updatedAt.getTime() >= from),
  );
  const typed = rows.filter((t) => t.type !== null);
  const shows: ListShows = typed.some((t) => !isMajor(t)) ? 'ignored' : typed.length ? 'works' : null;
  const works = shows === 'works' || (shows === null && p.trusted);
  const kept = (t: FreshTicket) => isMajor(t) || t.type === null;
  return {
    tickets: mergeTickets(rows.filter(kept), p.stale?.tickets.filter(kept)),
    whole: works && rows.length < LIST_PAGE && !missed && p.stale !== null && !p.stale.capped,
    shows,
  };
}

/** The unresolved tickets whose type no read told: any of them may be a major incident. */
export const typeUnknown = (tickets: readonly FreshTicket[]) =>
  tickets.filter((t) => isUnresolved(t) && t.type === null);

/** The single-ticket answers read for their type, as tickets. */
export const typedTickets = (answers: readonly unknown[]) =>
  answers.map(ticketIn).filter((t): t is FreshTicket => t !== null && t.type !== null);

/** `tickets` with the type filled in from a ticket read on its own, as new as the one listed or newer. */
export function withTypes(tickets: readonly FreshTicket[], typed: readonly FreshTicket[]): FreshTicket[] {
  if (!typed.length) return [...tickets];
  const byId = new Map(typed.map((t) => [t.id, t]));
  return tickets.map((t) => {
    const one = t.type === null ? byId.get(t.id) : undefined;
    return one ? (mergeTickets([t], [one])[0] ?? t) : t;
  });
}
