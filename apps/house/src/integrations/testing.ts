// Helpers for integration tests: a context with a hand-moved clock and `fetch` answered from recorded replies, and
// an events recorder. Recorded replies are made up or come from the maker's documentation (or Home Assistant's
// Apache-licensed test fixtures, credited in the integration's NOTICE.md); never from a real house.
import type { HouseCapabilityState } from '@whombat/core';
import type {
  InstanceEvents,
  InstanceHealthReason,
  InstanceStore,
  IntegrationContext,
  MdnsService,
  NativeActionRequest,
  NativeDevice,
  SerialDeviceInfo,
  SsdpReply,
} from './integration.js';

export interface MemoryInstanceStore extends InstanceStore {
  readonly entries: Map<string, string>;
}

/** In-memory `InstanceStore` for tests, keeping entries inspectable across simulated restarts. */
export function createMemoryStore(initial?: Record<string, string>): MemoryInstanceStore {
  const entries = new Map<string, string>(initial ? Object.entries(initial) : undefined);
  return {
    entries,
    async get(key) {
      return entries.get(key) ?? null;
    },
    async set(key, value) {
      entries.set(key, value);
    },
    async delete(key) {
      entries.delete(key);
    },
    async list(prefix) {
      const keys = [...entries.keys()];
      return prefix ? keys.filter((k) => k.startsWith(prefix)) : keys;
    },
    async clear(prefix) {
      if (!prefix) {
        entries.clear();
        return;
      }
      for (const k of [...entries.keys()]) {
        if (k.startsWith(prefix)) entries.delete(k);
      }
    },
  };
}

export interface RecordedReply {
  /** Method and URL the reply answers, such as `GET https://192.0.2.10/clip/v2/resource/light`. */
  match: string | RegExp;
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Answer only once (then the next matching reply is used). */
  once?: boolean;
}

export interface FakeContext extends IntegrationContext {
  advance(ms: number): void;
  calls: { method: string; url: string; body: string | null }[];
  replies: RecordedReply[];
  abort(): void;
}

export interface FakeNetwork {
  /** mDNS answers by service type (`_hue._tcp`). */
  mdns?: Record<string, MdnsService[]>;
  /** SSDP replies by search target. */
  ssdp?: Record<string, SsdpReply[]>;
  /** Optional per-instance persistent key-value store (defaults to an in-memory store). */
  store?: InstanceStore;
  /** Serial devices reported by `ctx.serialDevices()` in tests. */
  serialDevices?: SerialDeviceInfo[];
  /** Optional fake `ctx.serialBridge()` implementation in tests. */
  serialBridge?: IntegrationContext['serialBridge'];
  /** Optional `ctx.dataDir` path in tests. */
  dataDir?: string;
  /** Optional `ctx.listenerPorts` assigned to the integration in tests. */
  listenerPorts?: readonly number[];
  /** Optional `ctx.localAddress` (plain home-network IPv4 or null) in tests. */
  localAddress?: string | null;
}

export function fakeContext(
  replies: RecordedReply[] = [],
  startMs = Date.UTC(2026, 0, 15, 12, 0, 0),
  network: FakeNetwork = {},
): FakeContext {
  let now = startMs;
  const timers: { at: number; every: number | null; fn: () => void; cancelled: boolean }[] = [];
  const controller = new AbortController();
  const calls: FakeContext['calls'] = [];
  const ctx: FakeContext = {
    replies,
    calls,
    log: { info() {}, warn() {}, error() {} },
    now: () => now,
    setTimeout(fn, ms) {
      const t = { at: now + ms, every: null, fn, cancelled: false };
      timers.push(t);
      return { cancel: () => (t.cancelled = true) };
    },
    setInterval(fn, ms) {
      const t = { at: now + ms, every: ms, fn, cancelled: false };
      timers.push(t);
      return { cancel: () => (t.cancelled = true) };
    },
    async fetch(url, init) {
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? init.body : null;
      calls.push({ method, url, body });
      const key = `${method} ${url}`;
      const i = ctx.replies.findIndex((r) =>
        typeof r.match === 'string' ? r.match === key : r.match.test(key),
      );
      if (i < 0) throw new TypeError(`fetch failed: no recorded reply for ${key}`);
      const reply = ctx.replies[i] as RecordedReply;
      if (reply.once) ctx.replies.splice(i, 1);
      const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null);
      return new Response(text, { status: reply.status ?? 200, headers: reply.headers });
    },
    signal: controller.signal,
    mdns: async (type) => network.mdns?.[type] ?? [],
    ssdp: async (st) => network.ssdp?.[st] ?? [],
    ...(network.serialDevices !== undefined
      ? { serialDevices: async () => network.serialDevices ?? [] }
      : {}),
    ...(network.serialBridge !== undefined ? { serialBridge: network.serialBridge } : {}),
    ...(network.dataDir !== undefined ? { dataDir: network.dataDir } : {}),
    ...(network.listenerPorts !== undefined
      ? { listenerPorts: Object.freeze([...network.listenerPorts]) }
      : {}),
    ...(network.localAddress !== undefined ? { localAddress: network.localAddress } : {}),
    store: network.store ?? createMemoryStore(),
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = timers.filter((t) => !t.cancelled && t.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        if (due.every === null) due.cancelled = true;
        else due.at += due.every;
        due.fn();
      }
      now = until;
    },
    abort: () => controller.abort(),
  };
  return ctx;
}

export interface RecordedEvents extends InstanceEvents {
  deviceLists: NativeDevice[][];
  states: { deviceKey: string; capabilityKey: string; state: HouseCapabilityState }[];
  healths: boolean[];
  healthReasons: (InstanceHealthReason | undefined)[];
  pressed: { deviceKey: string; capabilityKey: string; kind: string; at: number }[];
  configs: unknown[];
}

export function recordEvents(): RecordedEvents {
  const rec: RecordedEvents = {
    deviceLists: [],
    states: [],
    healths: [],
    healthReasons: [],
    pressed: [],
    configs: [],
    devices: (d) => rec.deviceLists.push(d),
    state: (deviceKey, capabilityKey, state) => rec.states.push({ deviceKey, capabilityKey, state }),
    health: (a, reason) => {
      rec.healths.push(a);
      rec.healthReasons.push(reason);
    },
    event: (deviceKey, capabilityKey, e) => rec.pressed.push({ deviceKey, capabilityKey, ...e }),
    config: (c) => rec.configs.push(c),
  };
  return rec;
}

/**
 * An action request as the host hands it over: in time (20 s from now) with a signal that never aborts, unless the
 * test passes its own `notAfter` or `signal`.
 */
export function actionRequest(
  req: Omit<NativeActionRequest, 'notAfter' | 'signal'> &
    Partial<Pick<NativeActionRequest, 'notAfter' | 'signal'>>,
): NativeActionRequest {
  return { notAfter: Date.now() + 20_000, signal: new AbortController().signal, ...req };
}
