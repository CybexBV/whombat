/**
 * Shared live Home Assistant WebSocket pool: one live socket per Home Assistant connection, shared by
 * smart-home triggers and Whombat House.
 *
 * Each consumer registers independent subscriptions (for example triggers' entity list, House's base set,
 * each watched room, and registry update events). Adding, changing, or removing one subscription sends only
 * `subscribe_*` / `unsubscribe_events` on the open socket without restarting the connection or disturbing
 * any other subscription. Failed subscriptions are retried with backoff while the socket stays up.
 *
 * The shared live socket keeps the 4 MiB payload limit so bulk reads never stall or drop triggers; large
 * registry and full-state reads open a short-lived read socket of their own (`withReadSocket`, 32 MiB).
 */
import { eq } from 'drizzle-orm';
import { callTarget } from '../../connections/call-target';
import { onConnectionLifecycle } from '../../connections/lifecycle';
import type { CatalogConnectionRow } from '../../connections/types';
import { catalogConnections } from '../../db/schema/index';
import type { Services } from '../../services';
import {
  HA_REGISTRY_MAX_BYTES,
  type HaLive,
  type HaResult,
  type HaSubscription,
  type OpenHomeAssistantOptions,
  openHomeAssistant,
} from './ha-socket';
import { KIND_MAX_BYTES } from './read';

const OPEN_MS = 15_000;
const PING_EVERY_MS = 60_000;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 5 * 60_000;
const SUB_RETRY_FIRST_MS = 2_000;
const SUB_RETRY_MAX_MS = 60_000;
const STEADY_MS = 60_000;

export type HaOpener = (
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
  options?: OpenHomeAssistantOptions,
) => Promise<HaLive>;

export interface HaLivePoolOptions {
  openMs?: number;
  backoffFirstMs?: number;
  backoffMaxMs?: number;
  subRetryFirstMs?: number;
  subRetryMaxMs?: number;
}

export interface HaSubscriptionSpec {
  /** WebSocket command type, e.g. `subscribe_entities` or `subscribe_events`. */
  type: string;
  /** Command arguments; for `subscribe_entities` must carry non-empty `entity_ids`. */
  data: Record<string, unknown>;
  /** Called for every event emitted by this subscription. */
  onEvent: (event: unknown) => void;
  /** Called once the subscription is confirmed (or immediately before its first event). */
  onSubscribed?: (clockAheadMs: number | null) => void;
  /** Called when the underlying socket drops before reconnecting. */
  onDisconnected?: (downSince: Date, info?: { payloadTooLarge?: boolean }) => void;
}

export interface HaConnectionHealth {
  connected: boolean;
  downSince: Date | null;
  clockAheadMs: number | null;
  /** True only on a disconnect notification caused by exceeding `maxPayload`. */
  payloadTooLarge?: boolean;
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
  retryTimer: NodeJS.Timeout | null;
  retryBackoff: number | null;
}

interface PoolTiming {
  openMs: number;
  backoffFirstMs: number;
  backoffMaxMs: number;
  subRetryFirstMs: number;
  subRetryMaxMs: number;
}

function signatureOf(type: string, data: Record<string, unknown>): string {
  return `${type}:${JSON.stringify(data)}`;
}

async function waitWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  if (ms <= 0) return { timedOut: true };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise.then((value) => ({ timedOut: false as const, value })), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** One shared live Home Assistant socket for a single connection. */
class SharedHaConnection {
  #row: CatalogConnectionRow;
  /** Fingerprint of address + credentials (unchanged across OAuth access-token refreshes). */
  #target: string;
  #ha: HaLive | null = null;
  /** Target fingerprint of the currently open `#ha` socket. */
  #haTarget: string | null = null;
  #opening: Promise<HaLive | null> | null = null;
  /** Monotonic counter invalidating any in-flight open started with an older row. */
  #connectGen = 0;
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
    private readonly timing: PoolTiming,
    row: CatalogConnectionRow,
  ) {
    this.#row = row;
    this.#target = callTarget(row);
  }

  get row(): CatalogConnectionRow {
    return this.#row;
  }

  get target(): string {
    return this.#target;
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

  /**
   * Updates the cached row; reconnects ONLY when address or credentials changed (`callTarget`),
   * or detaches when the connection is no longer active. A token refresh that only bumps `updatedAt`
   * updates the cached row silently without reconnecting.
   */
  updateRow(row: CatalogConnectionRow): void {
    const nextTarget = callTarget(row);
    const targetChanged = nextTarget !== this.#target;
    this.#row = row;
    if (row.status !== 'active') {
      this.#target = nextTarget;
      this.#detachSocket(true);
      return;
    }
    if (targetChanged) {
      this.#target = nextTarget;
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
    if (existing?.retryTimer) clearTimeout(existing.retryTimer);
    const entry: SubEntry = {
      spec,
      signature,
      handle: null,
      gen,
      retryTimer: null,
      retryBackoff: null,
    };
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
    if (existing.retryTimer) clearTimeout(existing.retryTimer);
    this.#subs.delete(key);
    if (existing.handle) void existing.handle.unsubscribe();
    if (this.idle) this.close();
  }

  /**
   * Sends a WebSocket command on the live socket, honouring reconnect backoff (failing fast while
   * the source is down), bounding total wait by `timeoutMs`, and checking that the open socket's
   * target matches `expectedTarget` before sending.
   */
  async call(
    type: string,
    data: Record<string, unknown> = {},
    timeoutMs = this.timing.openMs,
    expectedTarget?: string,
  ): Promise<HaResult> {
    if (this.#closed)
      return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };

    const deadline = Date.now() + timeoutMs;
    let ha = this.#ha?.open ? this.#ha : null;

    if (ha) {
      if (expectedTarget && this.#haTarget !== expectedTarget) {
        return {
          success: false,
          code: 'target_changed',
          message: 'The connection changed before the command was sent.',
        };
      }
    } else {
      // Fail fast while waiting in reconnect backoff after a failure or drop.
      if (this.#timer !== null) {
        return { success: false, code: 'unreachable', message: 'Home Assistant is not answering.' };
      }
      const openPromise = this.#opening ?? this.#openNow();
      const waited = await waitWithTimeout(openPromise, deadline - Date.now());
      if (waited.timedOut) {
        return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
      }
      ha = waited.value?.open ? waited.value : null;
    }

    if (this.#closed || !ha?.open || this.#ha !== ha) {
      return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
    }
    if (expectedTarget && this.#haTarget !== expectedTarget) {
      return {
        success: false,
        code: 'target_changed',
        message: 'The connection changed before the command was sent.',
      };
    }

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
    }
    return ha.call(type, data, remaining);
  }

  /** Calls `call_service` on the live socket and returns the HA context id when accepted. */
  async callService(
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    timeoutMs = this.timing.openMs,
    expectedTarget?: string,
  ): Promise<HaServiceCallResult> {
    const res = await this.call(
      'call_service',
      { domain, service, service_data: serviceData },
      timeoutMs,
      expectedTarget,
    );
    if (!res.success) {
      return { ok: false, contextId: null, code: res.code, message: res.message || null };
    }
    const raw = res.result as { context?: { id?: unknown } } | null;
    const contextId = typeof raw?.context?.id === 'string' ? raw.context.id : null;
    return { ok: true, contextId, code: null, message: null };
  }

  /**
   * Immediately detaches any open or in-flight socket (counting it as closed at once so no call or
   * subscription can go out on it) and opens a fresh socket with the latest connection row.
   */
  reconnectNow(): void {
    if (this.#closed) return;
    this.#backoff = null;
    this.#detachSocket(false);
    if (!this.idle) {
      this.#ensureOpen();
    }
  }

  /**
   * Schedules a quick reconnect after a subscriber narrowed its subscriptions in response to
   * a `maxPayload` socket close. No-op if the socket is already open, opening, closed, or idle.
   */
  scheduleFastReconnect(): void {
    if (this.#closed || this.idle || this.#ha?.open || this.#opening) return;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#backoff = null;
    const delay = Math.min(this.timing.backoffFirstMs, 25);
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#closed && !this.idle) void this.#openNow();
    }, delay);
    this.#timer.unref?.();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#connectGen += 1;
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#pinger) clearInterval(this.#pinger);
    this.#timer = null;
    this.#pinger = null;
    for (const entry of this.#subs.values()) {
      entry.gen += 1;
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
      entry.retryBackoff = null;
      if (entry.handle) void entry.handle.unsubscribe();
      entry.handle = null;
    }
    this.#subs.clear();
    this.#leases.clear();
    const oldHa = this.#ha;
    this.#ha = null;
    this.#haTarget = null;
    this.#opening = null;
    oldHa?.close();
  }

  /** Synchronously detaches the current socket and cancels timers/in-flight opens. */
  #detachSocket(markDown: boolean): void {
    this.#connectGen += 1;
    this.#openedAt = 0;
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#pinger) {
      clearInterval(this.#pinger);
      this.#pinger = null;
    }
    const oldHa = this.#ha;
    this.#ha = null;
    this.#haTarget = null;
    this.#opening = null;
    for (const entry of this.#subs.values()) {
      entry.handle = null;
      if (entry.retryTimer) {
        clearTimeout(entry.retryTimer);
        entry.retryTimer = null;
      }
      entry.retryBackoff = null;
    }
    oldHa?.close();
    if (markDown) {
      this.#markDown();
      const since = this.#downSince ?? this.services.clock();
      for (const entry of this.#subs.values()) entry.spec.onDisconnected?.(since);
    }
  }

  async #loadFreshRow(openGen: number): Promise<CatalogConnectionRow | null> {
    if (typeof this.services.db?.select === 'function') {
      try {
        const [fresh] = await this.services.db
          .select()
          .from(catalogConnections)
          .where(eq(catalogConnections.id, this.#row.id));
        // Check generation before touching cached row or target so an out-of-order DB read never overwrites newer state.
        if (this.#closed || this.#connectGen !== openGen) return null;
        if (fresh?.catalogId !== 'homeassistant' || fresh.status !== 'active') {
          if (fresh) {
            this.#row = fresh;
            this.#target = callTarget(fresh);
          }
          return null;
        }
        this.#row = fresh;
        this.#target = callTarget(fresh);
        return fresh;
      } catch {
        // Fall through to cached row only if DB query itself failed transiently.
        if (this.#closed || this.#connectGen !== openGen) return null;
      }
    }
    if (this.#closed || this.#connectGen !== openGen) return null;
    if (this.#row.status !== 'active') return null;
    return this.#row;
  }

  #notifyHealth(payloadTooLarge = false): void {
    const h: HaConnectionHealth = payloadTooLarge
      ? { ...this.health(), payloadTooLarge: true }
      : this.health();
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

  #recoverIfStranded(isCurrentOpening: () => boolean): void {
    if (isCurrentOpening()) this.#opening = null;
    if (
      !this.#closed &&
      !this.idle &&
      this.#row.status === 'active' &&
      !this.#ha?.open &&
      !this.#opening &&
      !this.#timer
    ) {
      this.#scheduleReconnect();
    }
  }

  async #openNow(): Promise<HaLive | null> {
    if (this.#closed) return null;
    if (this.#ha?.open) return this.#ha;
    if (this.#opening) return this.#opening;
    let run: Promise<HaLive | null> | null = null;
    run = this.#doOpen(() => this.#opening === run).finally(() => {
      if (this.#opening === run) this.#opening = null;
    });
    this.#opening = run;
    return run;
  }

  async #doOpen(isCurrentOpening: () => boolean): Promise<HaLive | null> {
    const openGen = this.#connectGen;
    const rowForOpen = await this.#loadFreshRow(openGen);
    if (this.#closed) return null;
    if (this.#connectGen !== openGen) {
      this.#recoverIfStranded(isCurrentOpening);
      return null;
    }
    if (!rowForOpen) {
      this.#markDown();
      const since = this.#downSince ?? this.services.clock();
      for (const entry of this.#subs.values()) entry.spec.onDisconnected?.(since);
      return null;
    }

    const targetForOpen = callTarget(rowForOpen);
    let ha: HaLive;
    try {
      // Shared live socket keeps the 4 MiB limit so large replies stay on dedicated read sockets.
      ha = await this.opener(this.services, rowForOpen, this.timing.openMs, {
        maxPayload: KIND_MAX_BYTES,
      });
    } catch {
      if (this.#closed) return null;
      if (this.#connectGen !== openGen) {
        this.#recoverIfStranded(isCurrentOpening);
        return null;
      }
      this.#markDown();
      this.#scheduleReconnect();
      return null;
    }

    // Abandon any open that completed after a newer row update, reconnect, or close, without stranding the connection.
    if (this.#closed || this.#connectGen !== openGen || this.#target !== targetForOpen) {
      ha.close();
      this.#recoverIfStranded(isCurrentOpening);
      return null;
    }

    this.#ha = ha;
    this.#haTarget = targetForOpen;
    this.#clockAheadMs = ha.clockAheadMs ?? null;
    this.#openedAt = this.services.clock().getTime();
    this.#downSince = null;

    void ha.closed.then(() => {
      if (this.#ha !== ha) return;
      const payloadTooLarge = Boolean(ha.payloadTooLarge);
      this.#ha = null;
      this.#haTarget = null;
      if (this.#pinger) {
        clearInterval(this.#pinger);
        this.#pinger = null;
      }
      for (const entry of this.#subs.values()) {
        entry.handle = null;
        if (entry.retryTimer) {
          clearTimeout(entry.retryTimer);
          entry.retryTimer = null;
        }
        entry.retryBackoff = null;
      }
      if (!this.#closed) {
        // Schedule reconnect before notifying so any subscription update inside listeners won't race `#openNow`.
        if (!this.idle) this.#scheduleReconnect();
        this.#markDown(payloadTooLarge);
        const since = this.#downSince ?? this.services.clock();
        for (const entry of [...this.#subs.values()]) {
          entry.spec.onDisconnected?.(since, { payloadTooLarge });
        }
        if (this.idle && this.#timer) {
          clearTimeout(this.#timer);
          this.#timer = null;
        }
      }
    });

    this.#pinger = setInterval(() => {
      void ha.ping(10_000).then((ok) => {
        if (!ok) ha.close();
      });
    }, PING_EVERY_MS);
    this.#pinger.unref?.();

    // Attach pre-existing subscriptions before firing health listeners so a listener adding a new
    // subscription on connect attaches once instead of twice.
    for (const [key, entry] of [...this.#subs.entries()]) {
      void this.#attachSub(ha, key, entry);
    }
    this.#notifyHealth();
    return ha;
  }

  async #attachSub(ha: HaLive, key: string, entry: SubEntry): Promise<void> {
    const gen = entry.gen;
    if (entry.retryTimer) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = null;
    }
    let notifiedSubscribed = false;
    const markSubscribed = () => {
      if (notifiedSubscribed) return;
      notifiedSubscribed = true;
      const cur = this.#subs.get(key);
      if (cur === entry && cur.gen === gen && !this.#closed && this.#ha === ha) {
        cur.spec.onSubscribed?.(this.#clockAheadMs);
      }
    };

    const sub = await ha.subscribeHandle(
      entry.spec.type,
      entry.spec.data,
      (ev) => {
        const cur = this.#subs.get(key);
        if (cur !== entry || cur.gen !== gen || this.#closed || this.#ha !== ha) return;
        markSubscribed();
        cur.spec.onEvent(ev);
      },
      this.timing.openMs,
    );

    const cur = this.#subs.get(key);
    if (cur !== entry || cur.gen !== gen || this.#closed || this.#ha !== ha) {
      if (sub.result.success) void sub.unsubscribe();
      return;
    }
    if (!sub.result.success) {
      // Retry failed subscriptions with backoff while the live socket stays up.
      this.services.log.warn(
        { connectionId: this.#row.id, sub: key, code: sub.result.code },
        'home assistant live subscription failed; retrying with backoff',
      );
      if (ha.open) {
        entry.retryBackoff =
          entry.retryBackoff === null
            ? this.timing.subRetryFirstMs
            : Math.min(this.timing.subRetryMaxMs, entry.retryBackoff * 2);
        entry.retryTimer = setTimeout(() => {
          entry.retryTimer = null;
          if (
            !this.#closed &&
            this.#subs.get(key) === entry &&
            entry.gen === gen &&
            this.#ha === ha &&
            ha.open
          ) {
            void this.#attachSub(ha, key, entry);
          }
        }, entry.retryBackoff);
        entry.retryTimer.unref?.();
      }
      return;
    }
    entry.retryBackoff = null;
    cur.handle = sub;
    markSubscribed();
  }

  #markDown(payloadTooLarge = false): void {
    if (!this.#downSince) this.#downSince = this.services.clock();
    this.#notifyHealth(payloadTooLarge);
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#timer || this.idle) return;
    const now = this.services.clock().getTime();
    const steady = this.#openedAt && now - this.#openedAt >= STEADY_MS;
    this.#backoff = steady
      ? this.timing.backoffFirstMs
      : this.#backoff === null
        ? this.timing.backoffFirstMs
        : Math.min(this.timing.backoffMaxMs, this.#backoff * 2);
    this.#openedAt = 0;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (!this.#closed && !this.idle) void this.#openNow();
    }, this.#backoff);
    this.#timer.unref?.();
  }
}

const defaultOpener: HaOpener = (services, row, deadlineMs, options) =>
  openHomeAssistant(services, row, deadlineMs, options);

/** Per-server pool managing one shared live Home Assistant socket per connection id. */
export class HaLivePool {
  readonly #connections = new Map<string, SharedHaConnection>();
  readonly #timing: PoolTiming;
  #stopLifecycle: (() => void) | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    private readonly opener: HaOpener = defaultOpener,
    options: HaLivePoolOptions = {},
  ) {
    this.#timing = {
      openMs: options.openMs ?? OPEN_MS,
      backoffFirstMs: options.backoffFirstMs ?? BACKOFF_FIRST_MS,
      backoffMaxMs: options.backoffMaxMs ?? BACKOFF_MAX_MS,
      subRetryFirstMs: options.subRetryFirstMs ?? SUB_RETRY_FIRST_MS,
      subRetryMaxMs: options.subRetryMaxMs ?? SUB_RETRY_MAX_MS,
    };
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
      conn = new SharedHaConnection(this.services, this.opener, this.#timing, row);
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
   * Opens a short-lived socket of its own with the 32 MiB reply limit for bulk reads (registries,
   * `get_entries`, `get_states`) and closes it when `fn` finishes so big replies never stall or
   * drop triggers on the shared live socket.
   */
  async withReadSocket<T>(
    row: CatalogConnectionRow,
    timeoutMs: number,
    fn: (ha: HaLive) => Promise<T>,
  ): Promise<T> {
    const ha = await this.opener(this.services, row, timeoutMs, { maxPayload: HA_REGISTRY_MAX_BYTES });
    try {
      return await fn(ha);
    } finally {
      ha.close();
    }
  }

  /**
   * Sends a WebSocket command on the shared socket if one is open for `row`, or opens a short-lived
   * 4 MiB socket if no consumer holds a live connection yet. Verifies target fingerprint and honours
   * backoff and `timeoutMs`.
   */
  async call(
    row: CatalogConnectionRow,
    type: string,
    data: Record<string, unknown> = {},
    timeoutMs = this.#timing.openMs,
  ): Promise<HaResult> {
    const expectedTarget = callTarget(row);
    const existing = this.#connections.get(row.id);
    if (existing) {
      return existing.call(type, data, timeoutMs, expectedTarget);
    }
    const deadline = Date.now() + timeoutMs;
    let ha: HaLive;
    let timedOut = false;
    try {
      const openPromise = this.opener(this.services, row, timeoutMs, { maxPayload: KIND_MAX_BYTES });
      void openPromise.then(
        (openedHa) => {
          if (timedOut) openedHa.close();
        },
        () => undefined,
      );
      const opened = await waitWithTimeout(openPromise, timeoutMs);
      if (opened.timedOut) {
        timedOut = true;
        return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
      }
      ha = opened.value;
    } catch {
      return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
    }
    try {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return { success: false, code: 'not_sent', message: 'Home Assistant could not be reached.' };
      }
      return await ha.call(type, data, remaining);
    } finally {
      ha.close();
    }
  }

  async callService(
    row: CatalogConnectionRow,
    domain: string,
    service: string,
    serviceData: Record<string, unknown>,
    timeoutMs = this.#timing.openMs,
  ): Promise<HaServiceCallResult> {
    const expectedTarget = callTarget(row);
    const existing = this.#connections.get(row.id);
    if (existing) {
      return existing.callService(domain, service, serviceData, timeoutMs, expectedTarget);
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

  scheduleFastReconnect(connectionId: string): void {
    this.#connections.get(connectionId)?.scheduleFastReconnect();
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
