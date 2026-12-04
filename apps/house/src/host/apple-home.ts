// The house service's side of Whombat's Apple Home bridge: starts the bridge (`../homekit/`, loaded only once the
// owner turned Apple Home on, so boxes without it never load hap-nodejs) when the server says so, gives it its one
// listener port, the home network to announce on and the sealed store for its pairing keys, feeds it the house the
// server hands over, and sends every write from Apple Home back to the server, which runs it through the house's own
// action path and answers. A failure to start is a status the owner sees, retried by itself, never a crash.
import { randomBytes } from 'node:crypto';
import {
  APPLE_HOME_ANSWER_TIMEOUT_MS,
  APPLE_HOME_WRITE_TTL_MS,
  EMPTY_APPLE_HOME_PICKS,
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseActionOutcome,
  type HouseAppleHomeBridgeState,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomePicks,
  type HouseAppleHomeProblem,
  type HouseAppleHomeSnapshot,
  type HouseAppleHomeStateChange,
  type HouseServicePush,
} from '@whombat/core';
import type * as HomeKitModule from '../homekit/index.js';
import type { HouseStore, ServiceKv } from '../store/store.js';
import { HouseHostError, type HouseLogger } from './helpers.js';

type HomeKit = typeof HomeKitModule;
type Bridge = ReturnType<HomeKit['createHomeKitBridge']>;
type Transport = NonNullable<Parameters<HomeKit['createHomeKitBridge']>[0]['transport']>;

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type AppleHomePush = DistributeOmit<
  Extract<HouseServicePush, { event: 'homekit_act' | 'homekit_status' }>,
  'v'
>;

/** The store scope that holds the bridge's identity, pairings and HAP caches. */
export const APPLE_HOME_STORE_SCOPE = 'apple_home';
/** Which house the stored identity and pairings belong to. */
const HOUSE_KEY = 'whombat.houseId';

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** After the server has been gone this long, Apple Home shows the devices as not responding instead of old states. */
const SERVER_GONE_GRACE_MS = 30_000;

export interface AppleHomeHostOptions {
  storage: ServiceKv;
  /** The bridge's one listener port, kept across restarts; throws when the block has no free port left. */
  allocatePort: () => number;
  /** The box's address on the home network (where Apple Home looks for the bridge), or null when unknown. */
  homeAddress: () => string | null;
  emit: (push: AppleHomePush) => void;
  log: HouseLogger;
  now?: () => number;
  initialPaused?: boolean;
  /** Loads the bridge module; the default imports `../homekit/index.js` on first use. */
  load?: () => Promise<HomeKit>;
  /** Tests: the bridge's transport (an in-memory one opens no sockets). */
  transport?: () => Transport;
  retryTiming?: { firstMs: number; maxMs: number };
  /** How long a write waits for the server's answer. */
  answerTimeoutMs?: number;
  writeTtlMs?: number;
  serverGoneGraceMs?: number;
}

/** Tests: the bridge's loader, in-memory transport and short timings. */
export type AppleHomeTestOptions = Pick<
  AppleHomeHostOptions,
  'load' | 'transport' | 'retryTiming' | 'answerTimeoutMs' | 'writeTtlMs' | 'serverGoneGraceMs'
>;

/** A house service's bridge: its pairing data sealed in the store, its port kept in the listener block. */
export function appleHomeHostIn(
  store: HouseStore,
  listenPorts: { first: number; last: number } | null,
  options: Omit<AppleHomeHostOptions, 'storage' | 'allocatePort'>,
): AppleHomeHost {
  return new AppleHomeHost({
    ...options,
    storage: store.serviceStore(APPLE_HOME_STORE_SCOPE),
    allocatePort: () => {
      const [port] = store.ensureIntegrationPorts('service:apple_home', 1, listenPorts);
      if (port === undefined) throw new Error('No listener port block is configured.');
      return port;
    },
  });
}

interface PendingWrite {
  resolve: (outcome: {
    outcome: HouseActionOutcome;
    errorCode: HouseActionErrorCode | null;
    detail: string | null;
  }) => void;
  timer: NodeJS.Timeout;
}

function errorProblem(err: unknown): HouseAppleHomeProblem {
  const code = (err as { code?: unknown } | null)?.code;
  return code === 'EADDRINUSE' || code === 'EACCES' ? 'port_busy' : 'start_failed';
}

/** A copy of the house with every device not responding, for when the server is gone too long. */
function unavailableHouse(house: HouseAppleHomeSnapshot): HouseAppleHomeSnapshot {
  return {
    ...house,
    devices: house.devices.map((dev) => ({
      ...dev,
      available: false,
      stale: true,
      capabilities: dev.capabilities.map((cap) => ({
        ...cap,
        available: false,
        state: { ...cap.state, available: false, stale: true },
      })),
    })),
  };
}

export class AppleHomeHost {
  readonly #opts: AppleHomeHostOptions;
  readonly #now: () => number;
  readonly #retryFirstMs: number;
  readonly #retryMaxMs: number;
  readonly #answerTimeoutMs: number;
  readonly #writeTtlMs: number;
  readonly #serverGoneGraceMs: number;
  readonly #pending = new Map<string, PendingWrite>();
  readonly #watched = new WeakSet<object>();

  #enabled = false;
  #houseId: string | null = null;
  #picks: HouseAppleHomePicks = EMPTY_APPLE_HOME_PICKS;
  #house: HouseAppleHomeSnapshot | null = null;
  #paused: boolean;
  #closed = false;
  #serverConnected = false;
  #serverGoneTimer: NodeJS.Timeout | null = null;

  #module: HomeKit | null = null;
  #bridge: Bridge | null = null;
  #running = false;
  #port: number | null = null;
  #boundAddress: string | null = null;
  #state: HouseAppleHomeBridgeState = 'off';
  #problem: HouseAppleHomeProblem | null = null;
  #since: number | null = null;
  #retryTimer: NodeJS.Timeout | null = null;
  #retryBackoffMs: number | null = null;
  #lastPushed = '';
  #tail: Promise<void> = Promise.resolve();

  constructor(options: AppleHomeHostOptions) {
    this.#opts = options;
    this.#now = options.now ?? (() => Date.now());
    this.#retryFirstMs = options.retryTiming?.firstMs ?? RETRY_FIRST_MS;
    this.#retryMaxMs = options.retryTiming?.maxMs ?? RETRY_MAX_MS;
    this.#writeTtlMs = options.writeTtlMs ?? APPLE_HOME_WRITE_TTL_MS;
    this.#answerTimeoutMs = options.answerTimeoutMs ?? APPLE_HOME_ANSWER_TIMEOUT_MS;
    this.#serverGoneGraceMs = options.serverGoneGraceMs ?? SERVER_GONE_GRACE_MS;
    this.#paused = Boolean(options.initialPaused);
  }

  get running(): boolean {
    return this.#running;
  }

  // -------------------------------------------------------------------------------------------------------------
  // What the server says
  // -------------------------------------------------------------------------------------------------------------

  /** Turns the bridge on or off for a house, with the owner's picks and (when known) the picked devices. */
  async configure(params: {
    enabled: boolean;
    houseId: string | null;
    picks: HouseAppleHomePicks;
    snapshot: HouseAppleHomeSnapshot | null;
  }): Promise<HouseAppleHomeBridgeStatus> {
    if (this.#closed) return this.status(false);
    const houseChanged = params.houseId !== this.#houseId;
    this.#enabled = params.enabled && params.houseId !== null;
    this.#houseId = params.houseId;
    this.#picks = params.picks;
    if (houseChanged) this.#house = null;
    if (params.snapshot) this.#house = params.snapshot;

    if (houseChanged) {
      await this.#serial(() => this.#dropBridge());
    } else if (this.#bridge) {
      this.#safely('update exposure', (bridge) => bridge.updateExposure(params.picks));
      if (params.snapshot)
        this.#safely('update house', (bridge) =>
          bridge.updateHouse(params.snapshot as HouseAppleHomeSnapshot),
        );
    }
    await this.#serial(() => this.#sync());
    return this.status(false);
  }

  /** A newer house or changed states for the bridge. */
  update(params: {
    houseId: string;
    snapshot?: HouseAppleHomeSnapshot;
    states?: readonly HouseAppleHomeStateChange[];
  }): { accepted: boolean } {
    if (this.#closed || !this.#enabled || params.houseId !== this.#houseId) return { accepted: false };
    if (params.snapshot) {
      const waiting = this.#house === null;
      this.#house = params.snapshot;
      this.#safely('update house', (bridge) => bridge.updateHouse(params.snapshot as HouseAppleHomeSnapshot));
      if (waiting) void this.#serial(() => this.#sync());
    }
    if (params.states?.length) {
      if (!this.#house) return { accepted: Boolean(params.snapshot) };
      this.#house = this.#withStates(this.#house, params.states);
      for (const change of params.states) {
        this.#safely('apply state', (bridge) =>
          bridge.applyStateChange(change.deviceId, change.capabilityId, change.state),
        );
      }
    }
    return { accepted: true };
  }

  /** The server's answer to one write from Apple Home. */
  answer(params: {
    requestId: string;
    outcome: HouseActionOutcome;
    errorCode: HouseActionErrorCode | null;
    detail: string | null;
  }): { delivered: boolean } {
    const pending = this.#pending.get(params.requestId);
    if (!pending) return { delivered: false };
    this.#pending.delete(params.requestId);
    clearTimeout(pending.timer);
    pending.resolve({ outcome: params.outcome, errorCode: params.errorCode, detail: params.detail });
    return { delivered: true };
  }

  /** Removes one paired Apple device, or all of them; the setup code stays. */
  async unpair(controllerId?: string): Promise<HouseAppleHomeBridgeStatus> {
    const bridge = this.#bridge;
    if (!bridge) {
      throw new HouseHostError('not_supported', 'Apple Home is off on this Whombat.');
    }
    await this.#serial(async () => {
      try {
        await bridge.unpair(controllerId);
        this.#pushStatus();
      } catch (err) {
        // Revoking worked; only the listener's restart failed. Try again like any other start failure.
        this.#running = false;
        this.#fail(errorProblem(err), err);
      }
    });
    return this.status(false);
  }

  /** A new bridge: every pairing forgotten, a new setup code. */
  async reset(): Promise<HouseAppleHomeBridgeStatus> {
    await this.#serial(async () => {
      const bridge = this.#bridge;
      if (bridge) {
        try {
          await bridge.reset();
          this.#watchPairing();
          this.#pushStatus();
        } catch (err) {
          this.#running = false;
          this.#fail(errorProblem(err), err);
        }
        return;
      }
      // Off: forget everything the bridge kept without loading it; the next start makes a new identity. The store
      // stays the house's, so a later start for another house still knows to wipe it first.
      for (const key of this.#opts.storage.keys()) this.#opts.storage.delete(key);
      if (this.#houseId) this.#opts.storage.set(HOUSE_KEY, this.#houseId);
    });
    return this.status(true);
  }

  // -------------------------------------------------------------------------------------------------------------
  // What the house service says
  // -------------------------------------------------------------------------------------------------------------

  /** A restored box waits paused: its bridge must not answer for the house until the owner releases it. */
  async setPaused(paused: boolean): Promise<void> {
    if (this.#paused === paused) return;
    this.#paused = paused;
    await this.#serial(() => this.#sync());
  }

  /** The box's home-network address changed: announce the bridge there instead. */
  async setHomeAddress(): Promise<void> {
    await this.#serial(async () => {
      const address = this.#opts.homeAddress();
      if (!this.#bridge || !address || address === this.#boundAddress) {
        await this.#sync();
        return;
      }
      try {
        await this.#bridge.rebind([address]);
        this.#boundAddress = address;
      } catch (err) {
        this.#running = false;
        this.#fail(errorProblem(err), err);
      }
    });
  }

  /** Whether the server is connected; while it is gone, writes fail at once, and after a while states go stale. */
  setServerConnected(connected: boolean): void {
    if (this.#serverConnected === connected) return;
    this.#serverConnected = connected;
    if (this.#serverGoneTimer) {
      clearTimeout(this.#serverGoneTimer);
      this.#serverGoneTimer = null;
    }
    if (connected) return;
    this.#serverGoneTimer = setTimeout(() => {
      this.#serverGoneTimer = null;
      if (this.#serverConnected || !this.#house) return;
      this.#house = unavailableHouse(this.#house);
      this.#safely('mark unavailable', (bridge) => bridge.updateHouse(this.#house as HouseAppleHomeSnapshot));
    }, this.#serverGoneGraceMs);
    this.#serverGoneTimer.unref?.();
  }

  status(withPairing: boolean): HouseAppleHomeBridgeStatus {
    let paired = false;
    let controllers: HouseAppleHomeBridgeStatus['controllers'] = [];
    let pairing: HouseAppleHomeBridgeStatus['pairing'] = null;
    if (this.#bridge) {
      try {
        const info = this.#bridge.pairingInfo();
        paired = info.paired;
        controllers = info.pairedControllers.map((c) => ({ id: c.id, isAdmin: c.isAdmin }));
        if (withPairing) pairing = { setupCode: info.pincode, setupUri: info.setupUri };
      } catch (err) {
        this.#opts.log.warn('Apple Home pairing info could not be read', { err: String(err) });
      }
    }
    return {
      state: this.#state,
      problem: this.#problem,
      since: this.#since !== null ? new Date(this.#since).toISOString() : null,
      port: this.#port,
      paired,
      controllers,
      bridgedCount: this.#running && this.#bridge ? this.#bridge.exposedDeviceIds().length : 0,
      houseId: this.#houseId,
      pairing,
    };
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#serverGoneTimer) clearTimeout(this.#serverGoneTimer);
    this.#serverGoneTimer = null;
    this.#clearRetry();
    this.#failPending();
    await this.#serial(() => this.#dropBridge());
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------------------

  /** Runs lifecycle steps one at a time, so a start never overlaps a stop or a reset. */
  #serial(fn: () => Promise<void>): Promise<void> {
    const run = this.#tail.then(fn, fn);
    this.#tail = run.catch((err) => {
      this.#opts.log.error('Apple Home bridge step failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    });
    return this.#tail;
  }

  #safely(what: string, fn: (bridge: Bridge) => void): void {
    const bridge = this.#bridge;
    if (!bridge) return;
    try {
      fn(bridge);
    } catch (err) {
      this.#opts.log.warn(`Apple Home bridge could not ${what}`, {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * The identity and pairings belong to one house: Apple devices paired with another house (a removed one, or another
   * household's on the same box) must never see this one, so a new house starts with a new bridge.
   */
  #bindHouse(houseId: string): void {
    const storage = this.#opts.storage;
    if (storage.get(HOUSE_KEY) === houseId) return;
    // Keys kept for another house, or kept without one, are never this house's: its Apple devices start unpaired.
    for (const key of storage.keys()) storage.delete(key);
    storage.set(HOUSE_KEY, houseId);
  }

  /** Pairing and unpairing happen in Apple Home itself: tell the owner's screens when they do. */
  #watchPairing(): void {
    const hap = this.#bridge?.hapBridge();
    if (!hap || this.#watched.has(hap)) return;
    this.#watched.add(hap);
    hap.on('paired', () => this.#pushStatus());
    hap.on('unpaired', () => this.#pushStatus());
  }

  #withStates(
    house: HouseAppleHomeSnapshot,
    changes: readonly HouseAppleHomeStateChange[],
  ): HouseAppleHomeSnapshot {
    const byDevice = new Map<string, Map<string, HouseAppleHomeStateChange['state']>>();
    for (const c of changes) {
      const caps = byDevice.get(c.deviceId) ?? new Map();
      caps.set(c.capabilityId, c.state);
      byDevice.set(c.deviceId, caps);
    }
    return {
      ...house,
      devices: house.devices.map((dev) => {
        const caps = byDevice.get(dev.id);
        if (!caps) return dev;
        return {
          ...dev,
          capabilities: dev.capabilities.map((cap) => {
            const state = caps.get(cap.id);
            return state ? { ...cap, available: state.available, state } : cap;
          }),
        };
      }),
    };
  }

  #setState(state: HouseAppleHomeBridgeState, problem: HouseAppleHomeProblem | null = null): void {
    if (state !== this.#state || problem !== this.#problem) {
      this.#state = state;
      this.#problem = problem;
      this.#since = this.#now();
    }
    this.#pushStatus();
  }

  #pushStatus(): void {
    if (this.#closed) return;
    const status = this.status(false);
    const key = JSON.stringify({ ...status, since: null });
    if (key === this.#lastPushed) return;
    this.#lastPushed = key;
    this.#opts.emit({ kind: 'push', event: 'homekit_status', status });
  }

  #fail(problem: HouseAppleHomeProblem, err?: unknown): void {
    this.#opts.log.warn('Apple Home bridge is not running', {
      problem,
      ...(err ? { err: err instanceof Error ? err.message : String(err) } : {}),
    });
    this.#setState('failed', problem);
    this.#scheduleRetry();
  }

  #scheduleRetry(): void {
    if (this.#closed || this.#retryTimer) return;
    this.#retryBackoffMs =
      this.#retryBackoffMs === null
        ? this.#retryFirstMs
        : Math.min(this.#retryMaxMs, this.#retryBackoffMs * 2);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#serial(() => this.#sync());
    }, this.#retryBackoffMs);
    this.#retryTimer.unref?.();
  }

  #clearRetry(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  #failPending(): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.resolve({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    }
  }

  async #stopBridge(): Promise<void> {
    if (!this.#bridge || !this.#running) return;
    try {
      await this.#bridge.stop();
    } catch (err) {
      this.#opts.log.warn('Apple Home bridge stop failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
    this.#running = false;
  }

  async #dropBridge(): Promise<void> {
    await this.#stopBridge();
    this.#bridge = null;
    this.#boundAddress = null;
  }

  /** Brings the bridge to where it should be: running for the house, or stopped. */
  async #sync(): Promise<void> {
    if (this.#closed) return;
    if (!this.#enabled) {
      this.#clearRetry();
      this.#retryBackoffMs = null;
      // Off holds nothing: no listener, no accessories; the identity and pairings stay in the store.
      await this.#dropBridge();
      this.#failPending();
      this.#setState('off');
      return;
    }
    if (this.#paused) {
      this.#clearRetry();
      await this.#stopBridge();
      this.#failPending();
      this.#setState('paused');
      return;
    }
    if (!this.#house) {
      this.#setState('waiting');
      return;
    }
    if (this.#running) {
      this.#setState('running');
      return;
    }
    this.#clearRetry();
    this.#setState('starting');

    let port: number;
    try {
      port = this.#opts.allocatePort();
    } catch (err) {
      this.#fail('no_port', err);
      return;
    }
    const address = this.#opts.homeAddress();
    if (!address && !this.#opts.transport) {
      this.#fail('no_home_network');
      return;
    }

    try {
      if (!this.#module) {
        this.#module = await (this.#opts.load ?? (() => import('../homekit/index.js')))();
      }
      if (!this.#bridge || this.#port !== port) {
        if (this.#houseId) this.#bindHouse(this.#houseId);
        this.#bridge = this.#module.createHomeKitBridge({
          initialHouse: this.#house,
          act: (deviceId, capabilityId, command) => this.#write(deviceId, capabilityId, command),
          storage: this.#opts.storage,
          exposure: this.#picks,
          port,
          bind: address ? [address] : undefined,
          log: this.#opts.log,
          ...(this.#opts.transport ? { transport: this.#opts.transport() } : {}),
        });
        this.#watchPairing();
        this.#boundAddress = address;
      } else {
        this.#bridge.updateExposure(this.#picks);
        this.#bridge.updateHouse(this.#house);
        if (address && address !== this.#boundAddress) {
          await this.#bridge.rebind([address]);
          this.#boundAddress = address;
        }
      }
      this.#port = port;
      await this.#bridge.start();
    } catch (err) {
      this.#running = false;
      this.#fail(errorProblem(err), err);
      return;
    }
    if (this.#closed || !this.#enabled || this.#paused) {
      await this.#stopBridge();
      return;
    }
    this.#running = true;
    this.#retryBackoffMs = null;
    this.#setState('running');
  }

  /** One write from Apple Home: asks the server to run it as the Apple Home signer and waits for its answer. */
  #write(
    deviceId: string,
    capabilityId: string,
    action: HouseActionCommand,
  ): Promise<{ outcome: HouseActionOutcome; errorCode: HouseActionErrorCode | null; detail: string | null }> {
    const houseId = this.#houseId;
    if (this.#closed || !this.#running || !houseId || !this.#serverConnected) {
      return Promise.resolve({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    }
    const requestId = `hka_${randomBytes(9).toString('base64url')}`;
    const notAfter = new Date(this.#now() + this.#writeTtlMs).toISOString();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        resolve({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
      }, this.#answerTimeoutMs);
      timer.unref?.();
      this.#pending.set(requestId, { resolve, timer });
      this.#opts.emit({
        kind: 'push',
        event: 'homekit_act',
        requestId,
        houseId,
        deviceId,
        capabilityId,
        action,
        notAfter,
      });
    });
  }
}
