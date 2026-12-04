// HouseHost: owns integration definitions, runs enabled instances, tracks cached/live devices, state,
// health, discovery, setup sessions, actions, stills, restore/quarantine pausing, and backup export.
import { randomBytes } from 'node:crypto';
import type {
  HouseActionCommand,
  HouseCapabilityKind,
  HouseCapabilityState,
  HouseIntegrationId,
  HouseNativeFound,
  HouseServiceActResult,
  HouseServiceDeviceRemoveResult,
  HouseServiceDevicesResult,
  HouseServiceExportResult,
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
  InstanceSetupResult,
  InstanceStore,
  IntegrationContext,
  IntegrationInstance,
  NativeDevice,
  SetupResult,
} from '../integrations/integration.js';
import { detectLocalIpv4 } from '../net/interfaces.js';
import { MdnsResponder } from '../net/mdns.js';
import {
  DEFAULT_SERIAL_BRIDGE_PORTS,
  type ListSerialDevicesOptions,
  type SerialBridgeHooks,
} from '../net/serial.js';
import { HOUSE_SSDP_LOCAL_PORT, SsdpSearcher } from '../net/ssdp.js';
import type { HouseStore, StoredInstance } from '../store/store.js';
import { APPLE_HOME_STORE_SCOPE, AppleHomeHost, type AppleHomeHostOptions } from './apple-home.js';
import {
  buildIntegrationContext,
  cleanupStagingDataDir,
  createStagingDataDir,
  promoteStagingDataDir,
  runIntegrationDiscovery,
  runWithAbortDeadline,
  stopInstanceWithTimeout,
} from './context.js';
import {
  buildInstanceDevicesEntry,
  configPreservesIdentity,
  createStagingStore,
  defaultLogger,
  HouseHostError,
  type HouseLogger,
  jsonValuesEqual,
  normalizeDevice,
  parseLiveConfigUpdate,
  parseStoredInstanceConfig,
  pruneStaleStates,
  type StagingStore,
} from './helpers.js';

export { HouseHostError, type HouseLogger };

const SETUP_TTL_MS = 15 * 60 * 1000;
const MAX_ACTIVE_SETUPS = 32;
const DEFAULT_DISCOVER_TIMEOUT_MS = 5_000;
const INSTANCE_RETRY_FIRST_MS = 2_000;
const INSTANCE_RETRY_MAX_MS = 60_000;
const STOP_INSTANCE_TIMEOUT_MS = 5_000;
const REMOVE_TIMEOUT_MS = 30_000;
const REMOVE_ABORT_GRACE_MS = 2_000;
const CONFIG_COALESCE_MS = 60_000;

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
  /** Short `remove()` / `removeDevice()` abort deadline override for tests (defaults to 30 s). */
  removeTimeoutMs?: number;
  /** Short post-abort grace window override for tests (defaults to 2 s). */
  removeGraceMs?: number;
  /** Short `events.config` coalescing window override for tests (defaults to 60 s). */
  configCoalesceMs?: number;
  /** Short setup TTL override for tests (defaults to 15 min). */
  setupTtlMs?: number;
  /** Injectable serial device/bridge hooks for tests. */
  serial?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
  /** Tests: the Apple Home bridge's loader, in-memory transport and short timings. */
  appleHome?: Pick<
    AppleHomeHostOptions,
    'load' | 'transport' | 'retryTiming' | 'answerTimeoutMs' | 'writeTtlMs' | 'serverGoneGraceMs'
  >;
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
  pendingConfig: { def: AnyIntegration; config: unknown } | null;
  pendingConfigTimer: NodeJS.Timeout | null;
}

interface ActiveSetup {
  setupId: string;
  integration: AnyIntegration;
  state: unknown;
  controller: AbortController;
  unlinkRuntimeAbort: (() => void) | null;
  expiryTimer: NodeJS.Timeout | null;
  stagingStore: StagingStore;
  stagingDataDir: string | null;
  /** Non-null when routing setup turns to an already-running `single` instance (does not create a new instance). */
  targetInstanceId: string | null;
  targetGeneration: number | null;
  /** Non-null when a definition-level setup matched an existing instance's `uniqueKey` and awaits owner repair confirmation. */
  pendingRepair: { instanceId: string; config: unknown; title: string } | null;
  expiresAt: number;
  busy: boolean;
}

type DistributeOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type HousePushPayload = DistributeOmit<HouseServicePush, 'v'>;
export type PushListener = (push: HousePushPayload) => void;

export class HouseHost {
  readonly store: HouseStore;
  /** Whombat's Apple Home bridge, started only once the owner turned it on. */
  readonly appleHome: AppleHomeHost;
  readonly #integrations = new Map<HouseIntegrationId, AnyIntegration>();
  readonly #runtimes = new Map<string, InstanceRuntime>();
  readonly #setups = new Map<string, ActiveSetup>();
  readonly #inFlightDefSetups = new Set<HouseIntegrationId>();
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
  readonly #removeGraceMs: number;
  readonly #configCoalesceMs: number;
  readonly #setupTtlMs: number;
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
    this.#removeTimeoutMs = options.removeTimeoutMs ?? REMOVE_TIMEOUT_MS;
    this.#removeGraceMs =
      options.removeGraceMs ?? Math.min(REMOVE_ABORT_GRACE_MS, Math.max(50, this.#removeTimeoutMs));
    this.#configCoalesceMs = options.configCoalesceMs ?? CONFIG_COALESCE_MS;
    this.#setupTtlMs = options.setupTtlMs ?? SETUP_TTL_MS;
    this.#serialOptions = options.serial;
    this.#paused = Boolean(options.initialPaused) || this.store.isPaused();

    for (const def of options.integrations) {
      this.#integrations.set(def.id, def);
    }

    this.appleHome = new AppleHomeHost({
      ...options.appleHome,
      storage: this.store.serviceStore(APPLE_HOME_STORE_SCOPE),
      allocatePort: () => {
        const [port] = this.store.ensureIntegrationPorts('service:apple_home', 1, this.#listenPorts);
        if (port === undefined) throw new Error('No listener port block is configured.');
        return port;
      },
      homeAddress: () => this.#localAddress,
      emit: (push) => this.#emitPush(push),
      log: this.#log,
      now: this.#now,
      initialPaused: this.#paused,
    });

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
    await this.appleHome.setHomeAddress();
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
      pendingConfig: null,
      pendingConfigTimer: null,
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
    return buildIntegrationContext(
      {
        log: this.#log,
        now: this.#now,
        mdns: this.#mdns,
        ssdp: this.#ssdp,
        localAddress: this.#localAddress,
        bridgePorts: this.#bridgePorts,
        bridgePortsInUse: this.#bridgePortsInUse,
        serialOptions: this.#serialOptions,
        createContext: this.#createContext,
      },
      signal,
      scope,
      opts,
    );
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
    await this.appleHome.setPaused(paused);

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

    const { config: rawConfig, migrated } = parseStoredInstanceConfig(
      def,
      unsealed.instance.configVersion,
      unsealed.config,
    );
    if (migrated) {
      this.store.updateInstanceConfig(rt.stored.id, def.configVersion, rawConfig);
      rt.stored = { ...rt.stored, configVersion: def.configVersion, updatedAt: this.#now() };
    }

    const wantedPorts = def.network.listenerPorts ?? 0;
    let assignedPorts: number[] = [];
    if (wantedPorts > 0) {
      try {
        assignedPorts = this.store.ensureIntegrationPorts(def.id, wantedPorts, this.#listenPorts);
      } catch (err) {
        this.#setRuntimeHealth(rt, false);
        this.#log.error('could not allocate listener ports for integration', {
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
        await stopInstanceWithTimeout(instance, STOP_INSTANCE_TIMEOUT_MS);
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
    // Flush any coalesced `events.config` update before stopping or restarting so the latest config is never lost.
    this.#flushPendingConfig(rt);
    for (const active of [...this.#setups.values()]) {
      if (active.targetInstanceId === rt.stored.id) {
        this.#disposeActiveSetup(active);
      }
    }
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
      await stopInstanceWithTimeout(inst, STOP_INSTANCE_TIMEOUT_MS);
    }
    if (emitHealth) {
      this.#setRuntimeHealth(rt, false);
    } else {
      rt.answering = false;
      rt.downReason = null;
    }
  }

  #applyDevices(rt: InstanceRuntime, rawDevices: readonly NativeDevice[]): void {
    const normalized = rawDevices.map(normalizeDevice);
    rt.devices = normalized;
    this.store.saveInstanceDevices(rt.stored.id, normalized);
    pruneStaleStates(rt.states, normalized);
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
    let currentConfig: unknown;
    try {
      currentConfig = parseStoredInstanceConfig(def, unsealed.instance.configVersion, unsealed.config).config;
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

    // No-op relative to already-stored config: cancel any superseded pending write and skip SQLite.
    if (jsonValuesEqual(currentConfig, parsed.config)) {
      this.#clearPendingConfig(rt);
      return;
    }

    const now = this.#now();
    if (rt.lastConfigSavedAt !== null && now - rt.lastConfigSavedAt < this.#configCoalesceMs) {
      // Latest wins, never dropped: coalesce inside the window and flush when the window elapses (or before stop/restart).
      rt.pendingConfig = { def, config: parsed.config };
      if (!rt.pendingConfigTimer) {
        const waitMs = Math.max(1, this.#configCoalesceMs - (now - rt.lastConfigSavedAt));
        rt.pendingConfigTimer = setTimeout(() => {
          rt.pendingConfigTimer = null;
          this.#flushPendingConfig(rt);
        }, waitMs);
        rt.pendingConfigTimer.unref?.();
      }
      return;
    }

    this.#clearPendingConfig(rt);
    this.#persistInstanceConfig(rt, def, parsed.config, now);
  }

  #clearPendingConfig(rt: InstanceRuntime): void {
    if (rt.pendingConfigTimer) {
      clearTimeout(rt.pendingConfigTimer);
      rt.pendingConfigTimer = null;
    }
    rt.pendingConfig = null;
  }

  #flushPendingConfig(rt: InstanceRuntime): void {
    const pending = rt.pendingConfig;
    this.#clearPendingConfig(rt);
    if (!pending) return;
    this.#persistInstanceConfig(rt, pending.def, pending.config, this.#now());
  }

  #persistInstanceConfig(rt: InstanceRuntime, def: AnyIntegration, config: unknown, now: number): boolean {
    try {
      const updated = this.store.updateInstanceConfig(rt.stored.id, def.configVersion, config);
      if (!updated) return false;
      rt.stored = { ...rt.stored, configVersion: def.configVersion, updatedAt: now };
      rt.lastConfigSavedAt = now;
      this.#log.info('integration config updated and re-sealed', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return true;
    } catch {
      this.#log.warn('integration config update failed to persist', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return false;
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

    const found = await runIntegrationDiscovery({
      targets,
      timeoutMs: params.timeoutMs ?? DEFAULT_DISCOVER_TIMEOUT_MS,
      buildContext: (signal, scope, opts) => this.#buildContext(signal, scope, opts),
      log: this.#log,
      isAlreadySetUp: (integration, key) => {
        const def = this.#integrations.get(integration);
        let singleBlocked = false;
        if (def && this.#isSingleIntegration(def)) {
          const existing = this.#findInstanceOfIntegration(integration);
          if (existing) {
            const rt = this.#runtimes.get(existing.id);
            singleBlocked = typeof rt?.instance?.beginSetup !== 'function';
          }
        }
        return this.store.getInstanceByUniqueKey(integration, key) !== null || singleBlocked;
      },
    });
    return { found };
  }

  #disposeActiveSetup(active: ActiveSetup): void {
    if (active.expiryTimer) {
      clearTimeout(active.expiryTimer);
      active.expiryTimer = null;
    }
    active.unlinkRuntimeAbort?.();
    active.unlinkRuntimeAbort = null;
    active.controller.abort();
    cleanupStagingDataDir(active.stagingDataDir);
    this.#setups.delete(active.setupId);
  }

  #scheduleSetupExpiry(active: ActiveSetup): void {
    if (active.expiryTimer) clearTimeout(active.expiryTimer);
    active.expiresAt = this.#now() + this.#setupTtlMs;
    active.expiryTimer = setTimeout(() => {
      active.expiryTimer = null;
      if (this.#setups.get(active.setupId) === active) {
        this.#disposeActiveSetup(active);
      } else {
        active.controller.abort();
      }
    }, this.#setupTtlMs);
    active.expiryTimer.unref?.();
  }

  #pruneExpiredSetups(): void {
    const now = this.#now();
    for (const active of [...this.#setups.values()]) {
      if (active.expiresAt <= now) {
        this.#disposeActiveSetup(active);
      }
    }
  }

  async beginSetup(params: {
    integration: HouseIntegrationId;
    found: HouseNativeFound | null;
    host: string | null;
  }): Promise<HouseSetupTurn> {
    this.#pruneExpiredSetups();
    const def = this.#integrations.get(params.integration);
    if (!def) {
      throw new HouseHostError('integration_not_found', `Unknown integration: ${params.integration}`);
    }
    if (this.#setups.size >= MAX_ACTIVE_SETUPS) {
      // Evict the oldest expired/idle setup session to keep memory bounded.
      const oldest = [...this.#setups.values()].sort((a, b) => a.expiresAt - b.expiresAt)[0];
      if (oldest) {
        this.#disposeActiveSetup(oldest);
      }
    }

    const setupId = `hst_${randomBytes(9).toString('base64url')}`;
    const controller = new AbortController();
    const stagingStore = createStagingStore();

    // For a `single` integration:
    // - once its one instance exists, route later setups to the running instance's `beginSetup` with an
    //   AbortSignal that fires on cancel, expiry, or instance stop (refuse with `already_set_up` if unavailable);
    // - while a definition-level setup is already running, a second definition-level setup is `already_set_up`.
    if (this.#isSingleIntegration(def)) {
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
        const rtSignal = rt.controller?.signal ?? null;
        const onRtAbort = () => controller.abort();
        let unlinkRuntimeAbort: (() => void) | null = null;
        if (rtSignal) {
          if (rtSignal.aborted) controller.abort();
          else {
            rtSignal.addEventListener('abort', onRtAbort, { once: true });
            unlinkRuntimeAbort = () => rtSignal.removeEventListener('abort', onRtAbort);
          }
        }
        try {
          const result = await rt.instance.beginSetup(
            { found: params.found, host: params.host },
            controller.signal,
          );
          return await this.#finishSetupTurn(
            setupId,
            def,
            controller,
            unlinkRuntimeAbort,
            stagingStore,
            null,
            existing.id,
            rt.generation,
            result,
          );
        } catch (err) {
          unlinkRuntimeAbort?.();
          controller.abort();
          throw err;
        }
      }

      const hasDefSetup =
        this.#inFlightDefSetups.has(def.id) ||
        [...this.#setups.values()].some((s) => s.integration.id === def.id && s.targetInstanceId === null);
      if (hasDefSetup) {
        return {
          kind: 'error',
          setupId,
          errorCode: 'already_set_up',
          detail: null,
          step: null,
        };
      }
    }

    const serial = Boolean(def.network.serial);
    const wantedPorts = def.network.listenerPorts ?? 0;
    const assignedPorts =
      wantedPorts > 0 ? this.store.ensureIntegrationPorts(def.id, wantedPorts, this.#listenPorts) : [];
    const stagingDataDir = serial ? createStagingDataDir(this.store.stateDir, setupId) : null;
    const isSingle = this.#isSingleIntegration(def);
    if (isSingle) this.#inFlightDefSetups.add(def.id);
    try {
      const ctx = this.#buildContext(controller.signal, `setup:${def.id}:${setupId}`, {
        ...(assignedPorts.length > 0 ? { listenerPorts: assignedPorts } : {}),
        store: stagingStore,
        serial,
        ...(stagingDataDir !== null ? { dataDir: stagingDataDir } : {}),
      });
      const result = await def.beginSetup(ctx, { found: params.found, host: params.host });
      return await this.#finishSetupTurn(
        setupId,
        def,
        controller,
        null,
        stagingStore,
        stagingDataDir,
        null,
        null,
        result,
      );
    } catch (err) {
      controller.abort();
      cleanupStagingDataDir(stagingDataDir);
      throw err;
    } finally {
      if (isSingle) this.#inFlightDefSetups.delete(def.id);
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
    this.#scheduleSetupExpiry(active);
    try {
      if (active.pendingRepair !== null) {
        if (params.answer.kind !== 'confirm') {
          throw new HouseHostError(
            'bad_request',
            'Confirm whether to update the existing instance settings.',
          );
        }
        return await this.#applyPendingRepair(active, params.answer.confirmed);
      }

      let result: SetupResult<unknown> | InstanceSetupResult;
      if (active.targetInstanceId !== null) {
        const rt = this.#runtimes.get(active.targetInstanceId);
        if (this.#paused || !rt?.instance?.continueSetup || rt.generation !== active.targetGeneration) {
          this.#disposeActiveSetup(active);
          throw new HouseHostError(
            'setup_not_found',
            'That integration restarted or stopped while setup was in progress.',
          );
        }
        result = await rt.instance.continueSetup(active.state, params.answer, active.controller.signal);
      } else {
        const wantedPorts = active.integration.network.listenerPorts ?? 0;
        const assignedPorts =
          wantedPorts > 0
            ? this.store.ensureIntegrationPorts(active.integration.id, wantedPorts, this.#listenPorts)
            : [];
        const ctx = this.#buildContext(
          active.controller.signal,
          `setup:${active.integration.id}:${active.setupId}`,
          {
            ...(assignedPorts.length > 0 ? { listenerPorts: assignedPorts } : {}),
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
        active.unlinkRuntimeAbort,
        active.stagingStore,
        active.stagingDataDir,
        active.targetInstanceId,
        active.targetGeneration,
        result,
      );
    } finally {
      active.busy = false;
    }
  }

  #registerActiveSetup(active: Omit<ActiveSetup, 'expiryTimer' | 'expiresAt' | 'busy'>): void {
    const next: ActiveSetup = {
      ...active,
      expiryTimer: null,
      expiresAt: this.#now() + this.#setupTtlMs,
      busy: false,
    };
    this.#setups.set(active.setupId, next);
    this.#scheduleSetupExpiry(next);
  }

  async #finishSetupTurn(
    setupId: string,
    def: AnyIntegration,
    controller: AbortController,
    unlinkRuntimeAbort: (() => void) | null,
    stagingStore: StagingStore,
    stagingDataDir: string | null,
    targetInstanceId: string | null,
    targetGeneration: number | null,
    result: SetupResult<unknown> | InstanceSetupResult,
  ): Promise<HouseSetupTurn> {
    const prevActive = this.#setups.get(setupId);
    if (prevActive?.expiryTimer) {
      clearTimeout(prevActive.expiryTimer);
      prevActive.expiryTimer = null;
    }

    if (result.kind === 'step') {
      this.#registerActiveSetup({
        setupId,
        integration: def,
        state: result.state,
        controller,
        unlinkRuntimeAbort,
        stagingStore,
        stagingDataDir,
        targetInstanceId,
        targetGeneration,
        pendingRepair: null,
      });
      return { kind: 'step', setupId, step: result.step };
    }

    if (result.kind === 'error') {
      if (result.step !== null) {
        this.#registerActiveSetup({
          setupId,
          integration: def,
          state: result.state,
          controller,
          unlinkRuntimeAbort,
          stagingStore,
          stagingDataDir,
          targetInstanceId,
          targetGeneration,
          pendingRepair: null,
        });
      } else {
        unlinkRuntimeAbort?.();
        controller.abort();
        cleanupStagingDataDir(stagingDataDir);
        this.#setups.delete(setupId);
      }
      return {
        kind: 'error',
        setupId,
        errorCode: result.errorCode,
        ...(result.hintKey !== undefined ? { hintKey: result.hintKey } : {}),
        detail: result.detail ? result.detail.slice(0, 300) : null,
        step: result.step,
      };
    }

    if (targetInstanceId !== null) {
      unlinkRuntimeAbort?.();
      controller.abort();
      this.#setups.delete(setupId);
      cleanupStagingDataDir(stagingDataDir);
      const rt = this.#runtimes.get(targetInstanceId);
      const instanceDone = result as Extract<InstanceSetupResult, { kind: 'done' }>;
      if (instanceDone.config !== null && instanceDone.config !== undefined) {
        // Validate, re-seal, and store `done.config` BEFORE answering "done", outside any rate limit.
        const parsed = parseLiveConfigUpdate(def, instanceDone.config);
        if (!parsed.ok) {
          throw new HouseHostError('internal', 'Integration setup returned an invalid config.');
        }
        if (rt) {
          this.#clearPendingConfig(rt);
          const saved = this.#persistInstanceConfig(rt, def, parsed.config, this.#now());
          if (!saved) {
            throw new HouseHostError('internal', 'Could not save updated integration config.');
          }
        } else {
          const saved = this.store.updateInstanceConfig(targetInstanceId, def.configVersion, parsed.config);
          if (!saved) {
            throw new HouseHostError('instance_not_found', `Unknown instance: ${targetInstanceId}`);
          }
        }
      } else if (rt) {
        // Flush any coalesced `events.config` so the store reflects the newly added device before answering "done".
        this.#flushPendingConfig(rt);
      }
      const existing = rt?.stored ?? this.store.getInstance(targetInstanceId);
      return {
        kind: 'done',
        setupId,
        instanceId: targetInstanceId,
        title: (instanceDone.title || existing?.title || def.id).slice(0, 120),
      };
    }

    const defDone = result as Extract<SetupResult<unknown>, { kind: 'done' }>;
    const validatedConfig = def.configSchema.parse(defDone.config);
    const existingByKey = this.store.getInstanceByUniqueKey(def.id, defDone.uniqueKey);
    if (existingByKey) {
      // Same `(integration, uniqueKey)` already exists: ask the owner to confirm repairing it in place
      // (new address, re-paired key) while keeping its instanceId, devices, rooms, and history.
      this.#registerActiveSetup({
        setupId,
        integration: def,
        state: null,
        controller,
        unlinkRuntimeAbort,
        stagingStore,
        stagingDataDir,
        targetInstanceId: null,
        targetGeneration: null,
        pendingRepair: {
          instanceId: existingByKey.id,
          config: validatedConfig,
          title: existingByKey.title,
        },
      });
      return {
        kind: 'step',
        setupId,
        step: {
          kind: 'confirm',
          stepKey: 'house.repair_confirm',
          title: existingByKey.title,
          instanceId: existingByKey.id,
        },
      };
    }

    unlinkRuntimeAbort?.();
    controller.abort();
    this.#setups.delete(setupId);

    if (this.#isSingleIntegration(def) && this.#hasInstanceOfIntegration(def.id)) {
      cleanupStagingDataDir(stagingDataDir);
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
      title: defDone.title.slice(0, 120),
      uniqueKey: defDone.uniqueKey.slice(0, 200),
      enabled: true,
    });
    if (stagingStore.entries.size > 0) {
      const persistedStore = this.store.instanceStore(stored.id);
      for (const [k, v] of stagingStore.entries) {
        await persistedStore.set(k, v);
      }
    }
    promoteStagingDataDir(this.store, stored.id, stagingDataDir);
    const wantedPorts = def.network.listenerPorts ?? 0;
    if (wantedPorts > 0 && this.#listenPorts) {
      this.store.ensureIntegrationPorts(def.id, wantedPorts, this.#listenPorts);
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

  async #applyPendingRepair(active: ActiveSetup, confirmed: boolean): Promise<HouseSetupTurn> {
    const repair = active.pendingRepair;
    this.#disposeActiveSetup(active);
    if (!repair || !confirmed) {
      return {
        kind: 'error',
        setupId: active.setupId,
        errorCode: 'already_set_up',
        detail: null,
        step: null,
      };
    }

    const stored = this.store.getInstance(repair.instanceId);
    if (!stored) {
      throw new HouseHostError('instance_not_found', `Unknown instance: ${repair.instanceId}`);
    }
    const def = active.integration;
    const validatedConfig = def.configSchema.parse(repair.config);
    if (active.stagingStore.entries.size > 0) {
      const persistedStore = this.store.instanceStore(stored.id);
      for (const [k, v] of active.stagingStore.entries) {
        await persistedStore.set(k, v);
      }
    }
    const rt = this.#runtimes.get(stored.id) ?? this.#hydrateRuntime(stored);
    this.#clearPendingConfig(rt);
    const saved = this.#persistInstanceConfig(rt, def, validatedConfig, this.#now());
    if (!saved) {
      throw new HouseHostError('internal', 'Could not save repaired integration config.');
    }
    if (this.#started && !this.#paused && rt.stored.enabled) {
      await this.#stopRuntime(rt, false);
      await this.#startRuntime(rt);
    }
    return {
      kind: 'done',
      setupId: active.setupId,
      instanceId: stored.id,
      title: stored.title,
    };
  }

  cancelSetup(setupId: string): { cancelled: boolean } {
    const active = this.#setups.get(setupId);
    if (!active) return { cancelled: false };
    this.#disposeActiveSetup(active);
    return { cancelled: true };
  }

  async removeInstance(instanceId: string): Promise<{ removed: boolean }> {
    const rt = this.#runtimes.get(instanceId);
    const stored = rt?.stored ?? this.store.getInstance(instanceId);
    if (rt) {
      await this.#stopRuntime(rt, false);
      this.#runtimes.delete(instanceId);
    }

    // Runs AFTER `instance.stop()` with `ctx.signal` aborted after 30 s, before forgetting sealed config.
    if (stored && !this.#paused) {
      const def = this.#integrations.get(stored.integration);
      if (def?.remove) {
        const unsealed = this.store.unsealInstanceConfig(stored.id);
        if (unsealed) {
          try {
            const { config } = parseStoredInstanceConfig(
              def,
              unsealed.instance.configVersion,
              unsealed.config,
            );
            const wantedPorts = def.network.listenerPorts ?? 0;
            const ports =
              wantedPorts > 0
                ? this.store.getIntegrationPorts(stored.integration).slice(0, wantedPorts)
                : this.store.getIntegrationPorts(stored.integration);
            const serial = Boolean(def.network.serial);
            const removeFn = def.remove;
            await runWithAbortDeadline(
              (signal) => {
                const ctx = this.#buildContext(signal, `remove:${stored.id}`, {
                  listenerPorts: ports,
                  store: this.store.instanceStore(stored.id),
                  serial,
                  ...(serial ? { dataDir: this.store.ensureInstanceDataDir(stored.id) } : {}),
                });
                return removeFn(ctx, config);
              },
              this.#removeTimeoutMs,
              this.#removeGraceMs,
              'remove timed out',
            );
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
   * (aborted after 30 s) and returns its structured outcome (`unpaired`, `forgotten`, or `refused` + `detail`).
   */
  async removeDevice(instanceId: string, deviceKey: string): Promise<HouseServiceDeviceRemoveResult> {
    if (this.#paused) {
      throw new HouseHostError('paused', 'House service is paused.');
    }
    const rt = this.#runtimes.get(instanceId);
    const removeFn = rt?.instance?.removeDevice;
    if (!rt || !removeFn) {
      return { removed: false, outcome: 'refused', detail: null };
    }
    try {
      const res = await runWithAbortDeadline(
        (signal) => removeFn.call(rt.instance, deviceKey, signal),
        this.#removeTimeoutMs,
        this.#removeGraceMs,
        'removeDevice timed out',
      );
      if (res.outcome === 'refused') {
        return {
          removed: false,
          outcome: 'refused',
          detail: res.detail ? res.detail.slice(0, 300) : null,
        };
      }
      if (rt.devices.some((d) => d.key === deviceKey)) {
        const remaining = rt.devices.filter((d) => d.key !== deviceKey);
        rt.devices = remaining;
        rt.states.delete(deviceKey);
        this.store.saveInstanceDevices(rt.stored.id, remaining);
      }
      return { removed: true, outcome: res.outcome, detail: null };
    } catch (err) {
      const detail = err instanceof Error ? err.message.slice(0, 300) : null;
      this.#log.warn('integration removeDevice hook failed', {
        instanceId,
        integration: rt.stored.integration,
        deviceKey,
        err: detail ?? String(err),
      });
      return { removed: false, outcome: 'refused', detail };
    }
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
    return {
      instances: runtimes.map((rt) =>
        buildInstanceDevicesEntry(this.#instanceInfo(rt), rt.devices, rt.states, rt.instance),
      ),
    };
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
    for (const rt of this.#runtimes.values()) {
      this.#flushPendingConfig(rt);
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
    for (const active of [...this.#setups.values()]) {
      this.#disposeActiveSetup(active);
    }
    this.#setups.clear();
    this.#mdns.close();
    this.#ssdp.close();
    await Promise.allSettled([
      ...[...this.#runtimes.values()].map((rt) => this.#stopRuntime(rt, false)),
      this.appleHome.close(),
    ]);
    this.#pushListeners.clear();
  }
}
