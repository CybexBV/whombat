import { knowsChannels } from '../../../apps/server/src/channels/view.ts';
import { configuredAccountLocale } from '../../../apps/server/src/i18n/locale.ts';
import {
  DEFAULT_EVENT_LOG_MAX_BYTES,
  EPHEMERAL_EVENTS,
  type LogSubscriber,
  MAX_PENDING_PER_SUBSCRIPTION,
  SessionEventLog,
} from '../../../apps/server/src/managed/events.ts';
import {
  computeContentEtagWithSize,
  mayMemoizeRead,
  ReadMemoCache,
} from '../../../apps/server/src/managed/read-cache.ts';
import type { SessionPrincipal } from '../../../apps/server/src/managed/trust.ts';
import { eventForMember, memberActivityFacts } from '../../../apps/server/src/members/approval-view.ts';
import { isMemberRow } from '../../../apps/server/src/members/session.ts';
import type { PrincipalRow } from '../../../apps/server/src/read/principals.ts';
import { type BusFrame, RealtimeBus } from '../../../apps/server/src/realtime/bus.ts';
import { fillFrame } from '../../../apps/server/src/realtime/fill.ts';
import { aboutChannel, memberMayReceive, personalize } from '../../../apps/server/src/realtime/hub.ts';
import type { Services } from '../../../apps/server/src/services.ts';
import { type RealtimeEvent, topics } from '../../../packages/core/src/contracts/realtime.ts';

class Chunks<T> {
  private buf: (T | undefined)[];
  private mask: number;
  private head = 0;
  private count = 0;
  constructor(initialCapacity = 32) {
    let cap = 16;
    while (cap < initialCapacity) cap <<= 1;
    this.buf = new Array(cap);
    this.mask = cap - 1;
  }
  get length() {
    return this.count;
  }
  private grow() {
    const oldCap = this.buf.length;
    const newCap = oldCap << 1;
    const next = new Array<T | undefined>(newCap);
    for (let i = 0; i < this.count; i++) {
      next[i] = this.buf[(this.head + i) & this.mask];
    }
    this.buf = next;
    this.head = 0;
    this.mask = newCap - 1;
  }
  push(x: T) {
    if (this.count === this.buf.length) this.grow();
    this.buf[(this.head + this.count) & this.mask] = x;
    this.count++;
  }
  get(i: number) {
    return this.buf[(this.head + i) & this.mask] as T;
  }
  remove() {
    const item = this.buf[this.head] as T;
    this.buf[this.head] = undefined;
    this.head = (this.head + 1) & this.mask;
    this.count--;
    return item;
  }
  *[Symbol.iterator]() {
    for (let i = 0; i < this.count; i++) yield this.buf[(this.head + i) & this.mask] as T;
  }
  clear() {
    this.buf = new Array(32);
    this.mask = 31;
    this.head = 0;
    this.count = 0;
  }
}

type Row = BusFrame & { id: number | null; erased?: boolean };
type Entry = Row & { id: number; erased: boolean; bytes: number; createdAtMs: number };
type Sub = {
  id: string;
  subscriber: LogSubscriber;
  topics: Map<string, { principal: PrincipalRow }>;
  closed: boolean;
  pending: number;
  chain: Promise<void>;
  inFlight: Set<Row>;
  lastId: number;
};
// Stock erasure rebuilds affected topic buckets from the retained entries.
class TopicIndex extends Map<string, Chunks<Entry>> {
  override set(topic: string, list: Chunks<Entry> | Entry[]) {
    if (!Array.isArray(list)) return super.set(topic, list);
    const bucket = new Chunks<Entry>();
    for (const e of list) bucket.push(e);
    return super.set(topic, bucket);
  }
}

// A benchmark-only adapter to keep the real subscription, replay, erasure,
// authorization, cursor, and overflow machinery on both sides of the comparison.
interface Internals {
  head: number;
  floor: number;
  ringBytes: number;
  erasedIds: Set<number>;
  byTopic: TopicIndex;
  onFrame(frame: BusFrame): void;
  deliverAll(row: Row): void;
  deliver(sub: Sub, row: Row): Promise<void>;
  isRowErased(row: Row): boolean;
  enqueue(sub: Sub, row: Row): void;
  overflow(sub: Sub): void;
  collectReplay(topics: Iterable<string>, afterId: number): Entry[];
}
const state = (log: SessionEventLog) => log as unknown as Internals;
export function replay(log: SessionEventLog, names: string[], since: number) {
  return state(log).collectReplay(names, since);
}

function quoted(s: string): number {
  const len = s.length;
  let extra = 2;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x20 && c < 0x80) {
      if (c === 34 || c === 92) extra++;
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
        // Surrogate pair: 2 UTF-16 code units -> 4 UTF-8 bytes (+2 bytes).
        extra += 2;
        i++;
      } else {
        // Lone surrogate: JSON.stringify emits \uXXXX (6 ASCII bytes vs 1 code unit -> +5).
        extra += 5;
      }
      continue;
    }
    // BMP >= 0x800: 1 UTF-16 code unit -> 3 UTF-8 bytes (+2 bytes).
    extra += 2;
  }
  return len + extra;
}
export function jsonBytes(value: unknown): number {
  if (value === null) return 4;
  if (typeof value === 'string') return quoted(value);
  if (typeof value === 'boolean') return value ? 4 : 5;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value).length : 4;
  if (Array.isArray(value)) {
    let n = 2;
    for (let i = 0; i < value.length; i++) n += (i ? 1 : 0) + jsonBytes(value[i]);
    return n;
  }
  if (typeof value === 'object') {
    let n = 2;
    const obj = value as Record<string, unknown>;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      n += (n === 2 ? 0 : 1) + quoted(k) + 1 + jsonBytes(v);
    }
    return n;
  }
  if (typeof value === 'bigint') throw TypeError();
  return 4;
}

type Limits = ConstructorParameters<typeof SessionEventLog>[1];
export function optimizedLog(services: Services, options: Limits, fill = fillFrame) {
  const log = new SessionEventLog(services, options);
  const s = state(log);
  const ring = new Chunks<Entry>();
  const index = new TopicIndex();
  s.byTopic = index;
  const close = log.close.bind(log);
  log.close = () => {
    ring.clear();
    close();
  };
  function prune(cutoff = -Infinity) {
    let removed = 0;
    while (ring.length) {
      const first = ring.get(0);
      if (
        first.createdAtMs > cutoff &&
        ring.length <= Math.max(1, options.maxCount) &&
        s.ringBytes <= (options.maxBytes ?? DEFAULT_EVENT_LOG_MAX_BYTES)
      )
        break;
      const e = ring.remove();
      removed++;
      s.floor = e.id;
      s.erasedIds.delete(e.id);
      if (!e.erased) {
        s.ringBytes -= e.bytes;
        const bucket = index.get(e.topic);
        if (bucket?.remove() !== e) throw Error('topic index out of order');
        if (!bucket.length) index.delete(e.topic);
      }
    }
    return removed;
  }
  log.sweep = async (now = services.clock()) => prune(now.getTime() - options.maxAgeMs);
  s.onFrame = (frame) => {
    if (EPHEMERAL_EVENTS.has(frame.event.type)) {
      s.deliverAll({ ...frame, id: null });
      return;
    }
    let bytes = 512;
    try {
      bytes = frame.topic.length + 64 + jsonBytes(frame.event);
    } catch {
      /* Same fallback for unserializable events. */
    }
    const entry: Entry = {
      ...frame,
      id: ++s.head,
      erased: false,
      createdAtMs: services.clock().getTime(),
      bytes,
    };
    ring.push(entry);
    s.ringBytes += bytes;
    let bucket = index.get(frame.topic);
    if (!bucket) {
      bucket = new Chunks<Entry>();
      index.set(frame.topic, bucket);
    }
    bucket.push(entry);
    prune();
    s.deliverAll(entry);
  };
  s.collectReplay = (names, since) => {
    const out: Entry[] = [];
    for (const topic of names) {
      const list = index.get(topic);
      if (!list) continue;
      let lo = 0,
        hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (list.get(mid).id <= since) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < list.length; i++) {
        const e = list.get(i);
        if (!e.erased) out.push(e);
      }
    }
    const list = out;
    if (names instanceof Set ? names.size <= 1 : Array.isArray(names) && names.length <= 1) return list;
    return list.sort((a, b) => a.id - b.id);
  };

  // Only simultaneous fills for the exact same row and viewer can share
  // work. Authorization and personalization remain per subscriber.
  const fills = new WeakMap<Row, Map<string, Promise<RealtimeEvent>>>();
  function enrichment(row: Row, viewer: string) {
    let map = fills.get(row);
    if (!map) {
      map = new Map();
      fills.set(row, map);
    }
    let work = map.get(viewer);
    if (!work) {
      work = fill(services.db, row.event, viewer).finally(() => map.delete(viewer));
      map.set(viewer, work);
    }
    return work;
  }
  s.deliver = async (sub, row) => {
    const stale = () => sub.closed || s.isRowErased(row) || !sub.topics.has(row.topic);
    const principal = sub.topics.get(row.topic)?.principal;
    if (!principal || stale()) return;
    if (row.id !== null) {
      if (row.id <= sub.lastId) return;
      sub.lastId = row.id;
    }
    const member = isMemberRow(principal);
    if (member) {
      const allowed = await memberMayReceive(services, principal, row.topic, row.event);
      if (stale() || !allowed) return;
    }
    if (!knowsChannels(sub.subscriber.protocolMinor)) {
      const channel = await aboutChannel(services, row.topic, row.event);
      if (stale() || channel) return;
    }
    let event = row.event;
    if (event.type !== 'run.log') {
      event = await enrichment(row, principal.id);
      if (stale()) return;
    }
    if (member) {
      let locale: string | null = null;
      if (
        (event.type === 'message.created' || event.type === 'message.updated') &&
        principal.accountId &&
        (event.message.card?.kind === 'approval' || event.message.earlierCard?.kind === 'approval')
      ) {
        locale = await configuredAccountLocale(services, principal.accountId);
        if (stale()) return;
      }
      const facts = await memberActivityFacts(services.db, event);
      if (stale()) return;
      event = eventForMember(event, locale, facts);
    }
    try {
      sub.subscriber.send({
        subscription: sub.id,
        topic: row.topic,
        at: row.at,
        eventId: row.eventId,
        event: personalize(event, principal.id),
        ephemeral: row.id === null,
        cursor: row.id === null ? null : log.cursor(sub.subscriber.generation, row.id),
      });
    } catch {
      s.overflow(sub);
    }
  };

  // Drain each subscriber's ordered set in one job, never overtaking pending
  // work. A callback can erase this row, publish another, or close the log.
  s.enqueue = (sub, row) => {
    if (sub.closed) return;
    if (sub.pending >= MAX_PENDING_PER_SUBSCRIPTION) {
      s.overflow(sub);
      return;
    }
    sub.inFlight.add(row);
    if (++sub.pending > 1) return;
    sub.chain = Promise.resolve().then(async () => {
      for (const item of sub.inFlight) {
        try {
          if (!sub.closed && !s.isRowErased(item)) await s.deliver(sub, item);
        } catch {
          s.overflow(sub);
        } finally {
          sub.inFlight.delete(item);
          sub.pending--;
        }
      }
    });
  };
  return log;
}

// Observe actual bus revisions. A gap means an unannounced commit, or a read
// from an earlier listener during publication. Both must fail closed.
export class VectorMemo {
  private shadow = new RealtimeBus();
  private memo = new ReadMemoCache(this.shadow);
  private epoch = 0;
  private run = 0;
  private seen: number;
  private off: (() => void)[];
  constructor(private bus: RealtimeBus) {
    this.seen = bus.globalRevision();
    const global = () => this.invalidate();
    this.off = [
      bus.onControl(global),
      bus.onErase(global),
      bus.onFrame(({ event }) => {
        if (EPHEMERAL_EVENTS.has(event.type)) return;
        const rev = bus.globalRevision();
        if (rev !== this.seen + 1) {
          this.invalidate();
          return;
        }
        this.seen = rev;
        if (event.type === 'run.log' || event.type === 'run.updated') this.run++;
        else this.invalidate();
      }),
    ];
  }
  private invalidate() {
    this.epoch++;
    this.seen = this.bus.globalRevision();
    this.memo.clear();
  }
  private key(op: string, key: string) {
    if (this.bus.globalRevision() !== this.seen) this.invalidate();
    // Audit rows have their own append notification. Channel membership
    // and settings don't depend on a run's live progress.
    const progress = op === 'channels.list' || op === 'audit.list' ? 0 : this.run;
    return `${this.epoch}|${progress}|${op}|${key}`;
  }
  get(op: string, key: string, now?: number) {
    return mayMemoizeRead(op) ? this.memo.get(this.key(op, key), now) : null;
  }
  set(op: string, key: string, output: unknown, revision: number, now?: number) {
    if (!mayMemoizeRead(op) || revision !== this.bus.globalRevision())
      return computeContentEtagWithSize(output);
    return this.memo.set(this.key(op, key), output, this.shadow.globalRevision(), now);
  }
  viewerKey(viewer: SessionPrincipal, op: string, input: unknown, locale: string) {
    return this.memo.key(viewer, op, input, locale);
  }
  close() {
    for (const off of this.off) off();
    this.memo.close();
  }
}

export const burrow = 'bur_example',
  run = 'run_example',
  at = '2026-01-01T00:00:00Z';
export const names = [topics.run(run), topics.burrow(burrow)];
export function logFrame(seq: number, text: string): BusFrame {
  return {
    topic: topics.run(run),
    at,
    eventId: null,
    event: { type: 'run.log', runId: run, runNumber: 1, lines: [{ seq, at, text }] },
  };
}
export function automationFrame(id: string): BusFrame {
  return {
    topic: topics.burrow(burrow),
    at,
    eventId: null,
    event: {
      type: 'automation.run.updated',
      run: {
        id,
        number: 1,
        burrowId: burrow,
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
        conversationId: 'cnv_example',
        threadRootId: null,
        causalDepth: 0,
        startedById: null,
        test: false,
        createdAt: at,
        startedAt: at,
        finishedAt: null,
        error: null,
        tokens: null,
        steps: [],
      },
    },
  };
}

// Deterministic owner and run lookups only. The subscription and authorization
// code, subscriber objects, frame listeners and bus are production ones.
export function fixture(
  optimized: boolean,
  options: Limits = { maxAgeMs: 60000, maxCount: 200000 },
  fill?: typeof fillFrame,
) {
  const bus = new RealtimeBus();
  const clock = () => new Date(at);
  const db = {
    delete: async () => {},
    select: () => ({
      from: () => ({
        where: async () => [{ id: 'prn_example', burrowId: burrow, b: burrow, memberAccess: null }],
      }),
    }),
  };
  const services = { bus, clock, db, log: { warn: () => {} } } as unknown as Services;
  const log = optimized ? optimizedLog(services, options, fill) : new SessionEventLog(services, options);
  return { bus, log };
}
export async function listen(
  log: SessionEventLog,
  id: string,
  send: LogSubscriber['send'],
  overflow: LogSubscriber['overflow'] = () => {
    throw Error('unexpected overflow');
  },
  after: string | null = null,
) {
  const result = await log.subscribe(
    { accountId: 'acc_example', generation: 1, protocolMinor: 200, send, overflow },
    { id, topics: names, after },
  );
  if (result.denied.length) throw Error('subscription denied');
  return result;
}
