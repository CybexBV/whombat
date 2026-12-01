/**
 * Help desks as triggers (docs/decisions/freshworks.md). The box can't be reached from the internet, so Freshdesk and
 * Freshservice can't call it: it reads the connections live automations listen to, about once a minute, one read at a
 * time per connection, and none while maintenance pauses the box. The first read only notes the help desk's clock (the
 * baseline): only tickets made and answers written after it fire. Each read lists the tickets updated since the cursor
 * (with a little overlap, the ones already looked at remembered), oldest update first, and signs at most 20 new
 * tickets and requesters' answers a cycle, oldest first (a ticket's own go together); an agent's reply, a note or the ticket being made never counts
 * as an answer. A connection reads about two requests a minute at most on average (one when nothing happens), backs off
 * 1 minute doubling to 15 after a failure and waits as long as a 429 asks. When nothing listens any more its cursor
 * goes, so the next listener starts with a new baseline.
 */
import {
  type HelpdeskTrigger,
  type HelpdeskTriggerEvent,
  type HelpdeskTriggerFacts,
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
} from './client';
import { HELPDESK_EXCERPT_MAX, type HelpdeskNewItem } from './commands';
import { HELPDESK_NAME_MAX, HELPDESK_SUBJECT_MAX } from './items';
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
/** Pages of one ticket's conversations read at most. */
export const CONVERSATION_PAGES = 2;
/** Tickets remembered as looked at near the cursor. */
export const SEEN_MAX = 2000;
/** Requests a connection earns a minute, and the most it may save up for a busy minute. */
export const REQUESTS_PER_MINUTE = 2;
export const REQUESTS_BURST = 6;
/** How long the groups' names are kept before they are read again. */
const GROUPS_FRESH_MS = 60 * 60_000;
/** How often old items are cleaned up, how long what a customer wrote is kept at most, and the items themselves. */
const PRUNE_EVERY_MS = 60 * 60_000;
const ITEM_TEXT_KEEP_MS = 24 * 60 * 60_000;
const ITEM_KEEP_MS = 14 * 24 * 60 * 60_000;
/** A ticket updated this long after it was made has had something happen since: maybe an answer. */
const CHANGED_AFTER_MS = 2_000;
/** The largest answer read (a page of a hundred tickets with their descriptions). */
const ANSWER_MAX_BYTES = 8 * 1024 * 1024;
const ANSWER_DEADLINE_MS = 20_000;

/** What one cycle did (tests, logs). */
export interface HelpdeskPollResult {
  skipped?: 'not_listened' | 'not_connected' | 'paused' | 'budget';
  baseline?: boolean;
  /** New tickets and answers signed now. */
  signed: number;
  problem?: DeskProblemCode;
}

/** Requests left to spend in one cycle. */
class Budget {
  constructor(public left: number) {}
  /** One request, when one is left; `force` takes it all the same (the connection owes it to the next minutes). */
  take(force = false): boolean {
    if (this.left < 1 && !force) return false;
    this.left -= 1;
    return true;
  }
}

const clip = (text: string, max: number) =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
const byUpdate = (a: DeskTicket, b: DeskTicket) =>
  a.updatedAt.getTime() - b.updatedAt.getTime() || Number(a.id) - Number(b.id);

/** What a cycle found: the items to sign, and where the cursor goes. */
interface Found {
  items: HelpdeskNewItem[];
  since: Date;
  page: number;
  seen: Record<string, string>;
  /** A read that failed part way: what came before it still counts. */
  problem: DeskProblem | null;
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
  /** Requests each connection may still make, and when that was counted. */
  readonly #credits = new Map<string, { left: number; at: number }>();
  /** What each connection's last list asked to embed, and what a list refused (a 400): listed without it since. */
  readonly #asked = new Map<string, DeskListIncludes>();
  readonly #noStats = new Set<string>();
  readonly #noDescription = new Set<string>();
  /** How long a connection's last 429 asked to wait. */
  readonly #retryAfter = new Map<string, number>();
  /** The groups' names by connection and workspace (Freshservice names a workspace's groups only when asked for it). */
  readonly #groups = new Map<string, Map<string, { at: number; names: Map<string, string> }>>();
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
    for (const map of [this.#next, this.#backoff, this.#credits, this.#groups, this.#retryAfter, this.#asked])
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
      .then(
        (result) => {
          if (!result.skipped || result.skipped === 'budget') this.#schedule(connectionId, result);
          return result;
        },
        (err: unknown) => {
          this.services.log.warn(
            { err: err instanceof Error ? err.name : 'error', connectionId },
            'helpdesk triggers: a read failed',
          );
          this.#schedule(connectionId, { signed: 0, problem: 'unreachable' });
          throw err;
        },
      )
      .finally(() => this.#running.delete(connectionId));
    this.#running.set(connectionId, run);
    return run;
  }

  /** The next read: in a minute, or backed off after a failure (as long as a 429 asks, when longer). */
  #schedule(connectionId: string, result: HelpdeskPollResult): void {
    const now = this.services.clock().getTime();
    if (!result.problem) {
      this.#backoff.delete(connectionId);
      this.#next.set(connectionId, now + this.timings.intervalMs);
      return;
    }
    const prev = this.#backoff.get(connectionId) ?? 0;
    const wait = prev ? Math.min(prev * 2, this.timings.retryMaxMs) : this.timings.retryMinMs;
    this.#backoff.set(connectionId, wait);
    const asked = this.#retryAfter.get(connectionId) ?? 0;
    this.#retryAfter.delete(connectionId);
    this.#next.set(connectionId, now + Math.max(wait, Math.min(asked, RETRY_AFTER_MAX_MS)));
  }

  /** The requests a connection may make now: two a minute, up to six saved. */
  #budget(connectionId: string, now: number): Budget {
    const c = this.#credits.get(connectionId) ?? { left: REQUESTS_BURST, at: now };
    const left = Math.min(REQUESTS_BURST, c.left + ((now - c.at) / 60_000) * REQUESTS_PER_MINUTE);
    this.#credits.set(connectionId, { left, at: now });
    return new Budget(Math.floor(left));
  }

  /** Counts what a cycle spent; what it borrowed (`Budget.take(true)`) is paid back before the next read. */
  #spent(connectionId: string, budget: Budget, start: number): void {
    const c = this.#credits.get(connectionId);
    if (c) c.left = Math.max(-REQUESTS_BURST, c.left - (start - budget.left));
  }

  async #cycle(id: string): Promise<HelpdeskPollResult> {
    if (this.#closed || this.#paused()) return { skipped: 'paused', signed: 0 };
    const listened = this.#listened.get(id);
    if (!listened) return { skipped: 'not_listened', signed: 0 };
    const { row, triggers } = listened;
    if (row.status !== 'active' || !isHelpdeskProduct(row.catalogId))
      return { skipped: 'not_connected', signed: 0 };
    const now = this.services.clock();
    const budget = this.#budget(id, now.getTime());
    const start = budget.left;
    if (!budget.take()) return { skipped: 'budget', signed: 0 };
    const desk = deskOf(row.catalogId, row.baseUrl, this.fetchFor(row), this.services.clock);
    const cursor = await this.store.cursor(id);
    try {
      const lastGood = cursor ? (cursor.succeededAt ?? cursor.baselineAt) : null;
      if (!cursor || !lastGood || now.getTime() - lastGood.getTime() > HELPDESK_STALE_MS) {
        const at = (await desk.now()) ?? now;
        await this.store.saveCursor(row, {
          baselineAt: at,
          since: at,
          seen: {},
          page: 1,
          checkedAt: now,
          succeededAt: now,
          problemCode: null,
          problem: null,
        });
        return { baseline: true, signed: 0 };
      }
      const found = await this.#read(id, desk, cursor, triggers, budget);
      const signed = await this.store.record(row, found.items);
      const problem = found.problem;
      await this.store.saveCursor(row, {
        baselineAt: cursor.baselineAt,
        since: found.since,
        seen: found.seen,
        page: found.page,
        checkedAt: now,
        succeededAt: problem ? cursor.succeededAt : now,
        problemCode: problem?.code ?? null,
        problem: problem?.message ?? null,
      });
      if (problem) this.#noted(id, problem);
      return problem ? { signed, problem: problem.code } : { signed };
    } catch (err) {
      if (!(err instanceof DeskProblem)) throw err;
      this.#noted(id, err);
      if (cursor)
        await this.store.saveCursor(row, {
          baselineAt: cursor.baselineAt,
          since: cursor.since,
          seen: cursor.seen,
          page: cursor.page,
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
   * What a failed read means for the next one: a 429's wait; and where the list was refused, one embed fewer (the stats
   * first, then the description), as the help desks' documentation doesn't promise every combination on a list.
   */
  #noted(id: string, problem: DeskProblem): void {
    if (problem.code === 'rate_limited') {
      this.#retryAfter.set(id, problem.retryAfterMs ?? 0);
      this.#credits.set(id, { left: 0, at: this.services.clock().getTime() });
    }
    if (problem.code === 'rejected') {
      const asked = this.#asked.get(id);
      if (asked?.stats) this.#noStats.add(id);
      else if (asked?.description) this.#noDescription.add(id);
    }
  }

  /** One read of the tickets updated since the cursor: the new tickets and answers, and where the cursor goes. */
  async #read(
    id: string,
    desk: Desk,
    cursor: HelpdeskCursor,
    triggers: readonly HelpdeskTrigger[],
    budget: Budget,
  ): Promise<Found> {
    const since = cursor.since;
    const windowStart = new Date(since.getTime() - HELPDESK_OVERLAP_MS);
    const include = {
      stats: triggers.some((t) => t.event === 'requester_replied') && !this.#noStats.has(id),
      // A new ticket's text comes with the list, so it costs no request of its own.
      description: triggers.some((t) => t.event === 'ticket_created') && !this.#noDescription.has(id),
    };
    this.#asked.set(id, include);
    const seen = cursor.seen ?? {};

    // The list: the first page always (its request was counted already), then on while a page held nothing new (a bulk
    // change sharing one second) or, for Freshservice, which sorts by creation, while there is more.
    const listed: DeskTicket[] = [];
    let page = Math.max(1, cursor.page);
    let lastPage = page;
    let complete = false;
    for (let read = 0; ; read++) {
      const answer = await desk.tickets(windowStart, page, include);
      listed.push(...answer.tickets);
      lastPage = page;
      if (!answer.more) {
        complete = true;
        break;
      }
      const allSeen = answer.tickets.every((t) => seen[t.id] === t.updatedAt.toISOString());
      if (read + 1 >= PAGES_PER_CYCLE || !(desk.product === 'freshservice' || allSeen) || !budget.take())
        break;
      page++;
    }
    listed.sort(byUpdate);
    const fresh = listed.filter((t) => seen[t.id] !== t.updatedAt.toISOString());

    const groups = await this.#groupNames(id, desk, fresh, budget);
    const items: HelpdeskNewItem[] = [];
    const nextSeen: Record<string, string> = { ...seen };
    const unprocessed: DeskTicket[] = [];
    let problem: DeskProblem | null = null;
    for (const [i, ticket] of fresh.entries()) {
      if (problem || unprocessed.length || items.length >= EVENTS_PER_CYCLE) {
        unprocessed.push(ticket);
        continue;
      }
      try {
        // The first ticket gets every request it needs, borrowed when the minute's share is spent: a ticket left
        // unfinished comes first again next time, so this way each cycle gets past at least one.
        const found = await this.#ticketItems(
          id,
          desk,
          cursor,
          windowStart,
          triggers,
          groups,
          ticket,
          budget,
          i === 0,
        );
        // A ticket's items are signed together: one that doesn't fit after others waits, and comes first next time.
        if (items.length && items.length + found.items.length > EVENTS_PER_CYCLE) {
          unprocessed.push(ticket);
          continue;
        }
        items.push(...found.items);
        if (found.done) nextSeen[ticket.id] = ticket.updatedAt.toISOString();
        else unprocessed.push(ticket);
      } catch (err) {
        if (!(err instanceof DeskProblem)) throw err;
        // Gone since it was listed, or a ticket the help desk won't show (archived): nothing to sign for it, and no
        // reason to stop the others.
        if (err.code === 'not_found' || err.code === 'rejected')
          nextSeen[ticket.id] = ticket.updatedAt.toISOString();
        else {
          problem = err;
          unprocessed.push(ticket);
        }
      }
    }
    // Signed oldest first, whichever ticket they are on.
    items.sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt));

    // The cursor: past every ticket looked at, never past one that wasn't.
    const latest = (list: readonly DeskTicket[]) =>
      list.reduce((max, t) => (t.updatedAt > max ? t.updatedAt : max), since);
    let nextSince = since;
    const [first] = unprocessed;
    if (first) {
      // `unprocessed` keeps the list's order: the first is the earliest update.
      if (first.updatedAt > since) nextSince = first.updatedAt;
    } else if (complete) {
      // Everything was shown, also on the pages earlier cycles read (remembered as seen).
      for (const at of Object.values(nextSeen)) {
        const d = new Date(at);
        if (d > nextSince) nextSince = d;
      }
      const last = latest(listed);
      if (last > nextSince) nextSince = last;
    } else if (desk.product === 'freshdesk') {
      // Freshdesk lists by update, so whatever it hasn't shown yet came later.
      nextSince = latest(listed);
    }
    const nextPage =
      nextSince > since ? 1 : !complete && !unprocessed.length ? lastPage + 1 : Math.max(1, cursor.page);

    return { items, since: nextSince, page: nextPage, seen: trimSeen(nextSeen, nextSince), problem };
  }

  /**
   * The groups' names, read again (one request a workspace) when a fresh ticket has a group, or may have one the list
   * left out, in a workspace whose names are older than an hour.
   */
  async #groupNames(
    id: string,
    desk: Desk,
    fresh: readonly DeskTicket[],
    budget: Budget,
  ): Promise<Map<string, string>> {
    const kept = this.#groups.get(id) ?? new Map<string, { at: number; names: Map<string, string> }>();
    this.#groups.set(id, kept);
    const now = this.services.clock().getTime();
    const workspaces = new Set(fresh.filter((t) => t.groupId || t.partial).map((t) => t.workspaceId ?? ''));
    for (const workspace of workspaces) {
      const entry = kept.get(workspace);
      if (entry && now - entry.at < GROUPS_FRESH_MS) continue;
      if (!budget.take()) break;
      try {
        kept.set(workspace, { at: now, names: await desk.groups(workspace || null) });
      } catch (err) {
        if (err instanceof DeskProblem && err.code === 'rate_limited') throw err;
        // Without the names a group is said by its number; tried again in an hour.
        kept.set(workspace, { at: now, names: entry?.names ?? new Map() });
      }
    }
    // Group ids are the account's own: one map for every workspace.
    return new Map([...kept.values()].flatMap((e) => [...e.names]));
  }

  /** A ticket's new items: its creation, and its requester's answers. `done`: everything about it was read. */
  async #ticketItems(
    id: string,
    desk: Desk,
    cursor: HelpdeskCursor,
    windowStart: Date,
    triggers: readonly HelpdeskTrigger[],
    groups: ReadonlyMap<string, string>,
    listedTicket: DeskTicket,
    budget: Budget,
    first: boolean,
  ): Promise<{ items: HelpdeskNewItem[]; done: boolean }> {
    const listened = this.#listened.get(id);
    if (!listened) return { items: [], done: true };
    const baseline = cursor.baselineAt;
    let ticket = listedTicket;
    const facts = (event: HelpdeskTriggerEvent): HelpdeskTriggerFacts => ({
      kind: 'helpdesk',
      connectionId: id,
      event,
      priority: helpdeskPriority(ticket.priority),
      groupId: ticket.groupId,
      groupName: ticket.groupId ? (groups.get(ticket.groupId) ?? null) : null,
      ticketType: ticket.type,
    });
    // Whether a trigger listens; `unsure`: its group and type don't count, as the list may have left them out.
    const listens = (event: HelpdeskTriggerEvent, unsure = false) =>
      triggers.some((t) => {
        const { groupId: _id, groupName: _name, ticketType: _type, ...loose } = t;
        return t.event === event && helpdeskTriggerMatches(unsure ? loose : t, facts(event));
      });

    // A new ticket: made after the baseline, and within what this read covers (one made long ago and changed now isn't).
    // The requester's answers: only when something happened after the ticket was made, and the stats (when the help desk
    // gives them) say the requester answered within what this read covers.
    const answered = ticket.requesterRespondedAt;
    const created =
      ticket.createdAt > baseline &&
      ticket.createdAt >= windowStart &&
      listens('ticket_created', ticket.partial);
    const replied =
      !!ticket.requesterId &&
      listens('requester_replied', ticket.partial) &&
      (answered === undefined
        ? ticket.updatedAt.getTime() - ticket.createdAt.getTime() > CHANGED_AFTER_MS
        : answered !== null && answered >= windowStart && answered > baseline);
    if (!created && !replied) return { items: [], done: true };

    // The ticket itself, for what the list left out: a new ticket's text and who asked, and, from a list of every
    // workspace (which carries only the fields they all share), the group and type a trigger may filter on.
    const filters = triggers.some((t) => t.groupId || t.groupName || t.ticketType);
    if ((created && (ticket.description === null || !ticket.requesterName)) || (ticket.partial && filters)) {
      if (!budget.take(first)) return { items: [], done: false };
      const full = await desk.ticket(ticket.id);
      ticket = {
        ...ticket,
        description: full.description ?? ticket.description,
        requesterName: ticket.requesterName ?? full.requesterName,
        ...(ticket.partial ? { groupId: full.groupId, type: full.type, partial: false } : {}),
      };
    }
    const items: HelpdeskNewItem[] = [];
    const groupName = facts('ticket_created').groupName;
    const item = (event: HelpdeskTriggerEvent, key: string, text: string, at: Date): HelpdeskNewItem => ({
      key,
      event,
      ticketId: ticket.id,
      subject: clip(ticket.subject, HELPDESK_SUBJECT_MAX),
      requester: clip(ticket.requesterName ?? '', HELPDESK_NAME_MAX),
      priority: ticket.priority,
      status: ticket.status,
      ticketType: ticket.type ? clip(ticket.type, 200) : null,
      groupId: ticket.groupId,
      groupName: groupName ? clip(groupName, 200) : null,
      excerpt: clip(text.trim(), HELPDESK_EXCERPT_MAX),
      url: helpdeskTicketUrl(listened.row.baseUrl, ticket.id),
      happenedAt: at.toISOString(),
    });
    if (created && listens('ticket_created'))
      items.push(item('ticket_created', `created:${ticket.id}`, ticket.description ?? '', ticket.createdAt));
    if (!replied || !listens('requester_replied')) return { items, done: true };
    for (let page = 1; page <= CONVERSATION_PAGES; page++) {
      if (!budget.take(first)) return { items, done: false };
      const { conversations, more } = await desk.conversations(ticket.id, page);
      for (const c of conversations)
        if (
          !c.private &&
          c.userId === ticket.requesterId &&
          c.createdAt > baseline &&
          c.createdAt >= windowStart
        )
          items.push(item('requester_replied', `reply:${c.id}`, c.body, c.createdAt));
      if (!more) break;
    }
    return { items, done: true };
  }
}

/** The tickets remembered: those updated within the overlap before the cursor, the newest `SEEN_MAX`. */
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
