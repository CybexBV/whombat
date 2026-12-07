/**
 * The session event log: bounded, topic-indexed in-memory ring for realtime delivery and short-window resume.
 *
 * Cursors are opaque: `c1.<epoch>.<generation>.<id>`. Because the epoch is random per server start, cursors from
 * before a restart always receive `snapshot_required{restart}` — no durable Postgres log is needed across boots.
 * Non-ephemeral frames are appended synchronously in delivery order to the in-memory ring (bounded by count, age,
 * and estimated UTF-8 bytes); evictions advance `floor`, so a cursor behind retention gets
 * `snapshot_required{cursor_expired}`. Ephemeral frames (`typing`, `hosts.metrics`) are live-only with no cursor.
 *
 * Tracker erasures call `bus.erase(...)` to synchronously purge matching entries from the ring, active replay
 * buffers, and in-flight delivery queues so erased words can never be replayed.
 */
import { randomBytes } from 'node:crypto';
import { parseTopic, type RealtimeEvent, topics as topicBuilders } from '@whombat/core';
import { TunnelId } from '@whombat/home-api/v2';
import { WIRE_EFFICIENCY_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { knowsChannels } from '../channels/view';
import { canvases, conversations, principals, runs, sessionEvents } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { configuredAccountLocale } from '../i18n/locale';
import { eventForMember, memberActivityFacts } from '../members/approval-view';
import { isMemberRow } from '../members/session';
import { loadPrincipalRow, type PrincipalRow } from '../read/principals';
import type { BusErase, BusFrame } from '../realtime/bus';
import { fillFrame } from '../realtime/fill';
import { aboutChannel, authorizeTopic, memberMayReceive, personalize } from '../realtime/hub';
import type { Services } from '../services';

/** Live-only events that carry no cursor and are never stored in the replay ring. */
export const EPHEMERAL_EVENTS: ReadonlySet<string> = new Set(['typing', 'hosts.metrics']);

/** Default hard byte cap for the in-memory replay ring (16 MiB). */
export const DEFAULT_EVENT_LOG_MAX_BYTES = 16 * 1024 * 1024;

/** `@whombat/protocol` `SnapshotReason`. */
export type SnapshotReason = 'cursor_expired' | 'restart' | 'authz_changed' | 'overflow';
/** `@whombat/protocol` `TopicDenialReason`. */
export type TopicDenial = 'not_member' | 'forbidden' | 'not_found';

/** `/ws`'s reasons (`authorizeTopic`) as the protocol names them. */
export function denialOf(reason: string): TopicDenial {
  if (reason === 'other_burrow') return 'not_member';
  if (
    reason === 'unknown_run' ||
    reason === 'unknown_canvas' ||
    reason === 'bad_topic' ||
    reason === 'not_found'
  )
    return 'not_found';
  return 'forbidden';
}
/** Events waiting for one slow subscriber before it is dropped with `snapshot_required{overflow}`. */
export const MAX_PENDING_PER_SUBSCRIPTION = 1000;

export interface ParsedCursor {
  epoch: string;
  generation: number;
  id: number;
}

export function formatCursor(c: ParsedCursor): string {
  return `c1.${c.epoch}.${c.generation}.${c.id}`;
}

export function parseCursor(raw: string): ParsedCursor | null {
  const m = /^c1\.([A-Za-z0-9_-]{4,32})\.(\d{1,15})\.(\d{1,18})$/.exec(raw);
  if (!m) return null;
  return { epoch: m[1] as string, generation: Number(m[2]), id: Number(m[3]) };
}

/** Pure resume decision (unit-tested). */
export function resumeDecision(
  after: string | null,
  now: { epoch: string; generation: number; floor: number },
): { resume: number } | { snapshot: SnapshotReason } | { fresh: true } {
  if (after === null) return { fresh: true };
  const c = parseCursor(after);
  if (!c) return { snapshot: 'cursor_expired' };
  if (c.epoch !== now.epoch) return { snapshot: 'restart' };
  if (c.generation !== now.generation) return { snapshot: 'authz_changed' };
  if (c.id < now.floor) return { snapshot: 'cursor_expired' };
  return { resume: c.id };
}

/** One delivered event. Ephemeral events (typing, hosts.metrics) are live only and carry no cursor. */
export interface LogEvent {
  subscription: string;
  cursor: string | null;
  ephemeral: boolean;
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
  at: string;
}

export interface LogSubscriber {
  accountId: string;
  generation: number;
  /** The session protocol minor of the subscriber's app: one from before channels gets nothing about one. */
  protocolMinor?: number;
  /** The live session's id, used to authorize session-owned Home API 2 tunnel topics (`homebox:<tunnel>`). */
  sessionId?: string;
  send(event: LogEvent): void;
  /** The subscription fell too far behind and was dropped: answer `snapshot_required{overflow}`. */
  overflow(subscription: string, cursor: string): void;
}

interface Row {
  id: number | null;
  topic: string;
  event: RealtimeEvent;
  eventId: string | null;
  at: string;
  erased?: boolean;
}

interface RingEntry extends Row {
  id: number;
  createdAtMs: number;
  bytes: number;
  erased: boolean;
}

interface Subscription {
  id: string;
  subscriber: LogSubscriber;
  /** topic → the account's person principal in that topic's burrow */
  topics: Map<string, { principal: PrincipalRow }>;
  /** Live rows that arrived while the replay ran. */
  buffer: Row[] | null;
  /** Rows currently queued or awaiting async enrichment on this subscription (closes eviction-before-erasure races). */
  inFlight: Set<Row>;
  lastId: number;
  closed: boolean;
  chain: Promise<void>;
  pending: number;
}

export type SubscribeResult = {
  cursor: string;
  denied: { topic: string; reason: TopicDenial }[];
  /** Set: nothing was subscribed; refetch snapshots, then subscribe `after: cursor`. */
  snapshotRequired: SnapshotReason | null;
  close(): void;
};

function estimateBytes(topic: string, event: RealtimeEvent): number {
  try {
    return topic.length + Buffer.byteLength(JSON.stringify(event), 'utf8') + 64;
  } catch {
    return 512;
  }
}

function matchesErase(
  row: Row,
  spec: BusErase,
  burrowTopic: string,
  convTopics: ReadonlySet<string>,
  homeboxTopic: string | null,
): boolean {
  if (homeboxTopic && row.topic === homeboxTopic) {
    return true;
  }
  if (spec.runIds?.length && row.topic === burrowTopic && row.event.type === 'automation.run.updated') {
    const runId = (row.event as { run?: { id?: string } }).run?.id;
    if (runId && spec.runIds.includes(runId)) return true;
  }
  if (spec.messageIds?.length && convTopics.has(row.topic)) {
    const msgId = (row.event as { message?: { id?: string } }).message?.id;
    if (msgId && spec.messageIds.includes(msgId)) return true;
  }
  return false;
}

export class SessionEventLog {
  readonly epoch = randomBytes(6).toString('base64url');
  /** A cursor below this can't resume (rows after it were pruned, or predate this process's epoch). */
  private floor = 0;
  private head = 0;
  private ring: (RingEntry | undefined)[] = [];
  private ringStart = 0;
  private ringBytes = 0;
  private readonly byTopic = new Map<string, RingEntry[]>();
  /** Ids erased via GDPR tracker erasure; prevents in-flight deliveries from emitting erased words. */
  private readonly erasedIds = new Set<number>();
  private readonly topicSubscribers = new Map<string, number>();
  private readonly legacyTopicSubscribers = new Map<string, number>();
  private readonly subs = new Set<Subscription>();
  private readonly off: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private tunnelOwnerCheck: ((tunnelId: string, sessionId: string | undefined) => boolean) | null = null;

  constructor(
    private readonly services: Services,
    private readonly options: { maxAgeMs: number; maxCount: number; maxBytes?: number; sweepMs?: number },
  ) {}

  /** Registers who checks ownership of Home API 2 sealed tunnel topics (`homebox:<tunnel>`). */
  setTunnelOwnerCheck(check: (tunnelId: string, sessionId: string | undefined) => boolean): void {
    this.tunnelOwnerCheck = check;
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.head = 0;
    this.floor = 0;
    this.off.push(this.services.bus.onFrame((frame) => this.onFrame(frame)));
    this.off.push(this.services.bus.onErase((spec) => this.erase(spec)));
    this.off.push(
      this.services.bus.registerSubscriberCheck((topic) => (this.topicSubscribers.get(topic) ?? 0) > 0),
    );
    this.off.push(
      this.services.bus.registerLegacySubscriberCheck(
        (topic) => (this.legacyTopicSubscribers.get(topic) ?? 0) > 0,
      ),
    );
    const every = this.options.sweepMs ?? 60_000;
    this.timer = setInterval(() => {
      this.sweep().catch((err) => this.services.log.warn({ err: String(err) }, 'session event sweep failed'));
    }, every);
    this.timer.unref?.();
    // One-time cleanup of any rows left in the retired Postgres `session_events` table from an earlier release.
    void dbWrite(this.services.db, (w) => w.delete(sessionEvents)).catch(() => undefined);
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const sub of [...this.subs]) this.closeSubscription(sub);
    this.ring = [];
    this.ringStart = 0;
    this.ringBytes = 0;
    this.byTopic.clear();
    this.erasedIds.clear();
    this.topicSubscribers.clear();
    this.legacyTopicSubscribers.clear();
  }

  /** Resolves once every frame published so far has been handed to subscribers. */
  flushed(): Promise<void> {
    return Promise.all([...this.subs].map((s) => s.chain)).then(() => undefined);
  }

  get currentFloor(): number {
    return this.floor;
  }

  cursor(generation: number, id = this.head): string {
    return formatCursor({ epoch: this.epoch, generation, id });
  }

  /** Synchronously purges matching frames from the replay ring, topic index, and active subscriber buffers. */
  erase(spec: BusErase): number {
    const burrowTopic = topicBuilders.burrow(spec.burrowId);
    const convTopics = new Set((spec.rooms ?? []).map((r) => topicBuilders.conversation(r)));
    const homeboxTopic = spec.homebox ? topicBuilders.homebox(spec.burrowId) : null;
    let removed = 0;
    const targetTopics = new Set<string>([
      ...(spec.runIds?.length ? [burrowTopic] : []),
      ...(spec.messageIds?.length ? convTopics : []),
      ...(homeboxTopic ? [homeboxTopic] : []),
    ]);
    for (const topic of targetTopics) {
      const list = this.byTopic.get(topic);
      if (!list?.length) continue;
      const kept: RingEntry[] = [];
      for (const entry of list) {
        if (!entry.erased && matchesErase(entry, spec, burrowTopic, convTopics, homeboxTopic)) {
          entry.erased = true;
          entry.event = { type: 'erased' } as unknown as RealtimeEvent;
          this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
          this.erasedIds.add(entry.id);
          removed += 1;
        } else if (!entry.erased) {
          kept.push(entry);
        }
      }
      if (kept.length) this.byTopic.set(topic, kept);
      else this.byTopic.delete(topic);
    }
    for (const sub of this.subs) {
      if (sub.buffer?.length) {
        sub.buffer = sub.buffer.filter((r) => !matchesErase(r, spec, burrowTopic, convTopics, homeboxTopic));
      }
      for (const row of sub.inFlight) {
        if (!row.erased && matchesErase(row, spec, burrowTopic, convTopics, homeboxTopic)) {
          row.erased = true;
          row.event = { type: 'erased' } as unknown as RealtimeEvent;
          if (row.id !== null) this.erasedIds.add(row.id);
          removed += 1;
        }
      }
    }
    // Keep erasedIds bounded once evicted below floor.
    if (this.erasedIds.size > 10_000) {
      for (const id of this.erasedIds) if (id <= this.floor) this.erasedIds.delete(id);
    }
    return removed;
  }

  private onFrame(frame: BusFrame): void {
    const isTunnelFrame = frame.event.type === 'homeBox.message' && frame.topic.startsWith('homebox:tn_');
    if (EPHEMERAL_EVENTS.has(frame.event.type) || isTunnelFrame) {
      this.deliverAll({ id: null, ...frameRow(frame) });
      return;
    }
    const id = ++this.head;
    const bytes = estimateBytes(frame.topic, frame.event);
    const entry: RingEntry = {
      id,
      ...frameRow(frame),
      createdAtMs: this.services.clock().getTime(),
      bytes,
      erased: false,
    };
    this.ring.push(entry);
    this.ringBytes += bytes;
    let bucket = this.byTopic.get(frame.topic);
    if (!bucket) {
      bucket = [];
      this.byTopic.set(frame.topic, bucket);
    }
    bucket.push(entry);
    this.enforceLimits();
    this.deliverAll(entry);
  }

  private enforceLimits(): void {
    const maxCount = Math.max(1, this.options.maxCount);
    const maxBytes = this.options.maxBytes ?? DEFAULT_EVENT_LOG_MAX_BYTES;
    let topEvicted = 0;
    while (
      this.ringStart < this.ring.length &&
      (this.ring.length - this.ringStart > maxCount || this.ringBytes > maxBytes)
    ) {
      const idx = this.ringStart++;
      const entry = this.ring[idx];
      this.ring[idx] = undefined;
      if (!entry) continue;
      topEvicted = Math.max(topEvicted, entry.id);
      if (!entry.erased) {
        this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
        this.removeFromTopic(entry);
      }
      this.erasedIds.delete(entry.id);
    }
    if (topEvicted > 0) this.floor = Math.max(this.floor, topEvicted);
    this.compactRingIfNeeded();
  }

  private removeFromTopic(entry: RingEntry): void {
    const list = this.byTopic.get(entry.topic);
    if (!list?.length) return;
    if (list[0] === entry) {
      list.shift();
    } else {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
    }
    if (list.length === 0) this.byTopic.delete(entry.topic);
  }

  private compactRingIfNeeded(): void {
    if (this.ringStart > 1024 && this.ringStart * 2 >= this.ring.length) {
      this.ring = this.ring.slice(this.ringStart);
      this.ringStart = 0;
    }
  }

  private deliverAll(row: Row): void {
    for (const sub of this.subs) {
      if (sub.closed || !sub.topics.has(row.topic)) continue;
      if (sub.buffer) {
        if (sub.buffer.length >= MAX_PENDING_PER_SUBSCRIPTION) this.overflow(sub);
        else sub.buffer.push(row);
        continue;
      }
      this.enqueue(sub, row);
    }
  }

  private trackTopics(sub: Subscription, delta: 1 | -1): void {
    const legacy = (sub.subscriber.protocolMinor ?? 0) < WIRE_EFFICIENCY_MINOR;
    for (const topic of sub.topics.keys()) {
      const next = (this.topicSubscribers.get(topic) ?? 0) + delta;
      if (next <= 0) this.topicSubscribers.delete(topic);
      else this.topicSubscribers.set(topic, next);
      if (legacy) {
        const nextLegacy = (this.legacyTopicSubscribers.get(topic) ?? 0) + delta;
        if (nextLegacy <= 0) this.legacyTopicSubscribers.delete(topic);
        else this.legacyTopicSubscribers.set(topic, nextLegacy);
      }
    }
  }

  private closeSubscription(sub: Subscription): void {
    if (sub.closed) return;
    sub.closed = true;
    sub.buffer = null;
    if (this.subs.delete(sub)) this.trackTopics(sub, -1);
  }

  private overflow(sub: Subscription): void {
    if (sub.closed) return;
    this.closeSubscription(sub);
    sub.subscriber.overflow(sub.id, this.cursor(sub.subscriber.generation));
  }

  private enqueue(sub: Subscription, row: Row): void {
    if (sub.closed) return;
    if (sub.pending >= MAX_PENDING_PER_SUBSCRIPTION) {
      this.overflow(sub);
      return;
    }
    sub.pending += 1;
    sub.inFlight.add(row);
    sub.chain = sub.chain
      .then(() => this.deliver(sub, row))
      .catch((err) => {
        this.services.log.warn({ err: String(err) }, 'session event delivery failed');
        // A later cursor would conceal the missed event. Refetch before following any more.
        this.overflow(sub);
      })
      .finally(() => {
        sub.inFlight.delete(row);
        sub.pending -= 1;
      });
  }

  private isRowErased(row: Row): boolean {
    if (row.erased) return true;
    return row.id !== null && this.erasedIds.has(row.id);
  }

  private async deliver(sub: Subscription, row: Row): Promise<void> {
    if (sub.closed) return;
    if (this.isRowErased(row)) return;
    const t = sub.topics.get(row.topic);
    if (!t) return;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return;
      sub.lastId = row.id;
    }
    const viewer = t.principal.id;
    const rawEvent = row.event;
    // A member gets only what is about channels, checked again now: a channel archived since the subscribe is dropped.
    if (
      isMemberRow(t.principal) &&
      !(await memberMayReceive(this.services, t.principal, row.topic, rawEvent))
    )
      return;
    if (this.isRowErased(row)) return;
    if (
      !knowsChannels(sub.subscriber.protocolMinor) &&
      (await aboutChannel(this.services, row.topic, rawEvent))
    )
      return;
    if (this.isRowErased(row)) return;
    const filled = await fillFrame(this.services.db, rawEvent, viewer);
    if (this.isRowErased(row)) return;
    // A member sees an approval card's state, not what it would run, nor the words it was posted with.
    // Their activity rows are worded again from how the work went, never from what it worked on.
    const event = isMemberRow(t.principal)
      ? eventForMember(
          filled,
          await memberLocale(this.services, t.principal, filled),
          await memberActivityFacts(this.services.db, filled),
        )
      : filled;
    // Enrichment can wait on a read while the replay overflows, closes, or erases the row.
    if (sub.closed || !sub.topics.has(row.topic)) return;
    if (this.isRowErased(row)) return;
    sub.subscriber.send({
      subscription: sub.id,
      cursor: row.id === null ? null : this.cursor(sub.subscriber.generation, row.id),
      ephemeral: row.id === null,
      topic: row.topic,
      event: personalize(event, viewer),
      eventId: row.eventId,
      at: row.at,
    });
  }

  private collectReplay(topics: Iterable<string>, afterId: number): RingEntry[] {
    const out: RingEntry[] = [];
    for (const topic of topics) {
      const list = this.byTopic.get(topic);
      if (!list?.length) continue;
      // Binary search for the first entry with id > afterId.
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((list[mid] as RingEntry).id <= afterId) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < list.length; i++) {
        const entry = list[i] as RingEntry;
        if (!entry.erased) out.push(entry);
      }
    }
    if (out.length > 1) out.sort((a, b) => a.id - b.id);
    return out;
  }

  /** `subscribe{topics, after}` for an enrolled account. */
  async subscribe(
    subscriber: LogSubscriber,
    input: { id: string; topics: readonly string[]; after: string | null },
  ): Promise<SubscribeResult> {
    const nothing = () => {};
    const decision = resumeDecision(input.after, {
      epoch: this.epoch,
      generation: subscriber.generation,
      floor: this.floor,
    });
    if ('snapshot' in decision)
      return {
        cursor: this.cursor(subscriber.generation),
        denied: [],
        snapshotRequired: decision.snapshot,
        close: nothing,
      };
    const topics = new Map<string, { principal: PrincipalRow }>();
    const denied: { topic: string; reason: TopicDenial }[] = [];
    for (const topic of new Set(input.topics)) {
      const parsedTopic = parseTopic(topic);
      // Whombat House is gone: an older app may still ask for its topic and hears it isn't there, nothing more.
      if (parsedTopic?.kind === 'house') {
        denied.push({ topic, reason: 'not_found' });
        continue;
      }
      // Home API 2 sealed tunnel topic (`homebox:<tunnel>`): only the session that opened the tunnel may follow it.
      if (parsedTopic?.kind === 'homebox') {
        if (
          !TunnelId.safeParse(parsedTopic.id).success ||
          !this.tunnelOwnerCheck?.(parsedTopic.id, subscriber.sessionId)
        ) {
          denied.push({ topic, reason: 'not_found' });
          continue;
        }
        const [person] = await this.services.db
          .select()
          .from(principals)
          .where(and(eq(principals.accountId, subscriber.accountId), eq(principals.kind, 'person')));
        if (!person) {
          denied.push({ topic, reason: 'not_member' });
          continue;
        }
        topics.set(topic, { principal: person as PrincipalRow });
        continue;
      }
      const found = await this.principalFor(subscriber.accountId, topic);
      if (!found.principal) {
        denied.push({ topic, reason: found.reason });
        continue;
      }
      const principal = found.principal;
      const authz = await authorizeTopic(this.services, { principal, burrowId: principal.burrowId }, topic);
      if (authz.ok) topics.set(topic, { principal });
      else denied.push({ topic, reason: denialOf(authz.reason) });
    }
    const sub: Subscription = {
      id: input.id,
      subscriber,
      topics,
      buffer: [],
      inFlight: new Set(),
      lastId: 0,
      closed: false,
      chain: Promise.resolve(),
      pending: 0,
    };
    // Registered before reading, so nothing published while replay awaits enrichment is missed.
    this.subs.add(sub);
    this.trackTopics(sub, 1);
    try {
      const from = 'resume' in decision ? decision.resume : this.head;
      sub.lastId = from;
      let snapshotRequired: SnapshotReason | null = null;
      if ('resume' in decision && topics.size) {
        const rows = this.collectReplay(topics.keys(), from);
        for (const r of rows) sub.inFlight.add(r);
        try {
          for (const r of rows) {
            if (sub.closed) break;
            if (!r.erased) await this.deliver(sub, r);
            sub.inFlight.delete(r);
          }
        } finally {
          for (const r of rows) sub.inFlight.delete(r);
        }
        // Rows the retention sweep removed while we replayed would be a silent gap: say so instead.
        if (from < this.floor) snapshotRequired = 'cursor_expired';
      }
      if (sub.closed) snapshotRequired = 'overflow';
      if (snapshotRequired) {
        this.closeSubscription(sub);
        return { cursor: this.cursor(subscriber.generation), denied, snapshotRequired, close: nothing };
      }
      const buffered = sub.buffer ?? [];
      sub.buffer = null;
      for (const row of buffered) this.enqueue(sub, row);
      return {
        cursor: this.cursor(subscriber.generation, Math.max(sub.lastId, from)),
        denied,
        snapshotRequired: null,
        close: () => this.closeSubscription(sub),
      };
    } catch (err) {
      // A replay that fails never hands its caller a close function.
      this.closeSubscription(sub);
      throw err;
    }
  }

  /** The account's person principal in the burrow a topic belongs to. */
  private async principalFor(
    accountId: string,
    topic: string,
  ): Promise<{ principal: PrincipalRow; reason?: never } | { principal: null; reason: TopicDenial }> {
    const parsed = parseTopic(topic);
    if (!parsed) return { principal: null, reason: 'not_found' };
    const db = this.services.db;
    let burrowId: string | null = null;
    switch (parsed.kind) {
      // The servers' and Home box's topics are named by their burrow, like the burrow's own.
      case 'burrow':
      case 'hosts':
      case 'hosts-metrics':
      case 'homebox':
        burrowId = parsed.id;
        break;
      case 'me': {
        const row = await loadPrincipalRow(db, parsed.id);
        if (!row) return { principal: null, reason: 'not_found' };
        if (row.accountId !== accountId) return { principal: null, reason: 'forbidden' };
        burrowId = row.burrowId;
        break;
      }
      case 'conv': {
        const [row] = await db
          .select({ b: conversations.burrowId })
          .from(conversations)
          .where(eq(conversations.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
      case 'run': {
        const [row] = await db.select({ b: runs.burrowId }).from(runs).where(eq(runs.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
      case 'canvas': {
        const [row] = await db
          .select({ b: canvases.burrowId })
          .from(canvases)
          .where(eq(canvases.id, parsed.id));
        burrowId = row?.b ?? null;
        break;
      }
    }
    if (!burrowId) return { principal: null, reason: 'not_found' };
    const [person] = await db
      .select()
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, burrowId),
          eq(principals.accountId, accountId),
          eq(principals.kind, 'person'),
        ),
      );
    return person ? { principal: person as PrincipalRow } : { principal: null, reason: 'not_member' };
  }

  /** Retention: entries older than `maxAgeMs`, beyond `maxCount`, or above `maxBytes` go; `floor` moves past them. */
  async sweep(now = this.services.clock()): Promise<number> {
    const cutoffMs = now.getTime() - this.options.maxAgeMs;
    const maxCount = Math.max(1, this.options.maxCount);
    const maxBytes = this.options.maxBytes ?? DEFAULT_EVENT_LOG_MAX_BYTES;
    let removed = 0;
    let top = 0;
    while (this.ringStart < this.ring.length) {
      const entry = this.ring[this.ringStart];
      if (!entry) {
        this.ringStart += 1;
        continue;
      }
      const tooOld = entry.createdAtMs <= cutoffMs;
      const tooMany = this.ring.length - this.ringStart > maxCount;
      const tooBig = this.ringBytes > maxBytes;
      if (!tooOld && !tooMany && !tooBig) break;
      this.ring[this.ringStart] = undefined;
      this.ringStart += 1;
      removed += 1;
      top = Math.max(top, entry.id);
      if (!entry.erased) {
        this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
        this.removeFromTopic(entry);
      }
      this.erasedIds.delete(entry.id);
    }
    if (removed > 0) this.floor = Math.max(this.floor, top);
    this.compactRingIfNeeded();
    return removed;
  }
}

/** A member's language, read only for a frame whose message carries an approval card: its words are said again. */
async function memberLocale(
  services: Services,
  principal: PrincipalRow,
  event: RealtimeEvent,
): Promise<string | null> {
  if (event.type !== 'message.created' && event.type !== 'message.updated') return null;
  const { card, earlierCard } = event.message;
  if (card?.kind !== 'approval' && earlierCard?.kind !== 'approval') return null;
  return principal.accountId ? configuredAccountLocale(services, principal.accountId) : null;
}

function frameRow(frame: BusFrame): Omit<Row, 'id'> {
  return {
    topic: frame.topic,
    event: frame.event,
    eventId: frame.eventId,
    at: frame.at,
  };
}
