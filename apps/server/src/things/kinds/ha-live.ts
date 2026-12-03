/**
 * Shared live Home Assistant WebSocket pool: one live socket per Home Assistant connection, shared by
 * smart-home triggers and Whombat House.
 *
 * Each consumer registers independent subscriptions (for example triggers' entity list, House's base set,
 * each watched room, and registry update events). Adding, changing, or removing one subscription sends only
 * `subscribe_*` / `unsubscribe_events` on the open socket without restarting the connection or disturbing
 * any other subscription. The socket closes once no consumers remain.
 */
import { onConnectionLifecycle } from '../../connections/lifecycle';
import type { CatalogConnectionRow } from '../../connections/types';
import type { Services } from '../../services';
import {
  HA_REGISTRY_MAX_BYTES,
  type HaLive,
  type HaResult,
  type HaSubscription,
  openHomeAssistant,
} from './ha-socket';

const OPEN_MS = 15_000;
const PING_EVERY_MS = 60_000;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const STEADY_MS = 60_000;

export type HaOpener = (services: Services, row: CatalogConnectionRow, deadlineMs: number) => Promise<HaLive>;

export interface HaSubscriptionSpec {
  /** WebSocket command type, e.g. `subscribe_entities` or `subscribe_events`. */
  type: string;
  /** Command arguments; for `subscribe_entities` must carry non-empty `entity_ids`. */
  data: Record<string, unknown>;
  /** Called for every event emitted by this subscription. */
  onEvent: (event: unknown) => void;
  /** Called when the subscription establishes (or re-establishes after reconnect). */
  onSubscribed?: (clockAheadMs: number | null) => void;
  /** Called when the underlying socket drops before reconnecting. */
  onDisconnected?: (downSince: Date) => void;
}

export interface HaConnectionHealth {
  connected: boolean;
  downSince: Date | null;
  clockAheadMs: number | null;
}

export interface HaServiceCallResult {
  ok: boolean;
  contextId: string | null;
  code: string | null;
  message: string | null;
}

interface SubEntry {
  spec: HaSubscriptionSpec;
  signature: string;
  handle: HaSubscription | null;
  /** Monotonic token guarding async subscribe races against newer updates or removals. */
  gen: number;
}

const versionOf = (row: Pick<CatalogConnectionRow, 'credentialVersion' | 'updatedAt'>) =>
  `${row.credentialVersion}:${row.updatedAt.getTime()}`;

function signatureOf(type: string, data: Record<string, unknown>): string {
  return `${type}:${JSON.stringify(data)}`;
}

/** One shared live Home Assistant socket for a single connection. */
class SharedHaConnection {
  #row: CatalogConnectionRow;
  #version: string;
  #ha: HaLive | null = null;
  #opening: Promise<HaLive | null> | null = null;
  #timer: NodeJS.Timeout | null = null;
  #pinger: NodeJS.Timeout | null = null;
  #backoff: number | null = null;
  #openedAt = 0;
  #closed = false;
  #downSince: Date | null = null;
  #clockAheadMs: number | null = null;
  readonly #leases = new Set<string>();
  readonly #subs = new Map<string, SubEntry>();
  readonly #healthListeners = new Set<(health: HaConnectionHealth) => void>();

  constructor(
    private readonly services: Services,
    private readonly opener: HaOpener,
    row: CatalogConnectionRow,
  ) {
    this.#row = row;
    this.#version = versionOf(row);
  }

  get row(): CatalogConnectionRow {
    return this.#row;
  }

  get idle(): boolean {
    return this.#leases.size === 0 && this.#subs.size === 0;
  }

  health(): HaConnectionHealth {
    return {
      connected: Boolean(this.#ha?.open),
      downSince: this.#downSince,
      clockAheadMs: this.#clockAheadMs,
    };
  }

  onHealth(listener: (health: HaConnectionHealth) => void): () => void {
    this.#healthListeners.add(listener);
    return () => this.#healthListeners.delete(listener);
  }

  /** Refreshes the connection row; reconnects only if credentials or address changed. */
  updateRow(row: CatalogConnectionRow): void {
    const nextVersion = versionOf(row);
    this.#row = row;
    if (nextVersion !== this.#version) {
      this.#version = nextVersion;
      this.reconnectNow();
    }
  }

  acquire(leaseId: string, row: CatalogConnectionRow): void {
    this.updateRow(row);
    this.#leases.add(leaseId);
    this.#ensureOpen();
  }

  release(leaseId: string): void {
    this.#leases.delete(leaseId);
    if (this.idle) this.close();
  }

  /**
   * Registers or updates an independent subscription on this shared socket.
   * When the signature is unchanged the existing subscription stays untouched; when it changes,
   * only this subscription is unsubscribed and re-subscribed on the same open socket.
   */
  setSubscription(key: string, row: CatalogConnectionRow, spec: HaSubscriptionSpec): void {
    this.updateRow(row);
    const signature = signatureOf(spec.type, spec.data);
    const existing = this.#subs.get(key);
    if (existing && existing.signature === signature) {
      existing.spec = spec;
      this.#ensureOpen();
      return;
    }
    const gen = (existing?.gen ?? 0) + 1;
    const prevHandle = existing?.handle ?? null;
    const entry: SubEntry = { spec, signature, handle: null, gen };
    this.#subs.set(key, entry);

    if (prevHandle) void prevHandle.unsubscribe();
    if (this.#ha?.open) {
      void this.#attachSub(this.#ha, key, entry);
    } else {
      this.#ensureOpen();
    }
  }

  /** Removes one subscription without closing the socket or affecting other subscriptions. */
  removeSubscription(key: string): void {
    const existing = this.#subs.get(key);
    if (!existing) return;
    existing.gen += 1;
    this.#subs.delete(key);
    if (existing.handle) void existing.handle.unsubscribe();
    if (this.idle) this.close();
  }

  /** Sends a WebSocket command on the live socket (waiting for an in-flight open, or opening on demand). */
  async call(type: string, data: Record<string, unknown> = {}, timeoutMs = OPEN_MS): Promise<HaResult> {
    if (this.#closed) return { success: false, code: 'closed', message: 'Connection closed.' };
    let ha = this.#ha?.open ? this.#ha : null;
    if (!ha && this.#opening) ha = await this.#opening;
    if (!ha?.open) {
      ha = await this.#openNow();
    }
    if (!ha?.open) {
      return { success: false, code: 'unreachable', message: 'Home Assistant is not answering.' };
    }
    return ha.call(type, data, timeoutMs);
  }

  /** Calls `call_service` on the live socket and returns the HA context id when accepted. */
  async callService(
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    timeoutMs = OPEN_MS,
  ): Promise<HaServiceCallResult> {
    const res = await this.call('call_service', { domain, service, service_data: serviceData }, timeoutMs);
    if (!res.success) {
      return { ok: false, contextId: null, code: res.code, message: res.message || null };
    }
    const raw = res.result as { context?: { id?: unknown } } | null;
    const contextId = typeof raw?.context?.id === 'string' ? raw.context.id : null;
    return { ok: true, contextId, code: null, message: null };
  }

  reconnectNow(): void {
    if (this.#closed) return;
    this.#backoff = null;
    this.#openedAt = 0;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#ha) {
      this.#ha.close();
    } else if (!this.idle) {
      this.#ensureOpen();
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#pinger) clearInterval(this.#pinger);
    this.#timer = null;
    this.#pinger = null;
    for (const entry of this.#subs.values()) {
      entry.gen += 1;
      if (entry.handle) void entry.handle.unsubscribe();
      entry.handle = null;
    }
    this.#subs.clear();
    this.#leases.clear();
    this.#ha?.close();
    this.#ha = null;
  }

  #notifyHealth(): void {
    const h = this.health();
    for (const listener of this.#healthListeners) {
      try {
        listener(h);
      } catch {
        // Listener errors stay local.
      }
    }
  }

  #ensureOpen(): void {
    if (this.#closed || this.#ha?.open || this.#opening || this.#timer) return;
    void this.#openNow();
  }

  async #openNow(): Promise<HaLive | null> {
    if (this.#closed) return null;
    if (this.#ha?.open) return this.#ha;
    if (this.#opening) return this.#opening;
    const run = this.#doOpen().finally(() => {
      if (this.#opening === run) this.#opening = null;
    });
    this.#opening = run;
    return run;
  }

  async #doOpen(): Promise<HaLive | null> {
    let ha: HaLive;
    try {
      ha = await this.opener(this.services, this.#row, OPEN_MS);
    } catch {
      this.#markDown();
      this.#scheduleReconnect();
      return null;
    }
    if (this.#closed) {
      ha.close();
      return null;
    }
    this.#ha = ha;
    this.#clockAheadMs = ha.clockAheadMs ?? null;
    this.#openedAt = this.services.clock().getTime();
    this.#downSince = null;
    this.#notifyHealth();

    void ha.closed.then(() => {
      if (this.#ha !== ha) return;
      this.#ha = null;
      if (this.#pinger) {
        clearInterval(this.#pinger);
        this.#pinger = null;
      }
      for (const entry of this.#subs.values()) entry.handle = null;
      if (!this.#closed) {
        this.#markDown();
        for (const entry of this.#subs.values()) {
          entry.spec.onDisconnected?.(this.#downSince ?? this.services.clock());
        }
        if (!this.idle) this.#scheduleReconnect();
      }
    });

    this.#pinger = setInterval(() => {
      void ha.ping(10_000).then((ok) => {
        if (!ok) ha.close();
      });
    }, PING_EVERY_MS);
    this.#pinger.unref?.();

    // Attach every registered subscription independently on this open socket.
    for (const [key, entry] of [...this.#subs.entries()]) {
      void this.#attachSub(ha, key, entry);
    }
    return ha;
  }

  async #attachSub(ha: HaLive, key: string, entry: SubEntry): Promise<void> {
    const gen = entry.gen;
    entry.spec.onSubscribed?.(this.#clockAheadMs);
    const sub = await ha.subscribeHandle(
      entry.spec.type,
      entry.spec.data,
      (ev) => {
        const cur = this.#subs.get(key);
        if (!cur || cur.gen !== gen || this.#closed) return;
        cur.spec.onEvent(ev);
      },
      OPEN_MS,
    );
    const cur = this.#subs.get(key);
    if (!cur || cur.gen !== gen || this.#closed || this.#ha !== ha) {
      if (sub.result.success) void sub.unsubscribe();
      return;
    }
    if (!sub.result.success) {
      // A single failing subscription does not drop the whole socket unless the socket itself closed.
      this.services.log.warn(
        { connectionId: this.#row.id, sub: key, code: sub.result.code },
        'home assistant live subscription failed',
      );
      return;
    }
    cur.handle = sub;
  }

  #markDown(): void {
    if (!this.#downSince) this.#downSince = this.services.clock();
    this.#notifyHealth();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#timer || this.idle) return;
    const now = this.services.clock().getTime();
    const steady = this.#openedAt && now - this.#openedAt >= STEADY_MS;
    this.#backoff = steady
      ? BACKOFF_FIRST_MS
      : this.#backoff === null
        ? BACKOFF_FIRST_MS
        : Math.min(BACKOFF_MAX_MS, this.#backoff * 2);
    this.#openedAt = 0;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#closed && !this.idle) void this.#openNow();
    }, this.#backoff);
    this.#timer.unref?.();
  }
}

const defaultOpener: HaOpener = (services, row, deadlineMs) =>
  openHomeAssistant(services, row, deadlineMs, { maxPayload: HA_REGISTRY_MAX_BYTES });

/** Per-server pool managing one shared live Home Assistant socket per connection id. */
export class HaLivePool {
  readonly #connections = new Map<string, SharedHaConnection>();
  #stopLifecycle: (() => void) | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    private readonly opener: HaOpener = defaultOpener,
  ) {
    this.#stopLifecycle = onConnectionLifecycle(services, (event) => {
      if (event.type === 'tiers') return;
      const conn = this.#connections.get(event.connectionId);
      if (!conn) return;
      if (event.type === 'removed') {
        conn.close();
        this.#connections.delete(event.connectionId);
      } else {
        conn.reconnectNow();
      }
    });
  }

  #getOrCreate(row: CatalogConnectionRow): SharedHaConnection {
    let conn = this.#connections.get(row.id);
    if (!conn) {
      conn = new SharedHaConnection(this.services, this.opener, row);
      this.#connections.set(row.id, conn);
    } else {
      conn.updateRow(row);
    }
    return conn;
  }

  acquire(row: CatalogConnectionRow, leaseId: string): void {
    if (this.#closed) return;
    this.#getOrCreate(row).acquire(leaseId, row);
  }

  release(connectionId: string, leaseId: string): void {
    const conn = this.#connections.get(connectionId);
    if (!conn) return;
    conn.release(leaseId);
    if (conn.idle) this.#connections.delete(connectionId);
  }

  setSubscription(row: CatalogConnectionRow, key: string, spec: HaSubscriptionSpec): void {
    if (this.#closed) return;
    this.#getOrCreate(row).setSubscription(key, row, spec);
  }

  removeSubscription(connectionId: string, key: string): void {
    const conn = this.#connections.get(connectionId);
    if (!conn) return;
    conn.removeSubscription(key);
    if (conn.idle) this.#connections.delete(connectionId);
  }

  health(connectionId: string): HaConnectionHealth | null {
    return this.#connections.get(connectionId)?.health() ?? null;
  }

  onHealth(connectionId: string, listener: (health: HaConnectionHealth) => void): () => void {
    const conn = this.#connections.get(connectionId);
    if (!conn) return () => undefined;
    return conn.onHealth(listener);
  }

  /**
   * Sends a WebSocket command on the shared socket if one is open for `row`, or opens a short-lived socket
   * with the 32 MiB registry limit if no consumer holds a live connection yet.
   */
  async call(
    row: CatalogConnectionRow,
    type: string,
    data: Record<string, unknown> = {},
    timeoutMs = OPEN_MS,
  ): Promise<HaResult> {
    const existing = this.#connections.get(row.id);
    if (existing) {
      existing.updateRow(row);
      return existing.call(type, data, timeoutMs);
    }
    let ha: HaLive;
    try {
      ha = await this.opener(this.services, row, timeoutMs);
    } catch {
      return { success: false, code: 'unreachable', message: 'Home Assistant is not answering.' };
    }
    try {
      return await ha.call(type, data, timeoutMs);
    } finally {
      ha.close();
    }
  }

  async callService(
    row: CatalogConnectionRow,
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    timeoutMs = OPEN_MS,
  ): Promise<HaServiceCallResult> {
    const existing = this.#connections.get(row.id);
    if (existing) {
      existing.updateRow(row);
      return existing.callService(domain, service, serviceData, timeoutMs);
    }
    const res = await this.call(
      row,
      'call_service',
      { domain, service, service_data: serviceData },
      timeoutMs,
    );
    if (!res.success) {
      return { ok: false, contextId: null, code: res.code, message: res.message || null };
    }
    const raw = res.result as { context?: { id?: unknown } } | null;
    const contextId = typeof raw?.context?.id === 'string' ? raw.context.id : null;
    return { ok: true, contextId, code: null, message: null };
  }

  closeConnection(connectionId: string): void {
    const conn = this.#connections.get(connectionId);
    if (!conn) return;
    conn.close();
    this.#connections.delete(connectionId);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopLifecycle?.();
    this.#stopLifecycle = null;
    for (const conn of this.#connections.values()) conn.close();
    this.#connections.clear();
  }
}

const pools = new WeakMap<Services, HaLivePool>();

/** Returns the server's shared Home Assistant live socket pool (one per `Services`). */
export function haLivePoolFor(services: Services): HaLivePool {
  let pool = pools.get(services);
  if (!pool) {
    pool = new HaLivePool(services);
    pools.set(services, pool);
  }
  return pool;
}

/** Tests only: installs a custom opener-backed pool on `services`. */
export function setHaLivePoolForTest(services: Services, pool: HaLivePool): void {
  pools.get(services)?.close();
  pools.set(services, pool);
}
