// HouseHost: owns integration definitions, runs enabled instances, tracks cached/live devices, state,
// health, discovery, setup sessions, actions, stills, restore/quarantine pausing, the hold after a backup file's
// copy came back, and backup export.
import { rmSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import {
  HOUSE_SERVICE_ACT_MS,
  HOUSE_SERVICE_AUTH_MAX_LINE_BYTES,
  type HouseActionCommand,
  type HouseCapabilityKind,
  type HouseCapabilityState,
  type HouseEngineTimers,
  type HouseIntegrationId,
  type HouseNativeFound,
  HouseServiceActResult,
  type HouseServiceCopy,
  type HouseServiceCopyData,
  type HouseServiceCopyExportResult,
  type HouseServiceCopyImportResult,
  type HouseServiceCopyReadResult,
  type HouseServiceDeviceRemoveResult,
  type HouseServiceDevicesResult,
  type HouseServiceExportResult,
  type HouseServiceInstanceInfo,
  type HouseServiceIntegrationInfo,
  type HouseServiceNativeDevice,
  type HouseServicePush,
  type HouseServiceStatusResult,
  type HouseSetupAnswer,
  type HouseSetupStep,
  type HouseSetupTurn,
  type HouseSourceDownReason,
} from '@whombat/core';
import { HouseServiceAutomations } from '../automations/runner.js';
import type {
  AnyIntegration,
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
} from '../integrations/integration.js';
import { detectLocalIpv4 } from '../net/interfaces.js';
import { MdnsResponder } from '../net/mdns.js';
import {
  DEFAULT_SERIAL_BRIDGE_PORTS,
  type ListSerialDevicesOptions,
  type SerialBridgeHooks,
} from '../net/serial.js';
import { HOUSE_SSDP_LOCAL_PORT, SsdpSearcher } from '../net/ssdp.js';
import {
  applyCopy,
  checkCopyData,
  clearCopies,
  copyDataPath,
  ensureCopiesDir,
  makeCopyDocument,
  newCopyId,
  planCopy,
  readPiece,
  unpackCopyData,
  writeCopyData,
  writePiece,
} from '../store/copy.js';
import type { HouseStore, StoredInstance } from '../store/store.js';
import { type AppleHomeHost, type AppleHomeTestOptions, appleHomeHostIn } from './apple-home.js';
import {
  type BuildContextOptions,
  buildIntegrationContext,
  DeadlinePassedError,
  errorText,
  runIntegrationDiscovery,
  runWithAbortDeadline,
  settleWithin,
  stopInstanceWithTimeout,
  TIMED_OUT,
} from './context.js';
import {
  buildInstanceDevicesEntry,
  defaultLogger,
  HouseHostError,
  type HouseLogger,
  jsonValuesEqual,
  parseLiveConfigUpdate,
  parseStoredInstanceConfig,
  pruneStaleStates,
  sanitizeDevices,
  sanitizeState,
} from './helpers.js';
import { HouseSetups } from './setups.js';

export { HouseHostError, type HouseLogger };

/** Rejects once `signal` aborts; `dispose` takes its listener off again, so a long-lived signal doesn't collect them. */
function rejectWhenAborted(signal: AbortSignal): { promise: Promise<never>; dispose: () => void } {
  let fail = () => {};
  const promise = new Promise<never>((_, reject) => {
    fail = () => reject(new DeadlinePassedError('the instance stopped'));
  });
  // Nobody may be waiting on it (an action that never reached its integration): its rejection is no fault then.
  promise.catch(() => undefined);
  if (signal.aborted) fail();
  else signal.addEventListener('abort', fail, { once: true });
  return { promise, dispose: () => signal.removeEventListener('abort', fail) };
}

const DEFAULT_DISCOVER_TIMEOUT_MS = 5_000;
const INSTANCE_RETRY_FIRST_MS = 2_000;
const INSTANCE_RETRY_MAX_MS = 60_000;
/** An instance that fails again within this long after its last failure waits twice as long before its restart. */
const FAULT_MEMORY_MS = 10 * 60 * 1000;
const START_TIMEOUT_MS = 60_000;
const STOP_INSTANCE_TIMEOUT_MS = 5_000;
const REMOVE_TIMEOUT_MS = 30_000;
const REMOVE_ABORT_GRACE_MS = 2_000;
const CONFIG_COALESCE_MS = 60_000;
/** How long past an action's deadline the house service waits for the integration before it says "not confirmed". */
const ACT_LATE_MS = 1_000;
/** The server waits 15 s for a still picture. */
const STILL_TIMEOUT_MS = 10_000;
/** A still picture larger than this (well under the socket's line cap once in base64) is left out. */
const STILL_MAX_BYTES = 8 * 1024 * 1024;
const NOT_CONFIRMED: HouseServiceActResult = {
  outcome: 'not_confirmed',
  errorCode: 'not_confirmed',
  detail: null,
};
/** The answer for an action that never reached the integration, so nothing was sent. */
const NOT_REACHED: HouseServiceActResult = { outcome: 'failed', errorCode: 'not_reached', detail: null };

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
  /** Short setup turn limits for tests (default: 30 s for the first turn, then the step's own). */
  setupBeginLimitMs?: number;
  setupTurnLimitMs?: (step: HouseSetupStep | null) => number;
  /** Short `start()` limit for tests (defaults to 60 s). */
  startTimeoutMs?: number;
  /** Short wait past an action's deadline for tests (defaults to 1 s). */
  actLateMs?: number;
  /** Short still picture limit for tests (defaults to 10 s). */
  stillTimeoutMs?: number;
  /** Injectable serial device/bridge hooks for tests. */
  serial?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
  appleHome?: AppleHomeTestOptions;
  /** Injectable timers for the native automation engine (tests). */
  automationTimers?: HouseEngineTimers;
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
  lastFaultAt: number | null;
  faultBackoffMs: number | null;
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
  readonly #setups: HouseSetups;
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
  readonly #startTimeoutMs: number;
  readonly #actLateMs: number;
  readonly #stillTimeoutMs: number;
  readonly #serialOptions?: { list?: ListSerialDevicesOptions; bridge?: SerialBridgeHooks };
  readonly #mdns = new MdnsResponder();
  readonly #ssdp: SsdpSearcher;
  readonly #automations: HouseServiceAutomations;

  #localAddress: string | null;
  /** Paused: the server's quarantine or a restore, or held after a backup file's copy came back. */
  #paused: boolean;
  /** What the server last asked for (quarantine or restore); a hold outlasts its `false`. */
  #quarantined: boolean;
  /** Since when a copy taken back from a backup file waits for its owner to start it; only the owner ends it. */
  #heldSince: number | null;
  /** The copy being read out (`copy.export` … `copy.read`), and the one being received (`copy.write`). */
  #copyOut: string | null = null;
  #copyIn: string | null = null;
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
    this.#startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
    this.#actLateMs = options.actLateMs ?? ACT_LATE_MS;
    this.#stillTimeoutMs = options.stillTimeoutMs ?? STILL_TIMEOUT_MS;
    this.#serialOptions = options.serial;
    this.#quarantined = Boolean(options.initialPaused) || this.store.isPaused();
    this.#heldSince = this.store.heldSince();
    this.#paused = this.#quarantined || this.#heldSince !== null;
    // Copies left waiting by a service that stopped halfway are of no use any more, and the data folders' files in
    // them don't belong anywhere else.
    try {
      clearCopies(this.store);
    } catch {
      // A copy left behind is removed at the next start.
    }

    for (const def of options.integrations) {
      this.#integrations.set(def.id, def);
    }
    this.#setups = new HouseSetups(
      {
        store: this.store,
        log: this.#log,
        now: () => this.#now(),
        paused: () => this.#paused,
        integration: (id) => this.#integrations.get(id),
        isSingle: (def) => this.#isSingleIntegration(def),
        target: (instanceId) => this.#runtimes.get(instanceId),
        listenerPorts: (def) => this.#integrationPorts(def),
        buildContext: (signal, scope, opts) => this.#buildContext(signal, scope, opts),
        saveConfig: (instanceId, def, config) => this.#saveWholeConfig(instanceId, def, config),
        flushConfig: (instanceId) => {
          const rt = this.#runtimes.get(instanceId);
          if (rt) this.#flushPendingConfig(rt);
        },
        added: (stored) => {
          const rt = this.#hydrateRuntime(stored);
          if (this.#started && !this.#paused) this.#startInBackground(rt);
        },
        repaired: (instanceId) => {
          const rt = this.#runtimes.get(instanceId);
          if (rt) this.#restartInBackground(rt);
        },
      },
      {
        ...(options.setupTtlMs !== undefined ? { ttlMs: options.setupTtlMs } : {}),
        ...(options.setupBeginLimitMs !== undefined ? { beginLimitMs: options.setupBeginLimitMs } : {}),
        ...(options.setupTurnLimitMs !== undefined ? { turnLimitMs: options.setupTurnLimitMs } : {}),
      },
    );

    this.appleHome = appleHomeHostIn(this.store, this.#listenPorts, {
      ...options.appleHome,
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

    this.#automations = new HouseServiceAutomations({
      store: this.store,
      act: (params) => this.act(params),
      getNativeState: (instanceId, deviceKey, capabilityKey) => {
        const rt = this.#runtimes.get(instanceId);
        if (!rt) return null;
        return (
          rt.instance?.stateOf(deviceKey, capabilityKey) ??
          rt.states.get(deviceKey)?.get(capabilityKey) ??
          null
        );
      },
      emitPush: (push) => this.#emitPush(push),
      now: this.#now,
      ...(options.automationTimers ? { timers: options.automationTimers } : {}),
      log: this.#log,
    });
  }

  /** The house automations this service runs; the socket answers their requests directly. */
  get automations(): HouseServiceAutomations {
    return this.#automations;
  }

  get paused(): boolean {
    return this.#paused;
  }

  get heldSince(): number | null {
    return this.#heldSince;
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
      await Promise.allSettled(enabled.map((rt) => this.#restart(rt)));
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
      lastFaultAt: null,
      faultBackoffMs: null,
    };
    this.#runtimes.set(stored.id, rt);
    return rt;
  }

  #buildContext(signal: AbortSignal, scope: string, opts: BuildContextOptions = {}): IntegrationContext {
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

  /**
   * The integration's own listener ports, kept for good: its setups and every instance get the same ones, so devices
   * told to push to a port keep reaching it. Several instances share them through one listener of the integration's.
   */
  #integrationPorts(def: AnyIntegration): number[] {
    const wanted = def.network.listenerPorts ?? 0;
    return wanted > 0 ? this.store.ensureIntegrationPorts(def.id, wanted, this.#listenPorts) : [];
  }

  #startInBackground(rt: InstanceRuntime): void {
    void this.#startRuntime(rt).catch((err) => {
      this.#log.error('integration instance start failed', { instanceId: rt.stored.id, err: errorText(err) });
    });
  }

  async #restart(rt: InstanceRuntime): Promise<void> {
    await this.#stopRuntime(rt, false);
    await this.#startRuntime(rt);
  }

  #restartInBackground(rt: InstanceRuntime): void {
    if (!this.#started || this.#paused || this.#closed || !rt.stored.enabled) return;
    void this.#restart(rt).catch((err) => {
      this.#log.error('integration instance restart failed', {
        instanceId: rt.stored.id,
        err: errorText(err),
      });
    });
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
    await this.#automations.start();
  }

  /**
   * Updates the quarantine/restore pause flag. The flag changes at once (actions are refused from this moment); the
   * returned promise settles when the instances have stopped or started, which the socket never waits for. A hold
   * after a backup file's copy came back keeps the service paused whatever the server asks.
   */
  async setPaused(paused: boolean): Promise<boolean> {
    if (this.#closed) return this.#paused;
    this.#quarantined = paused;
    this.store.setPaused(paused, 'quarantine');
    return this.#applyPaused();
  }

  /** Brings the instances, automations and the bridge in line with quarantine-or-hold. */
  async #applyPaused(): Promise<boolean> {
    if (this.#closed) return this.#paused;
    const paused = this.#quarantined || this.#heldSince !== null;
    const prev = this.#paused;
    this.#paused = paused;
    await this.appleHome.setPaused(paused);

    if (paused && !prev) {
      this.#log.info('house service paused');
      this.#setups.endAll();
      await this.#automations.stop();
      await Promise.allSettled([...this.#runtimes.values()].map((rt) => this.#stopRuntime(rt, true)));
    } else if (!paused && prev && this.#started) {
      this.#log.info('house service resumed');
      const enabled = [...this.#runtimes.values()].filter((rt) => rt.stored.enabled);
      await Promise.allSettled(enabled.map((rt) => this.#startRuntime(rt)));
      await this.#automations.start();
    }
    return this.#paused;
  }

  /** Whether `rt` is still this host's runtime for its instance (a removed one must never run again). */
  #isCurrent(rt: InstanceRuntime): boolean {
    return this.#runtimes.get(rt.stored.id) === rt;
  }

  async #startRuntime(rt: InstanceRuntime): Promise<void> {
    if (this.#closed || this.#paused || !rt.stored.enabled || !this.#isCurrent(rt)) return;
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
    let controller: AbortController | null = null;
    try {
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
      const assignedPorts = this.#integrationPorts(def);

      controller = new AbortController();
      rt.controller = controller;
      const serial = Boolean(def.network.serial);
      const ctx = this.#buildContext(controller.signal, `instance:${rt.stored.id}`, {
        listenerPorts: assignedPorts,
        store: this.store.instanceStore(rt.stored.id),
        serial,
        ...(serial ? { dataDir: this.store.ensureInstanceDataDir(rt.stored.id) } : {}),
        onFault: (err) => this.#instanceFault(rt, gen, err),
      });
      const health = { reported: false };
      const events = this.#instanceEvents(rt, gen, def, health);

      const instance = await this.#startWithin(
        Promise.resolve().then(() => def.start(ctx, rawConfig, events)),
      );
      // Stopped, paused or removed while it started: this instance must not run.
      if (
        rt.generation !== gen ||
        this.#closed ||
        this.#paused ||
        !rt.stored.enabled ||
        !this.#isCurrent(rt)
      ) {
        controller.abort();
        await stopInstanceWithTimeout(instance, STOP_INSTANCE_TIMEOUT_MS);
        return;
      }
      rt.instance = instance;
      rt.retryBackoffMs = null;
      this.#readInitialDevices(rt, instance);
      if (!health.reported) this.#setRuntimeHealth(rt, true);
    } catch (err) {
      if (rt.generation !== gen || this.#closed || !this.#isCurrent(rt)) return;
      controller?.abort();
      rt.controller = null;
      rt.instance = null;
      this.#setRuntimeHealth(rt, false);
      this.#log.warn('integration instance could not start; trying again later', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
        err: errorText(err),
      });
      this.#scheduleRetry(rt, gen);
    }
  }

  /** A `start()` that never answers counts as failed; if it answers later, that instance is stopped at once. */
  async #startWithin(work: Promise<IntegrationInstance>): Promise<IntegrationInstance> {
    const started = await settleWithin(work, this.#startTimeoutMs);
    if (started !== TIMED_OUT) return started;
    work.then(
      (late) => stopInstanceWithTimeout(late, STOP_INSTANCE_TIMEOUT_MS),
      () => undefined,
    );
    throw new Error('start() did not finish in time');
  }

  /** What the instance tells the host. A handler never throws back into the integration. */
  #instanceEvents(
    rt: InstanceRuntime,
    gen: number,
    def: AnyIntegration,
    health: { reported: boolean },
  ): InstanceEvents {
    const guard =
      <A extends unknown[]>(event: string, fn: (...args: A) => void) =>
      (...args: A): void => {
        if (rt.generation !== gen || this.#closed) return;
        try {
          fn(...args);
        } catch (err) {
          this.#log.warn('integration event could not be used', {
            instanceId: rt.stored.id,
            integration: rt.stored.integration,
            event,
            err: errorText(err),
          });
        }
      };
    return {
      devices: guard('devices', (devs) => this.#applyDevices(rt, devs)),
      state: guard('state', (deviceKey, capabilityKey, state) =>
        this.#applyState(rt, deviceKey, capabilityKey, state),
      ),
      health: guard('health', (answering, reason) => {
        health.reported = true;
        const known: HouseSourceDownReason | null =
          !answering && (reason === 'auth_revoked' || reason === 'unreachable') ? reason : null;
        this.#setRuntimeHealth(rt, Boolean(answering), known);
      }),
      event: guard('event', (deviceKey, capabilityKey, ev) => {
        if (typeof deviceKey !== 'string' || typeof capabilityKey !== 'string') return;
        if (typeof ev?.kind !== 'string' || !Number.isFinite(ev.at)) return;
        this.#automations.onNativeDeviceEvent(rt.stored.id, deviceKey, capabilityKey, ev.kind, ev.at);
        this.#emitPush({
          kind: 'push',
          event: 'event',
          instanceId: rt.stored.id,
          deviceKey: deviceKey.slice(0, 200),
          capabilityKey: capabilityKey.slice(0, 200),
          deviceEvent: { kind: ev.kind.slice(0, 80), at: ev.at },
        });
      }),
      config: guard('config', (nextConfig) => {
        if (this.#paused) return;
        this.#applyConfigUpdate(rt, def, nextConfig);
      }),
    };
  }

  /** The devices and readings an instance already knows when `start()` returns; a throw here doesn't stop it. */
  #readInitialDevices(rt: InstanceRuntime, instance: IntegrationInstance): void {
    try {
      const initialDevices = instance.devices();
      if ((Array.isArray(initialDevices) && initialDevices.length > 0) || rt.devices.length === 0) {
        this.#applyDevices(rt, initialDevices);
      }
      for (const dev of rt.devices) {
        for (const cap of dev.capabilities) {
          const st = instance.stateOf(dev.key, cap.key);
          if (st) this.#applyState(rt, dev.key, cap.key, st);
        }
      }
    } catch (err) {
      this.#log.warn('integration could not list its devices at start', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
        err: errorText(err),
      });
    }
  }

  /**
   * One integration's timer threw: only its own instance goes down and restarts after a wait that doubles while it
   * keeps failing. The rest of the house keeps running.
   */
  #instanceFault(rt: InstanceRuntime, gen: number, err: unknown): void {
    if (rt.generation !== gen || this.#closed) return;
    const now = this.#now();
    rt.faultBackoffMs =
      rt.lastFaultAt !== null && now - rt.lastFaultAt < FAULT_MEMORY_MS && rt.faultBackoffMs !== null
        ? Math.min(this.#retryMaxMs, rt.faultBackoffMs * 2)
        : this.#retryFirstMs;
    rt.lastFaultAt = now;
    this.#log.error('integration failed; restarting its instance', {
      instanceId: rt.stored.id,
      integration: rt.stored.integration,
      err: errorText(err),
    });
    const delayMs = rt.faultBackoffMs;
    void (async () => {
      await this.#stopRuntime(rt, true);
      this.#scheduleRetry(rt, rt.generation, delayMs);
    })().catch((stopErr) => {
      this.#log.error('integration instance stop failed', {
        instanceId: rt.stored.id,
        err: errorText(stopErr),
      });
    });
  }

  #scheduleRetry(rt: InstanceRuntime, expectedGen: number, delayMs?: number): void {
    if (this.#closed || this.#paused || !rt.stored.enabled || !this.#isCurrent(rt)) return;
    if (rt.retryTimer) clearTimeout(rt.retryTimer);
    rt.retryBackoffMs =
      rt.retryBackoffMs === null ? this.#retryFirstMs : Math.min(this.#retryMaxMs, rt.retryBackoffMs * 2);
    rt.retryTimer = setTimeout(() => {
      rt.retryTimer = null;
      if (rt.generation === expectedGen && !this.#closed && !this.#paused && rt.stored.enabled) {
        this.#startInBackground(rt);
      }
    }, delayMs ?? rt.retryBackoffMs);
    rt.retryTimer.unref?.();
  }

  async #stopRuntime(rt: InstanceRuntime, emitHealth: boolean): Promise<void> {
    // Flush any coalesced `events.config` update before stopping or restarting so the latest config is never lost.
    this.#flushPendingConfig(rt);
    this.#setups.endForInstance(rt.stored.id);
    rt.generation += 1;
    const stoppedGen = rt.generation;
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
    // Started again while this one stopped: its health is the new start's to tell.
    if (rt.generation !== stoppedGen) return;
    if (emitHealth) {
      this.#setRuntimeHealth(rt, false);
    } else {
      rt.answering = false;
      rt.downReason = null;
    }
  }

  #applyDevices(rt: InstanceRuntime, rawDevices: unknown): void {
    const { devices, dropped } = sanitizeDevices(rawDevices);
    if (dropped > 0) {
      this.#log.warn('integration reported devices that don’t fit; left them out', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
        dropped,
      });
    }
    rt.devices = devices;
    this.store.saveInstanceDevices(rt.stored.id, devices);
    pruneStaleStates(rt.states, devices);
    this.#emitPush({ kind: 'push', event: 'devices_changed', instanceId: rt.stored.id, devices });
  }

  #applyState(rt: InstanceRuntime, deviceKey: unknown, capabilityKey: unknown, raw: unknown): void {
    const state = sanitizeState(raw);
    if (
      !state ||
      typeof deviceKey !== 'string' ||
      typeof capabilityKey !== 'string' ||
      deviceKey.length === 0 ||
      capabilityKey.length === 0 ||
      deviceKey.length > 200 ||
      capabilityKey.length > 200
    ) {
      this.#log.warn('integration reported a reading that doesn’t fit; left it out', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return;
    }
    // A reading for a device or capability the instance doesn't list has nowhere to go: it isn't kept or written.
    const listed = rt.devices.some(
      (d) => d.key === deviceKey && d.capabilities.some((c) => c.key === capabilityKey),
    );
    if (!listed) return;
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
    this.#automations.onNativeStateChanged(rt.stored.id, deviceKey, capabilityKey, stamped);
    this.#emitPush({
      kind: 'push',
      event: 'state_changed',
      instanceId: rt.stored.id,
      deviceKey,
      capabilityKey,
      state: stamped,
    });
  }

  /**
   * An instance's whole new config (`events.config`): latest wins and is never dropped. Within a minute of the last
   * write it waits, replacing any waiting one, and is stored when the minute ends, before a stop or restart and before
   * a backup export.
   */
  #applyConfigUpdate(rt: InstanceRuntime, def: AnyIntegration, rawConfig: unknown): void {
    const parsed = parseLiveConfigUpdate(def, rawConfig);
    if (!parsed.ok) {
      this.#log.warn('integration config update failed validation; dropping', {
        instanceId: rt.stored.id,
        integration: rt.stored.integration,
      });
      return;
    }
    // The same as what is stored already: nothing to write, and a waiting update it replaces is no longer wanted.
    const unsealed = this.store.unsealInstanceConfig(rt.stored.id);
    if (!unsealed) return;
    if (
      unsealed.instance.configVersion === def.configVersion &&
      jsonValuesEqual(unsealed.config, parsed.config)
    ) {
      this.#clearPendingConfig(rt);
      return;
    }

    const now = this.#now();
    if (rt.lastConfigSavedAt !== null && now - rt.lastConfigSavedAt < this.#configCoalesceMs) {
      rt.pendingConfig = { def, config: parsed.config };
      this.#armConfigFlush(rt, Math.max(1, this.#configCoalesceMs - (now - rt.lastConfigSavedAt)));
      return;
    }

    this.#clearPendingConfig(rt);
    this.#persistInstanceConfig(rt, def, parsed.config, now);
  }

  /** Stores a config handed over whole (an instance setup's `done.config`, a repair) at once, outside the window. */
  #saveWholeConfig(instanceId: string, def: AnyIntegration, config: unknown): boolean {
    const parsed = parseLiveConfigUpdate(def, config);
    if (!parsed.ok) return false;
    const rt = this.#runtimes.get(instanceId);
    if (!rt) return this.store.updateInstanceConfig(instanceId, def.configVersion, parsed.config);
    this.#clearPendingConfig(rt);
    return this.#persistInstanceConfig(rt, def, parsed.config, this.#now());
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
    if (this.#persistInstanceConfig(rt, pending.def, pending.config, this.#now())) return;
    // A write that failed keeps the update for another try: it is never dropped.
    rt.pendingConfig = pending;
    this.#armConfigFlush(rt, this.#configCoalesceMs);
  }

  #armConfigFlush(rt: InstanceRuntime, waitMs: number): void {
    if (rt.pendingConfigTimer || this.#closed) return;
    rt.pendingConfigTimer = setTimeout(() => {
      rt.pendingConfigTimer = null;
      if (!this.#closed) this.#flushPendingConfig(rt);
    }, waitMs);
    rt.pendingConfigTimer.unref?.();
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
      // The apps offer "Add a device" on a single integration's page instead of a second setup.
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
    };
  }

  status(): HouseServiceStatusResult {
    return {
      ready: this.#ready,
      paused: this.#paused,
      heldSince: this.#heldSince,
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

  /** Begins a setup for `owner` (the socket peer asking): it ends when that peer goes. */
  beginSetup(
    params: {
      integration: HouseIntegrationId;
      found: HouseNativeFound | null;
      host: string | null;
    },
    owner: string | null = null,
  ): Promise<HouseSetupTurn> {
    return this.#setups.begin(params, owner);
  }

  /** The peer that began these setups went (the server stopped or restarted): nobody can finish them. */
  endSetupsOf(owner: string): void {
    this.#setups.endForOwner(owner);
  }

  continueSetup(params: { setupId: string; answer: HouseSetupAnswer }): Promise<HouseSetupTurn> {
    return this.#setups.continue(params);
  }

  cancelSetup(setupId: string): { cancelled: boolean } {
    return this.#setups.cancel(setupId);
  }

  setupFile(params: { setupId: string; size: number; offset: number; bytesBase64: string }): {
    received: number;
  } {
    return this.#setups.file(params);
  }

  setupFileDone(params: { setupId: string; name: string; sha256: string }): Promise<HouseSetupTurn> {
    return this.#setups.fileDone(params);
  }

  /** Removing an instance (stopping it, then its integration's `remove`) takes at most 30 s together. */
  async removeInstance(instanceId: string): Promise<{ removed: boolean }> {
    const began = performance.now();
    const rt = this.#runtimes.get(instanceId);
    const stored = rt?.stored ?? this.store.getInstance(instanceId);
    if (rt) {
      // Out of the host first: a restart already under way (a fault, a repair) then finds it gone and doesn't start it.
      this.#runtimes.delete(instanceId);
      await this.#stopRuntime(rt, false);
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
            const ports = this.store.getIntegrationPorts(stored.integration).slice(0, wantedPorts);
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
              Math.max(1, this.#removeTimeoutMs - this.#removeGraceMs - (performance.now() - began)),
              this.#removeGraceMs,
              'remove timed out',
            );
          } catch (err) {
            this.#log.warn('integration remove hook failed; forgetting instance anyway', {
              instanceId: stored.id,
              integration: stored.integration,
              err: errorText(err),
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
    if (!rt) {
      return { removed: false, outcome: 'refused', detail: null };
    }
    // Asked again after an answer the server never got: the device is gone here already, so the house may let it go.
    if (!rt.devices.some((d) => d.key === deviceKey)) {
      return { removed: true, outcome: 'forgotten', detail: null };
    }
    const removeFn = rt.instance?.removeDevice;
    if (!removeFn) {
      return { removed: false, outcome: 'refused', detail: null };
    }
    try {
      const res = await runWithAbortDeadline(
        (signal) => removeFn.call(rt.instance, deviceKey, signal),
        Math.max(1, this.#removeTimeoutMs - this.#removeGraceMs),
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
    // The answer never waits for a hub: the instance's health push says when it runs.
    if (this.#started && !this.#paused && !rt.instance) this.#startInBackground(rt);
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
        buildInstanceDevicesEntry(this.#instanceInfo(rt), rt.devices, rt.states, rt.instance, (err) =>
          this.#log.warn('integration could not tell a reading', {
            instanceId: rt.stored.id,
            integration: rt.stored.integration,
            err: errorText(err),
          }),
        ),
      ),
    };
  }

  /**
   * Starts an action only before its `notAfter` (else `not_reached`, nothing sent) and tells the integration that
   * deadline through `signal`. An integration still busy shortly after it is `not_confirmed`: the server has told the
   * person so by then, and the action must not happen later.
   */
  async act(params: {
    instanceId: string;
    deviceKey: string;
    capabilityKey: string;
    kind: HouseCapabilityKind;
    action: HouseActionCommand;
    notAfter: number;
  }): Promise<HouseServiceActResult> {
    if (this.#paused) {
      return { outcome: 'failed', errorCode: 'not_allowed', detail: null };
    }
    const rt = this.#runtimes.get(params.instanceId);
    if (!rt) {
      return { outcome: 'failed', errorCode: 'unavailable', detail: null };
    }
    const instance = rt.instance;
    if (!rt.stored.enabled || !instance || !rt.answering) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }
    // No action waits longer than the server ever allows one, whatever deadline it carries.
    const now = this.#now();
    const notAfter = Math.min(params.notAfter, now + HOUSE_SERVICE_ACT_MS);
    const leftMs = notAfter - now;
    if (leftMs <= 0) {
      return NOT_REACHED;
    }
    // The instance stopping (a pause, a restart, a removal) ends the action too: it can't be confirmed any more.
    const stopped = rt.controller?.signal ?? null;
    if (stopped?.aborted) {
      return NOT_REACHED;
    }
    const stoppedWait = stopped ? rejectWhenAborted(stopped) : null;
    try {
      const res = await runWithAbortDeadline(
        (deadline) => {
          const signal = stopped ? AbortSignal.any([deadline, stopped]) : deadline;
          // Checked again where the integration is called, a turn later: an action whose deadline passed or whose
          // instance stopped by then never reaches it, so nothing can be sent.
          if (signal.aborted || this.#now() >= notAfter) {
            return Promise.resolve(NOT_REACHED);
          }
          const work = instance.act({
            deviceKey: params.deviceKey,
            capabilityKey: params.capabilityKey,
            kind: params.kind,
            action: params.action,
            notAfter,
            signal,
          });
          return stoppedWait ? Promise.race([work, stoppedWait.promise]) : work;
        },
        leftMs,
        this.#actLateMs,
        'act passed its deadline',
      );
      const checked = HouseServiceActResult.safeParse({
        outcome: res?.outcome,
        errorCode: res?.errorCode ?? null,
        detail: typeof res?.detail === 'string' ? res.detail.slice(0, 300) : null,
      });
      if (checked.success) return checked.data;
      this.#log.warn('integration answered an action with something that doesn’t fit', {
        instanceId: params.instanceId,
        deviceKey: params.deviceKey,
      });
      return NOT_CONFIRMED;
    } catch (err) {
      // Once the integration was called, the command may have reached the device (a request cut off by the signal
      // throws, a gate may still open): only the integration knows nothing was sent, and it says so with `failed`.
      if (err instanceof DeadlinePassedError) {
        this.#log.warn('integration action passed its deadline', {
          instanceId: params.instanceId,
          deviceKey: params.deviceKey,
        });
      } else {
        this.#log.warn('integration act threw', {
          instanceId: params.instanceId,
          deviceKey: params.deviceKey,
          err: errorText(err),
        });
      }
      return NOT_CONFIRMED;
    } finally {
      stoppedWait?.dispose();
    }
  }

  /** A camera's still picture within 10 s (the server waits 15 s); none when it takes longer or fails. */
  async still(params: {
    instanceId: string;
    deviceKey: string;
    capabilityKey: string;
  }): Promise<{ still: { contentType: string; bytesBase64: string } | null }> {
    const rt = this.#runtimes.get(params.instanceId);
    const instance = rt?.instance;
    const stillFn = instance?.still;
    if (!rt?.stored.enabled || !instance || !stillFn || this.#paused) {
      return { still: null };
    }
    try {
      const got = await settleWithin(
        Promise.resolve().then(() => stillFn.call(instance, params.deviceKey, params.capabilityKey)),
        this.#stillTimeoutMs,
      );
      if (got === TIMED_OUT || !got) return { still: null };
      if (
        typeof got.contentType !== 'string' ||
        got.contentType.length === 0 ||
        got.contentType.length > 80 ||
        !(got.bytes instanceof Uint8Array) ||
        got.bytes.byteLength > STILL_MAX_BYTES
      ) {
        this.#log.warn('integration still picture left out', { instanceId: params.instanceId });
        return { still: null };
      }
      return {
        still: {
          contentType: got.contentType,
          bytesBase64: Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength).toString(
            'base64',
          ),
        },
      };
    } catch (err) {
      this.#log.warn('integration still picture failed', {
        instanceId: params.instanceId,
        err: errorText(err),
      });
      return { still: null };
    }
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

  // -------------------------------------------------------------------------------------------------------------
  // The copy for a backup file, and taking one back on another box
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Makes the copy for a backup file: the instances with their config and keys opened, the devices they last reported
   * and the service's own parts, answered at once; the data folders wait as a file read out with `readCopy`.
   */
  exportCopy(): HouseServiceCopyExportResult {
    for (const rt of this.#runtimes.values()) this.#flushPendingConfig(rt);
    try {
      ensureCopiesDir(this.store);
      if (this.#copyOut) rmSync(copyDataPath(this.store, 'out', this.#copyOut), { force: true });
      const copyId = newCopyId();
      this.#copyOut = null;
      const copy = makeCopyDocument(this.store, this.#now());
      // The answer travels as one line: a copy past the line limit fails here, plainly, rather than end the connection.
      if (Buffer.byteLength(JSON.stringify(copy)) > HOUSE_SERVICE_AUTH_MAX_LINE_BYTES - 64 * 1024) {
        throw new Error('The integrations’ settings are too large for a copy.');
      }
      const data = writeCopyData(
        this.store,
        copyDataPath(this.store, 'out', copyId),
        copy.instances.map((i) => i.id),
      );
      if (data) this.#copyOut = copyId;
      return { copyId, copy, data };
    } catch (err) {
      throw new HouseHostError(
        'export_failed',
        err instanceof Error ? err.message.slice(0, 300) : 'The copy could not be made.',
      );
    }
  }

  /** One piece of the copy's data folders; the last one removes the copy. */
  readCopy(params: { copyId: string; offset: number }): HouseServiceCopyReadResult {
    if (params.copyId !== this.#copyOut) throw new HouseHostError('not_found', 'No such copy.');
    const path = copyDataPath(this.store, 'out', params.copyId);
    try {
      const { bytes, end } = readPiece(path, params.offset);
      if (end) {
        rmSync(path, { force: true });
        this.#copyOut = null;
      }
      return { data: bytes.toString('base64'), end };
    } catch (err) {
      throw new HouseHostError(
        'export_failed',
        err instanceof Error ? err.message.slice(0, 300) : 'The copy could not be read.',
      );
    }
  }

  /** Receives one piece of a copy's data folders, in order (a piece sent again is taken once). */
  writeCopy(params: { copyId: string; offset: number; data: string }): { received: number } {
    try {
      ensureCopiesDir(this.store);
      if (this.#copyIn !== params.copyId) {
        if (this.#copyIn) rmSync(copyDataPath(this.store, 'in', this.#copyIn), { force: true });
        rmSync(copyDataPath(this.store, 'in', params.copyId), { force: true });
        this.#copyIn = params.copyId;
      }
      const bytes = Buffer.from(params.data, 'base64');
      return { received: writePiece(copyDataPath(this.store, 'in', params.copyId), params.offset, bytes) };
    } catch (err) {
      throw new HouseHostError(
        'bad_request',
        err instanceof Error ? err.message.slice(0, 300) : 'Bad piece.',
      );
    }
  }

  /**
   * Takes back a backup file's copy. Before anything is added the service is held (paused, and it stays paused after
   * a restart and whatever the server asks), so a restored house never acts on devices its old box may still run;
   * the owner ends the hold with `releaseHold`. Instances this service has, or whose device it has, are left alone.
   */
  async importCopy(params: {
    copyId: string;
    copy: HouseServiceCopy;
    data: HouseServiceCopyData;
  }): Promise<HouseServiceCopyImportResult> {
    if (this.#closed) throw new HouseHostError('busy', 'The house service is stopping.');
    const dataPath = params.data ? copyDataPath(this.store, 'in', params.copyId) : null;
    try {
      if (dataPath && params.data) {
        try {
          checkCopyData(dataPath, params.data);
        } catch (err) {
          throw new HouseHostError(
            'bad_request',
            err instanceof Error ? err.message.slice(0, 300) : 'The copy arrived damaged.',
          );
        }
      }
      const plan = planCopy(this.store, params.copy, (id) => {
        const def = this.#integrations.get(id as HouseIntegrationId);
        return def
          ? { known: true, single: this.#isSingleIntegration(def), configVersion: def.configVersion }
          : { known: false, single: false, configVersion: 0 };
      });
      if (plan.add.length === 0 && plan.scopes.size === 0) {
        return { instances: plan.outcomes, serviceScopes: [], heldSince: this.#heldSince };
      }

      // The hold is written before anything else, so a service stopped halfway comes back held too.
      if (this.#heldSince === null) {
        const at = this.#now();
        this.store.setHeldSince(at);
        this.#heldSince = at;
      }
      const pausing = this.#applyPaused();

      const ids = new Set(plan.add.map((i) => i.id));
      try {
        if (dataPath) unpackCopyData(this.store, dataPath, ids);
        const added = applyCopy(this.store, plan);
        for (const stored of added) this.#hydrateRuntime(stored);
      } catch (err) {
        for (const id of ids) {
          if (!this.store.getInstance(id)) this.store.removeInstanceDataDir(id);
        }
        throw new HouseHostError(
          'internal',
          err instanceof Error ? err.message.slice(0, 300) : 'The copy could not be taken back.',
        );
      }
      await pausing;
      this.#log.info('house service took back a copy and waits for its owner', {
        added: plan.add.length,
        scopes: [...plan.scopes.keys()],
      });
      return { instances: plan.outcomes, serviceScopes: [...plan.scopes.keys()], heldSince: this.#heldSince };
    } finally {
      if (dataPath) rmSync(dataPath, { force: true });
      if (this.#copyIn === params.copyId) this.#copyIn = null;
    }
  }

  /** Ends the hold after a copy came back: the instances start unless the server holds the service in quarantine. */
  releaseHold(): { paused: boolean } {
    if (this.#heldSince !== null) {
      this.store.setHeldSince(null);
      this.#heldSince = null;
      this.#log.info('house service hold released by its owner');
      void this.#applyPaused().catch((err) =>
        this.#log.warn('resuming after the hold failed', { err: String(err) }),
      );
    }
    return { paused: this.#quarantined };
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#ready = false;
    await this.#automations.stop();
    this.#setups.endAll();
    this.#mdns.close();
    this.#ssdp.close();
    await this.appleHome.close();
    await Promise.allSettled([...this.#runtimes.values()].map((rt) => this.#stopRuntime(rt, false)));
    this.#pushListeners.clear();
  }
}
