/**
 * Help desks as triggers (docs/decisions/freshworks.md). The box can't be reached from the internet, so Freshdesk and
 * Freshservice can't call it: it reads the connections live automations listen to, about once a minute, one read at a
 * time per connection, and none while maintenance pauses the box.
 *
 * The first read only notes the help desk's clock: the baseline is when the first automation began listening, by that
 * clock, and only tickets made and answers written from then on fire. After it the poller reads the list of tickets
 * updated since the cursor (less a little overlap), oldest made first, page by page: each page bare first, and again
 * with what the triggers need embedded only when a ticket on it may fire. The list stays the same until every page is
 * read and every ticket on them looked at (each remembered with the update it was looked at for), however many cycles
 * that takes; then the cursor moves to the help desk's clock when the list's first page was read, so a ticket that
 * changed after its page was read is in the next list. A ticket that can't be finished now (the budget, the cap, a
 * failure, a group's name not known yet) isn't marked looked at, and its page is read again next time.
 *
 * A new ticket fires `ticket_created`. The requester's own public answer (an email, the portal, a social channel; never
 * a note, also not one they wrote) fires `requester_replied`: every page of a ticket's conversations is read when the
 * stats say the requester answered, or, where the help desk gives no such stats, whenever the ticket changed. At most
 * 20 are signed a cycle, oldest first (a ticket's own together).
 *
 * The account's per-minute limit counts API credits, and each embed on a list costs two more: a connection spends at
 * most about six a minute on average and one when nothing happens, backs off 1 minute doubling to 15 after a failure,
 * and waits as long as a 429 asks, kept in its cursor so a restart waits too. When nothing listens any more its cursor
 * goes, so the next listener starts with a new baseline.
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
  type Desk,
  type DeskFetch,
  type DeskListIncludes,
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
import { dbHelpdeskStore, type HelpdeskCursor, type HelpdeskStore, type Listened } from './store';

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
/** How long the groups' names are kept, and how soon a group not on the list is looked for again. */
const GROUPS_FRESH_MS = 60 * 60_000;
const GROUPS_MISSING_MS = 5 * 60_000;
/** Tickets kept with their embeds between cycles at most. */
const EMBEDDED_MAX = 1000;
/** Pages of a ticket's conversations, and of the groups, read at most: a guard against a list that never ends. */
const CONVERSATION_PAGES_MAX = 100;
const GROUP_PAGES_MAX = 50;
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
  /** Whether a read of `credits` fits; `borrow` lets it through all the same (owed to the next minutes). */
  allows(credits: number, borrow = false): boolean {
    return borrow || this.left >= credits;
  }
  spend(credits: number): void {
    this.left -= credits;
  }
}

/** What a list covers: tickets updated from `windowStart`, made or answered from the baseline on. */
interface Window {
  windowStart: Date;
  baseline: Date;
}

/** What a cycle found: the items to sign, and where the cursor goes. */
interface Found {
  items: HelpdeskNewItem[];
  since: Date;
  nextSince: Date | null;
  page: number;
  seen: Record<string, string>;
  /** A read that failed part way: what came before it still counts. */
  problem: DeskProblem | null;
}

/** The groups' names of one workspace, when they were read, and whether every page was. */
interface Groups {
  at: number;
  names: Map<string, string>;
  complete: boolean;
}

const lookedAt = (t: DeskTicket) => t.updatedAt.toISOString();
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
  /** The groups' names by connection and workspace (Freshservice names a workspace's groups only when asked for it). */
  readonly #groups = new Map<string, Map<string, Groups>>();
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
    for (const map of [this.#next, this.#backoff, this.#credits, this.#groups, this.#asked, this.#embedded])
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

  /** Counts what a cycle spent; what it borrowed is paid back before the next read. */
  #spent(connectionId: string, budget: Budget, start: number): void {
    const c = this.#credits.get(connectionId);
    if (c) c.left = Math.max(-CREDITS_BURST, c.left - (start - budget.left));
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
    try {
      const lastGood = cursor ? (cursor.succeededAt ?? cursor.baselineAt) : null;
      if (!cursor || !lastGood || now.getTime() - lastGood.getTime() > HELPDESK_STALE_MS) {
        // After a long break nothing old fires: the baseline is now.
        const baselineAt = await this.#baseline(desk, cursor ? null : listened.since);
        await this.store.saveCursor(row, {
          baselineAt,
          since: baselineAt,
          seen: {},
          page: 1,
          nextSince: null,
          waitUntil: null,
          checkedAt: now,
          succeededAt: now,
          problemCode: null,
          problem: null,
        });
        this.#schedule(id, null);
        return { baseline: true, signed: 0 };
      }
      const found = await this.#read(id, desk, cursor, listened, budget);
      const signed = await this.store.record(row, found.items);
      const problem = found.problem;
      if (problem) this.#noted(id, problem);
      const next = this.#schedule(id, problem);
      await this.store.saveCursor(row, {
        baselineAt: cursor.baselineAt,
        since: found.since,
        seen: found.seen,
        page: found.page,
        nextSince: found.nextSince,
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
      if (cursor)
        await this.store.saveCursor(row, {
          baselineAt: cursor.baselineAt,
          since: cursor.since,
          seen: cursor.seen,
          page: cursor.page,
          nextSince: cursor.nextSince,
          waitUntil: new Date(next),
          checkedAt: now,
          succeededAt: cursor.succeededAt,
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
  async #baseline(desk: Desk, listeningSince: Date | null): Promise<Date> {
    const deskNow = await desk.now();
    const boxNow = this.services.clock().getTime();
    const offset = deskNow ? deskNow.getTime() - boxNow : 0;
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
    listened: Listened,
    budget: Budget,
  ): Promise<Found> {
    const { triggers } = listened;
    const since = cursor.since;
    const w: Window = {
      windowStart: new Date(since.getTime() - HELPDESK_OVERLAP_MS),
      baseline: cursor.baselineAt,
    };
    const include: DeskListIncludes = {
      requester: true,
      stats: triggers.some((t) => t.event === 'requester_replied') && !this.#noStats.has(id),
      // A new ticket's text comes with the list, so it costs no read of its own.
      description: triggers.some((t) => t.event === 'ticket_created') && !this.#noDescription.has(id),
    };
    const seen: Record<string, string> = { ...(cursor.seen ?? {}) };
    const fresh = (t: DeskTicket) => seen[t.id] !== lookedAt(t);
    const key = JSON.stringify(include);
    let embedded = this.#embedded.get(id);
    if (embedded?.include !== key || embedded.tickets.size > EMBEDDED_MAX) {
      embedded = { include: key, tickets: new Map() };
      this.#embedded.set(id, embedded);
    }
    const kept = embedded.tickets;
    const unchanged = (t: DeskTicket) => {
      const k = kept.get(t.id);
      return k && lookedAt(k) === lookedAt(t) ? k : null;
    };
    // Where the list began; without it (a list begun before the poller kept it) the list is begun again.
    let listFrom = cursor.nextSince;
    let page = listFrom ? Math.max(1, cursor.page) : 1;
    const items: HelpdeskNewItem[] = [];
    let problem: DeskProblem | null = null;
    let complete = false;
    // The cycle's first ticket gets every credit it needs, borrowed when the minute's share is spent: a ticket left
    // unfinished comes first again next time, so this way each cycle gets past at least one.
    let borrow = true;
    try {
      pages: for (let read = 0; read < PAGES_PER_CYCLE; read++) {
        if (read > 0 && !budget.allows(PAGE_CREDITS)) break;
        this.#asked.set(id, NO_INCLUDES);
        const bare = await desk.tickets(w.windowStart, page, NO_INCLUDES);
        listFrom ??= bare.at ?? this.services.clock();
        let more = bare.more;
        const mayFire = bare.tickets.filter(
          (t) =>
            fresh(t) &&
            ((isNew(t, w) && listens(id, triggers, 'ticket_created', t, undefined)) ||
              (!!t.requesterId && listens(id, triggers, 'requester_replied', t, undefined))),
        );
        for (const t of bare.tickets) if (fresh(t) && !mayFire.includes(t)) seen[t.id] = lookedAt(t);
        if (mayFire.length) {
          let tickets = mayFire.map(unchanged).filter((t): t is DeskTicket => t !== null);
          if (tickets.length < mayFire.length) {
            if (!budget.allows(listCredits(desk.product, include), borrow)) break;
            this.#asked.set(id, include);
            const full = await desk.tickets(w.windowStart, page, include);
            more ||= full.more;
            for (const t of full.tickets) kept.set(t.id, t);
            tickets = full.tickets.filter(fresh);
          }
          for (const ticket of tickets) {
            if (items.length >= EVENTS_PER_CYCLE) break pages;
            let found: { items: HelpdeskNewItem[]; done: boolean };
            try {
              found = await this.#ticketItems(id, desk, w, listened, ticket, budget, borrow);
            } catch (err) {
              // Gone since it was listed, or a ticket the help desk won't show (archived): nothing to sign for it,
              // and no reason to stop the others.
              if (!(err instanceof DeskProblem) || (err.code !== 'not_found' && err.code !== 'rejected'))
                throw err;
              found = { items: [], done: true };
            }
            if (!found.done) break pages;
            // A ticket's items are signed together: one that doesn't fit after others waits, and comes first next time.
            if (items.length && items.length + found.items.length > EVENTS_PER_CYCLE) break pages;
            items.push(...found.items);
            seen[ticket.id] = lookedAt(ticket);
            borrow = false;
          }
        }
        if (!more) {
          complete = true;
          break;
        }
        page++;
      }
    } catch (err) {
      if (!(err instanceof DeskProblem)) throw err;
      problem = err;
    }
    // Signed oldest first, whichever ticket they are on.
    items.sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));

    if (complete) {
      // Every page read and every ticket on them looked at: the next list starts where this one began, so a ticket
      // that changed after its page was read is in it.
      const next = listFrom && listFrom > since ? listFrom : since;
      this.#embedded.delete(id);
      return { items, since: next, nextSince: null, page: 1, seen: trimSeen(seen, next), problem };
    }
    return { items, since, nextSince: listFrom, page, seen: trimSeen(seen, since), problem };
  }

  /**
   * A ticket's group name: from the names kept (an hour), else from the group list read again, every page of it. Null
   * when the group isn't on the list or the key may not read the list; undefined when it can't be told now (the budget,
   * a failure), so a ticket waiting on it is looked at again next time instead of passed by. `borrow` as for the
   * ticket.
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
    const workspace = ticket.workspaceId ?? '';
    const byWorkspace = this.#groups.get(id) ?? new Map<string, Groups>();
    this.#groups.set(id, byWorkspace);
    const kept = byWorkspace.get(workspace);
    const now = this.services.clock().getTime();
    const age = kept ? now - kept.at : Number.POSITIVE_INFINITY;
    const name = kept?.names.get(groupId);
    if (name !== undefined && age < GROUPS_FRESH_MS) return name;
    // Read just now, and the group isn't on it: gone, or not one the key can see.
    if (kept?.complete && age < GROUPS_MISSING_MS) return name ?? null;
    const names = new Map<string, string>();
    for (let page = 1; page <= GROUP_PAGES_MAX; page++) {
      if (!budget.allows(PAGE_CREDITS, borrow)) return name;
      let answer: { names: Map<string, string>; more: boolean };
      try {
        answer = await desk.groups(workspace || null, page);
      } catch (err) {
        if (!(err instanceof DeskProblem) || err.code === 'rate_limited' || err.code === 'unreachable')
          throw err;
        // The key may not read the groups: a group is said by its number, and the list tried again in an hour.
        byWorkspace.set(workspace, { at: now, names: kept?.names ?? new Map(), complete: true });
        return name ?? null;
      }
      for (const [k, v] of answer.names) names.set(k, v);
      if (!answer.more) break;
    }
    byWorkspace.set(workspace, { at: now, names, complete: true });
    return names.get(groupId) ?? null;
  }

  /** A ticket's new items: its creation, and its requester's answers. `done`: everything about it was read. */
  async #ticketItems(
    id: string,
    desk: Desk,
    w: Window,
    listened: Listened,
    listedTicket: DeskTicket,
    budget: Budget,
    borrow: boolean,
  ): Promise<{ items: HelpdeskNewItem[]; done: boolean }> {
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
    if (!maybeCreated && !maybeReplied) return { items: [], done: true };

    // The ticket itself, for what the list left out: a new ticket's text and who asked, and, from a list of every
    // workspace (which carries only the fields they all share), the group and type a trigger may filter on.
    const filters = triggers.some((t) => t.groupId || t.groupName || t.ticketType);
    if (
      (maybeCreated && (ticket.description === null || !ticket.requesterName)) ||
      (ticket.partial && filters)
    ) {
      if (!budget.allows(TICKET_CREDITS, borrow)) return { items: [], done: false };
      const full = await desk.ticket(ticket.id);
      ticket = {
        ...ticket,
        description: full.description ?? ticket.description,
        requesterName: ticket.requesterName ?? full.requesterName,
        ...(ticket.partial ? { groupId: full.groupId, type: full.type, partial: false } : {}),
      };
    }

    // The group's name: when only a trigger that names the group by name would fire, the ticket waits for it; otherwise
    // it is only for the run's words, read when the budget allows.
    const named = (maybe: boolean, event: HelpdeskTriggerEvent) =>
      maybe && isFor(event, undefined) && !isFor(event, null);
    const needed = named(maybeCreated, 'ticket_created') || named(maybeReplied, 'requester_replied');
    let groupName: string | null = null;
    if (ticket.groupId) {
      const known = await this.#groupName(id, desk, ticket, budget, needed && borrow);
      if (known === undefined && needed) return { items: [], done: false };
      groupName = known ?? null;
    }
    const created = maybeCreated && isFor('ticket_created', groupName);
    const replied = maybeReplied && isFor('requester_replied', groupName);
    if (!created && !replied) return { items: [], done: true };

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
      happenedAt: at.toISOString(),
    });
    const items: HelpdeskNewItem[] = [];
    if (created)
      items.push(item('ticket_created', `created:${ticket.id}`, ticket.description ?? '', ticket.createdAt));
    if (!replied) return { items, done: true };
    // Every page: a long thread's newest answers are on its last one.
    for (let page = 1; page <= CONVERSATION_PAGES_MAX; page++) {
      if (!budget.allows(PAGE_CREDITS, borrow)) return { items: [], done: false };
      const { conversations, more } = await desk.conversations(ticket.id, page);
      for (const c of conversations)
        if (
          isRequesterAnswer(desk.product, c, ticket.requesterId) &&
          c.createdAt >= w.baseline &&
          c.createdAt >= w.windowStart
        )
          items.push(item('requester_replied', `reply:${c.id}`, c.body, c.createdAt));
      if (!more) break;
    }
    return { items, done: true };
  }
}

/** The tickets remembered: those updated within the overlap before the cursor or later, the newest `SEEN_MAX`. */
export function trimSeen(seen: Readonly<Record<string, string>>, since: Date): Record<string, string> {
  const from = since.getTime() - HELPDESK_OVERLAP_MS;
  const kept = Object.entries(seen)
    .filter(([, at]) => Date.parse(at) >= from)
    .sort(([, a], [, b]) => Date.parse(b) - Date.parse(a))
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
