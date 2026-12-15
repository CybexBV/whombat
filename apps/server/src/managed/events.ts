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

const MIN_RING_CAPACITY = 32;

function nextPowerOfTwo(n: number): number {
  let cap = MIN_RING_CAPACITY;
  while (cap < n) cap <<= 1;
  return cap;
}

/**
 * Flat power-of-two circular queue with amortized O(1) push/shift, hysteresis shrinking after bursts,
 * and contiguous segment iteration so full replays avoid per-element index masking.
 */
export class RingBuffer<T> {
  private buf: (T | undefined)[];
  private mask: number;
  private head = 0;
  private count = 0;

  constructor(initialCapacity = MIN_RING_CAPACITY) {
    const cap = nextPowerOfTwo(initialCapacity);
    this.buf = new Array<T | undefined>(cap);
    this.mask = cap - 1;
  }

  static fromArray<T>(items: readonly T[]): RingBuffer<T> {
    const ring = new RingBuffer<T>(items.length);
    for (let i = 0; i < items.length; i += 1) ring.buf[i] = items[i];
    ring.count = items.length;
    return ring;
  }

  get length(): number {
    return this.count;
  }

  /** Current backing-array slot count (used by retention/memory tests). */
  get capacity(): number {
    return this.buf.length;
  }

  peek(): T | undefined {
    return this.count > 0 ? this.buf[this.head] : undefined;
  }

  at(index: number): T {
    return this.buf[(this.head + index) & this.mask] as T;
  }

  push(item: T): void {
    if (this.count === this.buf.length) this.resize(this.buf.length << 1);
    this.buf[(this.head + this.count) & this.mask] = item;
    this.count += 1;
  }

  shift(): T | undefined {
    if (this.count === 0) return undefined;
    const item = this.buf[this.head];
    this.buf[this.head] = undefined;
    this.head = (this.head + 1) & this.mask;
    this.count -= 1;
    this.maybeShrink();
    return item;
  }

  delete(target: T): boolean {
    for (let i = 0; i < this.count; i += 1) {
      if (this.buf[(this.head + i) & this.mask] !== target) continue;
      for (let j = i; j + 1 < this.count; j += 1) {
        this.buf[(this.head + j) & this.mask] = this.buf[(this.head + j + 1) & this.mask];
      }
      this.count -= 1;
      this.buf[(this.head + this.count) & this.mask] = undefined;
      this.maybeShrink();
      return true;
    }
    return false;
  }

  /** Appends entries starting at logical index `startIndex` that satisfy `keep`, returning whether any were added. */
  appendMatchingFrom(startIndex: number, out: T[], keep: (item: T) => boolean): boolean {
    const remaining = this.count - startIndex;
    if (remaining <= 0) return false;
    const buf = this.buf;
    const start = (this.head + startIndex) & this.mask;
    const firstLen = Math.min(remaining, buf.length - start);
    let added = false;
    for (let i = start, end = start + firstLen; i < end; i += 1) {
      const item = buf[i] as T;
      if (keep(item)) {
        out.push(item);
        added = true;
      }
    }
    const rest = remaining - firstLen;
    for (let i = 0; i < rest; i += 1) {
      const item = buf[i] as T;
      if (keep(item)) {
        out.push(item);
        added = true;
      }
    }
    return added;
  }

  clear(): void {
    this.buf = new Array<T | undefined>(MIN_RING_CAPACITY);
    this.mask = MIN_RING_CAPACITY - 1;
    this.head = 0;
    this.count = 0;
  }

  private maybeShrink(): void {
    if (this.buf.length > MIN_RING_CAPACITY && this.count * 4 <= this.buf.length) {
      this.resize(this.buf.length >>> 1);
    }
  }

  private resize(newCap: number): void {
    const next = new Array<T | undefined>(newCap);
    const firstLen = Math.min(this.count, this.buf.length - this.head);
    for (let i = 0; i < firstLen; i += 1) next[i] = this.buf[this.head + i];
    const rest = this.count - firstLen;
    for (let i = 0; i < rest; i += 1) next[firstLen + i] = this.buf[i];
    this.buf = next;
    this.head = 0;
    this.mask = newCap - 1;
  }
}

const isNotErased = (entry: RingEntry): boolean => !entry.erased;

function quotedJsonByteLength(s: string): number {
  const len = s.length;
  let extra = 2;
  for (let i = 0; i < len; i += 1) {
    const c = s.charCodeAt(i);
    if (c >= 0x20 && c < 0x80) {
      if (c === 34 || c === 92) extra += 1;
      continue;
    }
    if (c < 0x20) {
      extra += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 1 : 5;
      continue;
    }
    if (c < 0x800) {
      extra += 1;
      continue;
    }
    if (c >= 0xd800 && c <= 0xdfff) {
      const next = s.charCodeAt(i + 1);
      if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        // Surrogate pair: 2 UTF-16 code units encode to 4 UTF-8 bytes (+2).
        extra += 2;
        i += 1;
      } else {
        // Lone surrogate: JSON.stringify escapes to \uXXXX (6 ASCII bytes vs 1 code unit, +5).
        extra += 5;
      }
      continue;
    }
    // BMP >= 0x800: 1 UTF-16 code unit encodes to 3 UTF-8 bytes (+2).
    extra += 2;
  }
  return len + extra;
}

/** Exact UTF-8 byte length of `JSON.stringify(value)` without allocating the serialized string. */
export function jsonByteLength(value: unknown, depth = 0): number {
  if (value === null) return 4;
  const kind = typeof value;
  if (kind === 'string') return quotedJsonByteLength(value as string);
  if (kind === 'boolean') return value ? 4 : 5;
  if (kind === 'number') return Number.isFinite(value as number) ? String(value).length : 4;
  if (kind === 'bigint') throw new TypeError('Do not know how to serialize a BigInt');
  if (kind !== 'object') return 4;
  if (depth > 128 || typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 4 : Buffer.byteLength(serialized, 'utf8');
  }
  if (Array.isArray(value)) {
    let n = 2;
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      if (
        item !== null &&
        typeof item === 'object' &&
        typeof (item as { toJSON?: unknown }).toJSON === 'function'
      ) {
        return Buffer.byteLength(JSON.stringify(value), 'utf8');
      }
      if (i > 0) n += 1;
      n += jsonByteLength(item, depth + 1);
    }
    return n;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  let n = 2;
  let first = true;
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i] as string;
    const v = obj[k];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    if (v !== null && typeof v === 'object' && typeof (v as { toJSON?: unknown }).toJSON === 'function') {
      const pair = JSON.stringify({ [k]: v });
      if (pair.length > 2) {
        if (!first) n += 1;
        first = false;
        n += Buffer.byteLength(pair, 'utf8') - 2;
      }
      continue;
    }
    if (!first) n += 1;
    first = false;
    n += quotedJsonByteLength(k) + 1 + jsonByteLength(v, depth + 1);
  }
  return n;
}

function estimateBytes(topic: string, event: RealtimeEvent): number {
  if (event === undefined || typeof event === 'function' || typeof event === 'symbol') return 512;
  try {
    if (
      event !== null &&
      typeof event === 'object' &&
      typeof (event as { toJSON?: unknown }).toJSON === 'function'
    ) {
      return topic.length + Buffer.byteLength(JSON.stringify(event), 'utf8') + 64;
    }
    return topic.length + jsonByteLength(event) + 64;
  } catch {
    return 512;
  }
}

function matchesErase(
  row: Row,
  spec: BusErase,
  burrowTopic: string,
  convTopics: ReadonlySet<string>,
): boolean {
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
  private readonly ring = new RingBuffer<RingEntry>();
  private ringBytes = 0;
  private readonly byTopic = new Map<string, RingBuffer<RingEntry>>();
  /** Deduplicates concurrent `fillFrame` calls for the exact same `(row, viewer)` only while in flight. */
  private readonly inflightFills = new WeakMap<Row, Map<string, Promise<RealtimeEvent>>>();
  /** Ids erased via GDPR tracker erasure; prevents in-flight deliveries from emitting erased words. */
  private readonly erasedIds = new Set<number>();
  private readonly topicSubscribers = new Map<string, number>();
  private readonly legacyTopicSubscribers = new Map<string, number>();
  private readonly subs = new Set<Subscription>();
  private readonly off: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;
  private started = false;

  constructor(
    private readonly services: Services,
    private readonly options: { maxAgeMs: number; maxCount: number; maxBytes?: number; sweepMs?: number },
  ) {}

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
    this.ring.clear();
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
    let removed = 0;
    const targetTopics = new Set<string>([
      ...(spec.runIds?.length ? [burrowTopic] : []),
      ...(spec.messageIds?.length ? convTopics : []),
    ]);
    for (const topic of targetTopics) {
      const list = this.byTopic.get(topic);
      if (!list?.length) continue;
      const kept: RingEntry[] = [];
      let bucketRemoved = 0;
      for (let i = 0; i < list.length; i += 1) {
        const entry = list.at(i);
        if (!entry.erased && matchesErase(entry, spec, burrowTopic, convTopics)) {
          entry.erased = true;
          entry.event = { type: 'erased' } as unknown as RealtimeEvent;
          this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
          this.erasedIds.add(entry.id);
          removed += 1;
          bucketRemoved += 1;
        } else if (!entry.erased) {
          kept.push(entry);
        } else {
          bucketRemoved += 1;
        }
      }
      if (bucketRemoved > 0) {
        if (kept.length) this.byTopic.set(topic, RingBuffer.fromArray(kept));
        else this.byTopic.delete(topic);
      }
    }
    for (const sub of this.subs) {
      if (sub.buffer?.length) {
        sub.buffer = sub.buffer.filter((r) => !matchesErase(r, spec, burrowTopic, convTopics));
      }
      for (const row of sub.inFlight) {
        if (!row.erased && matchesErase(row, spec, burrowTopic, convTopics)) {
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
    if (EPHEMERAL_EVENTS.has(frame.event.type)) {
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
      bucket = new RingBuffer<RingEntry>();
      this.byTopic.set(frame.topic, bucket);
    }
    bucket.push(entry);
    this.prune(Number.NEGATIVE_INFINITY);
    this.deliverAll(entry);
  }

  private prune(cutoffMs: number): number {
    const maxCount = Math.max(1, this.options.maxCount);
    const maxBytes = this.options.maxBytes ?? DEFAULT_EVENT_LOG_MAX_BYTES;
    let removed = 0;
    let topEvicted = 0;
    while (this.ring.length > 0) {
      const entry = this.ring.peek() as RingEntry;
      if (entry.createdAtMs > cutoffMs && this.ring.length <= maxCount && this.ringBytes <= maxBytes) break;
      this.ring.shift();
      removed += 1;
      if (entry.id > topEvicted) topEvicted = entry.id;
      if (!entry.erased) {
        this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
        this.removeFromTopic(entry);
      }
      this.erasedIds.delete(entry.id);
    }
    if (topEvicted > 0) this.floor = Math.max(this.floor, topEvicted);
    return removed;
  }

  private removeFromTopic(entry: RingEntry): void {
    const list = this.byTopic.get(entry.topic);
    if (!list?.length) return;
    if (list.peek() === entry) list.shift();
    else list.delete(entry);
    if (list.length === 0) this.byTopic.delete(entry.topic);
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
    sub.inFlight.clear();
    sub.pending = 0;
    if (this.subs.delete(sub)) this.trackTopics(sub, -1);
  }

  private overflow(sub: Subscription): void {
    if (sub.closed) return;
    this.closeSubscription(sub);
    sub.subscriber.overflow(sub.id, this.cursor(sub.subscriber.generation));
  }

  /** Fast path for `run.log` inside the deferred drain task: never needs frame enrichment or personalization. */
  private tryDeliverRunLog(sub: Subscription, row: Row): boolean {
    if (row.event.type !== 'run.log') return false;
    const t = sub.topics.get(row.topic);
    if (!t) return true;
    if (isMemberRow(t.principal) || !knowsChannels(sub.subscriber.protocolMinor)) return false;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return true;
      sub.lastId = row.id;
    }
    sub.subscriber.send({
      subscription: sub.id,
      cursor: row.id === null ? null : this.cursor(sub.subscriber.generation, row.id),
      ephemeral: row.id === null,
      topic: row.topic,
      event: row.event,
      eventId: row.eventId,
      at: row.at,
    });
    return true;
  }

  private fillEvent(row: Row, rawEvent: RealtimeEvent, viewer: string): Promise<RealtimeEvent> {
    if ((this.topicSubscribers.get(row.topic) ?? 0) <= 1) {
      return fillFrame(this.services.db, rawEvent, viewer);
    }
    let byViewer = this.inflightFills.get(row);
    if (!byViewer) {
      byViewer = new Map();
      this.inflightFills.set(row, byViewer);
    }
    const existing = byViewer.get(viewer);
    if (existing) return existing;
    const map = byViewer;
    let pending: Promise<RealtimeEvent>;
    try {
      pending = fillFrame(this.services.db, rawEvent, viewer);
    } catch (err) {
      if (map.size === 0) this.inflightFills.delete(row);
      return Promise.reject(err);
    }
    const work = pending.finally(() => {
      if (map.get(viewer) === work) map.delete(viewer);
      if (map.size === 0 && this.inflightFills.get(row) === map) this.inflightFills.delete(row);
    });
    map.set(viewer, work);
    return work;
  }

  // Drain each subscriber's ordered `inFlight` set in one task instead of allocating a promise chain per frame.
  // Items published while draining append to the set and are visited strictly in insertion order.
  private enqueue(sub: Subscription, row: Row): void {
    if (sub.closed) return;
    if (sub.pending >= MAX_PENDING_PER_SUBSCRIPTION) {
      this.overflow(sub);
      return;
    }
    if (sub.inFlight.has(row)) return;
    sub.inFlight.add(row);
    sub.pending += 1;
    if (sub.pending > 1) return;
    sub.chain = Promise.resolve().then(async () => {
      try {
        for (const item of sub.inFlight) {
          if (sub.closed) break;
          if (!this.isRowErased(item)) {
            try {
              if (!this.tryDeliverRunLog(sub, item)) await this.deliver(sub, item);
            } catch (err) {
              this.services.log.warn({ err: String(err) }, 'session event delivery failed');
              // A later cursor would conceal the missed event. Refetch before following any more.
              this.overflow(sub);
            }
          }
          if (sub.inFlight.delete(item)) sub.pending -= 1;
        }
      } finally {
        if (sub.closed) {
          sub.inFlight.clear();
          sub.pending = 0;
        }
      }
    });
  }

  private isRowErased(row: Row): boolean {
    if (row.erased) return true;
    return row.id !== null && this.erasedIds.has(row.id);
  }

  private async deliver(sub: Subscription, row: Row): Promise<void> {
    const stale = (): boolean => sub.closed || this.isRowErased(row) || !sub.topics.has(row.topic);
    const t = sub.topics.get(row.topic);
    if (!t || stale()) return;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return;
      sub.lastId = row.id;
    }
    const viewer = t.principal.id;
    const rawEvent = row.event;
    const member = isMemberRow(t.principal);
    // A member gets only what is about channels, checked again now: a channel archived since the subscribe is dropped.
    if (member && !(await memberMayReceive(this.services, t.principal, row.topic, rawEvent))) return;
    if (stale()) return;
    if (
      !knowsChannels(sub.subscriber.protocolMinor) &&
      (await aboutChannel(this.services, row.topic, rawEvent))
    )
      return;
    if (stale()) return;
    const filled = rawEvent.type === 'run.log' ? rawEvent : await this.fillEvent(row, rawEvent, viewer);
    if (stale()) return;
    // A member sees an approval card's state, not what it would run, nor the words it was posted with.
    // Their activity rows are worded again from how the work went, never from what it worked on.
    let event = filled;
    if (member) {
      const locale = await memberLocale(this.services, t.principal, filled);
      if (stale()) return;
      const facts = await memberActivityFacts(this.services.db, filled);
      if (stale()) return;
      event = eventForMember(filled, locale, facts);
    }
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
    const matched: { list: RingBuffer<RingEntry>; lo: number }[] = [];
    for (const topic of topics) {
      const list = this.byTopic.get(topic);
      if (!list?.length) continue;
      // Binary search for the first entry with id > afterId.
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (list.at(mid).id <= afterId) lo = mid + 1;
        else hi = mid;
      }
      if (lo < list.length) matched.push({ list, lo });
    }
    if (matched.length === 0) return [];
    if (matched.length === 1) {
      const only = matched[0] as { list: RingBuffer<RingEntry>; lo: number };
      const out: RingEntry[] = [];
      only.list.appendMatchingFrom(only.lo, out, isNotErased);
      return out;
    }
    // Two sorted buckets merge directly in linear time without per-comparison sort callbacks.
    if (matched.length === 2) {
      const a = matched[0] as { list: RingBuffer<RingEntry>; lo: number };
      const b = matched[1] as { list: RingBuffer<RingEntry>; lo: number };
      const lenA = a.list.length;
      const lenB = b.list.length;
      let ia = a.lo;
      let ib = b.lo;
      const out = new Array<RingEntry>(lenA - ia + (lenB - ib));
      let k = 0;
      while (ia < lenA && ib < lenB) {
        const ea = a.list.at(ia);
        if (ea.erased) {
          ia += 1;
          continue;
        }
        const eb = b.list.at(ib);
        if (eb.erased) {
          ib += 1;
          continue;
        }
        if (ea.id <= eb.id) {
          out[k] = ea;
          k += 1;
          ia += 1;
        } else {
          out[k] = eb;
          k += 1;
          ib += 1;
        }
      }
      while (ia < lenA) {
        const ea = a.list.at(ia);
        ia += 1;
        if (!ea.erased) {
          out[k] = ea;
          k += 1;
        }
      }
      while (ib < lenB) {
        const eb = b.list.at(ib);
        ib += 1;
        if (!eb.erased) {
          out[k] = eb;
          k += 1;
        }
      }
      out.length = k;
      return out;
    }
    const out: RingEntry[] = [];
    for (const part of matched) part.list.appendMatchingFrom(part.lo, out, isNotErased);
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
      // Whombat House and Whombat-to-Home linking are gone: older apps still asking for these topics hear `not_found`.
      if (parsedTopic?.kind === 'house' || parsedTopic?.kind === 'homebox') {
        denied.push({ topic, reason: 'not_found' });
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
    return this.prune(now.getTime() - this.options.maxAgeMs);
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
