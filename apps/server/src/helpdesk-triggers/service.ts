/**
 * Help desks as triggers (docs/decisions/freshworks.md). The box can't be reached from the internet, so Freshdesk and
 * Freshservice can't call it: it reads the connections live automations listen to, about once a minute, one read at a
 * time per connection, and none while maintenance pauses the box.
 *
 * The first read only notes the help desk's clock: the baseline is when the first automation began listening, by that
 * clock, and only tickets made and answers written from then on fire. It is taken only from an answer quick enough to
 * tell that clock closely; until then the next cycle tries again. After it the poller reads the list of tickets
 * updated since the cursor (less a little overlap), page by page (`read.ts`, `paging.ts`), and looks at each ticket
 * that may fire (`tickets.ts`). At most 20 new items are signed a cycle, oldest first; the rest come next time. Each
 * carries its time by the box's clock (`clock.ts`).
 *
 * The account's per-minute limit counts API credits, and each embed on a list costs two more: a connection spends at
 * most about six a minute on average and one when nothing happens (`budget.ts`), backs off 1 minute doubling to 15
 * after a failure, and waits as long as a 429 asks, kept in its cursor so a restart waits too (also when the very
 * first read was refused). When nothing listens any more its cursor goes, so the next listener starts with a new
 * baseline.
 */
import { HELPDESK_PRODUCT_NAMES, isHelpdeskProduct } from '@whombat/core';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { Budget, Collector, CREDITS_BURST, CREDITS_PER_MINUTE } from './budget';
import {
  type Desk,
  type DeskFetch,
  type DeskListIncludes,
  DeskProblem,
  type DeskProblemCode,
  deskOf,
  PAGE_CREDITS,
} from './client';
import { DeskClocks } from './clock';
import { GroupNames } from './groups';
import { type Embedded, type Notice, noticeRank, readList } from './read';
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
/**
 * A cursor without a read of the list that worked (the clock known) for this long starts again from a new baseline:
 * nothing old fires after a long break.
 */
export const HELPDESK_STALE_MS = 24 * 60 * 60_000;
/** How long the cursor says what a cycle couldn't do as it should, unless a newer problem replaces it. */
const HELPDESK_NOTICE_MS = 24 * 60 * 60_000;
/** Tickets kept with their embeds between cycles at most. */
const EMBEDDED_MAX = 1000;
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
  notice?: Notice['code'] | 'clock';
}

/** A cursor as it is written back. */
function cursorWrite(c: HelpdeskCursor): HelpdeskCursorWrite {
  const { connectionId: _c, burrowId: _b, updatedAt: _u, ...write } = c;
  return write;
}

/** A list begun anew: nothing read yet, nothing waiting. */
const ANEW = {
  seen: {},
  done: {},
  newest: {},
  position: 0,
  nextSince: null,
  listSince: null,
  anchors: null,
  restarts: 0,
  ties: null,
  thread: null,
  retries: [],
} satisfies Partial<HelpdeskCursorWrite>;

/** A cursor before its first read: no baseline, nothing to say. */
const FIRST = {
  ...ANEW,
  baselineAt: null,
  baselineBoxAt: null,
  succeededAt: null,
  noticeCode: null,
  notice: null,
  noticeUntil: null,
  noticeCount: null,
} satisfies Partial<HelpdeskCursorWrite>;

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
  /** The groups' names by connection. */
  readonly #groups: GroupNames;
  /** The help desk's clock against the box's, by connection. */
  readonly #clocks: DeskClocks;
  /**
   * The tickets each connection's last lists showed with their embeds, by id, while the list is being read: a ticket
   * still unchanged on the bare page needs no second embedded read when it is looked at in a later cycle.
   */
  readonly #embedded = new Map<string, { include: string; tickets: Embedded }>();
  #lastPrune = Number.NEGATIVE_INFINITY;
  /** Test seams: where the poller keeps its state, and how it reads a connection. */
  store: HelpdeskStore;
  fetchFor: (row: CatalogConnectionRow) => DeskFetch;

  constructor(
    private readonly services: Services,
    timings: Partial<HelpdeskTimings> = {},
  ) {
    this.timings = { ...DEFAULT_HELPDESK_TIMINGS, ...timings };
    const now = () => services.clock().getTime();
    this.#groups = new GroupNames(now);
    this.#clocks = new DeskClocks(now);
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
    this.#again = false;
    this.#ticker?.();
    this.#ticker = null;
    await this.idle();
  }

  /** Waits for the pass and the reads going on now. */
  async idle(): Promise<void> {
    while (this.#ticking) await this.#ticking.catch(() => undefined);
    await Promise.allSettled([...this.#running.values()]);
  }

  #again = false;

  /**
   * Reads what live automations listen to now (an automation was published, switched on or off): a connection that is
   * new to them is read at once, one already read keeps its time (and its wait after a failure).
   */
  nudge(): void {
    if (this.#closed) return;
    if (this.#ticking) {
      this.#again = true;
      return;
    }
    void this.tick();
  }

  #paused(): boolean {
    return this.services.maintenance.paused || this.services.schemaAccess === 'read-only';
  }

  /** One pass: cursors nothing listens to go, due connections are read; old items are cleaned up hourly. */
  tick(): Promise<void> {
    if (this.#ticking) return this.#ticking;
    this.#ticking = this.#tick()
      .catch((err: unknown) =>
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error' },
          'helpdesk triggers: a pass failed',
        ),
      )
      .finally(() => {
        this.#ticking = null;
        if (this.#again && !this.#closed) {
          this.#again = false;
          void this.tick();
        }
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
    for (const map of [this.#next, this.#backoff, this.#credits, this.#asked, this.#embedded])
      for (const id of map.keys()) if (!listened.has(id)) map.delete(id);
    for (const set of [this.#noStats, this.#noDescription])
      for (const id of set) if (!listened.has(id)) set.delete(id);
    this.#groups.keepOnly(listened);
    this.#clocks.keepOnly(listened);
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

  /** What the list embeds for these triggers, less what the help desk refused on a list before. */
  #include(id: string, listened: Listened): DeskListIncludes {
    return {
      requester: true,
      stats: listened.triggers.some((t) => t.event === 'requester_replied') && !this.#noStats.has(id),
      // A new ticket's text comes with the list, so it costs no read of its own.
      description:
        listened.triggers.some((t) => t.event === 'ticket_created') && !this.#noDescription.has(id),
    };
  }

  /** The tickets kept with their embeds for this connection's list, begun again when the embeds change. */
  #embeddedFor(id: string, include: DeskListIncludes): Embedded {
    const key = JSON.stringify(include);
    let embedded = this.#embedded.get(id);
    if (embedded?.include !== key || embedded.tickets.size > EMBEDDED_MAX) {
      embedded = { include: key, tickets: new Map() };
      this.#embedded.set(id, embedded);
    }
    return embedded.tickets;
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
      let baselineAt = cursor?.baselineAt ?? null;
      let baselineBoxAt = cursor?.baselineBoxAt ?? null;
      // The day without a cycle that could sign is counted by the box's clock only.
      const lastGood = cursor?.succeededAt ?? baselineBoxAt;
      // After a long break, the list is read from a cursor begun anew from a new baseline.
      let renewed: HelpdeskCursor | null = null;
      if (!cursor || !baselineAt || !lastGood || now.getTime() - lastGood.getTime() > HELPDESK_STALE_MS) {
        // After a long break nothing old fires: the baseline is now. Until a first read worked, it is still when the
        // listening began.
        const fixed = await this.#baseline(id, desk, baselineAt ? null : listened.since);
        if (!fixed) {
          // Without a narrow measure of the help desk's clock the baseline could be off by as much as the clocks
          // differ, and tickets made just after the listening began would never fire: none is kept yet, and the next
          // cycle tries again (still from when the listening began, or from then after a long break).
          await this.store.saveCursor(row, {
            ...(cursor ? cursorWrite(cursor) : { ...FIRST, since: now }),
            waitUntil: null,
            checkedAt: now,
            problemCode: 'clock',
            problem: `${HELPDESK_PRODUCT_NAMES[desk.product]} answered too slowly to tell the time there: automations start once it answers quicker.`,
          });
          this.#schedule(id, null);
          return { signed: 0, notice: 'clock' };
        }
        if (!cursor || !baselineAt) {
          // The first baseline is when the listening began, whenever it is fixed. Only a read of the list counts as
          // one that worked: a day without one counts from now instead.
          await this.store.saveCursor(row, {
            ...FIRST,
            baselineAt: fixed.at,
            baselineBoxAt: fixed.boxAt,
            since: fixed.at,
            waitUntil: null,
            checkedAt: now,
            problemCode: null,
            problem: null,
          });
          this.#schedule(id, null);
          return { baseline: true, signed: 0 };
        }
        // After a long break the list is read from the new baseline at once, and the baseline is kept only with a read
        // of the list that works with the clock known: the clock's small read alone doesn't end the break.
        renewed = { ...cursor, ...ANEW, baselineAt: fixed.at, baselineBoxAt: fixed.boxAt, since: fixed.at };
        baselineAt = fixed.at;
        baselineBoxAt = fixed.boxAt;
      }
      const include = this.#include(id, listened);
      const found = await readList(
        {
          id,
          desk,
          listened,
          budget,
          collector: new Collector((keys) => this.store.known(id, keys)),
          clocks: this.#clocks,
          groups: this.#groups,
          include,
          asked: (asked) => this.#asked.set(id, asked),
          embedded: this.#embeddedFor(id, include),
          now: now.getTime(),
        },
        renewed ?? cursor,
        baselineAt,
      );
      if (found.complete) this.#embedded.delete(id);
      const signed = await this.store.record(row, found.items);
      const { problem, notice, clock } = found;
      if (problem) this.#noted(id, problem);
      // Logged when it is new, not again each minute while it lasts.
      if (notice && notice.message !== cursor.notice)
        this.services.log.warn({ connectionId: id }, `helpdesk triggers: ${notice.message}`);
      const next = this.#schedule(id, problem);
      // Only a cycle that could sign (a read of the list with the clock known) counts as one that worked: after a day
      // without one the baseline starts again, and a new baseline is kept only with one.
      const worked = found.usable;
      await this.store.saveCursor(row, {
        ...(!renewed || worked
          ? { ...cursorWrite(cursor), ...found.cursor, baselineAt, baselineBoxAt }
          : cursorWrite(cursor)),
        waitUntil: problem ? new Date(next) : null,
        checkedAt: now,
        succeededAt: worked ? now : cursor.succeededAt,
        problemCode: problem?.code ?? (clock ? 'clock' : null),
        problem: problem?.message ?? clock,
        ...lasting(cursor, notice, now),
      });
      return {
        signed,
        ...(problem ? { problem: problem.code } : {}),
        ...(notice ? { notice: notice.code } : clock ? { notice: 'clock' as const } : {}),
      };
    } catch (err) {
      if (!(err instanceof DeskProblem)) throw err;
      this.#noted(id, err);
      const next = this.#schedule(id, err);
      // Kept also when the very first read failed (no baseline yet), so a restart waits as long as a 429 asked.
      await this.store.saveCursor(row, {
        ...(cursor ? cursorWrite(cursor) : { ...FIRST, since: now }),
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
   * ticket made after the listening began never falls before it; one made a little before may pass it, and the
   * automations' own check (by the items' times, which are never late) keeps it from starting one. A start more than
   * a day ago, or none, counts from now. Null until there is a narrow measure (this read's, or one kept). With it, the
   * same moment by the box's clock.
   */
  async #baseline(
    id: string,
    desk: Desk,
    listeningSince: Date | null,
  ): Promise<{ at: Date; boxAt: Date } | null> {
    const sent = this.services.clock().getTime();
    const deskNow = await desk.now();
    const boxNow = this.services.clock().getTime();
    this.#clocks.measure(id, deskNow, sent, boxNow);
    if (!this.#clocks.good(id)) return null;
    const offset = this.#clocks.low(id);
    const since = listeningSince?.getTime();
    const from =
      since !== undefined && boxNow - since <= HELPDESK_STALE_MS ? Math.min(since, boxNow) : boxNow;
    return { at: new Date(Math.floor((from + offset) / 1000) * 1000), boxAt: new Date(from) };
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
}

/**
 * The day-long notice a cycle leaves: its own, unless the one kept says more (tickets passed by) and hasn't run out;
 * else the one kept, until its day is over. Failures and the clock don't touch it: they are the cursor's `problem`.
 */
function lasting(
  cursor: HelpdeskCursor,
  notice: Notice | null,
  now: Date,
): Pick<HelpdeskCursorWrite, 'noticeCode' | 'notice' | 'noticeUntil' | 'noticeCount'> {
  const kept = cursor.noticeUntil && cursor.noticeUntil > now ? cursor : null;
  if (notice && (!kept || noticeRank(notice.code) >= noticeRank(kept.noticeCode)))
    return {
      noticeCode: notice.code,
      notice: notice.message,
      noticeUntil: new Date(now.getTime() + HELPDESK_NOTICE_MS),
      noticeCount: notice.count ?? null,
    };
  if (kept)
    return {
      noticeCode: kept.noticeCode,
      notice: kept.notice,
      noticeUntil: kept.noticeUntil,
      noticeCount: kept.noticeCount,
    };
  return { noticeCode: null, notice: null, noticeUntil: null, noticeCount: null };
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
