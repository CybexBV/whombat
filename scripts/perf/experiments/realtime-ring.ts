/**
 * Path 4 prototype: `SessionEventLogFast`, the session event log of `apps/server/src/managed/events.ts` with the same
 * public API and the same delivery semantics (cursors, floor, replay, overflow, erasure, member isolation), rebuilt
 * for the busiest realtime path. Experimental and isolated: nothing in the server imports it.
 *
 * What changes, and why:
 * - Each topic keeps a deque (`entries` + `start`) instead of an array that `shift()`s on every eviction: evicting
 *   the head of a 20k-entry `burrow:` topic is O(1), not O(L). Eviction and the sweep also step `start` past heads
 *   that were erased, so `start` never stalls behind a tombstone.
 * - An erasure index keyed exactly as `matchesErase` reads a row (a run id only on the burrow topic for
 *   `automation.run.updated`; a message id on any event in a room's topic) makes `erase()` touch only matching
 *   entries. Evicted entries leave the index, so it never leaks or counts an entry twice.
 * - An inverted index topic → subscriptions makes a frame visit only the subscriptions that follow its topic. It
 *   changes on subscribe, close, and when a live subscription's topics change (`revoke`, `grant`).
 * - One microtask drain per subscription replaces three chained promises per event. An owner's plain frame (no member
 *   checks, an app that knows channels, nothing to fill) is delivered synchronously inside the drain; every other row
 *   keeps the production path's four awaited gates. Each iteration checks again that the subscription is open and the
 *   row not erased (a `send()` may close or erase), and a throwing `send()` drops the subscription with `overflow`.
 */
import { randomBytes } from 'node:crypto';
import { knowsChannels } from '../../../apps/server/src/channels/view.ts';
import { sessionEvents } from '../../../apps/server/src/db/schema/index.ts';
import { dbWrite } from '../../../apps/server/src/db/writes.ts';
import { configuredAccountLocale } from '../../../apps/server/src/i18n/locale.ts';
import {
  DEFAULT_EVENT_LOG_MAX_BYTES,
  denialOf,
  EPHEMERAL_EVENTS,
  formatCursor,
  type LogSubscriber,
  MAX_PENDING_PER_SUBSCRIPTION,
  resumeDecision,
  type SnapshotReason,
  type SubscribeResult,
  type TopicDenial,
} from '../../../apps/server/src/managed/events.ts';
import { eventForMember, memberActivityFacts } from '../../../apps/server/src/members/approval-view.ts';
import { isMemberRow } from '../../../apps/server/src/members/session.ts';
import { loadPrincipalRow, type PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import type { BusErase, BusFrame } from '../../../apps/server/src/realtime/bus.ts';
import { fillFrame } from '../../../apps/server/src/realtime/fill.ts';
import {
  aboutChannel,
  authorizeTopic,
  memberMayReceive,
  personalize,
} from '../../../apps/server/src/realtime/hub.ts';
import type { Services } from '../../../apps/server/src/services.ts';
import { isVaultEvent } from '../../../apps/server/src/vault/detail.ts';
import {
  parseTopic,
  type RealtimeEvent,
  topics as topicBuilders,
} from '../../../packages/core/src/contracts/realtime.ts';
import { WIRE_EFFICIENCY_MINOR } from '../../../packages/protocol/src/session/version.ts';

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
  /** The erasure-index keys this entry is filed under (null: none). */
  eraseKeys: string[] | null;
}

/** One topic's entries in id order; slots before `start` are evicted (undefined), erased entries stay as tombstones. */
interface TopicDeque {
  entries: (RingEntry | undefined)[];
  start: number;
}

interface FastSub {
  id: string;
  subscriber: LogSubscriber;
  /** topic → the account's person principal in that topic's burrow */
  topics: Map<string, { principal: PrincipalRow }>;
  legacy: boolean;
  /** Live rows that arrived while the replay ran. */
  buffer: Row[] | null;
  /** Rows queued or being delivered (erasure reaches them here). */
  inFlight: Set<Row>;
  lastId: number;
  closed: boolean;
  /** FIFO of rows waiting for the drain; slots before `head` are taken. */
  queue: (Row | undefined)[];
  head: number;
  draining: boolean;
  /** Rows queued or being delivered, as production counts them for `MAX_PENDING_PER_SUBSCRIPTION`. */
  pending: number;
  /** Resolves when the drain running now has emptied the queue (`flushed()`). */
  idle: Promise<void>;
  settle: (() => void) | null;
}

/** A subscription's result, plus the two topic changes a permission change makes on a live subscription. */
export type FastSubscribeResult = SubscribeResult & {
  /** The subscription stops following `topic` (access to it was withdrawn). */
  revoke(topic: string): void;
  /** The subscription follows `topic` as `principal` (access granted, or the principal's access changed). */
  grant(topic: string, principal: PrincipalRow): void;
};

const RESOLVED: Promise<void> = Promise.resolve();
const ERASED_EVENT = { type: 'erased' } as unknown as RealtimeEvent;

/** Same estimate as production (`events.ts`): the byte cap must evict at the same entries. */
export function estimateBytes(topic: string, event: RealtimeEvent): number {
  try {
    return topic.length + Buffer.byteLength(JSON.stringify(event), 'utf8') + 64;
  } catch {
    return 512;
  }
}

/** Production's `matchesErase`, verbatim: used for replay buffers and in-flight rows. */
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

const runKey = (topic: string, runId: string) => `r\u0000${topic}\u0000${runId}`;
const messageKey = (topic: string, messageId: string) => `m\u0000${topic}\u0000${messageId}`;

/** The erasure-index keys of an entry: exactly the (topic, id) pairs `matchesErase` could match it by. */
function eraseKeysOf(topic: string, event: RealtimeEvent): string[] | null {
  let keys: string[] | null = null;
  if (event.type === 'automation.run.updated') {
    const runId = (event as { run?: { id?: unknown } }).run?.id;
    if (typeof runId === 'string' && runId) keys = [runKey(topic, runId)];
  }
  const msgId = (event as { message?: { id?: unknown } | null }).message?.id;
  if (typeof msgId === 'string' && msgId) {
    const key = messageKey(topic, msgId);
    if (keys) keys.push(key);
    else keys = [key];
  }
  return keys;
}

/**
 * Whether `fillFrame` would change this frame: a Vault audit event, a `connection_call` approval (its own frame or a
 * message's approval card), or a message's schedule card. Every other frame it returns as published.
 */
export function needsFill(event: RealtimeEvent): boolean {
  if (event.type === 'audit.appended') return isVaultEvent(event.event);
  if (event.type === 'approval.updated') return event.approval.action.type === 'connection_call';
  if (event.type === 'message.created' || event.type === 'message.updated') {
    const card = event.message.card;
    if (!card) return false;
    if (card.kind === 'approval' && card.approval.action.type === 'connection_call') return true;
    return card.kind === 'schedule';
  }
  return false;
}

function markErased(row: Row): void {
  row.erased = true;
  row.event = ERASED_EVENT;
}

const isErased = (row: Row) => row.erased === true;

export class SessionEventLogFast {
  readonly epoch = randomBytes(6).toString('base64url');
  private floor = 0;
  private head = 0;
  private ring: (RingEntry | undefined)[] = [];
  private ringStart = 0;
  private ringBytes = 0;
  private readonly byTopic = new Map<string, TopicDeque>();
  /** Erasure index: `r|m \0 topic \0 id` → the live (not erased, not evicted) entries filed under it. */
  private readonly erasable = new Map<string, RingEntry[]>();
  /** Inverted index: topic → the open subscriptions following it, in the order they started following it. */
  private readonly topicSubs = new Map<string, Set<FastSub>>();
  private readonly legacyTopicSubscribers = new Map<string, number>();
  private readonly subs = new Set<FastSub>();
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
      this.services.bus.registerSubscriberCheck((topic) => (this.topicSubs.get(topic)?.size ?? 0) > 0),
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
    // Same one-time cleanup as production: rows an earlier release left in the retired table.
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
    this.erasable.clear();
    this.topicSubs.clear();
    this.legacyTopicSubscribers.clear();
  }

  /** Resolves once every frame published so far has been handed to subscribers. */
  flushed(): Promise<void> {
    return Promise.all([...this.subs].map((s) => s.idle)).then(() => undefined);
  }

  get currentFloor(): number {
    return this.floor;
  }

  cursor(generation: number, id = this.head): string {
    return formatCursor({ epoch: this.epoch, generation, id });
  }

  /** Synchronously purges matching frames from the ring, its indexes, replay buffers and delivery queues. */
  erase(spec: BusErase): number {
    const burrowTopic = topicBuilders.burrow(spec.burrowId);
    const convTopics = new Set((spec.rooms ?? []).map((r) => topicBuilders.conversation(r)));
    let removed = 0;
    if (spec.runIds?.length) {
      for (const runId of spec.runIds) removed += this.eraseKey(runKey(burrowTopic, runId));
    }
    if (spec.messageIds?.length) {
      for (const topic of convTopics) {
        for (const messageId of spec.messageIds) removed += this.eraseKey(messageKey(topic, messageId));
      }
    }
    for (const sub of this.subs) {
      if (sub.buffer?.length) {
        sub.buffer = sub.buffer.filter((r) => !matchesErase(r, spec, burrowTopic, convTopics));
      }
      // Every queued row is in `inFlight`, so this reaches the FIFO, replay rows and live-only (`id: null`) rows too.
      for (const row of sub.inFlight) {
        if (!row.erased && matchesErase(row, spec, burrowTopic, convTopics)) {
          markErased(row);
          removed += 1;
        }
      }
    }
    return removed;
  }

  private eraseKey(key: string): number {
    const list = this.erasable.get(key);
    if (!list) return 0;
    this.erasable.delete(key);
    let removed = 0;
    for (const entry of list) {
      if (entry.erased) continue;
      // An entry filed under a second key (a run update that also carries a message) leaves that one too.
      if (entry.eraseKeys && entry.eraseKeys.length > 1) this.unlinkErasable(entry, key);
      markErased(entry);
      this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
      this.trimTopic(entry.topic, 0);
      removed += 1;
    }
    return removed;
  }

  private onFrame(frame: BusFrame): void {
    if (EPHEMERAL_EVENTS.has(frame.event.type)) {
      this.deliverAll({
        id: null,
        topic: frame.topic,
        event: frame.event,
        eventId: frame.eventId,
        at: frame.at,
      });
      return;
    }
    const id = ++this.head;
    const bytes = estimateBytes(frame.topic, frame.event);
    const entry: RingEntry = {
      id,
      topic: frame.topic,
      event: frame.event,
      eventId: frame.eventId,
      at: frame.at,
      createdAtMs: this.services.clock().getTime(),
      bytes,
      erased: false,
      eraseKeys: eraseKeysOf(frame.topic, frame.event),
    };
    this.ring.push(entry);
    this.ringBytes += bytes;
    let deque = this.byTopic.get(frame.topic);
    if (!deque) {
      deque = { entries: [], start: 0 };
      this.byTopic.set(frame.topic, deque);
    }
    deque.entries.push(entry);
    if (entry.eraseKeys) {
      for (const key of entry.eraseKeys) {
        const filed = this.erasable.get(key);
        if (filed) filed.push(entry);
        else this.erasable.set(key, [entry]);
      }
    }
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
      this.evict(entry);
    }
    if (topEvicted > 0) this.floor = Math.max(this.floor, topEvicted);
    this.compactRingIfNeeded();
  }

  /** An entry leaves the ring: its bytes (unless erasure took them already), its index keys and its topic's head. */
  private evict(entry: RingEntry): void {
    if (!entry.erased) {
      this.ringBytes = Math.max(0, this.ringBytes - entry.bytes);
      this.unlinkErasable(entry, null);
    }
    this.trimTopic(entry.topic, entry.id);
  }

  private unlinkErasable(entry: RingEntry, except: string | null): void {
    for (const key of entry.eraseKeys ?? []) {
      if (key === except) continue;
      const list = this.erasable.get(key);
      if (!list) continue;
      const idx = list[0] === entry ? 0 : list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (list.length === 0) this.erasable.delete(key);
    }
  }

  /**
   * Moves a topic's `start` past evicted entries (id ≤ `evictedId`) and past erased heads, so `start` never stalls
   * behind a tombstone; an empty topic goes, a long dead prefix is cut off.
   */
  private trimTopic(topic: string, evictedId: number): void {
    const deque = this.byTopic.get(topic);
    if (!deque) return;
    const list = deque.entries;
    let s = deque.start;
    while (s < list.length) {
      const first = list[s];
      if (first && first.id > evictedId && !first.erased) break;
      list[s] = undefined;
      s += 1;
    }
    if (s >= list.length) {
      this.byTopic.delete(topic);
      return;
    }
    deque.start = s;
    if (s >= 1024 && s * 2 >= list.length) {
      deque.entries = list.slice(s);
      deque.start = 0;
    }
  }

  private compactRingIfNeeded(): void {
    if (this.ringStart > 1024 && this.ringStart * 2 >= this.ring.length) {
      this.ring = this.ring.slice(this.ringStart);
      this.ringStart = 0;
    }
  }

  private deliverAll(row: Row): void {
    const following = this.topicSubs.get(row.topic);
    if (!following) return;
    // Deleting the current element (an overflow closes the subscription) is safe while a Set iterates.
    for (const sub of following) {
      if (sub.closed) continue;
      if (sub.buffer) {
        if (sub.buffer.length >= MAX_PENDING_PER_SUBSCRIPTION) this.overflow(sub);
        else sub.buffer.push(row);
        continue;
      }
      this.enqueue(sub, row);
    }
  }

  private link(sub: FastSub, topic: string): void {
    let set = this.topicSubs.get(topic);
    if (!set) {
      set = new Set();
      this.topicSubs.set(topic, set);
    }
    if (set.has(sub)) return;
    set.add(sub);
    if (sub.legacy) this.legacyTopicSubscribers.set(topic, (this.legacyTopicSubscribers.get(topic) ?? 0) + 1);
  }

  private unlink(sub: FastSub, topic: string): void {
    const set = this.topicSubs.get(topic);
    if (!set?.delete(sub)) return;
    if (set.size === 0) this.topicSubs.delete(topic);
    if (sub.legacy) {
      const left = (this.legacyTopicSubscribers.get(topic) ?? 0) - 1;
      if (left <= 0) this.legacyTopicSubscribers.delete(topic);
      else this.legacyTopicSubscribers.set(topic, left);
    }
  }

  private closeSubscription(sub: FastSub): void {
    if (sub.closed) return;
    sub.closed = true;
    sub.buffer = null;
    if (this.subs.delete(sub)) for (const topic of sub.topics.keys()) this.unlink(sub, topic);
  }

  private overflow(sub: FastSub): void {
    if (sub.closed) return;
    this.closeSubscription(sub);
    sub.subscriber.overflow(sub.id, this.cursor(sub.subscriber.generation));
  }

  private enqueue(sub: FastSub, row: Row): void {
    if (sub.closed) return;
    if (sub.pending >= MAX_PENDING_PER_SUBSCRIPTION) {
      this.overflow(sub);
      return;
    }
    sub.pending += 1;
    sub.inFlight.add(row);
    sub.queue.push(row);
    if (!sub.draining) {
      sub.draining = true;
      sub.idle = new Promise<void>((resolve) => {
        sub.settle = resolve;
      });
      // Never inside `onFrame`: the publisher's stack (a commit's after-hooks) finishes first, as in production.
      queueMicrotask(() => {
        void this.drain(sub);
      });
    }
  }

  /** Delivers the subscription's queue in order, one row at a time, until it is empty. */
  private async drain(sub: FastSub): Promise<void> {
    try {
      while (sub.head < sub.queue.length) {
        const row = sub.queue[sub.head];
        sub.queue[sub.head] = undefined;
        sub.head += 1;
        if (sub.head >= 1024 && sub.head * 2 >= sub.queue.length) {
          sub.queue = sub.queue.slice(sub.head);
          sub.head = 0;
        }
        if (!row) continue;
        try {
          // `deliver` checks again that the subscription is open and the row not erased: the previous row's
          // `send()` may have closed the one or erased the other.
          const slow = this.deliver(sub, row);
          if (slow) await slow;
        } catch (err) {
          this.services.log.warn({ err: String(err) }, 'session event delivery failed');
          // A later cursor would conceal the missed event. Refetch before following any more.
          this.overflow(sub);
        } finally {
          sub.inFlight.delete(row);
          sub.pending -= 1;
        }
      }
    } finally {
      sub.queue = [];
      sub.head = 0;
      sub.draining = false;
      const settle = sub.settle;
      sub.settle = null;
      sub.idle = RESOLVED;
      settle?.();
    }
  }

  /** Delivers one row: synchronously on the common path (undefined), else the promise of the gated path. */
  private deliver(sub: FastSub, row: Row): Promise<void> | undefined {
    if (sub.closed || isErased(row)) return undefined;
    const t = sub.topics.get(row.topic);
    if (!t) return undefined;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return undefined;
      sub.lastId = row.id;
    }
    if (!isMemberRow(t.principal) && knowsChannels(sub.subscriber.protocolMinor) && !needsFill(row.event)) {
      this.send(sub, row, row.event, t.principal.id);
      return undefined;
    }
    return this.deliverGated(sub, row, t.principal);
  }

  /** Production's four gates, unchanged: a member's check, an older app's channel check, the fill, a member's words. */
  private async deliverGated(sub: FastSub, row: Row, principal: PrincipalRow): Promise<void> {
    const viewer = principal.id;
    const rawEvent = row.event;
    const member = isMemberRow(principal);
    if (member && !(await memberMayReceive(this.services, principal, row.topic, rawEvent))) return;
    if (isErased(row)) return;
    if (
      !knowsChannels(sub.subscriber.protocolMinor) &&
      (await aboutChannel(this.services, row.topic, rawEvent))
    )
      return;
    if (isErased(row)) return;
    const filled = await fillFrame(this.services.db, rawEvent, viewer);
    if (isErased(row)) return;
    const event = member
      ? eventForMember(
          filled,
          await memberLocale(this.services, principal, filled),
          await memberActivityFacts(this.services.db, filled),
        )
      : filled;
    if (sub.closed || !sub.topics.has(row.topic)) return;
    if (isErased(row)) return;
    this.send(sub, row, event, viewer);
  }

  private send(sub: FastSub, row: Row, event: RealtimeEvent, viewer: string): void {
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
    let lists = 0;
    for (const topic of topics) {
      const deque = this.byTopic.get(topic);
      if (!deque) continue;
      const list = deque.entries;
      let lo = deque.start;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const entry = list[mid];
        if (entry === undefined || entry.id <= afterId) lo = mid + 1;
        else hi = mid;
      }
      const before = out.length;
      for (let i = lo; i < list.length; i++) {
        const entry = list[i];
        if (entry && !entry.erased) out.push(entry);
      }
      if (out.length > before) lists += 1;
    }
    if (lists > 1) out.sort((a, b) => a.id - b.id);
    return out;
  }

  /** `subscribe{topics, after}` for an enrolled account. */
  async subscribe(
    subscriber: LogSubscriber,
    input: { id: string; topics: readonly string[]; after: string | null },
  ): Promise<FastSubscribeResult> {
    const nothing = () => {};
    const inert = { close: nothing, revoke: nothing, grant: nothing };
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
        ...inert,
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
    const sub: FastSub = {
      id: input.id,
      subscriber,
      topics,
      legacy: (subscriber.protocolMinor ?? 0) < WIRE_EFFICIENCY_MINOR,
      buffer: [],
      inFlight: new Set(),
      lastId: 0,
      closed: false,
      queue: [],
      head: 0,
      draining: false,
      pending: 0,
      idle: RESOLVED,
      settle: null,
    };
    // Registered before reading, so nothing published while replay awaits enrichment is missed.
    this.subs.add(sub);
    for (const topic of topics.keys()) this.link(sub, topic);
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
            if (!r.erased) {
              const slow = this.deliver(sub, r);
              if (slow) await slow;
            }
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
        return { cursor: this.cursor(subscriber.generation), denied, snapshotRequired, ...inert };
      }
      const buffered = sub.buffer ?? [];
      sub.buffer = null;
      for (const row of buffered) this.enqueue(sub, row);
      return {
        cursor: this.cursor(subscriber.generation, Math.max(sub.lastId, from)),
        denied,
        snapshotRequired: null,
        close: () => this.closeSubscription(sub),
        revoke: (topic) => {
          if (sub.closed || !sub.topics.delete(topic)) return;
          this.unlink(sub, topic);
        },
        grant: (topic, principal) => {
          if (sub.closed) return;
          sub.topics.set(topic, { principal });
          this.link(sub, topic);
        },
      };
    } catch (err) {
      this.closeSubscription(sub);
      throw err;
    }
  }

  /** The account's person principal in the burrow a topic belongs to (production's lookup, the same reads). */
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
        const row = await db.query.conversations.findFirst({
          columns: { burrowId: true },
          where: (c, { eq }) => eq(c.id, parsed.id),
        });
        burrowId = row?.burrowId ?? null;
        break;
      }
      case 'run': {
        const row = await db.query.runs.findFirst({
          columns: { burrowId: true },
          where: (r, { eq }) => eq(r.id, parsed.id),
        });
        burrowId = row?.burrowId ?? null;
        break;
      }
      case 'canvas': {
        const row = await db.query.canvases.findFirst({
          columns: { burrowId: true },
          where: (c, { eq }) => eq(c.id, parsed.id),
        });
        burrowId = row?.burrowId ?? null;
        break;
      }
    }
    if (!burrowId) return { principal: null, reason: 'not_found' };
    const found = burrowId;
    const person = await db.query.principals.findFirst({
      where: (p, { and, eq }) => and(eq(p.burrowId, found), eq(p.accountId, accountId), eq(p.kind, 'person')),
    });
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
      this.evict(entry);
    }
    if (removed > 0) this.floor = Math.max(this.floor, top);
    this.compactRingIfNeeded();
    return removed;
  }

  /** Test probe: sizes of the internal indexes (the erasure index must never outlive the ring). */
  stats(): { ring: number; topics: number; erasable: number; topicStarts: number; bytes: number } {
    let erasable = 0;
    for (const list of this.erasable.values()) erasable += list.length;
    let topicStarts = 0;
    for (const deque of this.byTopic.values()) topicStarts += deque.start;
    return {
      ring: this.ring.length - this.ringStart,
      topics: this.byTopic.size,
      erasable,
      topicStarts,
      bytes: this.ringBytes,
    };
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
