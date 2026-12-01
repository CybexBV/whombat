/**
 * Freshdesk's page, in slots (service-slots.md): the open tickets that need someone in Live (nobody on them, past
 * their due time, waiting too long for a first reply, urgent or high), each with who asked and **Take it** while nobody
 * is on it; the tickets by state in Inventory (open, pending, the account's own statuses, nobody on them, overdue, new
 * and resolved this week); new tickets per day this week in Trend. Worth a look has a line per ticket for three checks
 * that start off, since late and unassigned tickets are a help desk's everyday work.
 *
 * One read is kept 5 minutes and read again at once after Take it. The whole account shares one per-minute budget of
 * API credits with its other integrations, so a read never spends more than `READ_CREDITS` (20, `freshworks.ts`): a
 * request is one credit, and each resource it embeds one more on a single ticket and two more on a list. What it asks,
 * at most eleven requests and 19 credits:
 *
 * - the searches' totals (30 tickets a page, dates compared by day in UTC): open, pending, the account's own statuses,
 *   open with nobody on them, and open tickets that are high or urgent or due by the end of today (every overdue one
 *   is among them; two pages): six requests, a credit each;
 * - the tickets changed in two weeks, newest made first, with who asked and when the first reply went out (two
 *   embeds; up to two pages, 5 credits each, the second reading the first's last few again to show none slipped
 *   between them): the week's new tickets, who asked, and which ones still wait for a first reply;
 * - kept 15 minutes: who the key is (`/api/v2/agents/me`) and the status names, a credit each;
 * - once the recent list is read, the open tickets past their first reply's time that it didn't carry: changed before
 *   it starts, or, when it stopped before its end, made before the oldest one it read (a credit).
 *
 * Then, with what the budget has left, whether the first reply went out on those tickets (one ticket with its stats,
 * 2 credits each, longest late first). Their stats change only with the ticket, so each is kept a day or until the
 * ticket changes; one not read yet waits for a later read, and the check says it couldn't see them all meanwhile.
 */
import type { ThingLine, ThingPageItem, ThingPageKpi } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import type { Services } from '../../../services';
import type { KindCheck } from '../../quiet/types';
import { line, num, plural, rec, span, str, thousands } from '../../words';
import { cachedRead, latestRead } from '../read';
import type { KindModule, KindSeen } from '../registry';
import { countLine, type InventoryPanel, inventory, type LivePanel, liveList, slotPanels } from '../slots';
import type { KindNotice } from '../storage/lines';
import type { KindCtx, KindView } from '../types';
import {
  buttonsFor,
  generationOf,
  loader,
  type MakeButton,
  optional,
  quoted,
  seenOfView,
  statusFrom,
  todayStart,
  viewOrProblem,
} from './common';
import {
  agentOf,
  busyProblem,
  type Counted,
  countedOf,
  FRESH_CACHE_MS,
  type FreshReader,
  type FreshTicket,
  freshReader,
  isOpen,
  isoSecond,
  LIST_PAGE,
  LIVE_ROWS,
  listPages,
  madeSince,
  mergeTickets,
  needing,
  needsMeta,
  newTicketsWeek,
  quotedQuery,
  ReadBudget,
  type Recent,
  recentOf,
  recentSince,
  searchPages,
  type TakeOffer,
  takeAction,
  takenOf,
  ticketIn,
  ticketLines,
  ticketRow,
  tickets,
  ticketsIn,
  utcDay,
  weekStart,
} from './freshworks';

const NAME = 'Freshdesk';
/** How long an older ticket's stats are kept: they change only with the ticket, which then reads as a new key. */
const STATS_KEEP_MS = 24 * 60 * 60_000;

/** The checks, one line per ticket each. */
export const FRESHDESK_CHECKS = {
  overdue: 'freshdesk.overdue',
  firstReply: 'freshdesk.first_reply',
  urgentNobody: 'freshdesk.urgent_nobody',
} as const;

/**
 * What Whombat watches: all three start off. Late and unassigned tickets are how a help desk's day goes, and the
 * team sees them in Freshdesk; whoever wants them on the dot turns them on.
 */
export const FRESHDESK_WATCH: KindCheck[] = [
  {
    check: FRESHDESK_CHECKS.overdue,
    name: 'Tickets past their due time',
    nature: 'you',
    perItem: true,
    startsOn: false,
  },
  {
    check: FRESHDESK_CHECKS.firstReply,
    name: 'Tickets waiting too long for a first reply',
    nature: 'you',
    perItem: true,
    startsOn: false,
  },
  {
    check: FRESHDESK_CHECKS.urgentNobody,
    name: 'Urgent tickets with nobody on them',
    nature: 'you',
    perItem: true,
    startsOn: false,
  },
];

/* Reading ------------------------------------------------------------------------------------------------------------ */

/** The searches (quoted when sent): open tickets, and those that may need someone now. */
export function deskQueries(now: Date) {
  return {
    open: 'status:2',
    pending: 'status:3',
    unassigned: 'status:2 AND agent_id:null',
    // `:>` and `:<` include the value; a date compares by day, so every ticket due before now is due by today.
    due: `status:2 AND (priority:>3 OR due_by:<'${utcDay(now)}')`,
    other: (ids: readonly number[]) => ids.map((id) => `status:${id}`).join(' OR '),
    /**
     * Open, its first reply due by today, and not carried by the recent list: changed before it starts (`since`), or,
     * when the list stopped before its end, made before the oldest ticket it read (`before`), since it lists the
     * newest made first. Dates compare by day with both ends included, so these overlap the list a little and leave
     * no gap.
     */
    firstLate: (since: Date, before: Date | null) => {
      const older = `updated_at:<'${utcDay(since)}'`;
      return `status:2 AND fr_due_by:<'${utcDay(now)}' AND ${before ? `(${older} OR created_at:<'${utcDay(before)}')` : older}`;
    },
  };
}

/**
 * The recent list's query: changed since `since`, newest made first, with who asked and the stats. Made first, since a
 * ticket's place then stays put however it changes.
 */
export function recentQuery(since: Date, page = 1, perPage = LIST_PAGE): Record<string, string> {
  return {
    updated_since: isoSecond(since),
    order_by: 'created_at',
    order_type: 'desc',
    per_page: String(perPage),
    include: 'requester,stats',
    ...(page > 1 ? { page: String(page) } : {}),
  };
}

/** The account's own statuses (6 and up) from the status field, by id and name. */
export function customStatuses(json: unknown): { id: number; name: string }[] {
  const fields = Array.isArray(json) ? json.map(rec) : [rec(json)];
  const field = fields.find((f) => f.type === 'default_status' || f.name === 'status');
  if (!field) return [];
  const choices = field.choices;
  const out: { id: number; name: string }[] = [];
  if (Array.isArray(choices))
    for (const c of choices.map(rec)) {
      const id = num(c.id ?? c.value);
      const name = str(c.label) ?? str(c.value);
      if (id !== null && name) out.push({ id, name });
    }
  else
    for (const [k, v] of Object.entries(rec(choices))) {
      const id = num(k);
      const name = Array.isArray(v) ? str(v[0]) : str(v);
      if (id !== null && name) out.push({ id, name });
    }
  return out.filter((s) => s.id >= 6).sort((a, b) => a.id - b.id);
}

export interface DeskSnapshot {
  readAt: Date;
  /** Freshdesk answered a part with a 429: what is missing is missing because of it. */
  busy?: boolean;
  /** The help desk's own address. */
  base: string;
  me: ReturnType<typeof agentOf>;
  /** Open tickets: waiting for the team. */
  open: number;
  /** Pending: waiting for the customer. */
  pending: number | null;
  /** The account's own statuses and how many tickets have one. */
  other: { names: string[]; total: number } | null;
  /** Open tickets with nobody on them. */
  unassigned: Counted | null;
  /** Open tickets that are high or urgent or due by the end of today: every overdue one is among them. */
  due: Counted | null;
  /** Tickets changed in the last two weeks, with who asked and their stats. */
  recent: Recent | null;
  /**
   * Open tickets past their first reply's time that the recent list didn't carry, with the stats read of them;
   * `whole` when the recent list was read, every such ticket was listed and each one's first reply is known. Null when
   * not read.
   */
  firstLate: { tickets: FreshTicket[]; whole: boolean } | null;
  /** The open search's first page. */
  firstOpen: FreshTicket[];
}

/** What Freshdesk answered, for `deskSnapshot`; a part is null when it wasn't read. */
export interface DeskAnswers {
  me: unknown;
  statuses: unknown;
  open: unknown;
  pending: unknown;
  other: unknown;
  unassigned: unknown[] | null;
  due: unknown[] | null;
  recent: unknown[] | null;
  /** The search for open tickets past their first reply's time that the recent list didn't carry. */
  firstLate: unknown;
  /** Those tickets read one by one with their stats, as far as the budget paid. */
  firstLateStats: unknown[];
}

const totalOf = (json: unknown) => num(rec(json).total) ?? ticketsIn(json).length;

/** Freshdesk's snapshot from its answers; pure. */
export function deskSnapshot(a: DeskAnswers, base: string, now: Date, timeZone: string): DeskSnapshot {
  const custom = customStatuses(a.statuses);
  const recent = a.recent ? recentOf(a.recent, recentSince(now, timeZone)) : null;
  return {
    readAt: now,
    base: base.replace(/\/+$/, ''),
    me: agentOf(a.me),
    open: totalOf(a.open),
    pending: a.pending == null ? null : totalOf(a.pending),
    other:
      custom.length && a.other != null ? { names: custom.map((s) => s.name), total: totalOf(a.other) } : null,
    unassigned: a.unassigned ? countedOf(a.unassigned) : null,
    due: a.due ? countedOf(a.due) : null,
    recent,
    firstLate: a.firstLate == null ? null : firstLateOf(a.firstLate, a.firstLateStats, recent, now),
    firstOpen: ticketsIn(a.open),
  };
}

/**
 * Where the recent list stopped short: the oldest ticket made that it read, when it didn't reach its end (every one
 * changed since it starts but made before that wasn't read); null when it did. A list with no dates read can't bound
 * anything, so then every ticket made by now counts as unread.
 */
export function recentUnreadBefore(recent: Recent, now: Date): Date | null {
  if (recent.ended) return null;
  const made = recent.tickets.map((t) => t.createdAt?.getTime()).filter((t): t is number => t !== undefined);
  return new Date(made.length ? Math.min(...made) : now.getTime());
}

/** The tickets whose first reply the recent list doesn't tell: past its time and not carried with their stats. */
function firstReplyUnknown(candidates: readonly FreshTicket[], known: ReadonlySet<string>, now: Date) {
  return candidates.filter((t) => t.frDueBy !== null && t.frDueBy < now && !known.has(t.id));
}

/** What the older late tickets' search and their stats say; pure. */
function firstLateOf(
  search: unknown,
  stats: readonly unknown[],
  recent: Recent | null,
  now: Date,
): NonNullable<DeskSnapshot['firstLate']> {
  const listed = countedOf([search]);
  const read = stats
    .map(ticketIn)
    .filter((t): t is FreshTicket => t !== null && t.firstReplyAt !== undefined);
  const known = new Set(
    [...(recent?.tickets ?? []), ...read].filter((t) => t.firstReplyAt !== undefined).map((t) => t.id),
  );
  return {
    tickets: mergeTickets(read, listed.tickets),
    whole: recent !== null && !listed.capped && firstReplyUnknown(listed.tickets, known, now).length === 0,
  };
}

/**
 * What one page read asks Freshdesk through `r`, whose budget pays for each request before it goes: only the open
 * search must be answered; a part the budget can't pay for is left out as not read.
 */
export async function deskAnswers(r: FreshReader, now: Date, timeZone: string): Promise<DeskAnswers> {
  const search = (q: string) => (page: number) =>
    r.get('/api/v2/search/tickets', { query: quotedQuery(q), ...(page > 1 ? { page: String(page) } : {}) });
  const q = deskQueries(now);
  const since = recentSince(now, timeZone);
  // The one part the page can't do without asks first, so the budget always pays for it.
  const open = search(q.open)(1);
  const statuses = r.rarely('statuses', '/api/v2/ticket_fields', { type: 'default_status' });
  // The account's own statuses are searched once their ids are known.
  const other = statuses.then((json) => {
    const custom = customStatuses(json);
    return custom.length ? optional(search(q.other(custom.map((s) => s.id)))(1)) : null;
  });
  const [openJson, me, pending, unassigned, due, recent] = await Promise.all([
    open,
    r.rarely('me', '/api/v2/agents/me'),
    optional(search(q.pending)(1)),
    optional(searchPages(search(q.unassigned), 1)),
    optional(searchPages(search(q.due), 2)),
    optional(
      listPages((page, perPage) => r.get('/api/v2/tickets', recentQuery(since, page, perPage)), 2, since),
    ),
  ]);
  // The late first replies the recent list didn't carry, asked once it is known where the list stopped. Without the
  // list nothing says which ones it carries, and the check can't be whole anyway. A ticket untouched for two weeks
  // that changes just after the list was read is in neither by its new date, but the search takes a few minutes to
  // see a change (its guide says so) and still finds it by its old one.
  const read = recent ? recentOf(recent, since) : null;
  const firstLate = read
    ? await optional(search(q.firstLate(since, recentUnreadBefore(read, now)))(1))
    : null;
  // Whether the first reply went out on those, longest late first, as far as the budget pays: their stats change only
  // with the ticket, so each is kept a day under its last change.
  const known = new Set(
    (recent ?? [])
      .flatMap(ticketsIn)
      .filter((t) => t.firstReplyAt !== undefined)
      .map((t) => t.id),
  );
  const unknown = firstReplyUnknown(ticketsIn(firstLate), known, now).sort(
    (x, y) => (x.frDueBy?.getTime() ?? 0) - (y.frDueBy?.getTime() ?? 0),
  );
  const firstLateStats = (
    await Promise.all(
      unknown.map((t) =>
        r.rarely(
          `stats-${t.id}-${t.updatedAt?.getTime() ?? 0}`,
          `/api/v2/tickets/${encodeURIComponent(t.id)}`,
          { include: 'stats' },
          STATS_KEEP_MS,
        ),
      ),
    )
  ).filter((json) => json !== null);
  return {
    me,
    statuses: await statuses,
    open: openJson,
    pending,
    other: await other,
    unassigned,
    due,
    recent,
    firstLate,
    firstLateStats,
  };
}

async function readFreshdesk(
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
  timeZone: string,
): Promise<DeskSnapshot> {
  const reader = freshReader(services, row, 'freshdesk', new ReadBudget());
  const snapshot = deskSnapshot(await deskAnswers(reader, now, timeZone), row.baseUrl, now, timeZone);
  return reader.busy?.() ? { ...snapshot, busy: true } : snapshot;
}

const keyOf = (row: CatalogConnectionRow, timeZone: string) =>
  `freshdesk:${row.id}:${timeZone}:${generationOf(row.id)}`;

const load = (services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) =>
  loader(NAME, () => readFreshdesk(services, row, now, timeZone));

/** The page's read, kept 5 minutes, read again after Take it. */
export function deskLatest(services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) {
  return latestRead(services, keyOf(row, timeZone), row, load(services, row, now, timeZone), {
    ttlMs: FRESH_CACHE_MS,
  });
}

/** The read the health pass and Take it use (the page's, unless it is older than 5 minutes). */
function deskRead(services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) {
  return cachedRead(services, keyOf(row, timeZone), row, load(services, row, now, timeZone), FRESH_CACHE_MS);
}

/* What it shows ------------------------------------------------------------------------------------------------------ */

export interface DeskInput {
  snapshot: DeskSnapshot;
  now: Date;
  timeZone: string;
  /** The page's buttons; absent for the card. */
  button?: MakeButton;
  /** Tickets taken here in the last minutes, which the search may not show as taken yet. */
  taken?: ReadonlySet<string>;
}

/** Every open ticket the reads saw, each once: the recent list's first, for who asked and its stats. */
function openTickets(s: DeskSnapshot): FreshTicket[] {
  return mergeTickets(
    s.recent?.tickets,
    s.firstLate?.tickets,
    s.unassigned?.tickets,
    s.due?.tickets,
    s.firstOpen,
  ).filter(isOpen);
}

/** The open tickets that need someone, most urgent first. */
export function deskNeeding(input: Pick<DeskInput, 'snapshot' | 'now' | 'taken'>) {
  return needing(openTickets(input.snapshot), input.now, input.taken);
}

/** How many are overdue: exact when every open ticket due by today was read; null when that search failed. */
export function deskOverdue(
  input: Pick<DeskInput, 'snapshot' | 'now'>,
): { n: number; atLeast: boolean } | null {
  const s = input.snapshot;
  if (!s.due) return null;
  const n = openTickets(s).filter((t) => t.dueBy !== null && t.dueBy < input.now).length;
  return { n, atLeast: s.due.capped };
}

/** Open tickets with nobody on them, less those taken here since. */
export function deskUnassigned(input: Pick<DeskInput, 'snapshot' | 'taken'>): number | null {
  const u = input.snapshot.unassigned;
  if (!u) return null;
  const takenHere = u.tickets.filter((t) => input.taken?.has(t.id)).length;
  return Math.max(0, u.total - takenHere);
}

const atLeast = (c: { n: number; atLeast: boolean }) => `${thousands(c.n)}${c.atLeast ? '+' : ''}`;

/** Live “Needs someone”: the open tickets that need someone, most urgent first, with Take it on those nobody is on. */
export function deskLive(input: DeskInput): LivePanel {
  const s = input.snapshot;
  const rows = deskNeeding(input);
  const meta = needsMeta(rows, ['ticket', 'tickets'], !!(s.due?.capped || s.unassigned?.capped));
  return liveList({
    id: 'needs',
    title: 'Needs someone',
    ...(meta ? { meta } : {}),
    link: { kind: 'url', label: 'Open Freshdesk', url: s.base },
    items: rows
      .slice(0, LIVE_ROWS)
      .map((r) => ticketRow(s.base, r.ticket, r.needs, { now: input.now, me: s.me, button: input.button })),
    empty: 'Every open ticket has someone and is on time.',
  });
}

/** Inventory “Tickets”: by state, with nobody on them, overdue, and what came in and was resolved this week. */
export function deskInventory(input: DeskInput): InventoryPanel {
  const { snapshot: s, now, timeZone } = input;
  const lines: ThingPageItem[] = [
    countLine({
      id: 'open',
      title: 'Open',
      icon: 'log',
      detail: 'Waiting for your team',
      value: thousands(s.open),
      url: s.base,
    }),
  ];
  if (s.pending !== null)
    lines.push(
      countLine({
        id: 'pending',
        title: 'Pending',
        icon: 'clock',
        detail: 'Waiting for the customer',
        value: thousands(s.pending),
        url: s.base,
      }),
    );
  if (s.other)
    lines.push(
      countLine({
        id: 'other',
        title: s.other.names.length === 1 ? (s.other.names[0] as string) : 'Your own statuses',
        icon: 'log',
        detail: s.other.names.join(', '),
        value: thousands(s.other.total),
        url: s.base,
      }),
    );
  const unassigned = deskUnassigned(input);
  if (unassigned !== null)
    lines.push(
      countLine({
        id: 'unassigned',
        title: 'Nobody on it',
        icon: 'warn',
        detail: 'Open, not given to anyone',
        value: thousands(unassigned),
        ...(unassigned ? { tone: 'warn' as const } : {}),
        url: s.base,
      }),
    );
  const overdue = deskOverdue(input);
  if (overdue)
    lines.push(
      countLine({
        id: 'overdue',
        title: 'Overdue',
        icon: 'clock',
        detail: 'Open past its due time',
        value: atLeast(overdue),
        ...(overdue.n ? { tone: 'warn' as const } : {}),
        url: s.base,
      }),
    );
  if (s.recent) {
    const week = madeSince(s.recent, weekStart(now, timeZone));
    const today = madeSince(s.recent, todayStart(now, timeZone));
    lines.push(
      countLine({
        id: 'new',
        title: 'New',
        icon: 'log',
        detail: 'Last 7 days',
        value: atLeast(week),
        ...(today.n
          ? { note: `+${thousands(today.n)} today`, noteTone: 'ok' as const }
          : { note: 'Nothing new today' }),
        url: s.base,
      }),
    );
    const from = weekStart(now, timeZone);
    const done = s.recent.tickets.filter(
      (t) => (t.status === 4 || t.status === 5) && t.doneAt != null && t.doneAt >= from,
    ).length;
    lines.push(
      countLine({
        id: 'resolved',
        title: 'Resolved',
        icon: 'log',
        detail: 'Last 7 days',
        value: atLeast({ n: done, atLeast: !s.recent.ended }),
        url: s.base,
      }),
    );
  }
  return inventory({ id: 'tickets', title: 'Tickets', items: lines });
}

/**
 * Worth a look: a line per open ticket past its due time, per ticket that still waits for its first reply past
 * that time, and per urgent ticket with nobody on it; all three checks start off.
 */
export function deskNotices(input: DeskInput): KindNotice[] {
  const s = input.snapshot;
  const rows = deskNeeding(input);
  const from = (t: FreshTicket) => (t.requester ? `From ${t.requester}.` : null);
  const overdue = rows
    .filter((r) => r.needs.overdue !== null)
    .sort((a, b) => (b.needs.overdue ?? 0) - (a.needs.overdue ?? 0));
  const late = new Map(overdue.map((r) => [r.ticket.id, r.needs.overdue ?? 0]));
  const firstLate = rows
    .filter((r) => r.needs.firstLate !== null)
    .sort((a, b) => (b.needs.firstLate ?? 0) - (a.needs.firstLate ?? 0));
  const waits = new Map(firstLate.map((r) => [r.ticket.id, r.needs.firstLate ?? 0]));
  const nobody = new Set(rows.filter((r) => r.needs.nobody).map((r) => r.ticket.id));
  const urgent = rows.filter((r) => r.needs.urgent && r.needs.nobody);
  return [
    ...ticketLines(
      {
        base: s.base,
        name: NAME,
        check: FRESHDESK_CHECKS.overdue,
        tone: 'warn',
        icon: 'clock',
        title: (t) => `${quoted(t.subject, 60)} is ${span(late.get(t.id) ?? 0)} overdue`,
        detail: (t) => [from(t), nobody.has(t.id) ? 'Nobody is on it.' : null].filter(Boolean).join(' '),
        until: 'Until it’s resolved.',
        more: (n) => `${plural(n, 'more ticket')} overdue`,
        badge: `${tickets(overdue.length)} overdue`,
      },
      overdue.map((r) => r.ticket),
    ),
    ...ticketLines(
      {
        base: s.base,
        name: NAME,
        check: FRESHDESK_CHECKS.firstReply,
        tone: 'warn',
        icon: 'clock',
        title: (t) => `No reply yet to ${quoted(t.subject, 60)}`,
        detail: (t) =>
          [from(t), `The first reply was due ${span(waits.get(t.id) ?? 0)} ago.`].filter(Boolean).join(' '),
        until: 'Until it’s answered.',
        more: (n) => `${plural(n, 'more ticket')} without a first reply`,
        badge: `${firstLate.length} waiting for a reply`,
      },
      firstLate.map((r) => r.ticket),
    ),
    ...ticketLines(
      {
        base: s.base,
        name: NAME,
        check: FRESHDESK_CHECKS.urgentNobody,
        tone: 'warn',
        icon: 'warn',
        title: (t) => `Nobody is on urgent ${quoted(t.subject, 60)}`,
        detail: from,
        until: 'Until someone takes it.',
        more: (n) => `${plural(n, 'more urgent ticket')} with nobody on it`,
        badge: `${urgent.length} urgent, nobody on it`,
      },
      urgent.map((r) => r.ticket),
    ),
  ];
}

/**
 * The checks this read couldn't see whole (a search that failed or matched more than was read), so an Ignore of their
 * lines doesn't end because a ticket wasn't seen.
 */
export function deskSkipped(s: DeskSnapshot): string[] {
  const out: string[] = [];
  if (!s.due || s.due.capped) out.push(FRESHDESK_CHECKS.overdue);
  // The recent list and the search of what it didn't carry together cover every open ticket; both must be whole.
  if (!s.firstLate?.whole) out.push(FRESHDESK_CHECKS.firstReply);
  // Urgent tickets with nobody on them are among the unassigned ones and among the urgent ones: either whole will do.
  if (!(s.unassigned && !s.unassigned.capped) && !(s.due && !s.due.capped))
    out.push(FRESHDESK_CHECKS.urgentNobody);
  return out;
}

/** The card's figures: open, overdue, nobody on them, new this week. */
export function deskFigures(input: DeskInput): ThingPageKpi[] {
  const s = input.snapshot;
  const out: ThingPageKpi[] = [
    {
      key: 'open',
      label: 'Open tickets',
      value: thousands(s.open),
      ...(s.pending !== null ? { sub: `${thousands(s.pending)} pending` } : {}),
      color: 'blue',
    },
  ];
  const overdue = deskOverdue(input);
  if (overdue)
    out.push({
      key: 'overdue',
      label: 'Overdue',
      value: atLeast(overdue),
      sub: overdue.n ? 'Past their due time' : 'Nothing overdue',
      ...(overdue.n ? { tone: 'warn' as const } : {}),
    });
  const unassigned = deskUnassigned(input);
  if (unassigned !== null)
    out.push({ key: 'unassigned', label: 'Nobody on it', value: thousands(unassigned) });
  if (s.recent)
    out.push({
      key: 'new',
      label: 'New this week',
      value: atLeast(madeSince(s.recent, weekStart(input.now, input.timeZone))),
    });
  return out;
}

/** The sentence under the name while nothing needs a look: how many are open, and what is late or has nobody. */
export function deskVerdict(input: DeskInput): string {
  const s = input.snapshot;
  if (s.open === 0) return 'Freshdesk is calm: no tickets are open.';
  const overdue = deskOverdue(input);
  const nobody = deskUnassigned(input) ?? 0;
  if (overdue && !overdue.n && !nobody) return `Freshdesk is calm: ${tickets(s.open)} open, none overdue.`;
  const parts = [
    overdue?.n ? `${atLeast(overdue)} overdue` : null,
    nobody ? `${thousands(nobody)} with nobody on ${nobody === 1 ? 'it' : 'them'}` : null,
  ].filter(Boolean);
  const head = `${tickets(s.open)} ${s.open === 1 ? 'is' : 'are'} open in Freshdesk`;
  return parts.length ? `${head}: ${parts.join(' and ')}.` : `${head}.`;
}

/** The page's Freshdesk part, in slots, from what was read; pure. */
export function deskView(input: DeskInput): KindView {
  const s = input.snapshot;
  const notices = deskNotices(input);
  const overdue = deskOverdue(input);
  const facts: ThingLine[] = [line(`**${thousands(s.open)}** open tickets`)];
  if (overdue?.n) facts.push(line(`**${atLeast(overdue)}** overdue`));
  return {
    kpis: [],
    charts: [],
    machine: 'after',
    notices,
    ...slotPanels({
      live: deskLive(input),
      inventory: deskInventory(input),
      trend: newTicketsWeek(s.recent, input.now, input.timeZone),
    }),
    tabs: [],
    facts,
    status: statusFrom(notices, s.open ? `${thousands(s.open)} open` : 'Nothing open'),
    open: { label: 'Open Freshdesk', url: s.base },
    actions: [],
    readAt: s.readAt,
    suggestions: ['Tickets waiting longest', 'Customers with the most tickets', 'Tickets per group'],
    verdict: deskVerdict(input),
    ...(s.busy ? { problem: busyProblem(NAME) } : {}),
  };
}

/** The card from the page and its figures: open tickets and overdue. */
export function deskSeen(input: DeskInput): KindSeen {
  return seenOfView(
    { ...deskView(input), kpis: deskFigures(input) },
    ['open', 'overdue'],
    undefined,
    deskSkipped(input.snapshot),
  );
}

/* The page and Take it ----------------------------------------------------------------------------------------------- */

const baseOf = (row: CatalogConnectionRow) => row.baseUrl.replace(/\/+$/, '');

async function deskPage(ctx: KindCtx): Promise<KindView> {
  const read = await deskLatest(ctx.services, ctx.row, ctx.now, ctx.timeZone);
  return viewOrProblem(read, NAME, { label: 'Open Freshdesk', url: baseOf(ctx.row) }, (snapshot) =>
    deskView({
      snapshot,
      now: ctx.now,
      timeZone: ctx.timeZone,
      button: buttonsFor(ctx),
      taken: takenOf(ctx.row.id, ctx.now.getTime()),
    }),
  );
}

/** What Take it may give: the tickets on Live's rows. */
export function deskOffer(input: Pick<DeskInput, 'snapshot' | 'now' | 'taken'>): TakeOffer {
  return { me: input.snapshot.me, rows: deskNeeding(input).slice(0, LIVE_ROWS) };
}

export const FRESHDESK_KIND: KindModule = {
  page: deskPage,
  prefetch: (services, row, now, timeZone) => deskLatest(services, row, now, timeZone),
  async seen(services, row, now, timeZone) {
    const snapshot = await deskRead(services, row, now, timeZone);
    return deskSeen({ snapshot, now, timeZone, taken: takenOf(row.id, now.getTime()) });
  },
  checks: FRESHDESK_WATCH,
  asksFirst: 'replies to customers, merges and deletes ask first',
  actions: {
    take: takeAction('freshdesk', async (ctx, taken) =>
      deskOffer({
        snapshot: await deskRead(ctx.services, ctx.row, ctx.now, ctx.timeZone),
        now: ctx.now,
        taken,
      }),
    ),
  },
};
