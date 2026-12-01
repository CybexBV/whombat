/**
 * What Freshdesk's and Freshservice's pages share: both are Freshworks help desks with the same API v2 under the
 * account's own address, signed in with an agent's API key. Their tickets read alike (open, pending, who is on them,
 * when they are due), so this file reads and words them once: a read that says “busy” when the account used up its
 * minute's API calls, tickets from a search and a list, which ones need someone and why, their Live rows with **Take
 * it**, the week's new tickets, and Worth a look lines one per ticket. Each product's own file reads what it has and
 * builds its page from these (`freshworks-desk.ts`, `freshworks-service.ts`).
 *
 * The whole account shares one per-minute budget of API credits with the person's other integrations, so a page read
 * spends at most `READ_CREDITS` of it, counted by one `ReadBudget` the read passes to every request, and is kept 5
 * minutes; who the key is (and other things that rarely change) is kept longer.
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { ThingPageItem } from '@whombat/core';
import { externalEffect } from '../../../commit/scope';
import { signedConnectionFetch } from '../../../connections/http';
import type { CatalogConnectionRow } from '../../../connections/types';
import { ApiError, conflict } from '../../../lib/errors';
import type { Services } from '../../../services';
import { clip, dateOf, list, num, plural, rec, span, str, thousands } from '../../words';
import { actAs } from '../act';
import { cachedRead, KIND_DEADLINE_MS, KIND_MAX_BYTES, problemOf, ReadProblem } from '../read';
import type { KindAction, KindActionCtx } from '../registry';
import { countByDay, lastDays as slotDays, type TrendPanel, trend, weekChange } from '../slots';
import { fixed, itemLines, type KindNotice } from '../storage/lines';
import {
  bumpGeneration,
  lastDays,
  localDay,
  type MakeButton,
  optional,
  quoted,
  RARE_MS,
  stale,
  startOfDay,
} from './common';

/** A page's read is kept 5 minutes: the account's per-minute budget is shared with its other integrations. */
export const FRESH_CACHE_MS = 5 * 60_000;
/** What a search or filter answers per page. */
export const SEARCH_PAGE = 30;
/** What a list answers per page at most. */
export const LIST_PAGE = 100;
/** Rows of Live. */
export const LIVE_ROWS = 10;
/** How far back the recent list reaches: this week and the one before, for the Trend. */
export const RECENT_DAYS = 14;

export type FreshProduct = 'freshdesk' | 'freshservice';
export const FRESH_NAMES: Record<FreshProduct, string> = {
  freshdesk: 'Freshdesk',
  freshservice: 'Freshservice',
};

/* Reading ------------------------------------------------------------------------------------------------------------ */

/**
 * The address of `path` with `query`, every value percent-encoded: the search's quoted query wants `%20` for its
 * spaces, as the API's own examples send it, not the `+` of a form.
 */
export function freshUrl(base: string, path: string, query: Record<string, string> = {}): string {
  const search = Object.entries(query)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
  return `${base.replace(/\/+$/, '')}${path}${search ? `?${search}` : ''}`;
}

/** An error answer in words for the page; pure. */
export function freshProblem(name: string, status: number, body: string): ReadProblem {
  if (status === 429)
    // The account used up its API calls for this minute, often through its other integrations.
    return new ReadProblem(`${name} is busy right now. Whombat tries again shortly.`, false, 429);
  if (status === 401)
    return new ReadProblem(`${name} didn’t accept the API key. Connect it again with a new key.`, true, 401);
  if (status === 403) {
    if (body.includes('account_suspended'))
      return new ReadProblem(`${name} says this account is suspended.`, false, 403);
    if (body.includes('require_feature'))
      return new ReadProblem(`Your ${name} plan doesn’t include the API.`, false, 403);
    if (body.includes('password_lockout'))
      return new ReadProblem(`${name} locked the key’s agent out after failed sign-ins.`, false, 403);
    return new ReadProblem(`${name} refused: the key’s agent may not see tickets.`, false, 403);
  }
  if (status === 404) return new ReadProblem(`${name} doesn’t know this address.`, false, 404);
  return new ReadProblem(`${name} answered with an error.`, false, status);
}

/** A GET as the connection: its JSON and headers; an error status is a `ReadProblem` in plain words. */
export async function freshRead(
  services: Services,
  row: CatalogConnectionRow,
  name: string,
  path: string,
  query: Record<string, string> = {},
): Promise<{ json: unknown; headers: IncomingHttpHeaders }> {
  let res: Awaited<ReturnType<typeof signedConnectionFetch>>;
  try {
    res = await externalEffect(
      'things.read',
      () =>
        signedConnectionFetch(
          services,
          row,
          { method: 'GET', url: freshUrl(row.baseUrl, path, query), headers: { Accept: 'application/json' } },
          { maxBytes: KIND_MAX_BYTES, deadlineMs: KIND_DEADLINE_MS },
        ),
      { idempotent: true },
    );
  } catch (err) {
    throw problemOf(err, name);
  }
  const body = res.body.toString('utf8');
  if (res.status >= 400) throw freshProblem(name, res.status, body.slice(0, 2000));
  try {
    return { json: JSON.parse(body), headers: res.headers };
  } catch {
    throw new ReadProblem(`${name} answered with something Whombat can’t read.`);
  }
}

/** Whether a list's answer said a later page exists, as its `Link` header does (both help desks send one only then). */
const NEXT_PAGE = Symbol('nextPage');

/** `json` marked with whether its answer's `Link` header names a next page. */
export function withNextPage(json: unknown, headers: IncomingHttpHeaders): unknown {
  if (json && typeof json === 'object')
    Object.defineProperty(json, NEXT_PAGE, {
      value: /rel="?next"?/i.test([headers.link ?? ''].flat().join(',')),
    });
  return json;
}

/** Whether an answer's `Link` header named a next page; undefined when the answer didn't come with its headers. */
export const nextPageOf = (answer: unknown): boolean | undefined =>
  answer && typeof answer === 'object' ? (answer as { [NEXT_PAGE]?: boolean })[NEXT_PAGE] : undefined;

/* The read's budget -------------------------------------------------------------------------------------------------- */

/**
 * The most one page read spends of the account's per-minute API credits: a fifth of the smallest paid plans' minute
 * (Freshdesk Growth and Freshservice Starter, 100), because the account shares that minute with its other
 * integrations and the help desk's own apps.
 */
export const READ_CREDITS = 20;

/**
 * What a GET costs: one credit, and for each resource it embeds (`include=`) one more on a single record (a path that
 * ends in its id) and two more on a list, as both products charge it.
 */
export function creditsOf(path: string, query: Readonly<Record<string, string>> = {}): number {
  const embeds = (query.include ?? '').split(',').filter((s) => s.trim()).length;
  return 1 + (/\/\d+$/.test(path) ? 1 : 2) * embeds;
}

/** A request the read's budget had no credits left for: it wasn't sent. */
export class OverBudget extends Error {
  override name = 'OverBudget';
}

/** What one page read has spent; a request that would take it past `cap` isn't sent. */
export class ReadBudget {
  spent = 0;
  constructor(readonly cap: number = READ_CREDITS) {}

  /** Takes a request's credits before it is sent, or refuses it (`OverBudget`) without taking any. */
  take(credits: number): void {
    if (this.spent + credits > this.cap) throw new OverBudget('This read has spent its API credits.');
    this.spent += credits;
  }
}

/** A GET's JSON. */
export type FreshGet = (path: string, query?: Record<string, string>) => Promise<unknown>;

/** `send` with each request's credits taken from `budget` first. */
export function budgetedGet(budget: ReadBudget, send: FreshGet): FreshGet {
  return async (path, query = {}) => {
    budget.take(creditsOf(path, query));
    return send(path, query);
  };
}

/**
 * How a page read asks: `get` spends its budget; `rarely` is kept (15 minutes unless `keepMs` says longer) and spends
 * only when it is read.
 */
export interface FreshReader {
  get: FreshGet;
  /** Null when it fails, and not kept then, so a refused or busy moment doesn't hide Take it for long. */
  rarely: (key: string, path: string, query?: Record<string, string>, keepMs?: number) => Promise<unknown>;
  /** Whether the help desk answered a request with a 429: the parts it would have read are missing because of it. */
  busy?: () => boolean;
}

/** `get`, noting whether an answer was a 429 (the account's minute used up), so a page read without it can say so. */
export function watchBusy(get: FreshGet): { get: FreshGet; busy: () => boolean } {
  let busy = false;
  return {
    get: async (path, query) => {
      try {
        return await get(path, query);
      } catch (err) {
        if (err instanceof ReadProblem && err.httpStatus === 429) busy = true;
        throw err;
      }
    },
    busy: () => busy,
  };
}

/** What a page read the help desk was too busy to finish says, with what it did read. */
export const busyProblem = (name: string) =>
  `${name} was busy, so some parts weren’t read. Whombat reads them again in a few minutes.`;

/** The reader of one page read as the connection, with its own budget. */
export function freshReader(
  services: Services,
  row: CatalogConnectionRow,
  product: FreshProduct,
  budget: ReadBudget,
): FreshReader {
  const name = FRESH_NAMES[product];
  const { get, busy } = watchBusy(
    budgetedGet(budget, async (path, query = {}) => {
      const { json, headers } = await freshRead(services, row, name, path, query);
      return withNextPage(json, headers);
    }),
  );
  return {
    get,
    rarely: (key, path, query = {}, keepMs = RARE_MS) =>
      optional(cachedRead(services, `${product}-${key}:${row.id}`, row, () => get(path, query), keepMs)),
    busy,
  };
}

/** What `laterPage` gives for a page the budget can't pay for. */
const SPENT = Symbol('spent');

/** A later page, or `SPENT` when the budget can't pay for it: the pages read before it stand. */
async function laterPage(get: (page: number) => Promise<unknown>, page: number): Promise<unknown> {
  try {
    return await get(page);
  } catch (err) {
    if (err instanceof OverBudget) return SPENT;
    throw err;
  }
}

/** A search or filter's query as the API wants it: in double quotes. */
export const quotedQuery = (q: string) => `"${q}"`;

/** The day in UTC, as the search compares dates (`2026-12-01`). */
export const utcDay = (at: Date) => at.toISOString().slice(0, 10);

/** A time as the lists' `updated_since` takes it, to the second. */
export const isoSecond = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, 'Z');

/** The recent list's start: the local midnight `RECENT_DAYS − 1` days before today. */
export function recentSince(now: Date, timeZone: string): Date {
  return startOfDay(lastDays(now, timeZone, RECENT_DAYS)[0] as string, timeZone);
}

/* Tickets ------------------------------------------------------------------------------------------------------------ */

export interface FreshTicket {
  id: string;
  subject: string;
  /** 2 open, 3 pending, 4 resolved, 5 closed, higher: the account's own. */
  status: number | null;
  /** 1 low, 2 medium, 3 high, 4 urgent. */
  priority: number;
  /** Freshservice's kind of ticket: Incident, Service Request, Major Incident. */
  type: string | null;
  responderId: string | null;
  requester: string | null;
  createdAt: Date | null;
  /** When it last changed: of two reads of it, the newer one says how it is. */
  updatedAt: Date | null;
  dueBy: Date | null;
  frDueBy: Date | null;
  /** Read with its stats (the recent list): when the first reply went out, null while none did. */
  firstReplyAt?: Date | null;
  /** Read with its stats: when it was resolved or closed. */
  doneAt?: Date | null;
}

const idOf = (v: unknown): string | null =>
  typeof v === 'number' && Number.isFinite(v) ? String(v) : (str(v)?.slice(0, 40) ?? null);

/** A ticket as either product answers it; null without an id. */
export function ticketOf(raw: unknown): FreshTicket | null {
  const r = rec(raw);
  const id = idOf(r.id);
  if (!id) return null;
  const requester = rec(r.requester);
  const stats = 'stats' in r ? rec(r.stats) : null;
  return {
    id,
    subject: clip(str(r.subject) ?? 'A ticket', 160),
    status: num(r.status),
    priority: num(r.priority) ?? 1,
    type: str(r.type)?.slice(0, 60) ?? null,
    responderId: idOf(r.responder_id),
    requester: str(requester.name)?.slice(0, 80) ?? str(r.name)?.slice(0, 80) ?? null,
    createdAt: dateOf(r.created_at),
    updatedAt: dateOf(r.updated_at),
    dueBy: dateOf(r.due_by),
    frDueBy: dateOf(r.fr_due_by),
    ...(stats
      ? {
          firstReplyAt: dateOf(stats.first_responded_at),
          doneAt: dateOf(stats.resolved_at) ?? dateOf(stats.closed_at),
        }
      : {}),
  };
}

/** The rows of an answer: Freshdesk's list is a bare array, its search `results`, Freshservice's `tickets`. */
const rowsIn = (json: unknown): unknown[] =>
  Array.isArray(json) ? json : list(rec(json).results ?? rec(json).tickets);

/** The tickets of an answer. */
export function ticketsIn(json: unknown): FreshTicket[] {
  return rowsIn(json)
    .map(ticketOf)
    .filter((t): t is FreshTicket => t !== null);
}

/** The ticket of a single ticket's answer: Freshdesk answers it bare, Freshservice in `ticket`. */
export function ticketIn(json: unknown): FreshTicket | null {
  const r = rec(json);
  return ticketOf('ticket' in r ? r.ticket : r);
}

/** What a search or filter matched: its total, the tickets read, and whether more matched than were read. */
export interface Counted {
  total: number;
  tickets: FreshTicket[];
  capped: boolean;
}

/**
 * A search's or filter's pages as one count. Pages are read one after another, so a ticket that came or went between
 * two reads shifts the later page: one may show twice and another slip past both. A later page that counts a
 * different total, or fewer tickets than the total once each is counted once, leaves the count short of whole.
 */
export function countedOf(pages: readonly unknown[]): Counted {
  const tickets = mergeTickets(...pages.map(ticketsIn));
  const totals = pages.map((p) => num(rec(p).total));
  const total = Math.max(totals[0] ?? tickets.length, tickets.length);
  const moved = totals.some((t) => t !== totals[0]);
  return { total, tickets, capped: moved || total > tickets.length };
}

/**
 * Every page of a search or filter up to `pages` (30 a page), fewer when the read's budget runs out: the count then
 * says more matched than were read.
 */
export async function searchPages(
  get: (page: number) => Promise<unknown>,
  pages: number,
): Promise<unknown[]> {
  const out = [await get(1)];
  const total = num(rec(out[0]).total) ?? 0;
  for (let page = 2; page <= pages && (page - 1) * SEARCH_PAGE < total; page++) {
    const answer = await laterPage(get, page);
    if (answer === SPENT) break;
    out.push(answer);
  }
  return out;
}

/** The tickets changed in the last two weeks, newest made first; `whole` when every one made since then was read. */
export interface Recent {
  tickets: FreshTicket[];
  since: Date;
  /** Every ticket made since `since` was read (the Trend has every day). */
  whole: boolean;
  /** The list ended: every ticket changed since `since` was read. */
  ended: boolean;
}

/** The recent list's pages as `listPages` read them; pure. */
export function recentOf(pages: readonly unknown[], since: Date): Recent {
  // Each later page reads a few of the page before again.
  const tickets = mergeTickets(...pages.map(ticketsIn));
  const ended = listEnded(pages);
  // Newest made first: once one made before `since` shows, the rest are older still.
  const reached = tickets.some((t) => t.createdAt !== null && t.createdAt < since);
  return { tickets, since, whole: ended || reached, ended };
}

/**
 * How many rows a later page of a list reads again from the page before. The pages are read one after another, and a
 * ticket deleted meanwhile from what was read moves every later one up a place, so a page that started right after the
 * last row read would pass one by; a page that shows one of those rows again shows nothing slipped between them.
 */
export const LIST_OVERLAP = 5;

/** One read of a list: its page, of `perPage` rows, the first of them row `start` (from 0). */
export interface ListBlock {
  page: number;
  perPage: number;
  start: number;
}

/**
 * The read after the first `position` rows of a list: one that reads at least `LIST_OVERLAP` of them again and reaches
 * as far past them as a page size from half a page to a whole one allows (a list pages only by whole pages of one size).
 */
export function listBlock(position: number): ListBlock {
  let best: ListBlock = { page: 1, perPage: LIST_PAGE, start: 0 };
  if (position <= 0) return best;
  const from = Math.max(0, position - LIST_OVERLAP);
  for (let perPage = LIST_PAGE; perPage >= LIST_PAGE / 2; perPage--) {
    const page = Math.floor(from / perPage) + 1;
    const start = (page - 1) * perPage;
    if (start + perPage > best.start + best.perPage) best = { page, perPage, start };
  }
  return best;
}

/** Whether a list `listPages` read ended: its last read named no next page, or held fewer rows than it asked for. */
function listEnded(pages: readonly unknown[]): boolean {
  let block = listBlock(0);
  for (const [i, answer] of pages.entries()) {
    const rows = rowsIn(answer).length;
    if (i === pages.length - 1) return nextPageOf(answer) === false || rows < block.perPage;
    block = listBlock(block.start + rows);
  }
  return true;
}

/**
 * Every page of the recent list up to `pages` (100 rows, then each later read as `listBlock` says), stopping once it
 * reaches past `since` or the read's budget runs out (the list then isn't whole). A later read that doesn't show again
 * one of the rows the read before it showed isn't kept: something before them was deleted meanwhile and a ticket may
 * have slipped past both, so the list counts as stopped where the earlier read ended. That row must be made later than
 * the earlier read's last one: tickets made in the same second may come in another order on each read, so one of them
 * shown again doesn't prove another of them wasn't passed by.
 */
export async function listPages(
  get: (page: number, perPage: number) => Promise<unknown>,
  pages: number,
  since: Date,
): Promise<unknown[]> {
  const out: unknown[] = [];
  let position = 0;
  // The rows of the read before that prove a later one joins it: made later than its last row.
  let proof: ReadonlySet<string> = new Set();
  for (let read = 0; read < pages; read++) {
    const block = listBlock(position);
    const answer =
      read === 0
        ? await get(block.page, block.perPage)
        : await laterPage((page) => get(page, block.perPage), block.page);
    if (answer === SPENT) break;
    const tickets = ticketsIn(answer);
    if (read > 0 && !tickets.some((t) => proof.has(t.id))) break;
    out.push(answer);
    const rows = rowsIn(answer).length;
    if (
      nextPageOf(answer) === false ||
      rows < block.perPage ||
      tickets.some((t) => t.createdAt !== null && t.createdAt < since)
    )
      break;
    position = block.start + rows;
    const last = tickets.at(-1)?.createdAt?.getTime();
    proof = new Set(
      tickets
        .filter((t) => last === undefined || (t.createdAt !== null && t.createdAt.getTime() > last))
        .map((t) => t.id),
    );
  }
  return out;
}

/**
 * Tickets from several reads as one list, each once. A ticket can change between two reads of one page read (promoted,
 * taken, resolved), so the version that changed last (`updated_at`) says how it is, the first one read on a tie. Who
 * asked and the stats, which only some reads carry, fill in from the other: a first reply that went out stays out, but
 * an older “no reply yet” isn't carried onto a newer version, since a reply may be what changed it. The type fills in
 * only from a version as new.
 */
export function mergeTickets(
  ...lists: readonly (readonly FreshTicket[] | null | undefined)[]
): FreshTicket[] {
  const byId = new Map<string, FreshTicket>();
  for (const l of lists)
    for (const t of l ?? []) {
      const had = byId.get(t.id);
      if (!had) {
        byId.set(t.id, t);
        continue;
      }
      const later = t.updatedAt !== null && (had.updatedAt === null || t.updatedAt > had.updatedAt);
      const [now, other] = later ? [t, had] : [had, t];
      const otherOlder =
        now.updatedAt !== null && other.updatedAt !== null && other.updatedAt < now.updatedAt;
      const firstReplyAt =
        now.firstReplyAt !== undefined
          ? now.firstReplyAt
          : other.firstReplyAt instanceof Date || (other.firstReplyAt === null && !otherOlder)
            ? other.firstReplyAt
            : undefined;
      const doneAt = now.doneAt !== undefined ? now.doneAt : other.doneAt;
      const { firstReplyAt: _f, doneAt: _d, ...rest } = now;
      byId.set(t.id, {
        ...rest,
        // A read of every workspace may leave the type out; an older read's type may be what changed since.
        type: now.type ?? (otherOlder ? null : other.type),
        requester: now.requester ?? other.requester,
        ...(firstReplyAt !== undefined ? { firstReplyAt } : {}),
        ...(doneAt !== undefined ? { doneAt } : {}),
      });
    }
  return [...byId.values()];
}

/** Open: waiting for the team. */
export const isOpen = (t: FreshTicket) => t.status === 2;
/** Not resolved or closed. */
export const isUnresolved = (t: FreshTicket) => t.status !== null && t.status !== 4 && t.status !== 5;
/** Freshservice's major incident. */
export const isMajor = (t: FreshTicket) => /major/i.test(t.type ?? '');
/** Freshservice's incident, major or not (the rest are requests people make). */
export const isIncident = (t: FreshTicket) => /incident/i.test(t.type ?? '');

/* Who the key is ----------------------------------------------------------------------------------------------------- */

export interface FreshAgent {
  id: number;
  /** Freshdesk's `support_agent`, `field_agent`, `collaborator` or `service_account`; Freshservice has none. */
  type: string | null;
  active: boolean;
}

/** The key's agent from `/api/v2/agents/me` (Freshservice wraps it in `agent`); null when it doesn't say. */
export function agentOf(json: unknown): FreshAgent | null {
  const o = rec(json);
  const a = 'agent' in o ? rec(o.agent) : o;
  const id = num(a.id);
  if (id === null) return null;
  return { id, type: str(a.type), active: a.active !== false };
}

/**
 * Whether tickets can be given to the key's agent. A service account is never given tickets, a collaborator only
 * comments and a field agent works on service tasks, so only a support agent (or Freshservice's agent) takes one.
 */
export function canTake(me: FreshAgent | null): me is FreshAgent {
  return !!me && me.active && (me.type === null || me.type === 'support_agent');
}

/* What a ticket needs -------------------------------------------------------------------------------------------- */

/** Why an open ticket needs someone now. */
export interface Needs {
  major: boolean;
  urgent: boolean;
  high: boolean;
  /** How long past its due time, or null. */
  overdue: number | null;
  /** How long past its first reply's time while no reply went out (only known from a read with stats), or null. */
  firstLate: number | null;
  /** Nobody is on it (and it wasn't just taken here). */
  nobody: boolean;
}

/**
 * Why a ticket needs someone; `taken` are tickets taken here in the last minutes, which the search may not show yet.
 * Only Freshservice has major incidents (`majors`): a Freshdesk ticket type may be called anything.
 */
export function needsOf(
  t: FreshTicket,
  now: Date,
  taken: ReadonlySet<string> = new Set(),
  majors = false,
): Needs {
  const open = isOpen(t);
  const late = (at: Date | null) => (open && at && at < now ? now.getTime() - at.getTime() : null);
  return {
    major: majors && isMajor(t) && isUnresolved(t),
    urgent: open && t.priority >= 4,
    high: open && t.priority === 3,
    overdue: late(t.dueBy),
    firstLate: t.firstReplyAt === null ? late(t.frDueBy) : null,
    nobody: open && t.responderId === null && !taken.has(t.id),
  };
}

const any = (n: Needs) =>
  n.major || n.urgent || n.high || n.overdue !== null || n.firstLate !== null || n.nobody;

/** The order Live shows them in: major incidents, urgent, late, high, then nobody on it. */
function tier(n: Needs): number {
  if (n.major) return 0;
  if (n.urgent) return 1;
  if (n.overdue !== null || n.firstLate !== null) return 2;
  if (n.high) return 3;
  return 4;
}

/** Since when it waits for what it needs: its due time when late, else when it came in. */
const sinceOf = (t: FreshTicket, n: Needs) =>
  (n.overdue !== null ? t.dueBy : n.firstLate !== null ? t.frDueBy : t.createdAt)?.getTime() ??
  Number.MAX_SAFE_INTEGER;

/** The tickets that need someone, most urgent first and the longest waiting first within that. */
export function needing(
  tickets: readonly FreshTicket[],
  now: Date,
  taken: ReadonlySet<string> = new Set(),
  majors = false,
): { ticket: FreshTicket; needs: Needs }[] {
  return tickets
    .map((ticket) => ({ ticket, needs: needsOf(ticket, now, taken, majors) }))
    .filter((x) => any(x.needs))
    .sort(
      (a, b) =>
        tier(a.needs) - tier(b.needs) ||
        sinceOf(a.ticket, a.needs) - sinceOf(b.ticket, b.needs) ||
        a.ticket.id.localeCompare(b.ticket.id),
    );
}

/* Words -------------------------------------------------------------------------------------------------------------- */

/** A ticket's page in the help desk. */
export const ticketUrl = (base: string, id: string) =>
  `${base.replace(/\/+$/, '')}/a/tickets/${encodeURIComponent(id)}`;

/** “Incident”, “Service request”: Freshservice's kind of ticket in everyday words. */
export function typeWords(t: FreshTicket): string | null {
  if (!t.type) return null;
  if (isMajor(t)) return 'Major incident';
  const one = t.type.trim().toLowerCase();
  return one.charAt(0).toUpperCase() + one.slice(1);
}

/** “Anna de Vries · Urgent · Overdue by 3 h · Nobody on it”. */
export function ticketDetail(t: FreshTicket, n: Needs, now: Date, withType: boolean): string {
  const parts = [
    t.requester,
    withType ? typeWords(t) : null,
    n.urgent ? 'Urgent' : n.high ? 'High' : null,
    n.overdue !== null
      ? `Overdue by ${span(n.overdue)}`
      : n.firstLate !== null
        ? `First reply ${span(n.firstLate)} late`
        : t.createdAt
          ? `Open ${span(now.getTime() - t.createdAt.getTime())}`
          : null,
    n.nobody ? 'Nobody on it' : null,
  ];
  return clip(parts.filter(Boolean).join(' · '), 300);
}

/**
 * Live's row of a ticket: what it is about, who asked, how late it is and whether anyone is on it, linked to it in the
 * help desk; **Take it** while nobody is on it and the key's agent can be given tickets (an everyday button).
 */
export function ticketRow(
  base: string,
  t: FreshTicket,
  n: Needs,
  p: { now: Date; me: FreshAgent | null; button?: MakeButton | undefined; withType?: boolean },
): ThingPageItem {
  const late = n.overdue !== null || n.firstLate !== null;
  return {
    id: `ticket-${t.id}`.slice(0, 200),
    title: clip(t.subject, 160),
    detail: ticketDetail(t, n, p.now, p.withType ?? false),
    icon: n.major || n.urgent ? 'warn' : late ? 'clock' : 'log',
    ...(n.major ? { tone: 'bad' as const } : n.urgent || late ? { tone: 'warn' as const } : {}),
    url: ticketUrl(base, t.id),
    ...(p.button && n.nobody && canTake(p.me)
      ? { actions: [p.button({ action: 'take', target: t.id, label: 'Take it' })] }
      : {}),
  };
}

/** “3 tickets · 2 overdue · 1 with nobody on it”. */
export function needsMeta(
  rows: readonly { needs: Needs }[],
  noun: [string, string],
  capped: boolean,
): string | undefined {
  if (!rows.length) return undefined;
  const overdue = rows.filter((r) => r.needs.overdue !== null).length;
  const nobody = rows.filter((r) => r.needs.nobody).length;
  return [
    `${thousands(rows.length)}${capped ? '+' : ''} ${rows.length === 1 ? noun[0] : noun[1]}`,
    overdue ? `${overdue} overdue` : null,
    nobody ? `${nobody} with nobody on it` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/* Take it ------------------------------------------------------------------------------------------------------------ */

/**
 * Tickets taken here in the last minutes, by connection: the search finds a change only a few minutes later, so the
 * page shows them taken meanwhile instead of offering Take it again.
 */
const taken = new Map<string, Map<string, number>>();
const TAKEN_MS = 15 * 60_000;

export function takenOf(connectionId: string, now: number): Set<string> {
  const mine = taken.get(connectionId);
  if (!mine) return new Set();
  for (const [id, at] of mine) if (now - at > TAKEN_MS) mine.delete(id);
  return new Set(mine.keys());
}

export function markTaken(connectionId: string, ticketId: string, now: number): void {
  let mine = taken.get(connectionId);
  if (!mine) {
    mine = new Map();
    taken.set(connectionId, mine);
    if (taken.size > 2000) taken.delete(taken.keys().next().value as string);
  }
  mine.set(ticketId, now);
}

/** What Take it checks a target against: the key's agent and the tickets Live offers now. */
export interface TakeOffer {
  me: FreshAgent | null;
  /** The tickets on Live's rows. */
  rows: { ticket: FreshTicket; needs: Needs }[];
}

/** The ticket a Take it names, when Live offers it now with the button; null otherwise. Pure. */
export function takeTarget(offer: TakeOffer, target: unknown): FreshTicket | null {
  if (typeof target !== 'string' || !canTake(offer.me)) return null;
  return offer.rows.find((r) => r.ticket.id === target && r.needs.nobody)?.ticket ?? null;
}

/**
 * The ticket as the help desk has it now; null when it is gone. The page may be minutes old and neither API has a
 * conditional update, so Take it reads the ticket again right before it gives it, to never take it from someone who
 * took it in the help desk meanwhile.
 */
async function ticketNow(ctx: KindActionCtx, name: string, id: string): Promise<FreshTicket | null> {
  try {
    return ticketIn(
      (await freshRead(ctx.services, ctx.row, name, `/api/v2/tickets/${encodeURIComponent(id)}`)).json,
    );
  } catch (err) {
    if (err instanceof ReadProblem && err.httpStatus === 404) return null;
    throw new ApiError(
      'unavailable',
      `Whombat couldn’t check the ticket in ${name} just now, so it didn’t take it. Try again in a moment.`,
    );
  }
}

/**
 * **Take it** (an everyday button): gives a ticket Live offers to the key's agent (`responder_id`) once the help desk
 * says nobody is on it still, then reads the page again at once.
 */
export function takeAction(
  product: FreshProduct,
  offer: (ctx: KindActionCtx, taken: ReadonlySet<string>) => Promise<TakeOffer>,
): KindAction {
  const name = FRESH_NAMES[product];
  return async (ctx, input) => {
    const now = ctx.now.getTime();
    const current = await offer(ctx, takenOf(ctx.row.id, now));
    const ticket = takeTarget(current, input.target);
    if (!ticket || !current.me) throw stale(name);
    const there = await ticketNow(ctx, name, ticket.id);
    // Deleted, resolved or waiting on the customer since the page was read: Live doesn't offer it any more.
    if (!there || !isOpen(there)) throw stale(name);
    if (there.responderId === String(current.me.id)) {
      markTaken(ctx.row.id, ticket.id, now);
      bumpGeneration(ctx.row.id);
      return {
        message: `It’s yours already in ${name}.`,
        title: `Took ${quoted(ticket.subject)}`,
        everyday: true,
        unchanged: true,
      };
    }
    if (there.responderId !== null) {
      bumpGeneration(ctx.row.id);
      throw conflict(`Someone else took it already in ${name}.`);
    }
    await actAs(ctx.services, ctx.row, name, {
      method: 'PUT',
      path: `/api/v2/tickets/${encodeURIComponent(ticket.id)}`,
      body: { responder_id: current.me.id },
    });
    markTaken(ctx.row.id, ticket.id, now);
    bumpGeneration(ctx.row.id);
    return {
      message: `It’s yours now in ${name}.`,
      title: `Took ${quoted(ticket.subject)}`,
      everyday: true,
    };
  };
}

/* The week ----------------------------------------------------------------------------------------------------------- */

/**
 * Trend: new tickets per day this week with the change on the week before. Days before the oldest ticket read have
 * no bar when the list didn't reach back that far, and then there is no change either.
 */
export function newTicketsWeek(recent: Recent | null, now: Date, timeZone: string): TrendPanel | null {
  if (!recent) return null;
  const made = recent.tickets.map((t) => t.createdAt).filter((d): d is Date => d !== null);
  const days = slotDays(now, timeZone);
  const counts = countByDay(made, days.keys, timeZone);
  const oldest =
    recent.whole || !made.length ? null : localDay(new Date(Math.min(...made.map(Number))), timeZone);
  // A day only partly read (the oldest one read) is no whole day either.
  const values = counts.map((n, i) => (oldest !== null && (days.keys[i] as string) <= oldest ? null : n));
  if (values.filter((v) => v !== null).length < 2) return null;
  const week = values.reduce<number>((a, v) => a + (v ?? 0), 0);
  const before = recent.whole
    ? countByDay(made, lastDays(now, timeZone, RECENT_DAYS).slice(0, RECENT_DAYS - 7), timeZone).reduce(
        (a, b) => a + b,
        0,
      )
    : 0;
  return trend({
    id: 'week',
    title: 'This week',
    meta: 'New tickets per day',
    days,
    values,
    label: 'New tickets',
    figure: { value: thousands(week), rest: `new ${week === 1 ? 'ticket' : 'tickets'} this week` },
    change: recent.whole ? weekChange(week, before) : null,
    color: 'blue',
  });
}

/** How many tickets came in since `from`; with “+” when the list didn't reach back that far. */
export function madeSince(recent: Recent, from: Date): { n: number; atLeast: boolean } {
  const n = recent.tickets.filter((t) => t.createdAt !== null && t.createdAt >= from).length;
  return { n, atLeast: !recent.whole };
}

/** The start of the last 7 local days, today included. */
export const weekStart = (now: Date, timeZone: string) =>
  startOfDay(lastDays(now, timeZone, 7)[0] as string, timeZone);

/* Worth a look ------------------------------------------------------------------------------------------------------- */

/**
 * One line per ticket (at most three, the rest sharing the last), each with its own Ignore that lasts until the
 * ticket is back to normal.
 */
export function ticketLines(
  p: {
    base: string;
    name: string;
    check: string;
    tone: KindNotice['tone'];
    icon: KindNotice['icon'];
    /** Its title: ““Printer on floor 2” is 3 h overdue”. */
    title: (t: FreshTicket) => string;
    detail?: (t: FreshTicket) => string | null;
    until: string;
    /** The shared line's title for the rest: “4 more tickets overdue”. */
    more: (n: number) => string;
    /** The head's short words when a title is too long for it: “2 tickets overdue”. */
    badge: string;
  },
  tickets: readonly FreshTicket[],
): KindNotice[] {
  const link = (t?: FreshTicket) => ({
    kind: 'url' as const,
    label: `Open in ${p.name}`,
    url: t ? ticketUrl(p.base, t.id) : p.base,
  });
  return itemLines(
    tickets,
    (t) => {
      const title = clip(p.title(t), 120);
      const detail = p.detail?.(t);
      return {
        id: `${p.check.split('.')[1] ?? 'ticket'}-${t.id}`.slice(0, 120),
        tone: p.tone,
        icon: p.icon,
        title,
        ...(detail ? { detail: clip(detail, 200) } : {}),
        link: link(t),
        nature: 'you',
        check: p.check,
        subject: { id: `ticket:${t.id}`.slice(0, 160), name: clip(t.subject, 80) },
        ignore: fixed(p.until),
        ...(title.length > 40 ? { badge: clip(p.badge, 40) } : {}),
      };
    },
    (t) => t.id,
    (rest) => ({
      id: `${p.check.split('.')[1] ?? 'ticket'}-more`,
      tone: p.tone,
      icon: p.icon,
      title: clip(p.more(rest.length), 120),
      link: link(),
      nature: 'you',
      check: p.check,
      badge: clip(p.badge, 40),
    }),
  );
}

/** “1 ticket”, “2 tickets”. */
export const tickets = (n: number) => plural(n, 'ticket');
