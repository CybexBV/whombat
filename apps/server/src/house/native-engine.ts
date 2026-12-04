/**
 * Server-side native House engine (`engine: 'native'`): talks to the separate `@whombat/house` service
 * over its Unix domain socket using the versioned JSON-lines contract in `@whombat/core`.
 *
 * - Authenticates with the box's house service token on `hello` and forwards quarantine state.
 * - Maintains live device/capability states and per-instance health in memory (never in Postgres),
 *   translating pushes (`devices_changed`, `state_changed`, `health_changed`, `event`) into House
 *   registry syncs and live update frames.
 * - Reports a socket disconnect once across its native sources (`sourcesNotAnswering` with a stable
 *   `downSince`) and reconnects with exponential backoff.
 * - Resolves climate targets against device/house limits and source units before forwarding `act`.
 * - Coordinates `export` at the server database checkpoint moment (`AdminSocket` `POST /drain`).
 */
import { createReadStream } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import {
  decodeNativeCapabilityId,
  encodeNativeCapabilityId,
  HOUSE_SERVER_REMOVE_WAIT_MS,
  HOUSE_SERVER_SETUP_BEGIN_WAIT_MS,
  HOUSE_SERVICE_ACT_GRACE_MS,
  HOUSE_SERVICE_ACT_MS,
  HOUSE_SERVICE_AUTH_MAX_LINE_BYTES,
  HOUSE_SERVICE_DOOR_ACT_MS,
  HOUSE_SERVICE_FILE_CHUNK_BYTES,
  HOUSE_SERVICE_PROTOCOL_VERSION,
  HOUSE_SERVICE_RESULT_SCHEMAS,
  type HouseActionCommand,
  type HouseCapabilityState,
  type HouseIntegrationId,
  type HouseNativeFound,
  type HouseNativeInstancePatch,
  type HouseServiceCopy,
  type HouseServiceCopyData,
  type HouseServiceDeviceWithStates,
  type HouseServiceInstanceDevices,
  type HouseServiceMethod,
  type HouseServiceNativeDevice,
  type HouseServicePush,
  HouseServicePush as HouseServicePushSchema,
  type HouseServiceResponse,
  HouseServiceResponse as HouseServiceResponseSchema,
  type HouseServiceResultMap,
  type HouseSetupAnswer,
  type HouseSourceDownReason,
  type HouseTempUnit,
  matchesDoorWords,
  nativeRoomAreaId,
  parseTempUnit,
  resolveClimateTarget,
} from '@whombat/core';
import type { Services } from '../services';
import type {
  DiscoveredDevice,
  DiscoveredRoom,
  EngineActionRequest,
  EngineActionResult,
  EngineCameraStill,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  LiveCapabilityReading,
} from './engine';
import { anyHouseNeedsIt } from './native-marker';
import { ensureHouseServiceToken } from './native-token';

const DEFAULT_RECONNECT_FIRST_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const CONNECT_WAIT_MS = 3_000;
const CHECKPOINT_EXPORT_TIMEOUT_MS = 15_000;
/** Making or taking back a backup file's copy writes the integrations' files: give it longer than a usual call. */
const COPY_TIMEOUT_MS = 120_000;
const MAX_CHECKPOINT_TRACKED = 32;
/** How long a first Add a source waits for the house service to start once its marker is written. */
const DEFAULT_START_WAIT_MS = 20_000;
/** How often `awaitConnected` tries the socket again while the house service starts. */
const START_RETRY_MS = 250;

export class HouseServiceRpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'HouseServiceRpcError';
  }
}

export interface NativeEngineOptions {
  socketPath?: string | null;
  reconnectFirstMs?: number;
  reconnectMaxMs?: number;
  /** How long a first Add a source waits for the house service to start once its marker is written (20 s). */
  startWaitMs?: number;
  /** `capabilityIds`: the native capability ids that changed (`encodeNativeCapabilityId`), when one push says. */
  onStateChanged?: (sourceId: string, capabilityIds?: readonly string[]) => void;
  /** Momentary device event (button press, dimmer click, doorbell ring) with its exact event kind. */
  onDeviceEvent?: (sourceId: string, capabilityExtId: string, eventKind: string, atMs: number) => void;
  onRegistryChanged?: (sourceId: string) => void;
  onHealthChanged?: (sourceId: string) => void;
  /**
   * House automations: whether the server brings them in step after `hello` (the house service then holds new
   * triggers until it has), told once the socket is up, and handed what the house service says about them.
   */
  syncAutomations?: () => boolean;
  onConnected?: () => void;
  onAutomationPush?: (push: HouseServiceAutomationPush) => void;
  /**
   * Whether the house service is meant to run: a house with a native source or Apple Home on, the same fact its marker
   * follows (`anyHouseNeedsIt`, read by default).
   */
  houseServiceWanted?: () => Promise<boolean>;
}

/** What the Apple Home bridge's side of the server hears from the house service. */
export interface NativeAppleHomeListener {
  /** The house service answered hello: it may have restarted and needs Apple Home's settings again. */
  connected(): void;
  disconnected(): void;
  act(push: Extract<HouseServicePush, { event: 'homekit_act' }>): void;
  statusPushed(push: Extract<HouseServicePush, { event: 'homekit_status' }>): void;
}
/** What the house service says about its automations: a run, a notice, a helper value, a valve or siren left on. */
export type HouseServiceAutomationPush = Extract<
  HouseServicePush,
  { event: 'automation_run' | 'automation_notice' | 'automation_helper' | 'automation_deadline_failed' }
>;

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  /**
   * The request's line was handed to the socket: when the connection drops before the answer, the house service may
   * have acted on it (a door may have opened), so the caller hears `connection_lost`, never "not answering".
   */
  sent: boolean;
}

interface AttachedSource {
  sourceId: string;
  instanceId: string;
  name: string;
}

interface InstanceHealthCache {
  answering: boolean;
  downSince: Date | null;
  reason: HouseSourceDownReason | null;
}

/**
 * A native device has no entity id, so a gate is often known only by its name ("Front gate" with a "Relay 1"). That
 * name is read here, as the integration reported it, and kept in the capability's meta: the owner renaming the device
 * later ("Oprit") must not turn its relay into an everyday switch members may press.
 */
function doorMetaFromReportedName(
  reportedName: string,
  cap: HouseServiceDeviceWithStates['capabilities'][number],
): HouseServiceDeviceWithStates['capabilities'][number]['meta'] {
  if (!matchesDoorWords(reportedName)) return cap.meta;
  if ((cap.kind === 'switch' || cap.kind === 'button' || cap.kind === 'cover') && !cap.meta.doorKind) {
    return { ...cap.meta, doorKind: cap.kind === 'cover' ? 'cover' : 'pulse' };
  }
  if (cap.kind === 'binary' && cap.meta.deviceClass === 'opening') {
    return { ...cap.meta, deviceClass: 'door' };
  }
  return cap.meta;
}

function mapNativeDevicesToDiscovery(devices: readonly HouseServiceDeviceWithStates[]): EngineDiscovery {
  const roomIndex = new Map<string, DiscoveredRoom>();
  const discoveredDevices: DiscoveredDevice[] = [];
  let tempUnit: HouseTempUnit = 'C';
  let pickedUnit = false;

  for (const dev of devices) {
    let externalAreaId: string | null = null;
    if (dev.suggestedRoom?.trim()) {
      const hint = dev.suggestedRoom.trim();
      const areaId = nativeRoomAreaId(hint);
      if (areaId) {
        externalAreaId = areaId;
        if (!roomIndex.has(areaId)) {
          roomIndex.set(areaId, {
            externalAreaId: areaId,
            externalFloorId: null,
            name: hint,
            icon: null,
            position: roomIndex.size,
          });
        }
      }
    }

    const capabilities = dev.capabilities.map((cap, position) => {
      if (!pickedUnit && (cap.kind === 'climate' || cap.meta.deviceClass === 'temperature')) {
        const parsed = parseTempUnit(cap.meta.unit);
        if (parsed) {
          tempUnit = parsed;
          pickedUnit = true;
        }
      }
      return {
        externalId: encodeNativeCapabilityId(dev.key, cap.key),
        deviceExternalId: dev.key,
        entityId: null,
        unregistered: false,
        ambiguous: false,
        kind: cap.kind,
        name: cap.name,
        readOnly: cap.readOnly,
        meta: doorMetaFromReportedName(dev.name, cap),
        position,
      };
    });

    if (!pickedUnit) {
      for (const st of Object.values(dev.states)) {
        const parsed = parseTempUnit(st.unit);
        if (parsed) {
          tempUnit = parsed;
          pickedUnit = true;
          break;
        }
      }
    }

    discoveredDevices.push({
      externalId: dev.key,
      deviceExternalId: dev.key,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      name: dev.name,
      externalAreaId,
      defaultPlacement: externalAreaId ? 'room' : 'unplaced',
      capabilities,
    });
  }

  return {
    complete: true,
    groups: [],
    rooms: [...roomIndex.values()],
    devices: discoveredDevices,
    people: [],
    temperatureUnit: tempUnit,
  };
}

export class NativeHouseEngine implements HouseEngine {
  readonly kind = 'native' as const;
  readonly readOnly = false;

  readonly #socketPathOverride: string | null | undefined;
  readonly #reconnectFirstMs: number;
  readonly #reconnectMaxMs: number;
  /** How long a first Add a source waits for the house service to start. */
  readonly startWaitMs: number;
  readonly #onStateChanged?: (sourceId: string, capabilityIds?: readonly string[]) => void;
  readonly #onDeviceEvent?: (
    sourceId: string,
    capabilityExtId: string,
    eventKind: string,
    atMs: number,
  ) => void;
  readonly #onRegistryChanged?: (sourceId: string) => void;
  readonly #onHealthChanged?: (sourceId: string) => void;
  readonly #syncAutomations?: () => boolean;
  readonly #onConnected?: () => void;
  readonly #onAutomationPush?: (push: HouseServiceAutomationPush) => void;

  /** Attached House sources: sourceId -> metadata. */
  readonly #sources = new Map<string, AttachedSource>();
  /** Reverse lookup: native instanceId -> attached sourceIds (usually 0 or 1). */
  readonly #instanceSources = new Map<string, Set<string>>();
  /** Cached live states per instanceId: encodeNativeCapabilityId(deviceKey, capKey) -> state. */
  readonly #states = new Map<string, Map<string, HouseCapabilityState>>();
  /** Cached device descriptors per instanceId. */
  readonly #devices = new Map<string, HouseServiceNativeDevice[]>();
  /** Per-instance health reported by `@whombat/house`. */
  readonly #instanceHealth = new Map<string, InstanceHealthCache>();
  /**
   * Instances a source names that the house service says it doesn't run (one a restore couldn't take back), since
   * when: their sources answer nothing until the owner sets them up again.
   */
  readonly #absentSince = new Map<string, Date>();

  #socket: Socket | null = null;
  /** The pieces of a line not ended yet, and their size in bytes. */
  #lineParts: string[] = [];
  #lineBytes = 0;
  #authenticated = false;
  #paused = false;
  /** When the house service paused (after a restore, during a quarantine): one moment, not "now" on every read. */
  #pausedSince: Date | null = null;
  /** Since when (ms) a copy taken back from a backup file waits for its owner to start it, as the service said. */
  #heldSince: number | null = null;
  #localAddress: string | null | undefined = undefined;
  #sentLocalAddress: string | null | undefined = undefined;
  #started = false;
  #closed = false;
  #connecting: Promise<boolean> | null = null;
  #reconnectTimer: NodeJS.Timeout | null = null;
  #reconnectBackoffMs: number;
  #socketDownSince: Date | null = null;
  #outageNotified = false;
  #hadAuthenticatedOnce = false;
  #reqSeq = 0;
  readonly #pending = new Map<string, PendingRpc>();
  readonly #stopQuarantineWatch: () => void;
  #appleHome: NativeAppleHomeListener | null = null;

  readonly #houseServiceWanted: () => Promise<boolean>;

  /** Tracks checkpoint exports by `AdminSocket` drain `requestId`. */
  readonly #checkpointExports = new Map<string, { state: 'running' | 'done'; promise: Promise<void> }>();

  constructor(
    private readonly services: Services,
    options: NativeEngineOptions = {},
  ) {
    this.#socketPathOverride = options.socketPath;
    this.#reconnectFirstMs = options.reconnectFirstMs ?? DEFAULT_RECONNECT_FIRST_MS;
    this.#reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
    this.startWaitMs = options.startWaitMs ?? DEFAULT_START_WAIT_MS;
    this.#reconnectBackoffMs = this.#reconnectFirstMs;
    this.#onStateChanged = options.onStateChanged;
    this.#onDeviceEvent = options.onDeviceEvent;
    this.#onRegistryChanged = options.onRegistryChanged;
    this.#onHealthChanged = options.onHealthChanged;
    this.#syncAutomations = options.syncAutomations;
    this.#onConnected = options.onConnected;
    this.#onAutomationPush = options.onAutomationPush;
    this.#houseServiceWanted = options.houseServiceWanted ?? (() => anyHouseNeedsIt(services));

    this.#stopQuarantineWatch =
      services.maintenance?.onQuarantineChange?.((quarantined) => {
        if (this.#closed || !this.#authenticated) return;
        void this.#sendQuarantine(quarantined).catch((err) => {
          this.services.log?.warn(
            { err: err instanceof Error ? err.message : String(err), quarantined },
            'house service quarantine update failed',
          );
        });
      }) ?? (() => {});
  }

  get socketPath(): string | null {
    if (this.#socketPathOverride !== undefined) return this.#socketPathOverride;
    return this.services.config?.WHOMBAT_HOUSE_SOCKET?.trim() || null;
  }

  get isConfigured(): boolean {
    return this.socketPath !== null;
  }

  get connected(): boolean {
    return this.#authenticated && this.#socket !== null && !this.#socket.destroyed;
  }

  get paused(): boolean {
    return this.#paused;
  }

  /** The box's current home-network IP address, if known (used for NibeGW handover instructions). */
  get localAddress(): string | null {
    return this.#localAddress ?? null;
  }

  /** Since when (ms) the house came back from a backup file and waits for its owner to start it; null otherwise. */
  get heldSince(): number | null {
    return this.#heldSince;
  }

  #setPaused(paused: boolean): void {
    if (paused && !this.#paused) this.#pausedSince = this.services.clock();
    if (!paused) this.#pausedSince = null;
    this.#paused = paused;
  }

  /**
   * Waits up to `timeoutMs` for the house service to answer, trying again while it starts (the manager has just written
   * its marker). True once connected.
   */
  async awaitConnected(timeoutMs: number): Promise<boolean> {
    if (this.connected) return true;
    if (!this.isConfigured || this.#closed) return false;
    const deadline = Date.now() + timeoutMs;
    this.#reconnectBackoffMs = this.#reconnectFirstMs;
    while (!this.#closed) {
      const left = deadline - Date.now();
      if (left <= 0) return this.connected;
      if (await this.#ensureConnected(Math.min(left, CONNECT_WAIT_MS))) return true;
      const pause = Math.min(START_RETRY_MS, deadline - Date.now());
      if (pause > 0) await new Promise((resolve) => setTimeout(resolve, pause).unref?.());
    }
    return false;
  }

  /** Updates the box's home-network address and notifies `@whombat/house` when it changes. */
  async setLocalAddress(address: string | null): Promise<void> {
    const next = address?.trim() || null;
    if (next === this.#localAddress && (!this.connected || this.#sentLocalAddress === next)) return;
    this.#localAddress = next;
    if (!this.connected || this.#closed) return;
    try {
      await this.request('network', { localAddress: next }, DEFAULT_RPC_TIMEOUT_MS);
      this.#sentLocalAddress = next;
    } catch (err) {
      this.services.log?.warn(
        { err: err instanceof Error ? err.message : String(err), localAddress: next },
        'house service local address update failed',
      );
    }
  }

  setAppleHomeListener(listener: NativeAppleHomeListener | null): void {
    this.#appleHome = listener;
  }

  /** Starts the background connection loop when `WHOMBAT_HOUSE_SOCKET` is configured. */
  start(): void {
    if (this.#closed || !this.isConfigured) return;
    if (this.#started) return;
    this.#started = true;
    void this.#connectNow();
  }

  /** Binds a `house_sources` row (`engine: 'native'`) to its `@whombat/house` instance id. */
  attachSource(sourceId: string, instanceId: string, name: string): void {
    const prev = this.#sources.get(sourceId);
    if (prev && prev.instanceId !== instanceId) {
      this.#removeInstanceSource(prev.instanceId, sourceId);
    }
    this.#sources.set(sourceId, { sourceId, instanceId, name });
    let set = this.#instanceSources.get(instanceId);
    if (!set) {
      set = new Set();
      this.#instanceSources.set(instanceId, set);
    }
    set.add(sourceId);
    if (!this.#started && this.isConfigured) {
      this.start();
    }
    // A source added while the house service runs (a new house, one restored from a backup file) learns now whether
    // the house service has its instance, not at the next reconnect or sync.
    if (this.connected && !this.#instanceHealth.has(instanceId) && !this.#absentSince.has(instanceId)) {
      void this.#checkInstance(instanceId);
    }
  }

  /** Reads one instance from the house service: its devices and health, or that the house service doesn't have it. */
  async #checkInstance(instanceId: string): Promise<void> {
    try {
      const res = await this.request('devices', { instanceId }, DEFAULT_RPC_TIMEOUT_MS);
      const entry = res.instances.find((i) => i.instanceId === instanceId);
      if (entry) this.#cacheInstanceDevices(entry);
      else this.#markAbsent(instanceId);
    } catch {
      // Not answering just now: its next hello reads every instance again.
      return;
    }
    for (const sourceId of this.#instanceSources.get(instanceId) ?? []) this.#onStateChanged?.(sourceId);
  }

  /** Unbinds a removed `house_sources` row. */
  detachSource(sourceId: string): void {
    const prev = this.#sources.get(sourceId);
    if (!prev) return;
    this.#sources.delete(sourceId);
    this.#removeInstanceSource(prev.instanceId, sourceId);
  }

  #removeInstanceSource(instanceId: string, sourceId: string): void {
    const set = this.#instanceSources.get(instanceId);
    if (!set) return;
    set.delete(sourceId);
    if (set.size === 0) this.#instanceSources.delete(instanceId);
  }

  /** Returns all currently attached sourceIds mapped to `instanceId`. */
  sourcesForInstance(instanceId: string): string[] {
    return [...(this.#instanceSources.get(instanceId) ?? [])];
  }

  /** Returns the latest cached native device descriptors (including hardware identifiers) for an instance. */
  getCachedDevices(instanceId: string): HouseServiceNativeDevice[] {
    return [...(this.#devices.get(instanceId) ?? [])];
  }

  /** Fetches fresh devices and live states for one native instance from `@whombat/house` and updates cache. */
  async fetchInstanceDevices(instanceId: string): Promise<HouseServiceInstanceDevices | null> {
    if (!this.isConfigured || this.#closed) return null;
    try {
      const res = await this.request('devices', { instanceId }, DEFAULT_RPC_TIMEOUT_MS);
      const entry = res.instances.find((i) => i.instanceId === instanceId) ?? null;
      if (entry) this.#cacheInstanceDevices(entry);
      return entry;
    } catch {
      return null;
    }
  }

  /* HouseEngine interface ------------------------------------------------------------------------- */

  async discover(sourceId: string, _connectionId: string | null): Promise<EngineDiscovery> {
    const attached = this.#sources.get(sourceId);
    if (!attached) {
      return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    }
    return this.discoverInstance(attached.instanceId);
  }

  /** Reads devices and current states for one native instance from `@whombat/house`. */
  async discoverInstance(instanceId: string): Promise<EngineDiscovery> {
    if (!this.isConfigured || this.#closed) {
      return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    }
    try {
      const res = await this.request('devices', { instanceId }, DEFAULT_RPC_TIMEOUT_MS);
      const entry = res.instances.find((i) => i.instanceId === instanceId);
      if (!entry) {
        this.#markAbsent(instanceId);
        return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
      }
      this.#cacheInstanceDevices(entry);
      // An instance that hasn't answered and knows no devices yet (one just taken back from a backup file) says
      // nothing about which devices are gone: never let it mark the house's devices missing.
      if (entry.devices.length === 0 && !entry.answering) {
        return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
      }
      return mapNativeDevicesToDiscovery(entry.devices);
    } catch {
      return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    }
  }

  health(sourceId: string): EngineHealth | null {
    const meta = this.#sources.get(sourceId);
    if (!meta) return null;
    if (!this.connected) {
      return {
        sourceId,
        engine: 'native',
        connectionId: null,
        name: meta.name,
        answering: false,
        downSince: this.#socketDownSince ?? this.services.clock(),
      };
    }
    if (this.#paused) {
      return {
        sourceId,
        engine: 'native',
        connectionId: null,
        name: meta.name,
        answering: false,
        downSince: this.#pausedSince ?? this.services.clock(),
      };
    }
    const inst = this.#instanceHealth.get(meta.instanceId);
    const absent = inst ? undefined : this.#absentSince.get(meta.instanceId);
    if (absent) {
      return {
        sourceId,
        engine: 'native',
        connectionId: null,
        name: meta.name,
        answering: false,
        downSince: absent,
      };
    }
    if (inst && !inst.answering) {
      return {
        sourceId,
        engine: 'native',
        connectionId: null,
        name: meta.name,
        answering: false,
        downSince: inst.downSince ?? this.services.clock(),
        ...(inst.reason ? { reason: inst.reason } : {}),
      };
    }
    return {
      sourceId,
      engine: 'native',
      connectionId: null,
      name: meta.name,
      answering: true,
      downSince: null,
    };
  }

  stateOf(
    sourceId: string,
    lookup: {
      externalId: string;
    },
  ): LiveCapabilityReading | null {
    const meta = this.#sources.get(sourceId);
    if (!meta) return null;
    const state = this.#states.get(meta.instanceId)?.get(lookup.externalId);
    if (!state) return null;
    return { state: { ...state }, contextId: null };
  }

  async act(req: EngineActionRequest): Promise<EngineActionResult> {
    const meta = this.#sources.get(req.sourceId);
    if (!meta) {
      return { outcome: 'failed', haContextId: null, errorCode: 'source_changed', detail: null };
    }
    const decoded = decodeNativeCapabilityId(req.externalId);
    if (!decoded) {
      return { outcome: 'failed', haContextId: null, errorCode: 'no_entity', detail: null };
    }

    let actionToSend: HouseActionCommand = req.action;
    if (req.action.kind === 'set_temperature') {
      const sourceUnit = req.sourceTempUnit ?? 'C';
      const resolved = resolveClimateTarget({
        target: req.action.temperature,
        targetUnit: req.action.unit ?? req.houseTempUnit ?? sourceUnit,
        sourceUnit,
        deviceMin: req.capabilityMeta?.min ?? (sourceUnit === 'F' ? 45 : 7),
        deviceMax: req.capabilityMeta?.max ?? (sourceUnit === 'F' ? 95 : 35),
        step: req.capabilityMeta?.step ?? (sourceUnit === 'F' ? 1 : 0.5),
        deviceLimits: req.deviceClimateLimits ?? null,
        houseLimits: req.houseClimateLimits ?? null,
        isOwner: req.isOwner ?? false,
      });
      if (!resolved.ok) {
        return { outcome: 'failed', haContextId: null, errorCode: 'out_of_range', detail: null };
      }
      actionToSend = { kind: 'set_temperature', temperature: resolved.temperature };
    }

    // The house service starts the action only before `notAfter`; the server waits a little past it for the answer,
    // so a late answer is never a door opening after the person was told "not confirmed".
    const notAfter = Date.now() + (req.doorKind ? HOUSE_SERVICE_DOOR_ACT_MS : HOUSE_SERVICE_ACT_MS);
    try {
      const res = await this.request(
        'act',
        {
          instanceId: meta.instanceId,
          deviceKey: decoded.deviceKey,
          capabilityKey: decoded.capabilityKey,
          kind: req.capabilityKind,
          action: actionToSend,
          notAfter,
          ...(req.deadline ? { deadline: req.deadline } : {}),
        },
        Math.max(1, notAfter - Date.now()) + HOUSE_SERVICE_ACT_GRACE_MS,
      );
      return {
        outcome: res.outcome,
        haContextId: null,
        errorCode: res.errorCode ?? null,
        detail: res.detail ?? null,
      };
    } catch (err) {
      // Only an answer saying the house service refused the request before acting is a failure; everything else (cut
      // off, no answer in time, an answer that can't be read) may follow a command that went out.
      if (err instanceof HouseServiceRpcError) {
        if (
          err.code === 'house_service_unavailable' ||
          err.code === 'paused' ||
          err.code === 'instance_disabled'
        ) {
          return { outcome: 'failed', haContextId: null, errorCode: 'not_answering', detail: err.message };
        }
        if (err.code === 'not_found' || err.code === 'instance_not_found') {
          return { outcome: 'failed', haContextId: null, errorCode: 'no_entity', detail: err.message };
        }
        if (err.code === 'bad_request' || err.code === 'unauthorized' || err.code === 'unsupported_version') {
          return { outcome: 'failed', haContextId: null, errorCode: 'failed', detail: err.message };
        }
      }
      return { outcome: 'not_confirmed', haContextId: null, errorCode: 'not_confirmed', detail: null };
    }
  }

  /* High-level RPC wrappers ----------------------------------------------------------------------- */

  status(): Promise<HouseServiceResultMap['status']> {
    return this.request('status', {}, DEFAULT_RPC_TIMEOUT_MS);
  }

  discoverNetwork(
    integration?: HouseIntegrationId,
    timeoutMs?: number,
  ): Promise<HouseServiceResultMap['discover']> {
    return this.request(
      'discover',
      {
        ...(integration ? { integration } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      },
      Math.max(DEFAULT_RPC_TIMEOUT_MS, (timeoutMs ?? 0) + 5_000),
    );
  }

  setupBegin(params: {
    integration: HouseIntegrationId;
    found?: HouseNativeFound | null;
    host?: string | null;
  }): Promise<HouseServiceResultMap['setup.begin']> {
    return this.request(
      'setup.begin',
      {
        integration: params.integration,
        found: params.found ?? null,
        host: params.host ?? null,
      },
      HOUSE_SERVER_SETUP_BEGIN_WAIT_MS,
    );
  }

  /** `waitMs`: how long the house service may take for this turn (the step's own seconds when it waits on a person). */
  setupContinue(
    setupId: string,
    answer: HouseSetupAnswer,
    waitMs: number,
  ): Promise<HouseServiceResultMap['setup.continue']> {
    return this.request('setup.continue', { setupId, answer }, waitMs);
  }

  /**
   * Sends a setup file to the house service in pieces read from `path` (never the whole file in memory or on one line),
   * then says it is whole; the house service answers the next setup turn.
   */
  async setupFile(
    setupId: string,
    file: { path: string; size: number; name: string; sha256: string },
    waitMs: number,
  ): Promise<HouseServiceResultMap['setup.fileDone']> {
    let offset = 0;
    const stream = createReadStream(file.path, { highWaterMark: HOUSE_SERVICE_FILE_CHUNK_BYTES });
    try {
      for await (const chunk of stream) {
        const piece = chunk as Buffer;
        const res = await this.request(
          'setup.file',
          { setupId, size: file.size, offset, bytesBase64: piece.toString('base64') },
          DEFAULT_RPC_TIMEOUT_MS,
        );
        offset += piece.length;
        if (res.received !== offset) {
          throw new HouseServiceRpcError('bad_request', 'The house service lost part of the setup file.');
        }
      }
    } finally {
      stream.destroy();
    }
    if (offset !== file.size) {
      throw new HouseServiceRpcError('bad_request', 'The setup file changed while it was sent.');
    }
    return this.request('setup.fileDone', { setupId, name: file.name, sha256: file.sha256 }, waitMs);
  }

  setupCancel(setupId: string): Promise<HouseServiceResultMap['setup.cancel']> {
    return this.request('setup.cancel', { setupId }, DEFAULT_RPC_TIMEOUT_MS);
  }

  async removeInstance(instanceId: string): Promise<HouseServiceResultMap['instance.remove']> {
    const res = await this.request('instance.remove', { instanceId }, HOUSE_SERVER_REMOVE_WAIT_MS);
    this.#devices.delete(instanceId);
    this.#states.delete(instanceId);
    this.#instanceHealth.delete(instanceId);
    return res;
  }

  /** Asks `@whombat/house` to remove (and unpair where supported) one device from an instance. */
  async removeDevice(instanceId: string, deviceKey: string): Promise<HouseServiceResultMap['device.remove']> {
    const res = await this.request('device.remove', { instanceId, deviceKey }, HOUSE_SERVER_REMOVE_WAIT_MS);
    if (res.removed) {
      const cached = this.#devices.get(instanceId);
      if (cached) {
        this.#devices.set(
          instanceId,
          cached.filter((d) => d.key !== deviceKey),
        );
      }
      const states = this.#states.get(instanceId);
      if (states) {
        const prefix = `${encodeURIComponent(deviceKey)}/`;
        for (const key of [...states.keys()]) {
          if (key.startsWith(prefix)) states.delete(key);
        }
      }
    }
    return res;
  }

  enableInstance(instanceId: string): Promise<HouseServiceResultMap['instance.enable']> {
    return this.request('instance.enable', { instanceId }, DEFAULT_RPC_TIMEOUT_MS);
  }

  disableInstance(instanceId: string): Promise<HouseServiceResultMap['instance.disable']> {
    return this.request('instance.disable', { instanceId }, DEFAULT_RPC_TIMEOUT_MS);
  }

  /** Updates a live native integration's configuration (such as NibeGW relay or KNX setpoint shift step) and refreshes cache. */
  async configureInstance(
    instanceId: string,
    patch: HouseNativeInstancePatch,
  ): Promise<HouseServiceResultMap['instance.configure']> {
    const res = await this.request('instance.configure', { instanceId, patch }, DEFAULT_RPC_TIMEOUT_MS);
    await this.fetchInstanceDevices(instanceId).catch(() => undefined);
    return res;
  }

  requestStill(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
  ): Promise<HouseServiceResultMap['still']> {
    return this.request('still', { instanceId, deviceKey, capabilityKey }, DEFAULT_RPC_TIMEOUT_MS);
  }

  /** A camera's still picture for House (`house.image`), asked of the instance behind the source. */
  async still(sourceId: string, lookup: { externalId: string }): Promise<EngineCameraStill | null> {
    const meta = this.#sources.get(sourceId);
    const decoded = decodeNativeCapabilityId(lookup.externalId);
    if (!meta || !decoded) return null;
    const res = await this.requestStill(meta.instanceId, decoded.deviceKey, decoded.capabilityKey);
    if (!res.still) return null;
    return { bytes: Buffer.from(res.still.bytesBase64, 'base64'), contentType: res.still.contentType };
  }

  exportBackup(checkpointId?: string | null): Promise<HouseServiceResultMap['export']> {
    return this.request('export', checkpointId ? { checkpointId } : {}, CHECKPOINT_EXPORT_TIMEOUT_MS);
  }

  /* The copy for a backup file ------------------------------------------------------------------- */

  /** The house service's copy: its instances, keys and devices, with the data folders waiting to be read out. */
  copyExport(): Promise<HouseServiceResultMap['copy.export']> {
    return this.request('copy.export', {}, COPY_TIMEOUT_MS);
  }

  copyRead(copyId: string, offset: number): Promise<HouseServiceResultMap['copy.read']> {
    return this.request('copy.read', { copyId, offset }, COPY_TIMEOUT_MS);
  }

  copyWrite(copyId: string, offset: number, data: string): Promise<HouseServiceResultMap['copy.write']> {
    return this.request('copy.write', { copyId, offset, data }, COPY_TIMEOUT_MS);
  }

  /** Takes back a copy; the service is held (paused) when it added anything, until its owner starts it. */
  async copyImport(params: {
    copyId: string;
    copy: HouseServiceCopy;
    data: HouseServiceCopyData;
  }): Promise<HouseServiceResultMap['copy.import']> {
    const res = await this.request('copy.import', params, COPY_TIMEOUT_MS);
    this.#heldSince = res.heldSince;
    await this.#hydrateOnSocket().catch(() => undefined);
    this.#notifyAllAttachedHealth();
    return res;
  }

  /** Ends the hold after a copy came back: the integrations start unless the box is in quarantine. */
  async copyRelease(): Promise<HouseServiceResultMap['copy.release']> {
    const res = await this.request('copy.release', {}, DEFAULT_RPC_TIMEOUT_MS);
    this.#heldSince = null;
    this.#setPaused(res.paused);
    void this.#hydrateOnSocket().catch(() => undefined);
    this.#notifyAllAttachedHealth();
    return res;
  }

  /* Checkpoint export coordination (AdminSocket POST /drain) -------------------------------------- */

  /**
   * Starts at most one house SQLite checkpoint export for `requestId` when `WHOMBAT_HOUSE_SOCKET` is set.
   * Failures are logged and never deadlock the server database backup drain.
   */
  ensureCheckpointExport(requestId: string): Promise<void> {
    if (!this.isConfigured || this.#closed) return Promise.resolve();
    const existing = this.#checkpointExports.get(requestId);
    if (existing) return existing.promise;

    if (this.#checkpointExports.size >= MAX_CHECKPOINT_TRACKED) {
      const oldest = this.#checkpointExports.keys().next().value;
      if (oldest) this.#checkpointExports.delete(oldest);
    }

    const entry = { state: 'running' as 'running' | 'done', promise: Promise.resolve() };
    entry.promise = (async () => {
      try {
        // A box whose house has no native source and no Apple Home doesn't run the house service (its marker is off and
        // the update's house check passes at once): there is nothing to copy, so the drain neither waits nor warns.
        if (!this.connected && !(await this.#houseServiceWanted())) return;
        await this.exportBackup(requestId);
      } catch (err) {
        this.services.log.warn(
          { requestId, err: err instanceof Error ? err.message : String(err) },
          'house service checkpoint export skipped (service unavailable or failed)',
        );
      } finally {
        entry.state = 'done';
      }
    })();
    this.#checkpointExports.set(requestId, entry);
    return entry.promise;
  }

  checkpointExportPending(requestId: string): boolean {
    return this.#checkpointExports.get(requestId)?.state === 'running';
  }

  clearCheckpointExport(requestId: string): void {
    this.#checkpointExports.delete(requestId);
  }

  /* Transport & protocol internals ---------------------------------------------------------------- */

  async #sendQuarantine(paused: boolean): Promise<void> {
    const res = await this.request('quarantine', { paused }, DEFAULT_RPC_TIMEOUT_MS);
    this.#setPaused(res.paused);
    if (!paused) {
      void this.#hydrateOnSocket().catch(() => undefined);
    }
    this.#notifyAllAttachedHealth();
  }

  async request<M extends HouseServiceMethod>(
    method: M,
    params: unknown,
    timeoutMs = DEFAULT_RPC_TIMEOUT_MS,
  ): Promise<HouseServiceResultMap[M]> {
    if (this.#closed) {
      throw new HouseServiceRpcError('house_service_unavailable', 'The house service client is closed.');
    }
    if (!this.isConfigured) {
      throw new HouseServiceRpcError(
        'house_service_unavailable',
        'The house service is not configured on this Whombat.',
      );
    }
    if (!this.connected) {
      const ok = await this.#ensureConnected(Math.min(timeoutMs, CONNECT_WAIT_MS));
      if (!ok || !this.connected) {
        throw new HouseServiceRpcError(
          'house_service_unavailable',
          'The house service is not answering just now.',
        );
      }
    }
    return this.#sendRawRequest(method, params, timeoutMs);
  }

  async #sendRawRequest<M extends HouseServiceMethod>(
    method: M,
    params: unknown,
    timeoutMs: number,
  ): Promise<HouseServiceResultMap[M]> {
    const socket = this.#socket;
    if (!socket || socket.destroyed) {
      throw new HouseServiceRpcError(
        'house_service_unavailable',
        'The house service is not answering just now.',
      );
    }
    const id = `r_${++this.#reqSeq}`;
    const line = `${JSON.stringify({
      kind: 'req',
      id,
      v: HOUSE_SERVICE_PROTOCOL_VERSION,
      method,
      params,
    })}\n`;

    const raw = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new HouseServiceRpcError('timeout', `House service ${method} timed out.`));
      }, timeoutMs);
      timer.unref?.();
      const pending: PendingRpc = { resolve, reject, timer, sent: false };
      this.#pending.set(id, pending);
      pending.sent = true;
      socket.write(line, 'utf8', (err) => {
        if (!err) return;
        const p = this.#pending.get(id);
        if (!p) return;
        this.#pending.delete(id);
        clearTimeout(p.timer);
        reject(new HouseServiceRpcError('house_service_unavailable', err.message));
      });
    });

    const schema = HOUSE_SERVICE_RESULT_SCHEMAS[method];
    return schema.parse(raw) as HouseServiceResultMap[M];
  }

  async #ensureConnected(waitMs: number): Promise<boolean> {
    if (this.connected) return true;
    if (!this.isConfigured || this.#closed) return false;
    this.#started = true;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    const attempt = this.#connectNow();
    if (waitMs <= 0) return attempt;
    return Promise.race([
      attempt,
      new Promise<boolean>((resolve) => {
        const t = setTimeout(() => resolve(this.connected), waitMs);
        t.unref?.();
      }),
    ]);
  }

  #connectNow(): Promise<boolean> {
    if (this.#connecting) return this.#connecting;
    const p = this.#doConnect().finally(() => {
      if (this.#connecting === p) this.#connecting = null;
    });
    this.#connecting = p;
    return p;
  }

  async #doConnect(): Promise<boolean> {
    const path = this.socketPath;
    if (!path || this.#closed) return false;

    let token: string;
    try {
      token = await ensureHouseServiceToken(this.services);
    } catch (err) {
      this.services.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'house service token could not be loaded',
      );
      this.#markDisconnectedAndRetry();
      return false;
    }

    const socket = createConnection(path);
    socket.setEncoding('utf8');

    const connected = await new Promise<boolean>((resolve) => {
      const onConnect = () => {
        socket.off('error', onError);
        resolve(true);
      };
      const onError = () => {
        socket.off('connect', onConnect);
        resolve(false);
      };
      socket.once('connect', onConnect);
      socket.once('error', onError);
    });

    if (!connected || this.#closed) {
      socket.destroy();
      if (!this.#closed) this.#markDisconnectedAndRetry();
      return false;
    }

    this.#socket = socket;
    this.#lineParts = [];
    this.#lineBytes = 0;
    this.#authenticated = false;

    socket.on('data', (chunk: string) => {
      this.#onSocketData(chunk);
    });
    socket.on('error', () => {
      // Handled on `close`.
    });
    socket.on('close', () => {
      if (this.#socket === socket) {
        this.#handleSocketClosed();
      }
    });

    try {
      const hello = await this.#sendRawRequest(
        'hello',
        {
          token,
          quarantined: this.services.maintenance?.quarantined ?? false,
          ...(this.#localAddress !== undefined ? { localAddress: this.#localAddress } : {}),
          ...(this.#syncAutomations?.() ? { syncAutomations: true } : {}),
        },
        DEFAULT_RPC_TIMEOUT_MS,
      );
      this.#sentLocalAddress = this.#localAddress;

      if (this.#closed || this.#socket !== socket) {
        socket.destroy();
        return false;
      }

      this.#authenticated = true;
      this.#setPaused(hello.paused);
      this.#heldSince = hello.heldSince ?? null;
      const wasDown = this.#socketDownSince !== null;
      const firstConnect = !this.#hadAuthenticatedOnce;
      this.#hadAuthenticatedOnce = true;
      this.#socketDownSince = null;
      this.#outageNotified = false;
      this.#reconnectBackoffMs = this.#reconnectFirstMs;

      await this.#hydrateOnSocket().catch((err) => {
        this.services.log.warn(
          { err: err instanceof Error ? err.message : String(err) },
          'house service initial hydrate failed',
        );
      });

      if (wasDown || firstConnect) {
        this.#notifyAllAttachedHealth();
        for (const src of this.#sources.values()) {
          this.#onRegistryChanged?.(src.sourceId);
        }
      }
      this.#appleHome?.connected();
      this.#onConnected?.();
      return true;
    } catch (err) {
      this.services.log.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'house service hello failed',
      );
      socket.destroy();
      if (this.#socket === socket) {
        this.#handleSocketClosed();
      } else if (!this.#closed) {
        this.#markDisconnectedAndRetry();
      }
      return false;
    }
  }

  async #hydrateOnSocket(): Promise<void> {
    if (!this.connected) return;
    const [st, devs] = await Promise.all([
      this.#sendRawRequest('status', {}, DEFAULT_RPC_TIMEOUT_MS),
      this.#sendRawRequest('devices', {}, DEFAULT_RPC_TIMEOUT_MS),
    ]);
    this.#setPaused(st.paused);
    this.#heldSince = st.heldSince ?? null;
    this.#instanceHealth.clear();
    const listed = new Set(st.instances.map((i) => i.id));
    for (const src of this.#sources.values()) {
      if (listed.has(src.instanceId)) this.#absentSince.delete(src.instanceId);
      else this.#markAbsent(src.instanceId);
    }
    for (const inst of st.instances) {
      const answering = inst.enabled && inst.answering && !st.paused;
      this.#instanceHealth.set(inst.id, {
        answering,
        downSince: inst.downSince ? new Date(inst.downSince) : null,
        reason: answering ? null : (inst.reason ?? null),
      });
    }
    for (const entry of devs.instances) {
      this.#cacheInstanceDevices(entry);
    }
    for (const src of this.#sources.values()) {
      this.#onStateChanged?.(src.sourceId);
    }
  }

  #markAbsent(instanceId: string): void {
    if (!this.#absentSince.has(instanceId)) this.#absentSince.set(instanceId, this.services.clock());
  }

  #cacheInstanceDevices(entry: HouseServiceInstanceDevices): void {
    this.#absentSince.delete(entry.instanceId);
    this.#devices.set(
      entry.instanceId,
      entry.devices.map(({ states: _states, ...rest }) => rest),
    );
    const answering = entry.enabled && entry.answering && !this.#paused;
    this.#instanceHealth.set(entry.instanceId, {
      answering,
      downSince: entry.downSince ? new Date(entry.downSince) : null,
      reason: answering ? null : (entry.reason ?? null),
    });
    let stateMap = this.#states.get(entry.instanceId);
    if (!stateMap) {
      stateMap = new Map();
      this.#states.set(entry.instanceId, stateMap);
    }
    for (const dev of entry.devices) {
      for (const [capKey, st] of Object.entries(dev.states)) {
        stateMap.set(encodeNativeCapabilityId(dev.key, capKey), st);
      }
    }
  }

  #onSocketData(chunk: string): void {
    // Only the new piece is searched for line ends, and an unfinished line is joined once when it ends: a big answer
    // arriving in many pieces costs its own length, not its length squared.
    let start = 0;
    while (true) {
      const nl = chunk.indexOf('\n', start);
      if (nl === -1) break;
      const piece = chunk.slice(start, nl);
      const line = this.#lineParts.length > 0 ? this.#lineParts.join('') + piece : piece;
      this.#lineParts = [];
      this.#lineBytes = 0;
      start = nl + 1;
      const trimmed = line.trim();
      if (trimmed) this.#handleLine(trimmed);
      if (this.#socket === null) return;
    }
    if (start < chunk.length) {
      const rest = start === 0 ? chunk : chunk.slice(start);
      this.#lineParts.push(rest);
      this.#lineBytes += Buffer.byteLength(rest, 'utf8');
      if (this.#lineBytes > HOUSE_SERVICE_AUTH_MAX_LINE_BYTES) {
        this.services.log.warn({}, 'house service sent an oversized line; reconnecting');
        this.#lineParts = [];
        this.#lineBytes = 0;
        this.#socket?.destroy();
      }
    }
  }

  #handleLine(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      return;
    }
    if (!raw || typeof raw !== 'object') return;
    const kind = (raw as { kind?: unknown }).kind;

    if (kind === 'res') {
      const parsed = HouseServiceResponseSchema.safeParse(raw);
      if (!parsed.success) return;
      this.#handleResponse(parsed.data);
      return;
    }
    if (kind === 'push') {
      const parsed = HouseServicePushSchema.safeParse(raw);
      if (!parsed.success) return;
      this.#handlePush(parsed.data);
    }
  }

  #handleResponse(res: HouseServiceResponse): void {
    const pending = this.#pending.get(res.id);
    if (!pending) return;
    this.#pending.delete(res.id);
    clearTimeout(pending.timer);
    if (res.ok) {
      pending.resolve(res.result);
    } else {
      pending.reject(new HouseServiceRpcError(res.error.code, res.error.message));
    }
  }

  #handlePush(push: HouseServicePush): void {
    switch (push.event) {
      case 'automation_run':
      case 'automation_notice':
      case 'automation_helper':
      case 'automation_deadline_failed':
        this.#onAutomationPush?.(push);
        return;
      case 'devices_changed': {
        this.#devices.set(push.instanceId, push.devices);
        for (const sourceId of this.sourcesForInstance(push.instanceId)) {
          this.#onRegistryChanged?.(sourceId);
        }
        return;
      }
      case 'state_changed': {
        let stateMap = this.#states.get(push.instanceId);
        if (!stateMap) {
          stateMap = new Map();
          this.#states.set(push.instanceId, stateMap);
        }
        const changed = encodeNativeCapabilityId(push.deviceKey, push.capabilityKey);
        stateMap.set(changed, push.state);
        for (const sourceId of this.sourcesForInstance(push.instanceId)) {
          this.#onStateChanged?.(sourceId, [changed]);
        }
        return;
      }
      case 'health_changed': {
        this.#absentSince.delete(push.instanceId);
        this.#instanceHealth.set(push.instanceId, {
          answering: push.answering,
          downSince: push.downSince ? new Date(push.downSince) : null,
          reason: push.answering ? null : (push.reason ?? null),
        });
        for (const sourceId of this.sourcesForInstance(push.instanceId)) {
          this.#onHealthChanged?.(sourceId);
        }
        return;
      }
      case 'event': {
        const extId = encodeNativeCapabilityId(push.deviceKey, push.capabilityKey);
        let stateMap = this.#states.get(push.instanceId);
        if (!stateMap) {
          stateMap = new Map();
          this.#states.set(push.instanceId, stateMap);
        }
        const prev = stateMap.get(extId);
        const iso = new Date(push.deviceEvent.at).toISOString();
        const eventKind = push.deviceEvent.kind.slice(0, 64);
        stateMap.set(extId, {
          ...(prev ?? { available: true, stale: false }),
          lastChanged: iso,
          lastPressedAt: iso,
          lastEventKind: eventKind,
        });
        for (const sourceId of this.sourcesForInstance(push.instanceId)) {
          this.#onDeviceEvent?.(sourceId, extId, eventKind, push.deviceEvent.at);
          this.#onStateChanged?.(sourceId, [extId]);
        }
        return;
      }
      case 'homekit_act':
        this.#appleHome?.act(push);
        return;
      case 'homekit_status':
        this.#appleHome?.statusPushed(push);
        return;
    }
  }

  #handleSocketClosed(): void {
    this.#socket = null;
    this.#authenticated = false;
    this.#lineParts = [];
    this.#lineBytes = 0;
    this.#appleHome?.disconnected();

    for (const [id, p] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(p.timer);
      p.reject(
        p.sent
          ? new HouseServiceRpcError(
              'connection_lost',
              'The house service connection closed after the request.',
            )
          : new HouseServiceRpcError('house_service_unavailable', 'The house service connection closed.'),
      );
    }

    if (!this.#closed) {
      this.#markDisconnectedAndRetry();
    }
  }

  #markDisconnectedAndRetry(): void {
    if (!this.#socketDownSince) {
      this.#socketDownSince = this.services.clock();
    }
    // Report a socket outage once across its native sources instead of repeating on every backoff tick.
    if (!this.#outageNotified) {
      this.#outageNotified = true;
      this.#notifyAllAttachedHealth();
    }
    this.#scheduleReconnect();
  }

  #notifyAllAttachedHealth(): void {
    for (const src of this.#sources.values()) {
      this.#onHealthChanged?.(src.sourceId);
    }
  }

  #scheduleReconnect(): void {
    if (this.#closed || !this.#started || !this.isConfigured || this.#reconnectTimer) return;
    const delay = this.#reconnectBackoffMs;
    this.#reconnectBackoffMs = Math.min(this.#reconnectMaxMs, Math.max(delay * 2, this.#reconnectFirstMs));
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (!this.#closed && this.#started) {
        void this.#connectNow();
      }
    }, delay);
    this.#reconnectTimer.unref?.();
  }

  close(): void {
    this.#closed = true;
    this.#started = false;
    this.#stopQuarantineWatch();
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    for (const [id, p] of this.#pending) {
      this.#pending.delete(id);
      clearTimeout(p.timer);
      p.reject(
        p.sent
          ? new HouseServiceRpcError('connection_lost', 'The house service client closed after the request.')
          : new HouseServiceRpcError('house_service_unavailable', 'The house service client closed.'),
      );
    }
    if (this.#socket) {
      this.#socket.destroy();
      this.#socket = null;
    }
    this.#authenticated = false;
  }
}
