/**
 * Frozen pre-step-6 baselines for Path 05 (`SessionEventLog` and `ReadMemoCache`).
 *
 * Captures the exact prior implementations before:
 * - flat power-of-two `RingBuffer` (replacing `Array.shift()`), single-pass UTF-8 JSON byte estimation,
 *   contiguous two-segment replay, single-task per-subscriber drain, and in-flight `fillFrame` coalescing;
 * - fail-closed epoch tracking in `ReadMemoCache` so `channels.list` and `audit.list` survive `run.log`
 *   and `run.updated` frames (keeping step-3 single-flight and validated `(outputJson, etag)` caching).
 */
import { randomBytes } from 'node:crypto';
import { parseTopic, type RealtimeEvent, topics as topicBuilders } from '@whombat/core';
import { WIRE_EFFICIENCY_MINOR } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { knowsChannels } from '../../../apps/server/src/channels/view.ts';
import {
  agentSchedules,
  canvases,
  conversations,
  principals,
  runs,
  sessionEvents,
} from '../../../apps/server/src/db/schema/index.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { configuredAccountLocale } from '../../../apps/server/src/i18n/locale.ts';
import {
  DEFAULT_EVENT_LOG_MAX_BYTES,
  denialOf,
  EPHEMERAL_EVENTS,
  formatCursor,
  jsonByteLength,
  type LogSubscriber,
  MAX_PENDING_PER_SUBSCRIPTION,
  resumeDecision,
  SessionEventLog,
  type SnapshotReason,
  type SubscribeResult,
  type TopicDenial,
} from '../../../apps/server/src/managed/events.ts';
import {
  type CachedReadEntry,
  canonicalInputKey,
  computeContentEtagWithSize,
  etagFromJson,
  isValidJsonValue,
  ReadMemoCache,
  type ReadMemoOutcome,
  type ReadMemoReadOptions,
} from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import { eventForMember, memberActivityFacts } from '../../../apps/server/src/members/approval-view.ts';
import { isMemberRow } from '../../../apps/server/src/members/session.ts';
import { loadPrincipalRow, type PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { type BusErase, type BusFrame, RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';
import { fillFrame } from '../../../apps/server/src/realtime/fill.ts';
import {
  aboutChannel,
  authorizeTopic,
  memberMayReceive,
  personalize,
} from '../../../apps/server/src/realtime/hub.ts';
import type { Services } from '../../../apps/server/src/services.ts';

/* 1. Frozen SessionEventLog (before step 6) ------------------------------------------------------ */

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
  topics: Map<string, { principal: PrincipalRow }>;
  buffer: Row[] | null;
  inFlight: Set<Row>;
  lastId: number;
  closed: boolean;
  chain: Promise<void>;
  pending: number;
}

function estimateBytesBaseline(topic: string, event: RealtimeEvent): number {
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

/** Exact pre-step-6 `SessionEventLog` implementation. */
export class SessionEventLogBaseline {
  readonly epoch = randomBytes(6).toString('base64url');
  private floor = 0;
  private head = 0;
  private ring: (RingEntry | undefined)[] = [];
  private ringStart = 0;
  private ringBytes = 0;
  private readonly byTopic = new Map<string, RingEntry[]>();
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
    private readonly fill: typeof fillFrame = fillFrame,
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

  flushed(): Promise<void> {
    return Promise.all([...this.subs].map((s) => s.chain)).then(() => undefined);
  }

  get currentFloor(): number {
    return this.floor;
  }

  cursor(generation: number, id = this.head): string {
    return formatCursor({ epoch: this.epoch, generation, id });
  }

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
      for (const entry of list) {
        if (!entry.erased && matchesErase(entry, spec, burrowTopic, convTopics)) {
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
    const bytes = estimateBytesBaseline(frame.topic, frame.event);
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
    const filled = await this.fill(this.services.db, rawEvent, viewer);
    if (this.isRowErased(row)) return;
    const event = isMemberRow(t.principal)
      ? eventForMember(
          filled,
          await memberLocale(this.services, t.principal, filled),
          await memberActivityFacts(this.services.db, filled),
        )
      : filled;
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

  collectReplay(topics: Iterable<string>, afterId: number): RingEntry[] {
    const out: RingEntry[] = [];
    for (const topic of topics) {
      const list = this.byTopic.get(topic);
      if (!list?.length) continue;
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
      this.closeSubscription(sub);
      throw err;
    }
  }

  private async principalFor(
    accountId: string,
    topic: string,
  ): Promise<{ principal: PrincipalRow; reason?: never } | { principal: null; reason: TopicDenial }> {
    const parsed = parseTopic(topic);
    if (!parsed) return { principal: null, reason: 'not_found' };
    const db = this.services.db;
    let burrowId: string | null = null;
    switch (parsed.kind) {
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

/* 2. Frozen ReadMemoCache (before step 6 epoch-based run-progress retention) --------------------- */

interface SerializedOutput {
  outputJson: string;
  etag: string;
  bytes: number;
  memBytes: number;
}

function serializeValidatedOutput(output: unknown): SerializedOutput | null {
  try {
    const normalized = output ?? null;
    if (!isValidJsonValue(normalized)) return null;
    const outputJson = JSON.stringify(normalized);
    if (typeof outputJson !== 'string') return null;
    const bytes = Buffer.byteLength(outputJson, 'utf8');
    const etag = etagFromJson(normalized, outputJson);
    const memBytes = outputJson.length * 2 + 128;
    return { outputJson, etag, bytes, memBytes };
  } catch {
    return null;
  }
}

interface MemoEntry extends CachedReadEntry {
  expiresAt: number;
  memBytes: number;
}

interface FlightResult<T> {
  value: T;
  entry: CachedReadEntry | null;
}

const DEFAULT_MEMO_TTL_MS = 15_000;
const DEFAULT_MEMO_MAX_ENTRIES = 128;
const DEFAULT_MEMO_MAX_BYTES = 8 * 1024 * 1024;
const SINGLE_ENTRY_MAX_BYTES = 1024 * 1024;

function viewerCacheKey(principal: SessionPrincipal): string {
  const accountId = principal.account?.id ?? `peer:${principal.peerId}`;
  const member = principal.member
    ? `m:${principal.member.admin ? 1 : 0}:${principal.member.burrowId}:${principal.member.principalId}`
    : 'o';
  const assistant = principal.assistant ? `a:${principal.assistant.agentId}` : '';
  return `${accountId}\u0000g${principal.authzGeneration}\u0000${member}\u0000${assistant}\u0000p${principal.protocolMinor ?? 0}`;
}

function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Exact pre-step-6 `ReadMemoCache` (invalidates every entry on every `bus.globalRevision()` bump). */
export class ReadMemoCachePriorBaseline {
  private readonly entries = new Map<string, MemoEntry>();
  private readonly inflight = new Map<string, Promise<FlightResult<unknown>>>();
  private totalBytes = 0;
  private clearGeneration = 0;
  private readonly off: (() => void)[] = [];
  computes = 0;
  joins = 0;
  hits = 0;

  constructor(
    private readonly bus: RealtimeBus,
    private readonly options: { ttlMs?: number; maxEntries?: number; maxBytes?: number } = {},
  ) {
    this.off.push(this.bus.onControl(() => this.clear()));
    this.off.push(this.bus.onErase(() => this.clear()));
  }

  close(): void {
    for (const off of this.off.splice(0)) off();
    this.clear();
  }

  key(principal: SessionPrincipal, op: string, input: unknown, locale: string): string {
    return `${viewerCacheKey(principal)}\u0000${locale}\u0000${op}\u0000${canonicalInputKey(input)}`;
  }

  getEntry(key: string, nowMs = Date.now()): CachedReadEntry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs || entry.busRev !== this.bus.globalRevision()) {
      this.entries.delete(key);
      this.totalBytes = Math.max(0, this.totalBytes - entry.memBytes);
      return null;
    }
    this.hits += 1;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  get(
    key: string,
    nowMs = Date.now(),
  ): { output: unknown; outputJson: string; etag: string; bytes: number } | null {
    const entry = this.getEntry(key, nowMs);
    if (!entry) return null;
    let parsed: unknown;
    let hasParsed = false;
    return {
      get output(): unknown {
        if (!hasParsed) {
          parsed = JSON.parse(entry.outputJson);
          hasParsed = true;
        }
        return parsed;
      },
      outputJson: entry.outputJson,
      etag: entry.etag,
      bytes: entry.bytes,
    };
  }

  set(
    key: string,
    output: unknown,
    busRev: number,
    nowMs = Date.now(),
  ): { etag: string; bytes: number; outputJson?: string } {
    const serialized = serializeValidatedOutput(output);
    if (!serialized) {
      const fallback = computeContentEtagWithSize(output);
      return { etag: fallback.etag, bytes: fallback.bytes };
    }
    this.keep(
      key,
      {
        outputJson: serialized.outputJson,
        etag: serialized.etag,
        bytes: serialized.bytes,
        busRev,
      },
      serialized.memBytes,
      this.clearGeneration,
      nowMs,
    );
    return { etag: serialized.etag, bytes: serialized.bytes, outputJson: serialized.outputJson };
  }

  async read<T>(
    memoKey: string,
    compute: () => Promise<T>,
    options: ReadMemoReadOptions<T> = {},
  ): Promise<ReadMemoOutcome<T>> {
    const nowMs = options.nowMs ?? Date.now();
    const signal = options.signal;
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const cached = this.getEntry(memoKey, nowMs);
    if (cached) return { kind: 'cached', entry: cached };
    const busRev = this.bus.globalRevision();
    const clearGen = this.clearGeneration;
    const flightKey = `${memoKey}\u0000${busRev}\u0000${clearGen}`;
    let flight = this.inflight.get(flightKey) as Promise<FlightResult<T>> | undefined;
    let leader = false;
    if (flight) {
      this.joins += 1;
    } else {
      leader = true;
      this.computes += 1;
      let settled = false;
      let started: Promise<FlightResult<T>> | undefined;
      started = (async (): Promise<FlightResult<T>> => {
        try {
          const value = await compute();
          const extracted = options.extract ? options.extract(value) : { cacheable: true, output: value };
          if (!extracted.cacheable) return { value, entry: null };
          const serialized = serializeValidatedOutput(extracted.output);
          if (!serialized) return { value, entry: null };
          const entry: CachedReadEntry = {
            outputJson: serialized.outputJson,
            etag: serialized.etag,
            bytes: serialized.bytes,
            busRev,
          };
          this.keep(memoKey, entry, serialized.memBytes, clearGen, nowMs);
          return { value, entry };
        } finally {
          settled = true;
          if (started && this.inflight.get(flightKey) === started) this.inflight.delete(flightKey);
        }
      })();
      started.catch(() => {});
      if (!settled) this.inflight.set(flightKey, started as Promise<FlightResult<unknown>>);
      flight = started;
    }
    const result = signal ? await awaitWithSignal(flight, signal) : await flight;
    return { kind: 'computed', leader, value: result.value, entry: result.entry };
  }

  private keep(key: string, entry: CachedReadEntry, memBytes: number, clearGen: number, nowMs: number): void {
    const maxBytes = this.options.maxBytes ?? DEFAULT_MEMO_MAX_BYTES;
    const maxEntries = this.options.maxEntries ?? DEFAULT_MEMO_MAX_ENTRIES;
    const ttlMs = this.options.ttlMs ?? DEFAULT_MEMO_TTL_MS;
    if (
      entry.busRev !== this.bus.globalRevision() ||
      clearGen !== this.clearGeneration ||
      entry.bytes > Math.min(maxBytes, SINGLE_ENTRY_MAX_BYTES) ||
      memBytes > maxBytes
    ) {
      return;
    }
    const prev = this.entries.get(key);
    if (prev) {
      this.totalBytes = Math.max(0, this.totalBytes - prev.memBytes);
      this.entries.delete(key);
    }
    while (
      (this.entries.size >= maxEntries || this.totalBytes + memBytes > maxBytes) &&
      this.entries.size > 0
    ) {
      const oldestKey = this.entries.keys().next().value as string;
      const oldest = this.entries.get(oldestKey);
      if (oldest) this.totalBytes = Math.max(0, this.totalBytes - oldest.memBytes);
      this.entries.delete(oldestKey);
    }
    this.entries.set(key, { ...entry, expiresAt: nowMs + ttlMs, memBytes });
    this.totalBytes += memBytes;
  }

  clear(): void {
    this.clearGeneration += 1;
    this.entries.clear();
    this.inflight.clear();
    this.totalBytes = 0;
  }
}

/* 3. Shared Path 05 integrated-vs-baseline test/benchmark helpers ------------------------------- */

export { agentSchedules, jsonByteLength, ReadMemoCache, RealtimeBus, SessionEventLog };

export const PATH05_BURROW = 'bur_example';
export const PATH05_RUN = 'run_example';
export const PATH05_CONV = 'cnv_example';
export const PATH05_AT = '2026-01-01T00:00:00Z';
export const PATH05_NAMES = [topicBuilders.run(PATH05_RUN), topicBuilders.burrow(PATH05_BURROW)];

export type Path05Log = SessionEventLog | SessionEventLogBaseline;
export type Path05LogLimits = ConstructorParameters<typeof SessionEventLog>[1];

export function replayPath05(log: Path05Log, names: Iterable<string>, since: number): RingEntry[] {
  return (log as unknown as { collectReplay(t: Iterable<string>, id: number): RingEntry[] }).collectReplay(
    names,
    since,
  );
}

export function logFrame05(seq: number, text: string): BusFrame {
  return {
    topic: topicBuilders.run(PATH05_RUN),
    at: PATH05_AT,
    eventId: null,
    event: { type: 'run.log', runId: PATH05_RUN, runNumber: 1, lines: [{ seq, at: PATH05_AT, text }] },
  };
}

export function automationFrame05(id: string): BusFrame {
  return {
    topic: topicBuilders.burrow(PATH05_BURROW),
    at: PATH05_AT,
    eventId: null,
    event: {
      type: 'automation.run.updated',
      run: {
        id,
        number: 1,
        burrowId: PATH05_BURROW,
        automationId: 'aut_example',
        automationName: 'Example',
        version: 1,
        status: 'running',
        trigger: {
          kind: 'manual',
          summary: 'Example',
          actorId: null,
          eventId: null,
          messageId: null,
          scheduledFor: null,
        },
        conversationId: PATH05_CONV,
        threadRootId: null,
        causalDepth: 0,
        startedById: null,
        test: false,
        createdAt: PATH05_AT,
        startedAt: PATH05_AT,
        finishedAt: null,
        error: null,
        tokens: null,
        steps: [],
      },
    },
  };
}

export function scheduleMessageFrame05(id: string, scheduleId: string): BusFrame {
  return {
    topic: topicBuilders.conversation(PATH05_CONV),
    at: PATH05_AT,
    eventId: null,
    event: {
      type: 'message.created',
      message: {
        id,
        burrowId: PATH05_BURROW,
        conversationId: PATH05_CONV,
        authorId: 'prn_example',
        text: 'scheduled',
        createdAt: PATH05_AT,
        editedAt: null,
        deletedAt: null,
        threadRootId: null,
        replyCount: 0,
        lastReplyAt: null,
        threadParticipantIds: [],
        reactions: [],
        attachments: [],
        mentions: [],
        pinned: false,
        card: { kind: 'schedule', scheduleId, schedule: null },
      },
    } as unknown as RealtimeEvent,
  };
}

export function fixturePath05(
  integrated: boolean,
  options: Path05LogLimits = { maxAgeMs: 60_000, maxCount: 200_000 },
  hooks: {
    principalIdForSelect?: () => { id: string; burrowId: string; b: string; memberAccess: string | null };
    onScheduleSelect?: () => Promise<unknown[]>;
  } = {},
) {
  const bus = new RealtimeBus();
  const clock = () => new Date(PATH05_AT);
  const db = {
    delete: async () => {},
    select: () => ({
      from: (table: unknown) => ({
        where: async () => {
          if (table === agentSchedules && hooks.onScheduleSelect) return hooks.onScheduleSelect();
          return [
            hooks.principalIdForSelect?.() ?? {
              id: 'prn_example',
              burrowId: PATH05_BURROW,
              b: PATH05_BURROW,
              memberAccess: null,
            },
          ];
        },
      }),
    }),
  };
  const services = { bus, clock, db, log: { warn: () => {} } } as unknown as Services;
  const log: Path05Log = integrated
    ? new SessionEventLog(services, options)
    : new SessionEventLogBaseline(services, options);
  return { bus, log };
}

export async function listenPath05(
  log: Path05Log,
  id: string,
  send: LogSubscriber['send'],
  overflow: LogSubscriber['overflow'] = () => {
    throw Error('unexpected overflow');
  },
  after: string | null = null,
  topicsList: readonly string[] = PATH05_NAMES,
) {
  const result = await log.subscribe(
    { accountId: 'acc_example', generation: 1, protocolMinor: 200, send, overflow },
    { id, topics: topicsList, after },
  );
  if (result.denied.length) throw Error('subscription denied');
  return result;
}
