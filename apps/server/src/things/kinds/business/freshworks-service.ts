/**
 * Freshservice's page, in slots (service-slots.md): what needs someone in Live (open major incidents first, then the
 * approvals waiting for the key's own agent, then open tickets that are urgent, late, high or have nobody on them,
 * with **Take it** on those), the service desk in Inventory (open incidents and requests, your approvals, changes
 * starting this week, open problems), new tickets per day this week in Trend, and the changes starting in the next 7
 * days below. A major incident open starts on in Worth a look: something the company relies on is down now and the
 * person hears it at once; late incidents and waiting approvals start off.
 *
 * One read is kept 5 minutes and read again at once after Take it. The whole account shares one per-minute budget of
 * API credits with its other integrations, so a read never spends more than `READ_CREDITS` (`freshworks.ts`): a
 * request is one credit, and each resource a list embeds two more. Every workspace is read (`workspace_id=0`; without
 * it Freshservice answers for the main one only). What it asks, at most twelve requests and 16 credits:
 *
 * - the filter of unresolved tickets (open or pending, 30 a page, two pages), a credit a page;
 * - when more are unresolved than two pages hold, a credit each: the unresolved tickets nobody changed in half a year,
 *   then the major incidents changed since on a list of their own (the filter can't ask for a ticket's type, and a
 *   pending one may be past the pages read; `freshworks-service-majors.ts`), and the open tickets that may need
 *   someone (nobody on them, high or urgent, due by the end of today in UTC);
 * - the tickets changed in two weeks, newest first, with who asked (one embed; up to two pages, 3 credits each, the
 *   second reading the first's last few again): the week's new tickets;
 * - the approvals waiting for the key's agent, of tickets and of changes (the API can't approve, so no button);
 * - the changes not yet released (`status:<4`, up to 100), for those starting in the next 7 days;
 * - kept 15 minutes: who the key is, and the newest 100 problems.
 *
 * Then, with what the budget has left, each unresolved ticket a read of every workspace left without its type, read on
 * its own (a credit each, kept a day or until the ticket changes); the major incidents' check says it couldn't tell
 * while one is left.
 */
import type { ThingLine, ThingPageItem, ThingPageKpi, ThingPagePanel } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import type { Services } from '../../../services';
import type { KindCheck } from '../../quiet/types';
import { clip, dateOf, dateWords, line, list, num, plural, rec, span, str, thousands } from '../../words';
import { cachedRead, latestRead } from '../read';
import type { KindModule, KindSeen } from '../registry';
import { countLine, type InventoryPanel, inventory, type LivePanel, liveList, slotPanels } from '../slots';
import { fixed, itemLines, type KindNotice } from '../storage/lines';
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
  viewOrProblem,
} from './common';
import {
  agentOf,
  busyProblem,
  type Counted,
  countedOf,
  FRESH_CACHE_MS,
  type FreshAgent,
  type FreshReader,
  type FreshTicket,
  freshReader,
  isIncident,
  isMajor,
  isOpen,
  isoSecond,
  isUnresolved,
  LIST_PAGE,
  LIVE_ROWS,
  listPages,
  mergeTickets,
  type Needs,
  needing,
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
  ticketLines,
  ticketRow,
  ticketsIn,
  ticketUrl,
  utcDay,
} from './freshworks';
import {
  type ListShows,
  learnMajorsList,
  majorList,
  majorsListTrusted,
  majorsQuery,
  staleQuery,
  TYPE_KEEP_MS,
  typedTickets,
  typeUnknown,
  withTypes,
} from './freshworks-service-majors';

const NAME = 'Freshservice';
const DAY = 86_400_000;
/** How far ahead coming changes reach. */
const CHANGE_DAYS = 7;
/** Coming changes listed at most. */
const CHANGE_ROWS = 8;

/** The checks, one line per ticket each. */
export const FRESHSERVICE_CHECKS = {
  major: 'freshservice.major_incident',
  overdue: 'freshservice.overdue',
  approval: 'freshservice.approval',
} as const;

/**
 * What Whombat watches. A major incident starts on: something the company relies on is down now, and Whombat
 * can tell the person at once. Late incidents and approvals start off: they are the service desk's everyday work.
 */
export const FRESHSERVICE_WATCH: KindCheck[] = [
  {
    check: FRESHSERVICE_CHECKS.major,
    name: 'A major incident is open',
    nature: 'you',
    perItem: true,
    startsOn: true,
  },
  {
    check: FRESHSERVICE_CHECKS.overdue,
    name: 'Incidents past their due time',
    nature: 'you',
    perItem: true,
    startsOn: false,
  },
  {
    check: FRESHSERVICE_CHECKS.approval,
    name: 'Approvals waiting for you',
    nature: 'you',
    perItem: true,
    startsOn: false,
  },
];

/* Reading ------------------------------------------------------------------------------------------------------------ */

/** The filters (quoted when sent). */
export function serviceQueries(now: Date) {
  return {
    unresolved: 'status:2 OR status:3',
    // `:>` and `:<` include the value; a date compares by day, so every ticket due before now is due by today.
    needs: `status:2 AND (agent_id:null OR priority:>3 OR due_by:<'${utcDay(now)}')`,
    // Open, planning, awaiting approval or pending release: not yet carried out.
    changes: 'status:<4',
    // The unresolved tickets nobody changed in half a year, which the major incidents' own list doesn't reach.
    stale: staleQuery(now),
  };
}

/** The recent list's query: changed since `since`, newest first, with who asked, every workspace. */
export function serviceRecentQuery(since: Date, page = 1, perPage = LIST_PAGE): Record<string, string> {
  return {
    updated_since: isoSecond(since),
    order_type: 'desc',
    per_page: String(perPage),
    include: 'requester',
    workspace_id: '0',
    ...(page > 1 ? { page: String(page) } : {}),
  };
}

export interface FreshApproval {
  id: string;
  parent: 'ticket' | 'change';
  parentId: string;
  /** When the approval was asked. */
  at: Date | null;
}

export interface FreshChange {
  id: string;
  subject: string;
  /** 1 open, 2 planning, 3 awaiting approval, 4 pending release, 5 pending review, 6 closed. */
  status: number | null;
  /** 1 low to 4 very high. */
  risk: number | null;
  start: Date | null;
}

export interface ServiceSnapshot {
  readAt: Date;
  /** Freshservice answered a part with a 429: what is missing is missing because of it. */
  busy?: boolean;
  base: string;
  me: FreshAgent | null;
  /** Unresolved tickets (open or pending) of every workspace. */
  unresolved: Counted;
  /** When there are more unresolved tickets than were read: the open ones that may need someone. */
  needs: Counted | null;
  /**
   * When there are more unresolved tickets than were read: the major incidents of the last half year, resolved ones
   * too, and the unresolved ones nobody changed since (with those of them whose type no read told); `whole` when they
   * hold every one; what the answer showed about the list. Null when not read.
   */
  majors: { tickets: FreshTicket[]; whole: boolean; shows: ListShows } | null;
  recent: Recent | null;
  /** Approvals waiting for the key's agent, of tickets and changes; null when not read. */
  approvals: { items: FreshApproval[]; total: number; capped: boolean } | null;
  /** Changes not yet carried out. */
  changes: { items: FreshChange[]; total: number; capped: boolean } | null;
  /** Open problems among the newest 100. */
  problems: { open: number; capped: boolean } | null;
}

/** What Freshservice answered, for `serviceSnapshot`; a part is null when it wasn't read. */
export interface ServiceAnswers {
  me: unknown;
  unresolved: unknown[];
  needs: unknown[] | null;
  majors: unknown;
  /** The list was seen to work on this connection before this read. */
  majorsTrusted: boolean;
  /** The unresolved tickets nobody changed since the major incidents' list starts. */
  stale: unknown[] | null;
  recent: unknown[] | null;
  /** Unresolved tickets the other reads left without a type, each read on its own, as far as the budget paid. */
  typed: unknown[];
  /** The approvals waiting for the key's agent (`approvalsFor`). */
  ticketApprovals: unknown;
  changeApprovals: unknown;
  changes: unknown;
  problems: unknown;
}

const idOf = (v: unknown) => (typeof v === 'number' ? String(v) : (str(v)?.slice(0, 40) ?? null));

/**
 * The approvals waiting for the key's agent as one answer: their own and those someone handed them (`delegatee_id`),
 * each once. Null when neither was read; `incomplete` when one of them wasn't.
 */
export function approvalsFor(own: unknown, handed: unknown): unknown {
  if (own == null && handed == null) return null;
  const rows = (json: unknown) => list(rec(json).approvals);
  const totalOf = (json: unknown) => Math.max(num(rec(json).total) ?? 0, rows(json).length);
  const byId = new Map(
    rows(own)
      .concat(rows(handed))
      .map((a) => [idOf(rec(a).id), a]),
  );
  const twice = rows(own).length + rows(handed).length - byId.size;
  return {
    approvals: [...byId.values()],
    total: totalOf(own) + totalOf(handed) - twice,
    ...(own == null || handed == null ? { incomplete: true } : {}),
  };
}

/** The approvals still waiting in an answer. */
export function approvalsIn(json: unknown, parent: FreshApproval['parent']): FreshApproval[] {
  return list(rec(json).approvals)
    .map(rec)
    .filter((a) => {
      const status = rec(a.approval_status);
      return status.id === undefined ? true : num(status.id) === 0;
    })
    .map((a): FreshApproval | null => {
      const id = idOf(a.id);
      const parentId = idOf(a.parent_id);
      return id && parentId ? { id, parent, parentId, at: dateOf(a.created_at) } : null;
    })
    .filter((a): a is FreshApproval => a !== null);
}

/** The changes in an answer. */
export function changesIn(json: unknown): FreshChange[] {
  return list(rec(json).changes)
    .map(rec)
    .map((c): FreshChange | null => {
      const id = idOf(c.id);
      if (!id) return null;
      return {
        id,
        subject: clip(str(c.subject) ?? 'A change', 160),
        status: num(c.status),
        risk: num(c.risk),
        start: dateOf(c.planned_start_date),
      };
    })
    .filter((c): c is FreshChange => c !== null);
}

/** Freshservice's snapshot from its answers; pure. */
export function serviceSnapshot(
  a: ServiceAnswers,
  base: string,
  now: Date,
  timeZone: string,
): ServiceSnapshot {
  const approvals = (() => {
    if (a.ticketApprovals == null && a.changeApprovals == null) return null;
    const items = [
      ...approvalsIn(a.ticketApprovals, 'ticket'),
      ...approvalsIn(a.changeApprovals, 'change'),
    ].sort((x, y) => (x.at?.getTime() ?? 0) - (y.at?.getTime() ?? 0));
    const totalOf = (json: unknown, read: number) => Math.max(num(rec(json).total) ?? read, read);
    const total =
      totalOf(a.ticketApprovals, approvalsIn(a.ticketApprovals, 'ticket').length) +
      totalOf(a.changeApprovals, approvalsIn(a.changeApprovals, 'change').length);
    // Either list, or a part of it, not read is a part not seen.
    const missing = [a.ticketApprovals, a.changeApprovals].some(
      (json) => json == null || rec(json).incomplete === true,
    );
    return { items, total, capped: missing || total > items.length };
  })();
  const changes = a.changes == null ? null : changesIn(a.changes);
  const problems = a.problems == null ? null : list(rec(a.problems).problems).map(rec);
  // Every ticket read with the type its own read told, where the list left it out.
  const typed = typedTickets(a.typed);
  const counted = (pages: unknown[]): Counted => {
    const c = countedOf(pages);
    return { ...c, tickets: withTypes(c.tickets, typed) };
  };
  const unresolved = counted(a.unresolved);
  const needs = a.needs ? counted(a.needs) : null;
  const read = a.recent ? recentOf(a.recent, recentSince(now, timeZone)) : null;
  const recent = read ? { ...read, tickets: withTypes(read.tickets, typed) } : null;
  return {
    readAt: now,
    base: base.replace(/\/+$/, ''),
    me: agentOf(a.me),
    unresolved,
    needs,
    majors:
      a.majors == null
        ? null
        : majorList(withTypes(ticketsIn(a.majors), typed), {
            seen: mergeTickets(recent?.tickets, unresolved.tickets, needs?.tickets),
            stale: a.stale ? counted(a.stale) : null,
            trusted: a.majorsTrusted,
            now,
          }),
    recent,
    approvals,
    changes: changes
      ? {
          items: changes,
          total: Math.max(num(rec(a.changes).total) ?? changes.length, changes.length),
          capped: (num(rec(a.changes).total) ?? 0) > changes.length || changes.length >= LIST_PAGE,
        }
      : null,
    problems: problems
      ? {
          // 1 open and 2 change requested are still being worked on; 3 is closed.
          open: problems.filter((p) => num(p.status) === 1 || num(p.status) === 2).length,
          capped: problems.length >= LIST_PAGE,
        }
      : null,
  };
}

/**
 * What one page read asks Freshservice through `r`, whose budget pays for each request before it goes: only the
 * unresolved filter's first page must be answered; a part the budget can't pay for is left out as not read.
 */
export async function serviceAnswers(
  r: FreshReader,
  now: Date,
  timeZone: string,
  majorsTrusted = false,
): Promise<ServiceAnswers> {
  const filter = (q: string) => (page: number) =>
    r.get('/api/v2/tickets/filter', {
      query: quotedQuery(q),
      workspace_id: '0',
      ...(page > 1 ? { page: String(page) } : {}),
    });
  const q = serviceQueries(now);
  const since = recentSince(now, timeZone);
  // The one part the page can't do without asks first, so the budget always pays for it.
  const unresolvedPages = searchPages(filter(q.unresolved), 2);
  const me = r.rarely('me', '/api/v2/agents/me');
  // The approvals wait for who the key is: those asked of them, and (after the major incidents) those someone handed
  // them.
  const approvals = (parent: 'ticket' | 'change', who: 'approver_id' | 'delegatee_id') =>
    me.then((json) => {
      const agent = agentOf(json);
      return agent
        ? optional(r.get('/api/v2/approvals', { parent, status: 'requested', [who]: String(agent.id) }))
        : null;
    });
  const [unresolved, recent, ticketApprovals, changeApprovals, changes, problems] = await Promise.all([
    unresolvedPages,
    optional(
      listPages(
        (page, perPage) => r.get('/api/v2/tickets', serviceRecentQuery(since, page, perPage)),
        2,
        since,
      ),
    ),
    approvals('ticket', 'approver_id'),
    approvals('change', 'approver_id'),
    optional(
      r.get('/api/v2/changes', {
        query: quotedQuery(q.changes),
        workspace_id: '0',
        per_page: String(LIST_PAGE),
      }),
    ),
    r.rarely('problems', '/api/v2/problems', { workspace_id: '0', per_page: String(LIST_PAGE) }),
  ]);
  // More unresolved than were read: the major incidents first (their check starts on), then the open ones that may
  // need someone. The unresolved tickets nobody changed in half a year are read before the major incidents changed
  // since: one changed between the two reads is then in the list if not in the filter.
  let majors: unknown = null;
  let stale: unknown[] | null = null;
  let needs: unknown[] | null = null;
  if (countedOf(unresolved).capped) {
    stale = await optional(searchPages(filter(q.stale), 1));
    const list = optional(r.get('/api/v2/tickets', majorsQuery(now)));
    [majors, needs] = await Promise.all([list, optional(searchPages(filter(q.needs), 1))]);
  }
  const [ticketHanded, changeHanded] = await Promise.all([
    approvals('ticket', 'delegatee_id'),
    approvals('change', 'delegatee_id'),
  ]);
  const read: ServiceAnswers = {
    me: await me,
    unresolved,
    needs,
    majors,
    majorsTrusted,
    stale,
    recent,
    ticketApprovals: approvalsFor(ticketApprovals, ticketHanded),
    changeApprovals: approvalsFor(changeApprovals, changeHanded),
    changes,
    problems,
    typed: [],
  };
  // Then each unresolved ticket a read of every workspace left without its type, as far as the budget pays: its type
  // changes only with the ticket, so each is kept a day under its last change. Those kept cost nothing, so every one is
  // asked and each read reaches some not known yet.
  const untyped = typeUnknown(allTickets(serviceSnapshot(read, '', now, timeZone)));
  const typed = await Promise.all(
    untyped.map((t) =>
      r.rarely(
        `type-${t.id}-${t.updatedAt?.getTime() ?? 0}`,
        `/api/v2/tickets/${encodeURIComponent(t.id)}`,
        {},
        TYPE_KEEP_MS,
      ),
    ),
  );
  return { ...read, typed: typed.filter((json) => json !== null) };
}

async function readFreshservice(
  services: Services,
  row: CatalogConnectionRow,
  now: Date,
  timeZone: string,
): Promise<ServiceSnapshot> {
  const reader = freshReader(services, row, 'freshservice', new ReadBudget());
  // Another account at the same connection has to show its list works again.
  const key = `${row.id}:${row.baseUrl}`;
  const snapshot = serviceSnapshot(
    await serviceAnswers(reader, now, timeZone, majorsListTrusted(key)),
    row.baseUrl,
    now,
    timeZone,
  );
  learnMajorsList(key, snapshot.majors?.shows ?? null);
  return reader.busy?.() ? { ...snapshot, busy: true } : snapshot;
}

const keyOf = (row: CatalogConnectionRow, timeZone: string) =>
  `freshservice:${row.id}:${timeZone}:${generationOf(row.id)}`;

const load = (services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) =>
  loader(NAME, () => readFreshservice(services, row, now, timeZone));

/** The page's read, kept 5 minutes, read again after Take it. */
export function serviceLatest(services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) {
  return latestRead(services, keyOf(row, timeZone), row, load(services, row, now, timeZone), {
    ttlMs: FRESH_CACHE_MS,
  });
}

/** The read the health pass and Take it use (the page's, unless it is older than 5 minutes). */
function serviceRead(services: Services, row: CatalogConnectionRow, now: Date, timeZone: string) {
  return cachedRead(services, keyOf(row, timeZone), row, load(services, row, now, timeZone), FRESH_CACHE_MS);
}

/* What it shows ------------------------------------------------------------------------------------------------------ */

export interface ServiceInput {
  snapshot: ServiceSnapshot;
  now: Date;
  timeZone: string;
  /** The page's buttons; absent for the card. */
  button?: MakeButton;
  /** Tickets taken here in the last minutes, which the filter may not show as taken yet. */
  taken?: ReadonlySet<string>;
}

/** Every ticket the reads saw, each once: the recent list's first, for who asked. */
function allTickets(s: ServiceSnapshot): FreshTicket[] {
  return mergeTickets(s.recent?.tickets, s.unresolved.tickets, s.needs?.tickets, s.majors?.tickets);
}

/**
 * Whether every unresolved major incident was read: all unresolved tickets were, or the major incidents' own list was
 * whole, and each one read says its type. Otherwise a pending one may be past the pages read, or be one without it
 * shown, and the page can't say there is none.
 */
export function majorsKnown(s: ServiceSnapshot): boolean {
  return (!s.unresolved.capped || s.majors?.whole === true) && typeUnknown(allTickets(s)).length === 0;
}

/** The tickets that need someone, major incidents first. */
export function serviceNeeding(input: Pick<ServiceInput, 'snapshot' | 'now' | 'taken'>) {
  return needing(allTickets(input.snapshot), input.now, input.taken, true);
}

/**
 * Open incidents and requests: exact when every unresolved ticket was read and each says its type, else at least these
 * (a ticket read without its type is neither until its own read tells).
 */
export function serviceCounts(s: ServiceSnapshot) {
  // Each ticket the filter read, as the newest read of it says it is (the recent list's may be newer).
  const newest = new Map(allTickets(s).map((t) => [t.id, t]));
  const unresolved = mergeTickets(s.unresolved.tickets, s.needs?.tickets).map((t) => newest.get(t.id) ?? t);
  const open = unresolved.filter(isOpen);
  const typed = open.filter((t) => t.type !== null);
  return {
    incidents: typed.filter(isIncident).length,
    requests: typed.filter((t) => !isIncident(t)).length,
    majors: allTickets(s).filter((t) => isMajor(t) && isUnresolved(t)).length,
    majorsKnown: majorsKnown(s),
    atLeast: s.unresolved.capped || typed.length < open.length,
  };
}

/**
 * Open incidents past their due time; `atLeast` when not every open one that may be late was read, or a late one
 * read doesn't say whether it is an incident.
 */
export function serviceOverdue(input: Pick<ServiceInput, 'snapshot' | 'now'>) {
  const s = input.snapshot;
  const all = allTickets(s);
  const isLate = (t: FreshTicket) => isOpen(t) && t.dueBy !== null && t.dueBy < input.now;
  const late = all.filter((t) => isLate(t) && isIncident(t));
  const unsure = typeUnknown(all).some(isLate);
  return { tickets: late, atLeast: unsure || (s.unresolved.capped && (!s.needs || s.needs.capped)) };
}

/** The changes that start in the next 7 days, soonest first. */
export function comingChanges(input: Pick<ServiceInput, 'snapshot' | 'now'>): FreshChange[] {
  const until = input.now.getTime() + CHANGE_DAYS * DAY;
  return (input.snapshot.changes?.items ?? [])
    .filter((c) => c.start && c.start >= input.now && c.start.getTime() <= until)
    .sort((a, b) => (a.start?.getTime() ?? 0) - (b.start?.getTime() ?? 0));
}

const changeUrl = (base: string, id: string) => `${base}/a/changes/${encodeURIComponent(id)}`;

/** What an approval is about, in words: its ticket's or change's subject when read, else what it is. */
function approvalSubject(s: ServiceSnapshot, a: FreshApproval): string | null {
  if (a.parent === 'change') return s.changes?.items.find((c) => c.id === a.parentId)?.subject ?? null;
  return allTickets(s).find((t) => t.id === a.parentId)?.subject ?? null;
}

const approvalUrl = (s: ServiceSnapshot, a: FreshApproval) =>
  a.parent === 'change' ? changeUrl(s.base, a.parentId) : ticketUrl(s.base, a.parentId);

/** Live's row of an approval waiting for the key's agent, linked to its ticket or change. */
function approvalRow(input: ServiceInput, a: FreshApproval): ThingPageItem {
  const s = input.snapshot;
  const subject = approvalSubject(s, a);
  return {
    id: `approval-${a.id}`.slice(0, 200),
    title: clip(subject ?? (a.parent === 'change' ? 'A change' : 'A service request'), 160),
    detail: [
      'Waits for your approval',
      a.at ? `asked ${span(input.now.getTime() - a.at.getTime())} ago` : null,
    ]
      .filter(Boolean)
      .join(' · '),
    icon: 'shield',
    url: approvalUrl(s, a),
  };
}

/** What Live shows, in order: major incidents, your approvals, then the rest that need someone. */
export function serviceRows(input: Pick<ServiceInput, 'snapshot' | 'now' | 'taken'>) {
  const rows = serviceNeeding(input);
  const majors = rows.filter((r) => r.needs.major);
  const rest = rows.filter((r) => !r.needs.major);
  const approvals = input.snapshot.approvals?.items ?? [];
  const shown: (
    | { kind: 'ticket'; ticket: FreshTicket; needs: Needs }
    | { kind: 'approval'; approval: FreshApproval }
  )[] = [
    ...majors.map((r) => ({ kind: 'ticket' as const, ...r })),
    ...approvals.map((approval) => ({ kind: 'approval' as const, approval })),
    ...rest.map((r) => ({ kind: 'ticket' as const, ...r })),
  ];
  return { all: rows, shown: shown.slice(0, LIVE_ROWS) };
}

/** Live “Needs someone”. */
export function serviceLive(input: ServiceInput): LivePanel {
  const s = input.snapshot;
  const { all, shown } = serviceRows(input);
  const majors = all.filter((r) => r.needs.major).length;
  const overdue = all.filter((r) => r.needs.overdue !== null).length;
  const approvals = s.approvals?.total ?? 0;
  const meta = [
    majors ? plural(majors, 'major incident') : null,
    approvals ? `${plural(approvals, 'approval')} for you` : null,
    overdue ? `${overdue} overdue` : null,
    all.length - majors
      ? `${thousands(all.length - majors)}${s.unresolved.capped ? '+' : ''} need someone`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return liveList({
    id: 'needs',
    title: 'Needs someone',
    ...(meta ? { meta } : {}),
    link: { kind: 'url', label: 'Open Freshservice', url: s.base },
    items: shown.map((r) =>
      r.kind === 'approval'
        ? approvalRow(input, r.approval)
        : ticketRow(s.base, r.ticket, r.needs, {
            now: input.now,
            me: s.me,
            button: input.button,
            withType: true,
          }),
    ),
    empty: 'Nothing waits: every open ticket has someone and is on time.',
  });
}

/** Inventory “Service desk”: open incidents and requests, your approvals, changes this week, open problems. */
export function serviceInventory(input: ServiceInput): InventoryPanel {
  const s = input.snapshot;
  const c = serviceCounts(s);
  const plus = c.atLeast ? '+' : '';
  const lines: ThingPageItem[] = [
    countLine({
      id: 'incidents',
      title: 'Open incidents',
      icon: 'warn',
      detail: c.majors ? `${plural(c.majors, 'major incident')} among them` : 'Something stopped working',
      value: `${thousands(c.incidents)}${plus}`,
      ...(c.majors ? { tone: 'bad' as const } : {}),
      url: s.base,
    }),
    countLine({
      id: 'requests',
      title: 'Open requests',
      icon: 'log',
      detail: 'Someone asked for something',
      value: `${thousands(c.requests)}${plus}`,
      url: s.base,
    }),
  ];
  if (s.approvals)
    lines.push(
      countLine({
        id: 'approvals',
        title: 'Your approvals',
        icon: 'shield',
        detail: 'Waiting for your yes or no',
        value: thousands(s.approvals.total),
        url: s.base,
      }),
    );
  if (s.changes)
    lines.push(
      countLine({
        id: 'changes',
        title: 'Changes',
        icon: 'update',
        detail: `Starting in the next ${CHANGE_DAYS} days`,
        value: `${thousands(comingChanges(input).length)}${s.changes.capped ? '+' : ''}`,
        url: s.base,
      }),
    );
  if (s.problems)
    lines.push(
      countLine({
        id: 'problems',
        title: 'Open problems',
        icon: 'info',
        detail: 'Causes still being looked into',
        value: `${thousands(s.problems.open)}${s.problems.capped ? '+' : ''}`,
        url: s.base,
      }),
    );
  return inventory({ id: 'desk', title: 'Service desk', items: lines });
}

const CHANGE_STATUS: Record<number, string> = {
  1: 'Open',
  2: 'Planning',
  3: 'Awaiting approval',
  4: 'Pending release',
};

/** “Starts tomorrow 19:00”, “Starts Thursday 19:00”. */
function startsWords(at: Date, now: Date, timeZone: string): string | null {
  const when = dateWords(at.toISOString(), now, timeZone);
  if (!when) return null;
  return `Starts ${/^(Today|Tomorrow)\b/.test(when) ? when.charAt(0).toLowerCase() + when.slice(1) : when}`;
}

/** “Coming changes”: what starts in the next 7 days, when, its state and a high risk. */
export function changesPanel(input: ServiceInput): ThingPagePanel | null {
  const s = input.snapshot;
  if (!s.changes) return null;
  const coming = comingChanges(input);
  return {
    kind: 'list',
    id: 'changes',
    title: 'Coming changes',
    ...(coming.length ? { meta: `${coming.length} in the next ${CHANGE_DAYS} days` } : {}),
    link: { kind: 'url', label: 'Open Freshservice', url: s.base },
    items: coming.slice(0, CHANGE_ROWS).map(
      (c): ThingPageItem => ({
        id: `change-${c.id}`.slice(0, 200),
        title: clip(c.subject, 160),
        detail: [
          c.start ? startsWords(c.start, input.now, input.timeZone) : null,
          c.status !== null ? (CHANGE_STATUS[c.status] ?? null) : null,
          c.risk === 4 ? 'Very high risk' : c.risk === 3 ? 'High risk' : null,
        ]
          .filter(Boolean)
          .join(' · '),
        icon: 'update',
        ...(c.risk !== null && c.risk >= 3 ? { tone: 'warn' as const } : {}),
        url: changeUrl(s.base, c.id),
      }),
    ),
    empty: `No changes start in the next ${CHANGE_DAYS} days.`,
  };
}

/**
 * Worth a look: a line per open major incident (starts on), per open incident past its due time and per
 * approval waiting for you (both start off).
 */
export function serviceNotices(input: ServiceInput): KindNotice[] {
  const s = input.snapshot;
  const { now } = input;
  const rows = serviceNeeding(input);
  const majors = rows.filter((r) => r.needs.major);
  const nobody = new Set(rows.filter((r) => r.needs.nobody).map((r) => r.ticket.id));
  const overdue = serviceOverdue(input).tickets.sort(
    (a, b) => (a.dueBy?.getTime() ?? 0) - (b.dueBy?.getTime() ?? 0),
  );
  const approvals = s.approvals?.items ?? [];
  const approvalLink = (a?: FreshApproval) => ({
    kind: 'url' as const,
    label: 'Open in Freshservice',
    url: a ? approvalUrl(s, a) : s.base,
  });
  return [
    ...ticketLines(
      {
        base: s.base,
        name: NAME,
        check: FRESHSERVICE_CHECKS.major,
        tone: 'bad',
        icon: 'warn',
        title: (t) => `Major incident: ${quoted(t.subject, 90)}`,
        detail: (t) =>
          `${[
            t.createdAt ? `Open for ${span(now.getTime() - t.createdAt.getTime())}` : 'Open',
            t.requester ? `reported by ${t.requester}` : null,
            nobody.has(t.id) ? 'nobody is on it' : null,
          ]
            .filter(Boolean)
            .join(', ')}.`,
        until: 'Until it’s resolved.',
        more: (n) => `${plural(n, 'more major incident')} open`,
        badge: majors.length === 1 ? 'A major incident is open' : `${majors.length} major incidents open`,
      },
      majors.map((r) => r.ticket),
    ),
    ...ticketLines(
      {
        base: s.base,
        name: NAME,
        check: FRESHSERVICE_CHECKS.overdue,
        tone: 'warn',
        icon: 'clock',
        title: (t) =>
          `${quoted(t.subject, 60)} is ${span(now.getTime() - (t.dueBy?.getTime() ?? 0))} overdue`,
        detail: (t) =>
          [t.requester ? `Reported by ${t.requester}.` : null, nobody.has(t.id) ? 'Nobody is on it.' : null]
            .filter(Boolean)
            .join(' '),
        until: 'Until it’s resolved.',
        more: (n) => `${plural(n, 'more incident')} overdue`,
        badge: `${plural(overdue.length, 'incident')} overdue`,
      },
      overdue,
    ),
    ...itemLines(
      approvals,
      (a) => {
        const subject = approvalSubject(s, a);
        const title = clip(
          `${subject ? quoted(subject, 60) : a.parent === 'change' ? 'A change' : 'A service request'} waits for your approval`,
          120,
        );
        return {
          id: `approval-${a.id}`.slice(0, 120),
          tone: 'warn',
          icon: 'shield',
          title,
          ...(a.at ? { detail: `Asked ${span(now.getTime() - a.at.getTime())} ago.` } : {}),
          link: approvalLink(a),
          nature: 'you',
          check: FRESHSERVICE_CHECKS.approval,
          subject: {
            id: `approval:${a.id}`.slice(0, 160),
            name: clip(subject ?? (a.parent === 'change' ? 'A change' : 'A service request'), 80),
          },
          ignore: fixed('Until you decide.'),
          ...(title.length > 40 ? { badge: `${plural(approvals.length, 'approval')} for you` } : {}),
        };
      },
      (a) => a.id,
      (rest) => ({
        id: 'approval-more',
        tone: 'warn',
        icon: 'shield',
        title: `${plural(rest.length, 'more approval')} wait for you`,
        link: approvalLink(),
        nature: 'you',
        check: FRESHSERVICE_CHECKS.approval,
        badge: `${plural(approvals.length, 'approval')} for you`,
      }),
    ),
  ];
}

/** The checks this read couldn't see whole, so an Ignore of their lines doesn't end because a ticket wasn't seen. */
export function serviceSkipped(s: ServiceSnapshot): string[] {
  const out: string[] = [];
  if (!majorsKnown(s)) out.push(FRESHSERVICE_CHECKS.major);
  if (serviceOverdue({ snapshot: s, now: s.readAt }).atLeast) out.push(FRESHSERVICE_CHECKS.overdue);
  if (!s.approvals || s.approvals.capped) out.push(FRESHSERVICE_CHECKS.approval);
  return out;
}

/** The card's figures: open incidents, overdue incidents, your approvals, major incidents. */
export function serviceFigures(input: ServiceInput): ThingPageKpi[] {
  const s = input.snapshot;
  const c = serviceCounts(s);
  const overdue = serviceOverdue(input);
  const out: ThingPageKpi[] = [
    {
      key: 'incidents',
      label: 'Open incidents',
      value: `${thousands(c.incidents)}${c.atLeast ? '+' : ''}`,
      sub: c.majors ? plural(c.majors, 'major incident') : `${thousands(c.requests)} requests open`,
      ...(c.majors ? { tone: 'bad' as const } : {}),
      color: 'blue',
    },
    {
      key: 'overdue',
      label: 'Overdue incidents',
      value: `${thousands(overdue.tickets.length)}${overdue.atLeast ? '+' : ''}`,
      ...(overdue.tickets.length ? { tone: 'warn' as const } : {}),
    },
  ];
  if (s.approvals)
    out.push({ key: 'approvals', label: 'Your approvals', value: thousands(s.approvals.total) });
  out.push({
    key: 'majors',
    label: 'Major incidents',
    value: `${thousands(c.majors)}${c.majorsKnown ? '' : '+'}`,
  });
  return out;
}

/** The sentence under the name while nothing needs a look. */
export function serviceVerdict(input: ServiceInput): string {
  const s = input.snapshot;
  const c = serviceCounts(s);
  if (c.majors)
    return c.majors === 1
      ? 'A major incident is open in Freshservice.'
      : `${c.majors} major incidents are open in Freshservice.`;
  const overdue = serviceOverdue(input).tickets.length;
  const approvals = s.approvals?.total ?? 0;
  const plus = c.atLeast ? '+' : '';
  const open = `${thousands(c.incidents)}${plus} ${c.incidents === 1 ? 'incident is' : 'incidents are'} open in Freshservice`;
  // Never calm while a major incident may be open past what was read.
  const unsure = c.majorsKnown ? '' : ' Whombat couldn’t tell just now whether a major incident is open.';
  if (!overdue && !approvals) {
    if (unsure) return `${open}, none overdue.${unsure}`;
    return c.incidents
      ? `Freshservice is calm: ${thousands(c.incidents)}${plus} ${c.incidents === 1 ? 'incident' : 'incidents'} open, none overdue.`
      : 'Freshservice is calm: no incidents are open.';
  }
  const parts = [
    overdue ? `${overdue} overdue` : null,
    approvals ? `${plural(approvals, 'approval')} ${approvals === 1 ? 'waits' : 'wait'} for you` : null,
  ].filter(Boolean);
  return `${open}: ${parts.join(', and ')}.${unsure}`;
}

/** The page's Freshservice part, in slots, from what was read; pure. */
export function serviceView(input: ServiceInput): KindView {
  const s = input.snapshot;
  const notices = serviceNotices(input);
  const c = serviceCounts(s);
  const facts: ThingLine[] = [line(`**${thousands(c.incidents)}${c.atLeast ? '+' : ''}** open incidents`)];
  if (c.majors) facts.push(line(`**${c.majors}** major ${c.majors === 1 ? 'incident' : 'incidents'}`));
  const changes = changesPanel(input);
  return {
    kpis: [],
    charts: [],
    machine: 'after',
    notices,
    ...slotPanels({
      live: serviceLive(input),
      inventory: serviceInventory(input),
      trend: newTicketsWeek(s.recent, input.now, input.timeZone),
      more: changes ? [changes] : [],
    }),
    tabs: [],
    facts,
    status: statusFrom(
      notices,
      c.incidents ? `${thousands(c.incidents)} open incidents` : 'No open incidents',
    ),
    open: { label: 'Open Freshservice', url: s.base },
    actions: [],
    readAt: s.readAt,
    suggestions: [
      'Incidents this month by category',
      'Assets with a warranty ending',
      'Who has the most open tickets',
    ],
    verdict: serviceVerdict(input),
    ...(s.busy ? { problem: busyProblem(NAME) } : {}),
  };
}

/** The card from the page and its figures: open incidents and overdue ones. */
export function serviceSeen(input: ServiceInput): KindSeen {
  return seenOfView(
    { ...serviceView(input), kpis: serviceFigures(input) },
    ['incidents', 'overdue'],
    undefined,
    serviceSkipped(input.snapshot),
  );
}

/* The page and Take it ----------------------------------------------------------------------------------------------- */

const baseOf = (row: CatalogConnectionRow) => row.baseUrl.replace(/\/+$/, '');

async function servicePage(ctx: KindCtx): Promise<KindView> {
  const read = await serviceLatest(ctx.services, ctx.row, ctx.now, ctx.timeZone);
  return viewOrProblem(read, NAME, { label: 'Open Freshservice', url: baseOf(ctx.row) }, (snapshot) =>
    serviceView({
      snapshot,
      now: ctx.now,
      timeZone: ctx.timeZone,
      button: buttonsFor(ctx),
      taken: takenOf(ctx.row.id, ctx.now.getTime()),
    }),
  );
}

/** What Take it may give: the tickets on Live's rows. */
export function serviceOffer(input: Pick<ServiceInput, 'snapshot' | 'now' | 'taken'>): TakeOffer {
  const rows = serviceRows(input).shown.flatMap((r) =>
    r.kind === 'ticket' ? [{ ticket: r.ticket, needs: r.needs }] : [],
  );
  return { me: input.snapshot.me, rows };
}

export const FRESHSERVICE_KIND: KindModule = {
  page: servicePage,
  prefetch: (services, row, now, timeZone) => serviceLatest(services, row, now, timeZone),
  async seen(services, row, now, timeZone) {
    const snapshot = await serviceRead(services, row, now, timeZone);
    return serviceSeen({ snapshot, now, timeZone, taken: takenOf(row.id, now.getTime()) });
  },
  checks: FRESHSERVICE_WATCH,
  asksFirst: 'replies, requests, announcements and deletes ask first',
  actions: {
    take: takeAction('freshservice', async (ctx, taken) =>
      serviceOffer({
        snapshot: await serviceRead(ctx.services, ctx.row, ctx.now, ctx.timeZone),
        now: ctx.now,
        taken,
      }),
    ),
  },
};
