// HouseHost: owns integration definitions, runs enabled instances, tracks cached/live devices, state,
// health, discovery, setup sessions, actions, stills, restore/quarantine pausing, and backup export.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type {
  HouseActionCommand,
  HouseCapabilityKind,
  HouseCapabilityState,
  HouseDeviceRemoveOutcome,
  HouseIntegrationId,
  HouseNativeFound,
  HouseServiceActResult,
  HouseServiceDevicesResult,
  HouseServiceExportResult,
  HouseServiceInstanceDevices,
  HouseServiceInstanceInfo,
  HouseServiceIntegrationInfo,
  HouseServiceNativeDevice,
  HouseServicePush,
  HouseServiceStatusResult,
  HouseSetupAnswer,
  HouseSetupTurn,
  HouseSourceDownReason,
} from '@whombat/core';
import type {
  AnyIntegration,
  InstanceEvents,
  InstanceStore,
  IntegrationContext,
  IntegrationInstance,
  NativeDevice,
  NativeDeviceRemoveResult,
  SetupResult,
} from '../integrations/integration.js';
import { createHouseFetch } from '../net/fetch.js';
import { detectLocalIpv4 } from '../net/interfaces.js';
import { MdnsResponder } from '../net/mdns.js';
import {
  DEFAULT_SERIAL_BRIDGE_PORTS,
  type ListSerialDevicesOptions,
  listSerialDevices,
  openSerialBridge,
  type SerialBridgeHooks,
} from '../net/serial.js';
import { HOUSE_SSDP_LOCAL_PORT, SsdpSearcher } from '../net/ssdp.js';
import type { HouseStore, StoredInstance } from '../store/store.js';
import {
  configPreservesIdentity,
  createStagingStore,
  defaultLogger,
  HouseHostError,
  type HouseLogger,
  jsonValuesEqual,
  normalizeDevice,
  parseLiveConfigUpdate,
  type StagingStore,
} from './helpers.js';

export { HouseHostError, type HouseLogger };

const SETUP_TTL_MS = 15 * 60 * 1000;
const MAX_ACTIVE_SETUPS = 32;
const DEFAULT_DISCOVER_TIMEOUT_MS = 5_000;
const INSTANCE_RETRY_FIRST_MS = 2_000;
const INSTANCE_RETRY_MAX_MS = 60_000;
const STOP_INSTANCE_TIMEOUT_MS = 5_000;
const REMOVE_INSTANCE_TIMEOUT_MS = 10_000;
const CONFIG_UPDATE_MIN_INTERVAL_MS = 60_000;

/**
 * Integrations whose controller binds a single box-wide fixed port (Matter binds UDP 5541) and therefore allow at
 * most one instance per box.
 */
const SINGLE_INSTANCE_INTEGRATIONS: ReadonlySet<HouseIntegrationId> = new Set(['matter']);

export interface HouseHostOptions {
  store: HouseStore;
  integrations: readonly AnyIntegration[];
  backupDir: string | null;
  listenPorts?: { first: number; last: number } | null;
  bridgePorts?: { first: number; last: number } | null;
  localAddress?: string | null;
  initialPaused?: boolean;
  now?: () => number;
  log?: HouseLogger;
  /** Injectable context factory for tests (replaces live fetch/mDNS/SSDP). */
  createContext?: (signal: AbortSignal, scope: string) => IntegrationContext;
  /** Short retry timing override for tests. */
  retryTiming?: { firstMs: number; maxMs: number };
  /** Short `remove()` timeout override for tests (defaults to 10s). */
  removeTimeoutMs?: number;
  /** Injectable serial device/bridge hooks for tests. */
  serial?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
}

interface InstanceRuntime {
  stored: StoredInstance;
  generation: number;
  controller: AbortController | null;
  instance: IntegrationInstance | null;
  devices: HouseServiceNativeDevice[];
  states: Map<string, Map<string, HouseCapabilityState>>;
  answering: boolean;
  downSince: number | null;
  downReason: HouseSourceDownReason | null;
  retryTimer: NodeJS.Timeout | null;
  retryBackoffMs: number | null;
  lastConfigSavedAt: number | null;
}

interface ActiveSetup {
  setupId: string;
  integration: AnyIntegration;
  state: unknown;
  controller: AbortController;
  stagingStore: StagingStore;
  stagingDataDir: string | null;
  /** Non-null when routing setup turns to an already-running `single` instance (does not create a new instance). */
  targetInstanceId: string | null;
  targetGeneration: number | null;
  /** Non-null when re-running setup to repair an existing instance's sealed config in place. */
  repairInstanceId: string | null;
  expiresAt: number;
  busy: boolean;
}

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type HousePushPayload = DistributeOmit<HouseServicePush, 'v'>;
export type PushListener = (push: HousePushPayload) => void;

function cloneState(s: HouseCapabilityState): HouseCapabilityState {
  return { ...s };
}

export class HouseHost {
  readonly store: HouseStore;
  readonly #integrations = new Map<HouseIntegrationId, AnyIntegration>();
  readonly #runtimes = new Map<string, InstanceRuntime>();
  readonly #setups = new Map<string, ActiveSetup>();
  readonly #pushListeners = new Set<PushListener>();
  readonly #backupDir: string | null;
  readonly #listenPorts: { first: number; last: number } | null;
  readonly #bridgePorts: { first: number; last: number };
  readonly #bridgePortsInUse = new Set<number>();
  readonly #now: () => number;
  readonly #log: HouseLogger;
  readonly #createContext?: (signal: AbortSignal, scope: string) => IntegrationContext;
  readonly #retryFirstMs: number;
  readonly #retryMaxMs: number;
  readonly #removeTimeoutMs: number;
  readonly #serialOptions?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
  readonly #mdns = new MdnsResponder();
  readonly #ssdp: SsdpSearcher;

  #localAddress: string | null;
  #paused: boolean;
  #ready = false;
  #started = false;
  #closed = false;

  constructor(options: HouseHostOptions) {
    this.store = options.store;
    this.#backupDir = options.backupDir;
    // The first port of the listener block (e.g. 21000 of 21000-21049) is reserved for shared SSDP searches
    // so replies return to a port open in the firewall; integrations receive ports starting at `first + 1`.
    const ssdpPort = options.listenPorts?.first ?? HOUSE_SSDP_LOCAL_PORT;
    this.#ssdp = new SsdpSearcher({ localPort: ssdpPort });
    this.#listenPorts =
      options.listenPorts && options.listenPorts.last > options.listenPorts.first
        ? { first: options.listenPorts.first + 1, last: options.listenPorts.last }
        : null;
    this.#bridgePorts = options.bridgePorts ?? DEFAULT_SERIAL_BRIDGE_PORTS;
    this.#localAddress =
      options.localAddress !== undefined ? options.localAddress?.trim() || null : detectLocalIpv4();
    this.#now = options.now ?? (() => Date.now());
    this.#log = options.log ?? defaultLogger();
    this.#createContext = options.createContext;
    this.#retryFirstMs = options.retryTiming?.firstMs ?? INSTANCE_RETRY_FIRST_MS;
    this.#retryMaxMs = options.retryTiming?.maxMs ?? INSTANCE_RETRY_MAX_MS;
    this.#removeTimeoutMs = options.removeTimeoutMs ?? REMOVE_INSTANCE_TIMEOUT_MS;
    this.#serialOptions = options.serial;
    this.#paused = Boolean(options.initialPaused) || this.store.isPaused();

    for (const def of options.integrations) {
      this.#integrations.set(def.id, def);
    }

    // Hydrate every persisted instance's cached devices and last-heard states before hubs answer.
    for (const stored of this.store.listInstances()) {
      this.#hydrateRuntime(stored);
    }
  }

  get paused(): boolean {
    return this.#paused;
  }

  get ready(): boolean {
    return this.#ready;
  }

  get localAddress(): string | null {
    return this.#localAddress;
  }

  get ssdpLocalPort(): number {
    return this.#ssdp.localPort;
  }

  get instanceListenPorts(): { first: number; last: number } | null {
    return this.#listenPorts;
  }

  /**
   * Updates the box's home-network IPv4 address (sent on `hello` and when the network moves).
   * When it changes while running, restarts enabled instances so callback URLs re-register with the new address.
   */
  async setLocalAddress(address: string | null): Promise<string | null> {
    const next = address?.trim() || null;
    if (next === this.#localAddress) return this.#localAddress;
    this.#localAddress = next;
    this.#mdns.refreshInterfaces();
    this.#ssdp.refreshInterfaces();
    this.#log.info('house local address updated', { localAddress: next });
    if (this.#started && !this.#paused && !this.#closed) {
      const enabled = [...this.#runtimes.values()].filter((rt) => rt.stored.enabled);
      await Promise.allSettled(
        enabled.map(async (rt) => {
          await this.#stopRuntime(rt, false);
          await this.#startRuntime(rt);
        }),
      );
    }
    return this.#localAddress;
  }

  setReady(ready: boolean): void {
    this.#ready = ready;
  }

  onPush(listener: PushListener): () => void {
    this.#pushListeners.add(listener);
    return () => this.#pushListeners.delete(listener);
  }

  #emitPush(push: HousePushPayload): void {
    if (this.#closed) return;
    for (const listener of this.#pushListeners) {
      try {
        listener(push);
      } catch (err) {
        this.#log.warn('house push listener failed', { err: String(err) });
      }
    }
  }

  #hydrateRuntime(stored: StoredInstance): InstanceRuntime {
    const cachedDevices = this.store.loadInstanceDevices(stored.id);
    const cachedStates = this.store.loadInstanceStates(stored.id);
    // Hydrated states stay marked stale until the live instance reports fresh readings.
    for (const capMap of cachedStates.values()) {
      for (const [capKey, st] of capMap) {
        capMap.set(capKey, { ...st, stale: true });
      }
    }
    const rt: InstanceRuntime = {
      stored,
      generation: 0,
      controller: null,
      instance: null,
      devices: cachedDevices,
      states: cachedStates,
      answering: false,
      downSince: stored.enabled ? this.#now() : null,
      downReason: null,
      retryTimer: null,
      retryBackoffMs: null,
      lastConfigSavedAt: null,
    };
    this.#runtimes.set(stored.id, rt);
    return rt;
  }

  #buildContext(
    signal: AbortSignal,
    scope: string,
    opts: {
      listenerPorts?: readonly number[];
      store?: InstanceStore;
      serial?: boolean;
      dataDir?: string;
    } = {},
  ): IntegrationContext {
    const listenerPorts = opts.listenerPorts ? Object.freeze([...opts.listenerPorts]) : undefined;
    const localAddress = this.#localAddress;
    const store = opts.store;
    const serialDevices = opts.serial ? () => listSerialDevices(this.#serialOptions?.list) : undefined;
    const serialBridge = opts.serial
      ? (path: string, options: { baudRate: number; flowControl?: boolean }) =>
          openSerialBridge(path, options, signal, {
            ...this.#serialOptions?.bridge,
            portRange: this.#serialOptions?.bridge?.portRange ?? this.#bridgePorts,
            reservedPorts: this.#serialOptions?.bridge?.reservedPorts ?? this.#bridgePortsInUse,
          })
      : undefined;
    const dataDir = opts.dataDir;
    if (this.#createContext) {
      const base = this.#createContext(signal, scope);
      return {
        ...base,
        signal,
        ...(listenerPorts !== undefined ? { listenerPorts } : {}),
        ...(store !== undefined ? { store } : {}),
        ...(serialDevices !== undefined && base.serialDevices === undefined ? { serialDevices } : {}),
        ...(serialBridge !== undefined && base.serialBridge === undefined ? { serialBridge } : {}),
        ...(dataDir !== undefined ? { dataDir } : {}),
        localAddress,
      };
    }
    const timers = new Set<NodeJS.Timeout>();
    const clearAll = () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
    signal.addEventListener('abort', clearAll, { once: true });

    const fetchFn = createHouseFetch(signal);
    return {
      log: {
        info: (msg, fields) => this.#log.info(msg, { scope, ...fields }),
        warn: (msg, fields) => this.#log.warn(msg, { scope, ...fields }),
        error: (msg, fields) => this.#log.error(msg, { scope, ...fields }),
      },
      now: () => this.#now(),
      setTimeout: (fn, ms) => {
        if (signal.aborted) return { cancel() {} };
        const t = setTimeout(() => {
          timers.delete(t);
          if (!signal.aborted) fn();
        }, ms);
        t.unref?.();
        timers.add(t);
        return {
          cancel: () => {
            timers.delete(t);
            clearTimeout(t);
          },
        };
      },
      setInterval: (fn, ms) => {
        if (signal.aborted) return { cancel() {} };
        const t = setInterval(() => {
          if (!signal.aborted) fn();
        }, ms);
        t.unref?.();
        timers.add(t);
        return {
          cancel: () => {
            timers.delete(t);
            clearInterval(t);
          },
        };
      },
      fetch: fetchFn,
      signal,
      mdns: (serviceType, waitMs) => this.#mdns.browse(serviceType, waitMs, signal),
      ssdp: (searchTarget, waitMs) => this.#ssdp.search(searchTarget, waitMs, signal),
      ...(serialDevices !== undefined ? { serialDevices } : {}),
      ...(serialBridge !== undefined ? { serialBridge } : {}),
      ...(dataDir !== undefined ? { dataDir } : {}),
      ...(store !== undefined ? { store } : {}),
      ...(listenerPorts !== undefined ? { listenerPorts } : {}),
      localAddress,
    };
  }

  #isSingleIntegration(def: AnyIntegration): boolean {
    return Boolean(def.single) || SINGLE_INSTANCE_INTEGRATIONS.has(def.id);
  }

  #findInstanceOfIntegration(integration: HouseIntegrationId): StoredInstance | null {
    return this.store.listInstances().find((inst) => inst.integration === integration) ?? null;
  }

  #hasInstanceOfIntegration(integration: HouseIntegrationId): boolean {
    return this.#findInstanceOfIntegration(integration) !== null;
  }

  async #runWithTimeout(fn: () => Promise<void>, timeoutMs: number, timeoutMessage: string): Promise<void> {
    let timer: NodeJS.Timeout | null = null;
    let fnErr: unknown;
    let timedOut = false;
    const p = Promise.resolve()
      .then(fn)
      .catch((err) => {
        fnErr = err;
      });
    try {
      await Promise.race([
        p,
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, timeoutMs);
          timer.unref?.();
        }),
      ]);
      if (timedOut) {
        throw new Error(timeoutMessage);
      }
      if (fnErr !== undefined) {
        throw fnErr;
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Starts all enabled instances unless paused after restore or in quarantine. */
  async start(): Promise<void> {
    if (this.#closed || this.#started) return;
    this.#started = true;
    if (this.#paused) {
      this.#log.info('house service starting paused (waiting for quarantine release)');
      return;
    }
    const enabled = [...this.#runtimes.values()].filter((rt) => rt.stored.enabled);
    await Promise.allSettled(enabled.map((rt) => this.#startRuntime(rt)));
  }

  /**
   * Updates the quarantine/restore pause flag. While paused, all running instances are stopped and
   * no actions are permitted; clearing pause starts enabled instances.
   */
  async setPaused(paused: boolean): Promise<boolean> {
    if (this.#closed) return this.#paused;
    const prev = this.#paused;
    this.#paused = paused;
    this.store.setPaused(paused, 'quarantine');

    if (paused && !prev) {
      this.#log.info('house service paused');
      await Promise.allSettled([...this.#runtimes.values()].map((rt) => this.#stopRuntime(rt, true)));
    } else if (!paused && prev && this.#started) {
      this.#log.info('house service resumed');
      const enabled = [...this.#runtimes.values()].filter((rt) => rt.stored.enabled);
      await Promise.allSettled(enabled.map((rt) => this.#startRuntime(rt)));
    }
    return this.#paused;
  }

  async #startRuntime(rt: InstanceRuntime): Promise<void> {
    if (this.#closed || this.#paused || !rt.stored.enabled) return;
    if (rt.retryTimer) {
      clearTimeout(rt.retryTimer);
      rt.retryTimer = null;
    }
    const def = this.#integrations.get(rt.stored.integration);
    if (!def) {
      this.#log.warn('integration not compiled into this house service build', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      this.#setRuntimeHealth(rt, false);
      return;
    }

    const gen = ++rt.generation;
    const unsealed = this.store.unsealInstanceConfig(rt.stored.id);
    if (!unsealed) return;

    let rawConfig = unsealed.config;
    if (unsealed.instance.configVersion < def.configVersion && def.migrateConfig) {
      rawConfig = def.migrateConfig(unsealed.instance.configVersion, rawConfig);
      const migrated = def.configSchema.parse(rawConfig);
      this.store.updateInstanceConfig(rt.stored.id, def.configVersion, migrated);
      rt.stored = { ...rt.stored, configVersion: def.configVersion, updatedAt: this.#now() };
      rawConfig = migrated;
    } else {
      rawConfig = def.configSchema.parse(rawConfig);
    }

    const wantedPorts = def.network.listenerPorts ?? 0;
    let assignedPorts: number[] = [];
    if (wantedPorts > 0) {
      try {
        assignedPorts = this.store.ensureInstancePorts(rt.stored.id, wantedPorts, this.#listenPorts);
      } catch (err) {
        this.#setRuntimeHealth(rt, false);
        this.#log.error('could not allocate listener ports for integration instance', {
          instanceId: rt.stored.id,
          integration: rt.stored.integration,
          wantedPorts,
          err: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    const controller = new AbortController();
    rt.controller = controller;
    const serial = Boolean(def.network.serial);
    const dataDir = serial ? this.store.ensureInstanceDataDir(rt.stored.id) : undefined;
    const ctx = this.#buildContext(controller.signal, `instance:${rt.stored.id}`, {
      listenerPorts: assignedPorts,
      store: this.store.instanceStore(rt.stored.id),
      serial,
      dataDir,
    });
    let healthExplicitlyReported = false;

    const events: InstanceEvents = {
      devices: (devs) => {
        if (rt.generation !== gen || this.#closed) return;
        this.#applyDevices(rt, devs);
      },
      state: (deviceKey, capabilityKey, state) => {
        if (rt.generation !== gen || this.#closed) return;
        this.#applyState(rt, deviceKey, capabilityKey, state);
      },
      health: (answering, reason) => {
        if (rt.generation !== gen || this.#closed) return;
        healthExplicitlyReported = true;
        const normalizedReason: HouseSourceDownReason | null = answering
          ? null
          : reason === 'auth_revoked' || reason === 'unreachable'
            ? reason
            : null;
        this.#setRuntimeHealth(rt, answering, normalizedReason);
      },
      event: (deviceKey, capabilityKey, ev) => {
        if (rt.generation !== gen || this.#closed) return;
        this.#emitPush({
          kind: 'push',
          event: 'event',
          instanceId: rt.stored.id,
          deviceKey,
          capabilityKey,
          deviceEvent: { kind: ev.kind, at: ev.at },
        });
      },
      config: (nextConfig) => {
        if (rt.generation !== gen || this.#closed || this.#paused) return;
        this.#applyConfigUpdate(rt, def, nextConfig);
      },
    };

    try {
      const instance = await def.start(ctx, rawConfig, events);
      if (rt.generation !== gen || this.#closed || this.#paused || !rt.stored.enabled) {
        controller.abort();
        await this.#stopInstanceWithTimeout(instance);
        return;
      }
      rt.instance = instance;
      rt.retryBackoffMs = null;

      // Capture synchronous initial device list and states if the integration populated them during start().
      const initialDevices = instance.devices();
      if (initialDevices.length > 0 || rt.devices.length === 0) {
        this.#applyDevices(rt, initialDevices);
      }
      for (const dev of rt.devices) {
        for (const cap of dev.capabilities) {
          const st = instance.stateOf(dev.key, cap.key);
          if (st) this.#applyState(rt, dev.key, cap.key, st);
        }
      }
      if (!healthExplicitlyReported) {
        this.#setRuntimeHealth(rt, true);
      }
    } catch (err) {
      if (rt.generation !== gen || this.#closed) return;
      controller.abort();
      rt.controller = null;
      rt.instance = null;
      this.#setRuntimeHealth(rt, false);
      this.#log.warn('integration instance failed to start; scheduling retry', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
        err: err instanceof Error ? err.message : String(err),
      });
      this.#scheduleRetry(rt, gen);
    }
  }

  #scheduleRetry(rt: InstanceRuntime, expectedGen: number): void {
    if (this.#closed || this.#paused || !rt.stored.enabled) return;
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    rt.retryBackoffMs =
      rt.retryBackoffMs === null ? this.#retryFirstMs : Math.min(this.#retryMaxMs, rt.retryBackoffMs * 2);
    rt.retryTimer = setTimeout(() => {
      rt.retryTimer = null;
      if (rt.generation === expectedGen && !this.#closed && !this.#paused && rt.stored.enabled) {
        void this.#startRuntime(rt);
      }
    }, rt.retryBackoffMs);
    rt.retryTimer.unref?.();
  }

  async #stopRuntime(rt: InstanceRuntime, emitHealth: boolean): Promise<void> {
    rt.generation += 1;
    if (rt.retryTimer) {
      clearTimeout(rt.retryTimer);
      rt.retryTimer = null;
    }
    rt.retryBackoffMs = null;
    const ctrl = rt.controller;
    const inst = rt.instance;
    rt.controller = null;
    rt.instance = null;
    ctrl?.abort();
    if (inst) {
      await this.#stopInstanceWithTimeout(inst);
    }
    if (emitHealth) {
      this.#setRuntimeHealth(rt, false);
    } else {
      rt.answering = false;
      rt.downReason = null;
    }
  }

  async #stopInstanceWithTimeout(instance: IntegrationInstance): Promise<void> {
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        instance.stop().catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, STOP_INSTANCE_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  #applyDevices(rt: InstanceRuntime, rawDevices: readonly NativeDevice[]): void {
    const normalized = rawDevices.map(normalizeDevice);
    rt.devices = normalized;
    this.store.saveInstanceDevices(rt.stored.id, normalized);
    // Prune in-memory state entries for removed devices/capabilities.
    const valid = new Set<string>();
    for (const dev of normalized) {
      for (const cap of dev.capabilities) valid.add(`${dev.key}\0${cap.key}`);
    }
    for (const [devKey, capMap] of rt.states) {
      for (const capKey of capMap.keys()) {
        if (!valid.has(`${devKey}\0${capKey}`)) capMap.delete(capKey);
      }
      if (capMap.size === 0) rt.states.delete(devKey);
    }
    this.#emitPush({
      kind: 'push',
      event: 'devices_changed',
      instanceId: rt.stored.id,
      devices: normalized,
    });
  }

  #applyState(
    rt: InstanceRuntime,
    deviceKey: string,
    capabilityKey: string,
    state: HouseCapabilityState,
  ): void {
    const stamped: HouseCapabilityState = {
      ...state,
      lastChanged: state.lastChanged ?? new Date(this.#now()).toISOString(),
    };
    let capMap = rt.states.get(deviceKey);
    if (!capMap) {
      capMap = new Map();
      rt.states.set(deviceKey, capMap);
    }
    capMap.set(capabilityKey, stamped);
    this.store.saveCapabilityState(rt.stored.id, deviceKey, capabilityKey, stamped);
    this.#emitPush({
      kind: 'push',
      event: 'state_changed',
      instanceId: rt.stored.id,
      deviceKey,
      capabilityKey,
      state: stamped,
    });
  }

  #applyConfigUpdate(rt: InstanceRuntime, def: AnyIntegration, rawConfig: unknown): void {
    // Load the stored sealed config (migrated if needed) first so untrusted `events.config` can never
    // inject or alter sealed secrets (keys, tokens, passwords) or change instance identity. Never log values.
    const unsealed = this.store.unsealInstanceConfig(rt.stored.id);
    if (!unsealed) return;
    let currentConfig: unknown = unsealed.config;
    try {
      if (unsealed.instance.configVersion < def.configVersion && def.migrateConfig) {
        currentConfig = def.migrateConfig(unsealed.instance.configVersion, currentConfig);
      }
      currentConfig = def.configSchema.parse(currentConfig);
    } catch {
      this.#log.warn('integration config update skipped; stored config could not be verified', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return;
    }

    const parsed = parseLiveConfigUpdate(def, rawConfig, currentConfig);
    if (!parsed.ok) {
      this.#log.warn(
        parsed.reason === 'secret_changed'
          ? 'integration config update would alter sealed credentials; dropping'
          : 'integration config update failed validation; dropping',
        {
          instanceId: rt.stored.id,
          integration: rt.stored.integration,
        },
      );
      return;
    }

    if (!configPreservesIdentity(currentConfig, parsed.config, rt.stored.uniqueKey)) {
      this.#log.warn('integration config update would alter instance identity; dropping', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return;
    }

    // No-op update: skip writing SQLite and do not consume the rate-limit window.
    if (jsonValuesEqual(currentConfig, parsed.config)) {
      return;
    }

    const now = this.#now();
    if (rt.lastConfigSavedAt !== null && now - rt.lastConfigSavedAt < CONFIG_UPDATE_MIN_INTERVAL_MS) {
      this.#log.warn('integration config update rate-limited; dropping', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return;
    }

    try {
      const updated = this.store.updateInstanceConfig(rt.stored.id, def.configVersion, parsed.config);
      if (!updated) return;
      rt.stored = { ...rt.stored, configVersion: def.configVersion, updatedAt: now };
      rt.lastConfigSavedAt = now;
      this.#log.info('integration config updated and re-sealed', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
    } catch {
      this.#log.warn('integration config update failed to persist', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
    }
  }

  #setRuntimeHealth(
    rt: InstanceRuntime,
    answering: boolean,
    reason: HouseSourceDownReason | null = null,
  ): void {
    const prev = rt.answering;
    const prevDownSince = rt.downSince;
    const prevReason = rt.downReason;
    rt.answering = answering;
    if (answering) {
      rt.downSince = null;
      rt.downReason = null;
    } else {
      if (rt.downSince === null) {
        rt.downSince = this.#now();
      }
      rt.downReason = reason;
    }
    if (prev !== answering || prevDownSince !== rt.downSince || prevReason !== rt.downReason) {
      this.#emitPush({
        kind: 'push',
        event: 'health_changed',
        instanceId: rt.stored.id,
        answering: rt.answering,
        downSince: rt.downSince !== null ? new Date(rt.downSince).toISOString() : null,
        ...(rt.downReason && !rt.answering ? { reason: rt.downReason } : {}),
      });
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // RPC handlers
  // -------------------------------------------------------------------------------------------------------------

  integrationsInfo(): HouseServiceIntegrationInfo[] {
    return [...this.#integrations.values()].map((def) => ({
      id: def.id,
      sharing: def.sharing,
      textKeys: [...def.textKeys],
      canDiscover: typeof def.discover === 'function',
      single: this.#isSingleIntegration(def),
    }));
  }

  #instanceInfo(rt: InstanceRuntime): HouseServiceInstanceInfo {
    const answering = rt.stored.enabled && !this.#paused && rt.answering;
    const reason = answering || !rt.stored.enabled || this.#paused ? null : rt.downReason;
    return {
      id: rt.stored.id,
      integration: rt.stored.integration,
      title: rt.stored.title,
      uniqueKey: rt.stored.uniqueKey,
      enabled: rt.stored.enabled,
      answering,
      downSince: answering ? null : rt.downSince !== null ? new Date(rt.downSince).toISOString() : null,
      ...(reason ? { reason } : {}),
      deviceCount: rt.devices.length,
      canRemoveDevice: typeof rt.instance?.removeDevice === 'function',
    };
  }

  status(): HouseServiceStatusResult {
    return {
      ready: this.#ready,
      paused: this.#paused,
      storeVersion: this.store.storeVersion,
      storeFloor: this.store.storeFloor,
      integrations: this.integrationsInfo(),
      instances: [...this.#runtimes.values()].map((rt) => this.#instanceInfo(rt)),
    };
  }

  async discover(params: { integration?: HouseIntegrationId; timeoutMs?: number } = {}): Promise<{
    found: HouseNativeFound[];
  }> {
    const targets = params.integration
      ? (() => {
          const def = this.#integrations.get(params.integration);
          if (!def) {
            throw new HouseHostError('integration_not_found', `Unknown integration: ${params.integration}`);
          }
          return [def];
        })()
      : [...this.#integrations.values()];

    const discoverable = targets.filter((d) => typeof d.discover === 'function');
    const timeoutMs = params.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS;

    const results = await Promise.all(
      discoverable.map(async (def) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        timer.unref?.();
        try {
          const ctx = this.#buildContext(controller.signal, `discover:${def.id}`, {
            serial: Boolean(def.network.serial),
          });
          const found = await def.discover?.(ctx);
          return found ?? [];
        } catch (err) {
          this.#log.warn('integration discovery failed', {
            integration: def.id,
            err: err instanceof Error ? err.message : String(err),
          });
          return [];
        } finally {
          clearTimeout(timer);
          controller.abort();
        }
      }),
    );

    const dedup = new Map<string, HouseNativeFound>();
    for (const list of results) {
      for (const item of list) {
        const id = `${item.integration}:${item.key}`;
        if (dedup.has(id)) continue;
        const def = this.#integrations.get(item.integration);
        let singleBlocked = false;
        if (def && this.#isSingleIntegration(def)) {
          const existing = this.#findInstanceOfIntegration(item.integration);
          if (existing) {
            const rt = this.#runtimes.get(existing.id);
            // If the running single instance accepts additional setups (e.g. commissioning another Matter device),
            // newly discovered devices are NOT already set up; otherwise block as already set up.
            singleBlocked = typeof rt?.instance?.beginSetup !== 'function';
          }
        }
        const alreadySetUp =
          this.store.getInstanceByUniqueKey(item.integration, item.key) !== null || singleBlocked;
        dedup.set(id, { ...item, alreadySetUp });
      }
    }
    return { found: [...dedup.values()] };
  }

  #cleanupStagingDir(dir: string | null): void {
    if (!dir) return;
    rmSync(dir, { recursive: true, force: true });
  }

  #createStagingDataDir(setupId: string): string {
    const root = join(this.store.stateDir, '.setup-staging');
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const dir = join(root, setupId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    return dir;
  }

  #pruneExpiredSetups(): void {
    const now = this.#now();
    for (const [id, s] of this.#setups) {
      if (s.expiresAt <= now) {
        s.controller.abort();
        this.#cleanupStagingDir(s.stagingDataDir);
        this.#setups.delete(id);
      }
    }
  }

  async beginSetup(params: {
    integration: HouseIntegrationId;
    found: HouseNativeFound | null;
    host: string | null;
    repairInstanceId?: string | null;
  }): Promise<HouseSetupTurn> {
    this.#pruneExpiredSetups();
    const def = this.#integrations.get(params.integration);
    if (!def) {
      throw new HouseHostError('integration_not_found', `Unknown integration: ${params.integration}`);
    }
    const repairInstanceId = params.repairInstanceId ?? null;
    if (repairInstanceId !== null) {
      const target = this.store.getInstance(repairInstanceId);
      if (!target || target.integration !== def.id) {
        throw new HouseHostError('instance_not_found', `Unknown instance: ${repairInstanceId}`);
      }
    }
    if (this.#setups.size >= MAX_ACTIVE_SETUPS) {
      // Evict the oldest expired/idle setup session to keep memory bounded.
      const oldest = [...this.#setups.values()].sort((a, b) => a.expiresAt - b.expiresAt)[0];
      if (oldest) {
        oldest.controller.abort();
        this.#cleanupStagingDir(oldest.stagingDataDir);
        this.#setups.delete(oldest.setupId);
      }
    }

    const setupId = `hst_${randomBytes(9).toString('base64url')}`;
    const controller = new AbortController();
    const stagingStore = createStagingStore();

    // For a `single` integration that already has an instance (and is not being repaired), route setup turns
    // to the running instance (or refuse with `already_set_up` if not running or lacking `beginSetup`).
    if (repairInstanceId === null && this.#isSingleIntegration(def)) {
      const existing = this.#findInstanceOfIntegration(def.id);
      if (existing) {
        const rt = this.#runtimes.get(existing.id);
        if (this.#paused || !rt?.stored.enabled || !rt.instance?.beginSetup) {
          return {
            kind: 'error',
            setupId,
            errorCode: 'already_set_up',
            detail: null,
            step: null,
          };
        }
        const result = await rt.instance.beginSetup(
          { found: params.found, host: params.host },
          controller.signal,
        );
        return await this.#finishSetupTurn(
          setupId,
          def,
          controller,
          stagingStore,
          null,
          existing.id,
          rt.generation,
          null,
          result,
        );
      }
    }

    const serial = Boolean(def.network.serial);
    const stagingDataDir = serial ? this.#createStagingDataDir(setupId) : null;
    try {
      const ctx = this.#buildContext(controller.signal, `setup:${def.id}:${setupId}`, {
        store: stagingStore,
        serial,
        ...(stagingDataDir !== null ? { dataDir: stagingDataDir } : {}),
      });
      const result = await def.beginSetup(ctx, { found: params.found, host: params.host });
      return await this.#finishSetupTurn(
        setupId,
        def,
        controller,
        stagingStore,
        stagingDataDir,
        null,
        null,
        repairInstanceId,
        result,
      );
    } catch (err) {
      controller.abort();
      this.#cleanupStagingDir(stagingDataDir);
      throw err;
    }
  }

  async continueSetup(params: { setupId: string; answer: HouseSetupAnswer }): Promise<HouseSetupTurn> {
    this.#pruneExpiredSetups();
    const active = this.#setups.get(params.setupId);
    if (!active) {
      throw new HouseHostError('setup_not_found', 'That setup session expired or was cancelled.');
    }
    if (active.busy) {
      throw new HouseHostError('bad_request', 'That setup turn is already in progress.');
    }
    active.busy = true;
    active.expiresAt = this.#now() + SETUP_TTL_MS;
    try {
      let result: SetupResult<unknown>;
      if (active.targetInstanceId !== null) {
        const rt = this.#runtimes.get(active.targetInstanceId);
        if (this.#paused || !rt?.instance?.continueSetup || rt.generation !== active.targetGeneration) {
          active.controller.abort();
          this.#setups.delete(active.setupId);
          throw new HouseHostError(
            'setup_not_found',
            'That integration restarted or stopped while setup was in progress.',
          );
        }
        result = await rt.instance.continueSetup(active.state, params.answer, active.controller.signal);
      } else {
        const ctx = this.#buildContext(
          active.controller.signal,
          `setup:${active.integration.id}:${active.setupId}`,
          {
            store: active.stagingStore,
            serial: Boolean(active.integration.network.serial),
            ...(active.stagingDataDir !== null ? { dataDir: active.stagingDataDir } : {}),
          },
        );
        result = await active.integration.continueSetup(ctx, active.state, params.answer);
      }
      return await this.#finishSetupTurn(
        active.setupId,
        active.integration,
        active.controller,
        active.stagingStore,
        active.stagingDataDir,
        active.targetInstanceId,
        active.targetGeneration,
        active.repairInstanceId,
        result,
      );
    } finally {
      active.busy = false;
    }
  }

  async #finishSetupTurn(
    setupId: string,
    def: AnyIntegration,
    controller: AbortController,
    stagingStore: StagingStore,
    stagingDataDir: string | null,
    targetInstanceId: string | null,
    targetGeneration: number | null,
    repairInstanceId: string | null,
    result: SetupResult<unknown>,
  ): Promise<HouseSetupTurn> {
    if (result.kind === 'step') {
      this.#setups.set(setupId, {
        setupId,
        integration: def,
        state: result.state,
        controller,
        stagingStore,
        stagingDataDir,
        targetInstanceId,
        targetGeneration,
        repairInstanceId,
        expiresAt: this.#now() + SETUP_TTL_MS,
        busy: false,
      });
      return { kind: 'step', setupId, step: result.step };
    }

    if (result.kind === 'error') {
      if (result.step !== null) {
        this.#setups.set(setupId, {
          setupId,
          integration: def,
          state: result.state,
          controller,
          stagingStore,
          stagingDataDir,
          targetInstanceId,
          targetGeneration,
          repairInstanceId,
          expiresAt: this.#now() + SETUP_TTL_MS,
          busy: false,
        });
      } else {
        controller.abort();
        this.#cleanupStagingDir(stagingDataDir);
        this.#setups.delete(setupId);
      }
      return {
        kind: 'error',
        setupId,
        errorCode: result.errorCode,
        ...(result.hintKey ? { hintKey: result.hintKey } : {}),
        ...(result.fallbackText ? { fallbackText: result.fallbackText } : {}),
        detail: result.detail ? result.detail.slice(0, 300) : null,
        step: result.step,
      };
    }

    // Finished: if this setup targeted an existing `single` instance, do NOT create a new instance.
    controller.abort();
    this.#setups.delete(setupId);

    if (targetInstanceId !== null) {
      this.#cleanupStagingDir(stagingDataDir);
      const existing = this.store.getInstance(targetInstanceId);
      return {
        kind: 'done',
        setupId,
        instanceId: targetInstanceId,
        title: (result.title || existing?.title || def.id).slice(0, 120),
      };
    }

    const validatedConfig = def.configSchema.parse(result.config);

    // Repair flow: update sealed config in place and restart the same instance so device ids and rooms stay intact.
    if (repairInstanceId !== null) {
      const target = this.store.getInstance(repairInstanceId);
      if (!target || target.integration !== def.id) {
        this.#cleanupStagingDir(stagingDataDir);
        return {
          kind: 'error',
          setupId,
          errorCode: 'not_found',
          detail: null,
          step: null,
        };
      }
      const collision = this.store.getInstanceByUniqueKey(def.id, result.uniqueKey);
      if (collision && collision.id !== repairInstanceId) {
        this.#cleanupStagingDir(stagingDataDir);
        return {
          kind: 'error',
          setupId,
          errorCode: 'already_set_up',
          detail: null,
          step: null,
        };
      }
      this.store.updateInstanceConfig(repairInstanceId, def.configVersion, validatedConfig);
      if (stagingStore.entries.size > 0) {
        const persistedStore = this.store.instanceStore(repairInstanceId);
        for (const [k, v] of stagingStore.entries) {
          await persistedStore.set(k, v);
        }
      }
      this.#cleanupStagingDir(stagingDataDir);
      const updated = this.store.getInstance(repairInstanceId) ?? target;
      const rt = this.#runtimes.get(repairInstanceId) ?? this.#hydrateRuntime(updated);
      await this.#stopRuntime(rt, false);
      rt.stored = updated;
      rt.downReason = null;
      if (this.#started && !this.#paused && rt.stored.enabled) {
        await this.#startRuntime(rt);
      }
      return {
        kind: 'done',
        setupId,
        instanceId: updated.id,
        title: updated.title,
      };
    }

    const existing = this.store.getInstanceByUniqueKey(def.id, result.uniqueKey);
    if (existing || (this.#isSingleIntegration(def) && this.#hasInstanceOfIntegration(def.id))) {
      this.#cleanupStagingDir(stagingDataDir);
      return {
        kind: 'error',
        setupId,
        errorCode: 'already_set_up',
        detail: null,
        step: null,
      };
    }

    const instanceId = `hin_${randomBytes(9).toString('base64url')}`;
    const stored = this.store.createInstance({
      id: instanceId,
      integration: def.id,
      configVersion: def.configVersion,
      config: validatedConfig,
      title: result.title.slice(0, 120),
      uniqueKey: result.uniqueKey.slice(0, 200),
      enabled: true,
    });
    if (stagingStore.entries.size > 0) {
      const persistedStore = this.store.instanceStore(stored.id);
      for (const [k, v] of stagingStore.entries) {
        await persistedStore.set(k, v);
      }
    }
    if (stagingDataDir && existsSync(stagingDataDir)) {
      if (readdirSync(stagingDataDir).length > 0) {
        const dataRoot = this.store.instanceDataRoot();
        mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
        chmodSync(dataRoot, 0o700);
        const targetDir = this.store.instanceDataDir(stored.id);
        renameSync(stagingDataDir, targetDir);
        chmodSync(targetDir, 0o700);
      } else {
        this.#cleanupStagingDir(stagingDataDir);
        this.store.ensureInstanceDataDir(stored.id);
      }
    }
    const wantedPorts = def.network.listenerPorts ?? 0;
    if (wantedPorts > 0 && this.#listenPorts) {
      this.store.ensureInstancePorts(stored.id, wantedPorts, this.#listenPorts);
    }
    const rt = this.#hydrateRuntime(stored);
    if (this.#started && !this.#paused) {
      await this.#startRuntime(rt);
    }

    return {
      kind: 'done',
      setupId,
      instanceId: stored.id,
      title: stored.title,
    };
  }

  cancelSetup(setupId: string): { cancelled: boolean } {
    const active = this.#setups.get(setupId);
    if (!active) return { cancelled: false };
    active.controller.abort();
    this.#cleanupStagingDir(active.stagingDataDir);
    this.#setups.delete(setupId);
    return { cancelled: true };
  }

  async removeInstance(instanceId: string): Promise<{ removed: boolean }> {
    const rt = this.#runtimes.get(instanceId);
    const stored = rt?.stored ?? this.store.getInstance(instanceId);
    if (rt) {
      await this.#stopRuntime(rt, false);
      this.#runtimes.delete(instanceId);
    }

    // Call the integration's optional permanent removal hook before forgetting its sealed config.
    if (stored && !this.#paused) {
      const def = this.#integrations.get(stored.integration);
      if (def?.remove) {
        const unsealed = this.store.unsealInstanceConfig(stored.id);
        if (unsealed) {
          let config = unsealed.config;
          try {
            if (unsealed.instance.configVersion < def.configVersion && def.migrateConfig) {
              config = def.migrateConfig(unsealed.instance.configVersion, config);
            }
            config = def.configSchema.parse(config);
            const ports = this.store.getInstancePorts(stored.id);
            const controller = new AbortController();
            const serial = Boolean(def.network.serial);
            const ctx = this.#buildContext(controller.signal, `remove:${stored.id}`, {
              listenerPorts: ports,
              store: this.store.instanceStore(stored.id),
              serial,
              ...(serial ? { dataDir: this.store.ensureInstanceDataDir(stored.id) } : {}),
            });
            const removeFn = def.remove;
            try {
              await this.#runWithTimeout(
                () => removeFn(ctx, config),
                this.#removeTimeoutMs,
                'remove timed out',
              );
            } finally {
              controller.abort();
            }
          } catch (err) {
            this.#log.warn('integration remove hook failed; forgetting instance anyway', {
              instanceId: stored.id,
              integration: stored.integration,
              err: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }
    }

    const removed = this.store.removeInstance(instanceId);
    return { removed };
  }

  /**
   * Removes one device from a running instance when its integration implements `removeDevice(deviceKey, signal)`
   * (for example unpairing a single Matter, Zigbee, or Z-Wave node) with a time limit.
   * Returns `unpaired`, `forgotten` (device stayed silent so the person should reset it too), or `refused`.
   */
  async removeDevice(
    instanceId: string,
    deviceKey: string,
  ): Promise<{ removed: boolean; outcome: HouseDeviceRemoveOutcome; detail: string | null }> {
    if (this.#paused) {
      throw new HouseHostError('paused', 'House service is paused.');
    }
    const rt = this.#runtimes.get(instanceId);
    const removeFn = rt?.instance?.removeDevice;
    if (!rt || !removeFn) {
      return { removed: false, outcome: 'refused', detail: null };
    }
    const controller = new AbortController();
    let hookResult: NativeDeviceRemoveResult | undefined;
    try {
      await this.#runWithTimeout(
        async () => {
          const out = await removeFn.call(rt.instance, deviceKey, controller.signal);
          hookResult = out ?? undefined;
        },
        this.#removeTimeoutMs,
        'removeDevice timed out',
      );
    } catch (err) {
      controller.abort();
      this.#log.warn('integration removeDevice hook failed', {
        instanceId,
        integration: rt.stored.integration,
        deviceKey,
        err: err instanceof Error ? err.message : String(err),
      });
      return {
        removed: false,
        outcome: 'refused',
        detail: err instanceof Error ? err.message.slice(0, 300) : null,
      };
    } finally {
      controller.abort();
    }

    if (hookResult?.outcome === 'refused') {
      return {
        removed: false,
        outcome: 'refused',
        detail: hookResult.detail ? hookResult.detail.slice(0, 300) : null,
      };
    }

    const outcome: HouseDeviceRemoveOutcome = hookResult?.outcome ?? 'unpaired';
    if (rt.devices.some((d) => d.key === deviceKey)) {
      const remaining = rt.devices.filter((d) => d.key !== deviceKey);
      rt.devices = remaining;
      rt.states.delete(deviceKey);
      this.store.saveInstanceDevices(rt.stored.id, remaining);
      this.#emitPush({
        kind: 'push',
        event: 'devices_changed',
        instanceId: rt.stored.id,
        devices: remaining,
      });
    }
    return { removed: true, outcome, detail: null };
  }

  async enableInstance(instanceId: string): Promise<{ instance: HouseServiceInstanceInfo }> {
    const updated = this.store.setInstanceEnabled(instanceId, true);
    if (!updated) {
      throw new HouseHostError('instance_not_found', `Unknown instance: ${instanceId}`);
    }
    const rt = this.#runtimes.get(instanceId) ?? this.#hydrateRuntime(updated);
    rt.stored = updated;
    if (this.#started && !this.#paused && !rt.instance) {
      await this.#startRuntime(rt);
    }
    return { instance: this.#instanceInfo(rt) };
  }

  async disableInstance(instanceId: string): Promise<{ instance: HouseServiceInstanceInfo }> {
    const updated = this.store.setInstanceEnabled(instanceId, false);
    if (!updated) {
      throw new HouseHostError('instance_not_found', `Unknown instance: ${instanceId}`);
    }
    const rt = this.#runtimes.get(instanceId) ?? this.#hydrateRuntime(updated);
    rt.stored = updated;
    await this.#stopRuntime(rt, true);
    return { instance: this.#instanceInfo(rt) };
  }

  devices(instanceId?: string): HouseServiceDevicesResult {
    const runtimes = instanceId
      ? (() => {
          const rt = this.#runtimes.get(instanceId);
          return rt ? [rt] : [];
        })()
      : [...this.#runtimes.values()];

    const instances: HouseServiceInstanceDevices[] = runtimes.map((rt) => {
      const info = this.#instanceInfo(rt);
      const devices = rt.devices.map((dev) => {
        const states: Record<string, HouseCapabilityState> = {};
        const cachedCapMap = rt.states.get(dev.key);
        for (const cap of dev.capabilities) {
          const live = rt.instance?.stateOf(dev.key, cap.key) ?? null;
          const cached = cachedCapMap?.get(cap.key) ?? null;
          const picked = live ?? cached;
          if (picked) {
            states[cap.key] = {
              ...cloneState(picked),
              stale: !info.answering ? true : picked.stale,
            };
          }
        }
        return { ...dev, states };
      });
      return {
        instanceId: info.id,
        integration: info.integration,
        title: info.title,
        enabled: info.enabled,
        answering: info.answering,
        downSince: info.downSince,
        ...(info.reason ? { reason: info.reason } : {}),
        devices,
      };
    });

    return { instances };
  }

  async act(params: {
    instanceId: string;
    deviceKey: string;
    capabilityKey: string;
    kind: HouseCapabilityKind;
    action: HouseActionCommand;
  }): Promise<HouseServiceActResult> {
    if (this.#paused) {
      return { outcome: 'failed', errorCode: 'not_allowed', detail: null };
    }
    const rt = this.#runtimes.get(params.instanceId);
    if (!rt) {
      return { outcome: 'failed', errorCode: 'unavailable', detail: null };
    }
    if (!rt.stored.enabled || !rt.instance || !rt.answering) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }
    try {
      const res = await rt.instance.act({
        deviceKey: params.deviceKey,
        capabilityKey: params.capabilityKey,
        kind: params.kind,
        action: params.action,
      });
      return {
        outcome: res.outcome,
        errorCode: res.errorCode ?? null,
        detail: res.detail ? res.detail.slice(0, 300) : null,
      };
    } catch (err) {
      this.#log.warn('integration act threw', {
        instanceId: params.instanceId,
        deviceKey: params.deviceKey,
        err: err instanceof Error ? err.message : String(err),
      });
      return { outcome: 'failed', errorCode: 'failed', detail: null };
    }
  }

  async still(params: {
    instanceId: string;
    deviceKey: string;
    capabilityKey: string;
  }): Promise<{ still: { contentType: string; bytesBase64: string } | null }> {
    const rt = this.#runtimes.get(params.instanceId);
    if (!rt?.stored.enabled || !rt.instance?.still || this.#paused) {
      return { still: null };
    }
    const got = await rt.instance.still(params.deviceKey, params.capabilityKey);
    if (!got) return { still: null };
    return {
      still: {
        contentType: got.contentType,
        bytesBase64: Buffer.from(got.bytes).toString('base64'),
      },
    };
  }

  exportBackup(checkpointId: string | null = null): HouseServiceExportResult {
    if (!this.#backupDir) {
      throw new HouseHostError('export_failed', 'WHOMBAT_HOUSE_BACKUP is not configured.');
    }
    try {
      return this.store.exportBackup(this.#backupDir, checkpointId);
    } catch (err) {
      throw new HouseHostError(
        'export_failed',
        err instanceof Error ? err.message.slice(0, 300) : 'Backup export failed.',
      );
    }
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#ready = false;
    for (const active of this.#setups.values()) {
      active.controller.abort();
      this.#cleanupStagingDir(active.stagingDataDir);
    }
    this.#setups.clear();
    this.#mdns.close();
    this.#ssdp.close();
    await Promise.allSettled([...this.#runtimes.values()].map((rt) => this.#stopRuntime(rt, false)));
    this.#pushListeners.clear();
  }
}
