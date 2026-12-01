/**
 * Help desks as triggers (docs/decisions/freshworks.md). The box can't be reached from the internet, so Freshdesk and
 * Freshservice can't call it: it reads the connections live automations listen to, about once a minute, one read at a
 * time per connection, and none while maintenance pauses the box.
 *
 * The first read only notes the help desk's clock: the baseline is when the first automation began listening, by that
 * clock, and only tickets made and answers written from then on fire. After it the poller reads the list of tickets
 * updated since the cursor (less a little overlap), page by page: each page bare first, and again with what the
 * triggers need embedded only when a ticket on it may fire. Each ticket is remembered with the update it was looked at
 * for; one read within a second or two of that update is looked at once more, as it could change again in that second
 * unseen. The list stays until every ticket on it is looked at, however many cycles that takes; then the cursor moves
 * to the help desk's clock when the list's first page was read, so a ticket that changed after its page was read is in
 * the next list. A ticket that can't be finished now (the budget, a failure, a group's name not known yet) isn't
 * marked looked at, and its page is read again next time.
 *
 * Pages mustn't shift under the reader, as they do when a ticket is deleted. Freshdesk lists the oldest update first,
 * and after each page read whole the list starts again from that page's last update (less a second): the reader stays
 * on the first pages, well before the last one Freshdesk shows. Freshservice lists only by creation, so after each page
 * past the first it reads the end of the page before again, for a ticket a deletion moved back onto it.
 *
 * A new ticket fires `ticket_created`. The requester's own public answer (an email, the portal, a social channel; never
 * a note, also not one they wrote) fires `requester_replied`: every page of a ticket's conversations is read when the
 * stats say the requester answered, or, where the help desk gives no such stats, whenever the ticket changed, a long
 * thread over several cycles. At most 20 new items are signed a cycle, oldest first; the rest come next time. Each
 * carries its time by the box's clock: the help desk's, less the difference measured between the clocks at each read.
 *
 * The account's per-minute limit counts API credits, and each embed on a list costs two more: a connection spends at
 * most about six a minute on average and one when nothing happens, backs off 1 minute doubling to 15 after a failure,
 * and waits as long as a 429 asks, kept in its cursor so a restart waits too (also when the very first read was
 * refused). When nothing listens any more its cursor goes, so the next listener starts with a new baseline.
 */
import {
  type HelpdeskTrigger,
  type HelpdeskTriggerEvent,
  helpdeskPriority,
  helpdeskTicketUrl,
  helpdeskTriggerMatches,
  isHelpdeskProduct,
} from '@whombat/core';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import {
  DESK_PER_PAGE,
  type Desk,
  type DeskFetch,
  type DeskListIncludes,
  type DeskPage,
  DeskProblem,
  type DeskProblemCode,
  type DeskTicket,
  deskOf,
  isRequesterAnswer,
  listCredits,
  NO_INCLUDES,
  PAGE_CREDITS,
  TICKET_CREDITS,
} from './client';
import { HELPDESK_EXCERPT_MAX, type HelpdeskNewItem } from './commands';
import { clipText, HELPDESK_NAME_MAX, HELPDESK_SUBJECT_MAX } from './items';
import {
  dbHelpdeskStore,
  type HelpdeskCursor,
  type HelpdeskCursorWrite,
  type HelpdeskStore,
  type Listened,
} from './store';

export interface HelpdeskTimings {
  tickMs: number;
  intervalMs: number;
  retryMinMs: number;
  retryMaxMs: number;
}

export const DEFAULT_HELPDESK_TIMINGS: HelpdeskTimings = {
  tickMs: 15_000,
  intervalMs: 60_000,
  retryMinMs: 60_000,
  retryMaxMs: 15 * 60_000,
};

/** The longest a 429's `Retry-After` is followed. */
export const RETRY_AFTER_MAX_MS = 60 * 60_000;
/** How far before the cursor each list starts: the help desks round to the second and may show an update late. */
export const HELPDESK_OVERLAP_MS = 2 * 60_000;
/** A cursor that hasn't read for this long starts again from a new baseline: nothing old fires after a long break. */
export const HELPDESK_STALE_MS = 24 * 60 * 60_000;
/** New tickets and answers one cycle signs at most; the rest come next time. */
export const EVENTS_PER_CYCLE = 20;
/** A ticket read within this of its last update may change again in that second unseen: it is looked at once more. */
const SAME_SECOND_MS = 2_000;
/** Tickets at the end of a Freshservice page read again after the next page, for one a deletion moved back. */
const TAIL_PER_PAGE = 50;
/** Pages of the ticket list one cycle reads at most. */
export const PAGES_PER_CYCLE = 3;
/** Tickets remembered as looked at. */
export const SEEN_MAX = 2000;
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
/** How long the groups' names are kept, and how soon a group not on the list is looked for again. */
const GROUPS_FRESH_MS = 60 * 60_000;
const GROUPS_MISSING_MS = 5 * 60_000;
/** Tickets kept with their embeds between cycles at most. */
const EMBEDDED_MAX = 1000;
/** Pages of a ticket's conversations read at most: a guard against a list that never ends. */
const CONVERSATION_PAGES_MAX = 100;
/** How often old items are cleaned up, how long what a customer wrote is kept at most, and the items themselves. */
const PRUNE_EVERY_MS = 60 * 60_000;
const ITEM_TEXT_KEEP_MS = 24 * 60 * 60_000;
const ITEM_KEEP_MS = 14 * 24 * 60 * 60_000;
/** The largest answer read (a page of a hundred tickets with their descriptions). */
const ANSWER_MAX_BYTES = 8 * 1024 * 1024;
const ANSWER_DEADLINE_MS = 20_000;

/** What one cycle did (tests, logs). */
export interface HelpdeskPollResult {
  skipped?: 'not_listened' | 'not_connected' | 'paused' | 'budget' | 'waiting';
  baseline?: boolean;
  /** New tickets and answers signed now. */
  signed: number;
  problem?: DeskProblemCode;
}

/** API credits left to spend in one cycle. */
class Budget {
  constructor(public left: number) {}
  /** Whether a read of `credits` fits; `borrow` lets it owe up to `BORROW_MAX` to the next minutes. */
  allows(credits: number, borrow = false): boolean {
    return this.left - credits >= (borrow ? -BORROW_MAX : 0);
  }
  spend(credits: number): void {
    this.left -= credits;
  }
}

/** The new items a cycle signs: at most `EVENTS_PER_CYCLE`, and none signed before. */
class Collector {
  readonly items: HelpdeskNewItem[] = [];
  readonly #keys = new Set<string>();
  readonly #known: (keys: string[]) => Promise<Set<string>>;
  constructor(known: (keys: string[]) => Promise<Set<string>>) {
    this.#known = known;
  }
  get full(): boolean {
    return this.items.length >= EVENTS_PER_CYCLE;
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

/** What a list covers: tickets updated from `windowStart`, made or answered from the baseline on. */
interface Window {
  windowStart: Date;
  baseline: Date;
}

/** A ticket whose conversations are read over several cycles, and the page to go on from. */
type Thread = { ticketId: string; page: number };

/** What a cycle found: the items to sign, and where the cursor goes. */
interface Found {
  items: HelpdeskNewItem[];
  since: Date;
  nextSince: Date | null;
  listSince: Date | null;
  page: number;
  seen: Record<string, string>;
  thread: Thread | null;
  /** A read that failed part way: what came before it still counts. */
  problem: DeskProblem | null;
}

/** A connection's groups as known: each workspace's list when last read ('' for none), and names by group id. */
interface Groups {
  lists: Map<string, number>;
  /** Null: a group the help desk doesn't show (gone, or not one the key can see). */
  names: Map<string, { name: string | null; at: number }>;
}

const lookedAt = (t: DeskTicket) => t.updatedAt.toISOString();
/** A remembered update's time; `~` before it marks a ticket to look at once more. */
const seenTime = (v: string) => Date.parse(v.startsWith('~') ? v.slice(1) : v);

/** A read of the groups, null where the help desk refused it: the key may not read groups, or the group is gone. */
async function unlessRefused<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof DeskProblem && ['refused', 'not_found', 'rejected'].includes(err.code)) return null;
    throw err;
  }
}

/** A cursor as it is written back. */
function cursorWrite(c: HelpdeskCursor): HelpdeskCursorWrite {
  return {
    baselineAt: c.baselineAt,
    since: c.since,
    seen: c.seen,
    page: c.page,
    nextSince: c.nextSince,
    listSince: c.listSince,
    thread: c.thread,
    waitUntil: c.waitUntil,
    checkedAt: c.checkedAt,
    succeededAt: c.succeededAt,
    problemCode: c.problemCode,
    problem: c.problem,
  };
}

/** A thread kept in a cursor, when it is one. */
function threadOf(v: unknown): Thread | null {
  const t = v as Partial<Thread> | null;
  return t && typeof t.ticketId === 'string' && Number.isSafeInteger(t.page) && (t.page ?? 0) >= 1
    ? { ticketId: t.ticketId, page: t.page as number }
    : null;
}
/** A ticket made within what the list covers, and not before the baseline. */
const isNew = (t: DeskTicket, w: Window) => t.createdAt >= w.baseline && t.createdAt >= w.windowStart;

/**
 * Whether a trigger listens to `event` on this ticket. What isn't known yet doesn't count against it: the group and
 * type a list of every workspace leaves out (`partial`), and the group's name while it is `undefined`.
 */
function listens(
  connectionId: string,
  triggers: readonly HelpdeskTrigger[],
  event: HelpdeskTriggerEvent,
  ticket: DeskTicket,
  groupName: string | null | undefined,
): boolean {
  return triggers.some((t) => {
    if (t.event !== event) return false;
    let trigger: HelpdeskTrigger = t;
    if (ticket.partial) trigger = { ...t, groupId: undefined, groupName: undefined, ticketType: undefined };
    else if (groupName === undefined && !t.groupId) trigger = { ...t, groupName: undefined };
    return helpdeskTriggerMatches(trigger, {
      kind: 'helpdesk',
      connectionId,
      event,
      priority: helpdeskPriority(ticket.priority),
      groupId: ticket.groupId,
      groupName: groupName ?? null,
      ticketType: ticket.type,
    });
  });
}

export class HelpdeskTriggers {
  readonly timings: HelpdeskTimings;
  #closed = false;
  #ticker: (() => void) | null = null;
  #ticking: Promise<void> | null = null;
  #listened = new Map<string, Listened>();
  readonly #running = new Map<string, Promise<HelpdeskPollResult>>();
  readonly #next = new Map<string, number>();
  readonly #backoff = new Map<string, number>();
  /** Credits each connection may still spend, and when that was counted. */
  readonly #credits = new Map<string, { left: number; at: number }>();
  /** What each connection's last list asked to embed, and what a list refused (a 400): listed without it since. */
  readonly #asked = new Map<string, DeskListIncludes>();
  readonly #noStats = new Set<string>();
  readonly #noDescription = new Set<string>();
  /** The groups' names by connection (Freshservice lists a workspace's groups only when asked for it). */
  readonly #groups = new Map<string, Groups>();
  /** The help desk's clock less the box's, by connection, as last measured (on the low side). */
  readonly #offsets = new Map<string, number>();
  /**
   * The tickets each connection's last lists showed with their embeds, by id, while the list is being read: a ticket
   * still unchanged on the bare page needs no second embedded read when it is looked at in a later cycle.
   */
  readonly #embedded = new Map<string, { include: string; tickets: Map<string, DeskTicket> }>();
  #lastPrune = Number.NEGATIVE_INFINITY;
  /** Test seams: where the poller keeps its state, and how it reads a connection. */
  store: HelpdeskStore;
  fetchFor: (row: CatalogConnectionRow) => DeskFetch;

  constructor(
    private readonly services: Services,
    timings: Partial<HelpdeskTimings> = {},
  ) {
    this.timings = { ...DEFAULT_HELPDESK_TIMINGS, ...timings };
    this.store = dbHelpdeskStore(services);
    this.fetchFor = (row) => (url) =>
      externalEffect(
        'helpdesk.read',
        () =>
          signedConnectionFetch(
            services,
            row,
            { method: 'GET', url, headers: { Accept: 'application/json' } },
            { maxBytes: ANSWER_MAX_BYTES, deadlineMs: ANSWER_DEADLINE_MS },
          ),
        { idempotent: true },
      );
  }

  start(): void {
    if (this.#ticker || this.#closed) return;
    this.#ticker = this.services.housekeeping.add(
      'helpdesk triggers',
      () => this.timings.tickMs,
      () => this.tick(),
      { first: 'tick' },
    );
  }

  async close(): Promise<void> {
    this.#closed = true;
    this.#ticker?.();
    this.#ticker = null;
    await this.idle();
  }

  /** Waits for the pass and the reads going on now. */
  async idle(): Promise<void> {
    await this.#ticking?.catch(() => undefined);
    await Promise.allSettled([...this.#running.values()]);
  }

  /**
   * Reads what live automations listen to now (an automation was published, switched on or off): a connection that is
   * new to them is read at once, one already read keeps its time (and its wait after a failure).
   */
  nudge(): void {
    if (this.#closed) return;
    void this.tick();
  }

  #paused(): boolean {
    return this.services.maintenance.paused || this.services.schemaAccess === 'read-only';
  }

  /** One pass: cursors nothing listens to go, due connections are read; old items are cleaned up hourly. */
  tick(): Promise<void> {
    this.#ticking ??= this.#tick()
      .catch((err: unknown) =>
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error' },
          'helpdesk triggers: a pass failed',
        ),
      )
      .finally(() => {
        this.#ticking = null;
      });
    return this.#ticking;
  }

  async #tick(): Promise<void> {
    if (this.#closed || this.#paused()) return;
    // While the release the box would go back to can't run these automations, nothing listens.
    const ready = await this.services.newerAutomations.helpdeskReady();
    const listened = ready ? await this.store.listened() : new Map<string, Listened>();
    this.#listened = listened;
    await this.store.forgetOthers([...listened.keys()]);
    for (const map of [
      this.#next,
      this.#backoff,
      this.#credits,
      this.#groups,
      this.#asked,
      this.#embedded,
      this.#offsets,
    ])
      for (const id of map.keys()) if (!listened.has(id)) map.delete(id);
    for (const set of [this.#noStats, this.#noDescription])
      for (const id of set) if (!listened.has(id)) set.delete(id);
    const now = this.services.clock().getTime();
    for (const id of listened.keys()) {
      if (this.#closed || this.#paused()) return;
      if (this.#running.has(id) || now < (this.#next.get(id) ?? 0)) continue;
      void this.pollNow(id).catch(() => {});
    }
    if (now - this.#lastPrune >= PRUNE_EVERY_MS) {
      this.#lastPrune = now;
      await this.store.prune(new Date(now - ITEM_TEXT_KEEP_MS), new Date(now - ITEM_KEEP_MS));
    }
  }

  /** One cycle of a connection now (it must be listened to as of the last pass); concurrent calls share one. */
  pollNow(connectionId: string): Promise<HelpdeskPollResult> {
    const running = this.#running.get(connectionId);
    if (running) return running;
    const run = this.#cycle(connectionId)
      .catch((err: unknown) => {
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error', connectionId },
          'helpdesk triggers: a read failed',
        );
        this.#schedule(connectionId, new DeskProblem('unreachable', 'The read failed.'));
        throw err;
      })
      .finally(() => this.#running.delete(connectionId));
    this.#running.set(connectionId, run);
    return run;
  }

  /** The next read, and its time: in a minute, or backed off after a failure (as long as a 429 asks, when longer). */
  #schedule(connectionId: string, problem: DeskProblem | null): number {
    const now = this.services.clock().getTime();
    let next = now + this.timings.intervalMs;
    if (!problem) this.#backoff.delete(connectionId);
    else {
      const prev = this.#backoff.get(connectionId) ?? 0;
      const wait = prev ? Math.min(prev * 2, this.timings.retryMaxMs) : this.timings.retryMinMs;
      this.#backoff.set(connectionId, wait);
      const asked = problem.code === 'rate_limited' ? (problem.retryAfterMs ?? 0) : 0;
      next = now + Math.max(wait, Math.min(asked, RETRY_AFTER_MAX_MS));
    }
    this.#next.set(connectionId, next);
    return next;
  }

  /** The credits a connection may spend now: six a minute, up to thirty saved. */
  #budget(connectionId: string, now: number): Budget {
    const c = this.#credits.get(connectionId) ?? { left: CREDITS_BURST, at: now };
    const left = Math.min(CREDITS_BURST, c.left + ((now - c.at) / 60_000) * CREDITS_PER_MINUTE);
    this.#credits.set(connectionId, { left, at: now });
    return new Budget(Math.floor(left));
  }

  /** Counts what a cycle spent; what it borrowed is paid back, all of it, before the next read. */
  #spent(connectionId: string, budget: Budget, start: number): void {
    const c = this.#credits.get(connectionId);
    if (c) c.left -= start - budget.left;
  }

  /**
   * Notes the help desk's clock against the box's from an answer's `Date`, on the low side (the `Date` is rounded down,
   * the box's time read after the answer came); answers the difference as last measured.
   */
  #measure(id: string, deskAt: Date | null): number {
    if (deskAt) this.#offsets.set(id, deskAt.getTime() - this.services.clock().getTime());
    return this.#offsets.get(id) ?? 0;
  }

  /** A help desk time by the box's clock. */
  #boxTime(id: string, deskAt: Date): Date {
    return new Date(deskAt.getTime() - (this.#offsets.get(id) ?? 0));
  }

  /** The help desk's clock now, as far as the box can tell. */
  #deskNow(id: string): Date {
    return new Date(this.services.clock().getTime() + (this.#offsets.get(id) ?? 0));
  }

  async #cycle(id: string): Promise<HelpdeskPollResult> {
    if (this.#closed || this.#paused()) return { skipped: 'paused', signed: 0 };
    const listened = this.#listened.get(id);
    if (!listened) return { skipped: 'not_listened', signed: 0 };
    const { row } = listened;
    if (row.status !== 'active' || !isHelpdeskProduct(row.catalogId))
      return { skipped: 'not_connected', signed: 0 };
    const now = this.services.clock();
    const cursor = await this.store.cursor(id);
    // What a 429 asked for, or the back-off after a failure, holds across a restart too.
    if (cursor?.waitUntil && cursor.waitUntil > now) {
      this.#next.set(id, cursor.waitUntil.getTime());
      return { skipped: 'waiting', signed: 0 };
    }
    const budget = this.#budget(id, now.getTime());
    const start = budget.left;
    if (!budget.allows(PAGE_CREDITS)) {
      this.#next.set(id, now.getTime() + this.timings.intervalMs);
      return { skipped: 'budget', signed: 0 };
    }
    const desk = deskOf(row.catalogId, row.baseUrl, this.fetchFor(row), this.services.clock, (credits) =>
      budget.spend(credits),
    );
    // A list begun anew: nothing read yet, nothing waiting.
    const anew = { seen: {}, page: 1, nextSince: null, listSince: null, thread: null };
    try {
      const baselineAt = cursor?.baselineAt ?? null;
      const lastGood = cursor?.succeededAt ?? baselineAt;
      if (!cursor || !baselineAt || !lastGood || now.getTime() - lastGood.getTime() > HELPDESK_STALE_MS) {
        // After a long break nothing old fires: the baseline is now. Until a first read worked, it is still when the
        // listening began.
        const at = await this.#baseline(id, desk, baselineAt ? null : listened.since);
        await this.store.saveCursor(row, {
          ...anew,
          baselineAt: at,
          since: at,
          waitUntil: null,
          checkedAt: now,
          succeededAt: now,
          problemCode: null,
          problem: null,
        });
        this.#schedule(id, null);
        return { baseline: true, signed: 0 };
      }
      const found = await this.#read(id, desk, cursor, baselineAt, listened, budget);
      const signed = await this.store.record(row, found.items);
      const problem = found.problem;
      if (problem) this.#noted(id, problem);
      const next = this.#schedule(id, problem);
      await this.store.saveCursor(row, {
        baselineAt,
        since: found.since,
        seen: found.seen,
        page: found.page,
        nextSince: found.nextSince,
        listSince: found.listSince,
        thread: found.thread,
        waitUntil: problem ? new Date(next) : null,
        checkedAt: now,
        succeededAt: problem ? cursor.succeededAt : now,
        problemCode: problem?.code ?? null,
        problem: problem?.message ?? null,
      });
      return problem ? { signed, problem: problem.code } : { signed };
    } catch (err) {
      if (!(err instanceof DeskProblem)) throw err;
      this.#noted(id, err);
      const next = this.#schedule(id, err);
      // Kept also when the very first read failed (no baseline yet), so a restart waits as long as a 429 asked.
      await this.store.saveCursor(row, {
        ...(cursor ? cursorWrite(cursor) : { ...anew, baselineAt: null, since: now, succeededAt: null }),
        waitUntil: new Date(next),
        checkedAt: now,
        problemCode: err.code,
        problem: err.message,
      });
      return { signed: 0, problem: err.code };
    } finally {
      this.#spent(id, budget, start);
    }
  }

  /**
   * The baseline: when the automations began listening, by the help desk's clock, to the second. The clocks' difference
   * is taken on the low side (the help desk's `Date` is rounded down, the box's time read after its answer), so a
   * ticket made after the listening began never falls before it. A start more than a day ago, or none, counts from now.
   */
  async #baseline(id: string, desk: Desk, listeningSince: Date | null): Promise<Date> {
    const offset = this.#measure(id, await desk.now());
    const boxNow = this.services.clock().getTime();
    const since = listeningSince?.getTime();
    const from =
      since !== undefined && boxNow - since <= HELPDESK_STALE_MS ? Math.min(since, boxNow) : boxNow;
    return new Date(Math.floor((from + offset) / 1000) * 1000);
  }

  /**
   * What a failed read means for the next one: no credits left after a 429; and where the list was refused, one embed
   * fewer (the stats first, then the description), as the help desks' documentation doesn't promise every combination
   * on a list.
   */
  #noted(id: string, problem: DeskProblem): void {
    if (problem.code === 'rate_limited')
      this.#credits.set(id, { left: 0, at: this.services.clock().getTime() });
    if (problem.code === 'rejected') {
      const asked = this.#asked.get(id);
      if (asked?.stats) this.#noStats.add(id);
      else if (asked?.description) this.#noDescription.add(id);
    }
  }

  /**
   * One cycle's part of the list of tickets updated since the cursor: the new tickets and answers on the pages it gets
   * through, and where the cursor goes.
   */
  async #read(
    id: string,
    desk: Desk,
    cursor: HelpdeskCursor,
    baseline: Date,
    listened: Listened,
    budget: Budget,
  ): Promise<Found> {
    const { triggers } = listened;
    const since = cursor.since;
    const w: Window = { windowStart: new Date(since.getTime() - HELPDESK_OVERLAP_MS), baseline };
    const include: DeskListIncludes = {
      requester: true,
      stats: triggers.some((t) => t.event === 'requester_replied') && !this.#noStats.has(id),
      // A new ticket's text comes with the list, so it costs no read of its own.
      description: triggers.some((t) => t.event === 'ticket_created') && !this.#noDescription.has(id),
    };
    const seen: Record<string, string> = { ...(cursor.seen ?? {}) };
    // The tickets this cycle looked at, with their update: one to look at once more isn't looked at twice now.
    const handled = new Map<string, string>();
    const fresh = (t: DeskTicket) => handled.get(t.id) !== lookedAt(t) && seen[t.id] !== lookedAt(t);
    const mayFire = (t: DeskTicket) =>
      (isNew(t, w) && listens(id, triggers, 'ticket_created', t, undefined)) ||
      (!!t.requesterId && listens(id, triggers, 'requester_replied', t, undefined));
    const key = JSON.stringify(include);
    let embedded = this.#embedded.get(id);
    if (embedded?.include !== key || embedded.tickets.size > EMBEDDED_MAX) {
      embedded = { include: key, tickets: new Map() };
      this.#embedded.set(id, embedded);
    }
    const kept = embedded.tickets;
    // A ticket to look at once more is read again: its kept stats are as old as the first look.
    const unchanged = (t: DeskTicket) => {
      const k = kept.get(t.id);
      return k && lookedAt(k) === lookedAt(t) && !seen[t.id]?.startsWith('~') ? k : null;
    };
    // Where the list began; without it (a list begun before the poller kept it) the list is begun again.
    let listFrom = cursor.nextSince;
    let from = (listFrom && cursor.listSince) || w.windowStart;
    let page = listFrom ? Math.max(1, cursor.page) : 1;
    const state = { thread: listFrom ? threadOf(cursor.thread) : null };
    const collector = new Collector((keys) => this.store.known(id, keys));
    let problem: DeskProblem | null = null;
    let complete = false;
    // The cycle's first ticket may borrow credits when the minute's share is spent: a ticket left unfinished comes
    // first again next time, so this way each cycle gets on.
    let borrow = true;

    /** Looks at the tickets of one page, read bare as `bare`: whether every one of them is looked at now. */
    const lookAt = async (at: number, perPage: number, bare: DeskPage): Promise<boolean> => {
      const readAt = (bare.at ?? this.#deskNow(id)).getTime();
      const remember = (t: DeskTicket) => {
        seen[t.id] = t.updatedAt.getTime() >= readAt - SAME_SECOND_MS ? `~${lookedAt(t)}` : lookedAt(t);
        handled.set(t.id, lookedAt(t));
      };
      const waiting = bare.tickets.filter((t) => fresh(t) && mayFire(t));
      for (const t of bare.tickets) if (fresh(t) && !waiting.includes(t)) remember(t);
      if (!waiting.length) return true;
      let tickets = waiting.map(unchanged).filter((t): t is DeskTicket => t !== null);
      if (tickets.length < waiting.length) {
        if (!budget.allows(listCredits(desk.product, include), borrow)) return false;
        this.#asked.set(id, include);
        const full = await desk.tickets(from, at, include, perPage);
        for (const t of full.tickets) kept.set(t.id, t);
        tickets = full.tickets.filter(fresh);
      }
      for (const ticket of tickets) {
        if (collector.full) return false;
        let done: boolean;
        try {
          done = await this.#ticketItems(id, desk, w, listened, ticket, budget, borrow, collector, state);
        } catch (err) {
          // Gone since it was listed, or a ticket the help desk won't show (archived): nothing to sign for it, and no
          // reason to stop the others.
          if (!(err instanceof DeskProblem) || (err.code !== 'not_found' && err.code !== 'rejected'))
            throw err;
          done = true;
        }
        if (!done) return false;
        remember(ticket);
        borrow = false;
      }
      // One the embedded read no longer showed (deleted, or moved on by a change) waits for the page's next read.
      return waiting.every((t) => {
        const h = handled.get(t.id);
        return h !== undefined && Date.parse(h) >= t.updatedAt.getTime();
      });
    };

    try {
      for (let read = 0; read < PAGES_PER_CYCLE; read++) {
        if (read > 0 && !budget.allows(PAGE_CREDITS)) break;
        this.#asked.set(id, NO_INCLUDES);
        const bare = await desk.tickets(from, page, NO_INCLUDES);
        this.#measure(id, bare.at);
        listFrom ??= bare.at ?? this.#deskNow(id);
        if (!(await lookAt(page, DESK_PER_PAGE, bare))) break;
        // Freshservice: the end of the page before, again, for a ticket that a deletion moved back onto it since.
        if (desk.product === 'freshservice' && page > 1) {
          if (!budget.allows(PAGE_CREDITS)) break;
          const tailPage = ((page - 1) * DESK_PER_PAGE) / TAIL_PER_PAGE;
          this.#asked.set(id, NO_INCLUDES);
          const tail = await desk.tickets(from, tailPage, NO_INCLUDES, TAIL_PER_PAGE);
          if (!(await lookAt(tailPage, TAIL_PER_PAGE, tail))) break;
        }
        if (!bare.more) {
          complete = true;
          break;
        }
        // Freshdesk: on from the page's last update less a second, as the help desk's times are to the second; a page
        // that all changed within that second goes on to the next page instead.
        const last = bare.tickets.at(-1)?.updatedAt;
        const next = desk.product === 'freshdesk' && last ? new Date(last.getTime() - 1000) : null;
        if (next && next > from) {
          from = next;
          page = 1;
        } else page++;
      }
    } catch (err) {
      if (!(err instanceof DeskProblem)) throw err;
      problem = err;
    }
    // Signed oldest first, whichever ticket they are on.
    const items = collector.items.sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));

    if (complete) {
      // Every page read and every ticket on them looked at: the next list starts where this one began, so a ticket
      // that changed after its page was read is in it.
      const next = listFrom && listFrom > since ? listFrom : since;
      this.#embedded.delete(id);
      return {
        items,
        since: next,
        nextSince: null,
        listSince: null,
        page: 1,
        seen: trimSeen(seen, next),
        thread: null,
        problem,
      };
    }
    return {
      items,
      since,
      nextSince: listFrom,
      listSince: from.getTime() !== w.windowStart.getTime() ? from : null,
      page,
      seen: trimSeen(seen, since),
      thread: state.thread,
      problem,
    };
  }

  /**
   * A ticket's group name: from the names kept (an hour; a group not found, five minutes), else from its workspace's
   * list of groups (the first page, read again hourly), else asked for by its id: a group past that page, or one of the
   * whole account (Freshservice's for managed service providers, which no workspace's list shows). Null when the help
   * desk doesn't show the group; undefined when it can't be told now (the budget, a failure), so a ticket waiting on it
   * is looked at again next time instead of passed by. `borrow` as for the ticket.
   */
  async #groupName(
    id: string,
    desk: Desk,
    ticket: DeskTicket,
    budget: Budget,
    borrow: boolean,
  ): Promise<string | null | undefined> {
    const groupId = ticket.groupId;
    if (!groupId) return null;
    const groups = this.#groups.get(id) ?? { lists: new Map(), names: new Map() };
    this.#groups.set(id, groups);
    const now = this.services.clock().getTime();
    const kept = groups.names.get(groupId);
    if (kept && now - kept.at < (kept.name === null ? GROUPS_MISSING_MS : GROUPS_FRESH_MS)) return kept.name;
    // An old name still says more than none while the budget is spent.
    const meanwhile = kept?.name ?? undefined;
    const workspace = ticket.workspaceId ?? '';
    const listed = groups.lists.get(workspace);
    if (listed === undefined || now - listed >= GROUPS_FRESH_MS) {
      if (!budget.allows(PAGE_CREDITS, borrow)) return meanwhile;
      const list = await unlessRefused(() => desk.groups(workspace || null, 1));
      groups.lists.set(workspace, now);
      for (const [k, name] of list?.names ?? []) groups.names.set(k, { name, at: now });
      const name = list?.names.get(groupId);
      if (name !== undefined) return name;
    }
    if (!budget.allows(PAGE_CREDITS, borrow)) return meanwhile;
    const name = await unlessRefused(() => desk.group(groupId));
    groups.names.set(groupId, { name, at: now });
    return name;
  }

  /**
   * A ticket's new items, into `collector`: its creation, and its requester's answers. Whether everything about it was
   * read and every new item fit; `state.thread` keeps where reading a long thread stopped, to go on from there.
   */
  async #ticketItems(
    id: string,
    desk: Desk,
    w: Window,
    listened: Listened,
    listedTicket: DeskTicket,
    budget: Budget,
    borrow: boolean,
    collector: Collector,
    state: { thread: Thread | null },
  ): Promise<boolean> {
    const { triggers, row } = listened;
    let ticket = listedTicket;
    const isFor = (event: HelpdeskTriggerEvent, groupName: string | null | undefined) =>
      listens(id, triggers, event, ticket, groupName);

    // A new ticket: made after the baseline, and within what this list covers (one made long ago and changed now
    // isn't). The requester's answers: when the stats (where the help desk gives them) say the requester answered
    // within what this list covers; without them any change may be one, so the conversations say.
    const answered = ticket.requesterRespondedAt;
    const maybeCreated = isNew(ticket, w) && isFor('ticket_created', undefined);
    const maybeReplied =
      !!ticket.requesterId &&
      isFor('requester_replied', undefined) &&
      (answered === undefined || (answered !== null && answered >= w.windowStart && answered >= w.baseline));
    if (!maybeCreated && !maybeReplied) return true;

    // The ticket itself, for what the list left out: a new ticket's text and who asked, and, from a list of every
    // workspace (which carries only the fields they all share), the group and type a trigger may filter on.
    const filters = triggers.some((t) => t.groupId || t.groupName || t.ticketType);
    if (
      (maybeCreated && (ticket.description === null || !ticket.requesterName)) ||
      (ticket.partial && filters)
    ) {
      if (!budget.allows(TICKET_CREDITS, borrow)) return false;
      const full = await desk.ticket(ticket.id);
      ticket = {
        ...ticket,
        description: full.description ?? ticket.description,
        requesterName: ticket.requesterName ?? full.requesterName,
        ...(ticket.partial ? { groupId: full.groupId, type: full.type, partial: false } : {}),
      };
    }

    // The group's name. The item is the same for every automation on the help desk, so while any trigger that names
    // the group may fire on it, the ticket waits for the name; otherwise it is only for the run's words, read when the
    // budget allows.
    const byName = triggers.filter((t) => t.groupName && !t.groupId);
    const needed =
      (maybeCreated && listens(id, byName, 'ticket_created', ticket, undefined)) ||
      (maybeReplied && listens(id, byName, 'requester_replied', ticket, undefined));
    let groupName: string | null = null;
    if (ticket.groupId) {
      const known = await this.#groupName(id, desk, ticket, budget, needed && borrow);
      if (known === undefined && needed) return false;
      groupName = known ?? null;
    }
    const created = maybeCreated && isFor('ticket_created', groupName);
    const replied = maybeReplied && isFor('requester_replied', groupName);
    if (!created && !replied) return true;

    const item = (event: HelpdeskTriggerEvent, key: string, text: string, at: Date): HelpdeskNewItem => ({
      key,
      event,
      ticketId: ticket.id,
      subject: clipText(ticket.subject, HELPDESK_SUBJECT_MAX),
      requester: clipText(ticket.requesterName ?? '', HELPDESK_NAME_MAX),
      priority: ticket.priority,
      status: ticket.status,
      ticketType: ticket.type ? clipText(ticket.type, 200) : null,
      groupId: ticket.groupId,
      groupName: groupName ? clipText(groupName, 200) : null,
      excerpt: clipText(text.trim(), HELPDESK_EXCERPT_MAX),
      url: helpdeskTicketUrl(row.baseUrl, ticket.id),
      happenedAt: this.#boxTime(id, at).toISOString(),
    });
    if (
      created &&
      !(await collector.add([
        item('ticket_created', `created:${ticket.id}`, ticket.description ?? '', ticket.createdAt),
      ]))
    )
      return false;
    if (!replied) return true;

    // Every page, as a long thread's newest answers are on its last. A thread read over several cycles goes on from the
    // page before where it stopped, so an answer that a deleted one moved back onto it is read too.
    const resume = state.thread?.ticketId === ticket.id ? state.thread.page : 1;
    let page = Math.max(1, resume - 1);
    let finished = false;
    try {
      for (; page <= CONVERSATION_PAGES_MAX; page++) {
        if (!budget.allows(PAGE_CREDITS, borrow)) return false;
        const { conversations, more } = await desk.conversations(ticket.id, page);
        const answers = conversations
          .filter(
            (c) =>
              isRequesterAnswer(desk.product, c, ticket.requesterId) &&
              c.createdAt >= w.baseline &&
              c.createdAt >= w.windowStart,
          )
          .map((c) => item('requester_replied', `reply:${c.id}`, c.body, c.createdAt));
        // What didn't fit comes next time, from this page.
        if (!(await collector.add(answers))) return false;
        if (!more) break;
      }
      finished = true;
      return true;
    } finally {
      if (finished) {
        if (state.thread?.ticketId === ticket.id) state.thread = null;
      } else if (page > 1 || state.thread?.ticketId === ticket.id)
        state.thread = { ticketId: ticket.id, page };
    }
  }
}

/**
 * The tickets remembered: those updated within the overlap before the cursor or later, the newest `SEEN_MAX`.
 */
export function trimSeen(seen: Readonly<Record<string, string>>, since: Date): Record<string, string> {
  const from = since.getTime() - HELPDESK_OVERLAP_MS;
  const kept = Object.entries(seen)
    .filter(([, at]) => seenTime(at) >= from)
    .sort(([, a], [, b]) => seenTime(b) - seenTime(a))
    .slice(0, SEEN_MAX);
  return Object.fromEntries(kept);
}

const pollers = new WeakMap<Services, HelpdeskTriggers>();

/** The server's help desk triggers (one per services). */
export function helpdeskTriggersFor(services: Services): HelpdeskTriggers {
  let p = pollers.get(services);
  if (!p) {
    p = new HelpdeskTriggers(services);
    pollers.set(services, p);
  }
  return p;
}
