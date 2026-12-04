// Running Zigbee integration instance: manages the serial bridge (when USB), zigbee-herdsman Controller,
// moved-device database seeding and interviewing, zigbee-herdsman-converters definitions and `onEvent` hooks,
// live push state updates, door-safe action dispatch, owner-initiated pairing windows and device removal,
// coordinator disconnect/backoff reconnection, and clean shutdown.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  HouseActionErrorCode,
  HouseCapabilityState,
  HouseNativeFound,
  HouseSetupAnswer,
} from '@whombat/core';
import { Controller as HerdsmanController, setLogger as setHerdsmanLogger } from 'zigbee-herdsman';
import {
  findByDevice,
  postProcessConvertedFromZigbeeMessage,
  setLogger as setConvertersLogger,
  type Definition as ZhcDefinition,
} from 'zigbee-herdsman-converters';
import type {
  InstanceEvents,
  InstanceSetupResult,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import {
  backupForHerdsman,
  herdsmanExtendedPanId,
  hexToBytes,
  normalizeIeeeAddr,
  seedHerdsmanDatabase,
} from './backup.js';
import { type DoorSendGate, installDoorSendGuard, runUnderDoorGate } from './door-send-guard.js';
import {
  buildCapabilityState,
  buildCoordinatorDevice,
  buildZigbeeActionPayload,
  COORDINATOR_PAIRING_OPEN_KEY,
  type MappedZigbeeDevice,
  mapZigbeeDevice,
  resolveDefinitionExposes,
} from './exposes.js';
import { mdnsFoundKey, normalizeMdnsHostname, preferredMdnsHost, ZIGBEE_MDNS_SERVICES } from './hardware.js';
import { compareStickNetwork, probeZigbeeTcp } from './probe.js';
import { acquireZigbeeInstanceLock, releaseZigbeeInstanceLock } from './runtime-lock.js';
import {
  ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
  ZIGBEE_PERMIT_JOIN_DEFAULT_SECONDS,
  ZIGBEE_PERMIT_JOIN_MAX_SECONDS,
  type ZigbeeConfig,
  type ZigbeeController,
  type ZigbeeControllerOptions,
  type ZigbeeDeviceLike,
  type ZigbeeEndpointLike,
  type ZigbeeMessageEvent,
  type ZigbeeRuntimeDeps,
  type ZigbeeTransportConfig,
} from './types.js';

const RECONNECT_INITIAL_MS = 2_000;
/** How long a network coordinator gets to say which network it holds before each start. */
const START_PROBE_TIMEOUT_MS = 5_000;
/** How long to listen for a network coordinator's mDNS answer before each start. */
const MDNS_FOLLOW_WAIT_MS = 1_500;

/** The stick at the coordinator's address holds another network, or can't say which: it is never started. */
class StickNetworkRefusedError extends Error {
  constructor(readonly held: 'other' | 'unknown') {
    super(
      held === 'other'
        ? 'The Zigbee stick at this address holds a different network than this Whombat’s; it was not started.'
        : 'The Zigbee stick at this address could not say which network it holds; it was not started.',
    );
    this.name = 'StickNetworkRefusedError';
  }
}
const RECONNECT_MAX_MS = 60_000;

/** Matches any 32+ hex-digit secret (16-byte Zigbee keys), preserving 16-hex IEEE addresses. */
const HEX_KEY_RUN_RE = /(?<![0-9a-fA-F])[0-9a-fA-F]{32,}(?![0-9a-fA-F])/g;
/** Matches 16 colon-separated hex bytes (e.g. `01:03:05:...:1f`). */
const COLON_KEY_RE = /(?<![0-9a-fA-F])(?:[0-9a-fA-F]{2}:){15}[0-9a-fA-F]{2}(?![0-9a-fA-F])/g;

interface DeviceRuntime {
  ieeeAddr: string;
  zhDevice: ZigbeeDeviceLike;
  definition: ZhcDefinition | null;
  mapped: MappedZigbeeDevice;
  rawState: Record<string, unknown>;
  capabilityStates: Map<string, HouseCapabilityState>;
  isCoordinator: boolean;
}

interface PairingSetupState {
  stage: 'pair';
  seconds: number;
}

function defaultCreateController(options: ZigbeeControllerOptions): ZigbeeController {
  return new HerdsmanController(options) as unknown as ZigbeeController;
}

async function defaultFindDefinition(device: ZigbeeDeviceLike): Promise<ZhcDefinition | undefined> {
  return await findByDevice(device as never, true);
}

/**
 * Masks any 16-byte Zigbee key (active, old, preconfigured, or link key) from library log lines while
 * preserving shorter hex tokens such as 16-hex IEEE addresses and 4-hex PAN IDs.
 */
export function redactZigbeeLogMessage(text: string, networkKeyHex?: string): string {
  let out = text;
  if (networkKeyHex && networkKeyHex.length >= 16) {
    out = out.replace(new RegExp(networkKeyHex, 'gi'), '[REDACTED]');
  }
  out = out.replace(HEX_KEY_RUN_RE, '[REDACTED]');
  out = out.replace(COLON_KEY_RE, '[REDACTED]');
  return out;
}

/** Classifies a Zigbee/ZCL/transport error thrown during `act()` into Whombat's `HouseActionErrorCode`. */
function classifyActionError(err: unknown): {
  outcome: 'failed' | 'not_confirmed';
  errorCode: HouseActionErrorCode;
  detail: string;
} {
  const message = err instanceof Error ? err.message : String(err);
  const detail = message.trim().slice(0, 300) || 'Zigbee command failed.';
  const lower = detail.toLowerCase();

  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('mac_no_ack') ||
    lower.includes('no ack') ||
    lower.includes('no network route') ||
    lower.includes('delivery_failed') ||
    lower.includes('aps_no_ack')
  ) {
    return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail };
  }

  if (
    lower.includes('not_authorized') ||
    lower.includes('unsupported_attribute') ||
    lower.includes('unsupported_cluster') ||
    lower.includes('invalid_value') ||
    lower.includes('read_only') ||
    lower.includes('status') ||
    lower.includes('refused')
  ) {
    return { outcome: 'failed', errorCode: 'refused', detail };
  }

  if (lower.includes('disconnected') || lower.includes('not open') || lower.includes('closed')) {
    return { outcome: 'failed', errorCode: 'not_answering', detail };
  }

  return { outcome: 'failed', errorCode: 'failed', detail };
}

function wireLibraryLoggers(ctx: IntegrationContext, networkKeyHex: string): void {
  const redact = (msg: string | (() => string)): string => {
    const text = typeof msg === 'function' ? msg() : msg;
    return redactZigbeeLogMessage(text, networkKeyHex);
  };
  const logger = {
    debug: () => {},
    info: (msg: string | (() => string), ns: string) => ctx.log.info(redact(msg), { ns }),
    warning: (msg: string | (() => string), ns: string) => ctx.log.warn(redact(msg), { ns }),
    error: (msg: string | (() => string), ns: string) => ctx.log.error(redact(msg), { ns }),
  };
  setHerdsmanLogger(logger);
  setConvertersLogger(logger);
}

/**
 * Wraps a Zigbee endpoint for door, lock, garage, or gate commands so every `command`, `write`, `read`,
 * and `commandResponse` enforces `sendPolicy: 'immediate'`, `disableRecovery: true`, and `timeout <= timeoutMs`.
 * Preserves the target's `constructor.name` so `zigbee-herdsman-converters`'s `isEndpoint()` check succeeds.
 */
export function wrapDoorEndpoint<T extends ZigbeeEndpointLike>(
  endpoint: T,
  timeoutMs = ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
): T {
  const withDoorOptions = (rawOpts: unknown): Record<string, unknown> => {
    const base = rawOpts && typeof rawOpts === 'object' ? (rawOpts as Record<string, unknown>) : {};
    const existingTimeout =
      typeof base.timeout === 'number' && Number.isFinite(base.timeout) && base.timeout > 0
        ? base.timeout
        : timeoutMs;
    return {
      ...base,
      sendPolicy: 'immediate',
      disableRecovery: true,
      timeout: Math.min(existingTimeout, timeoutMs),
    };
  };

  return new Proxy(endpoint, {
    get(target, prop) {
      // Getters run on the real endpoint: herdsman's classes keep their data in `#private` fields, which throw
      // when a getter runs with the proxy as `this`.
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'command' || prop === 'commandResponse') {
        return function (this: unknown, ...args: unknown[]) {
          const nextArgs = [...args];
          nextArgs[3] = withDoorOptions(nextArgs[3]);
          return (value as (...a: unknown[]) => unknown).apply(target, nextArgs);
        };
      }
      if (prop === 'write' || prop === 'read') {
        return function (this: unknown, ...args: unknown[]) {
          const nextArgs = [...args];
          nextArgs[2] = withDoorOptions(nextArgs[2]);
          return (value as (...a: unknown[]) => unknown).apply(target, nextArgs);
        };
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
}

/** Wraps a `ZigbeeDeviceLike` so `getEndpoint()` and `endpoints` yield door-wrapped endpoints for door commands. */
export function wrapDoorDevice<T extends ZigbeeDeviceLike>(
  device: T,
  timeoutMs = ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
): T {
  return new Proxy(device, {
    get(target, prop) {
      if (prop === 'endpoints') {
        return target.endpoints.map((ep) => wrapDoorEndpoint(ep, timeoutMs));
      }
      // Everything else reads from the real device: herdsman's `Device` getters (`manufacturerName`, `modelID`,
      // `powerSource`…) read `#private` fields and throw when `this` is the proxy.
      const value = Reflect.get(target, prop, target);
      if (prop === 'getEndpoint' && typeof value === 'function') {
        return (id: number) => {
          const ep = (value as (id: number) => ZigbeeEndpointLike | undefined).call(target, id);
          return ep ? wrapDoorEndpoint(ep, timeoutMs) : undefined;
        };
      }
      if (typeof value === 'function') {
        return (value as (...a: unknown[]) => unknown).bind(target);
      }
      return value;
    },
  });
}

/** Writes the sealed config's backup into `ctx.dataDir/coordinator_backup.json` (mode 0600) when absent on disk. */
function materializeBackupIfNeeded(dataDir: string, config: ZigbeeConfig): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const backupPath = join(dataDir, 'coordinator_backup.json');
  if (config.coordinatorBackup && !existsSync(backupPath)) {
    const ready = backupForHerdsman(config.coordinatorBackup, config.adapter);
    writeFileSync(backupPath, `${JSON.stringify(ready, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort on filesystems without POSIX modes.
    }
  }
  return backupPath;
}

/** Resolves the target Zigbee endpoint for a capability on a device (defaulting to the first non-green-power endpoint). */
function resolveTargetEndpoint(
  device: ZigbeeDeviceLike,
  definition: ZhcDefinition,
  endpointName: string | undefined,
): ZigbeeEndpointLike | undefined {
  if (endpointName && typeof definition.endpoint === 'function') {
    const map = definition.endpoint(device as never);
    const id = map[endpointName];
    if (typeof id === 'number') {
      const ep = device.getEndpoint(id);
      if (ep) return ep;
    }
  }
  if (endpointName && /^\d+$/.test(endpointName)) {
    const ep = device.getEndpoint(Number(endpointName));
    if (ep) return ep;
  }
  return device.endpoints.find((ep) => ep.ID !== 242) ?? device.endpoints[0];
}

function isPairingSetupState(value: unknown): value is PairingSetupState {
  if (!value || typeof value !== 'object') return false;
  const s = value as Record<string, unknown>;
  return s.stage === 'pair' && typeof s.seconds === 'number' && Number.isFinite(s.seconds);
}

export async function startZigbeeInstance(
  ctx: IntegrationContext,
  initialConfig: ZigbeeConfig,
  events: InstanceEvents,
  deps: ZigbeeRuntimeDeps = {},
): Promise<IntegrationInstance> {
  if (ctx.signal.aborted) {
    throw new Error('Zigbee instance aborted before start.');
  }
  if (!ctx.dataDir) {
    throw new Error('Zigbee instance requires ctx.dataDir for its device database.');
  }
  if (!acquireZigbeeInstanceLock()) {
    throw new Error('A Zigbee instance is already running.');
  }

  const dataDir = ctx.dataDir;
  // The instance's current config: it changes once, when the seeds of a moved network have been used.
  let config = initialConfig;
  const createController = deps.createController ?? defaultCreateController;
  const findDefinition = deps.findDefinition ?? defaultFindDefinition;

  wireLibraryLoggers(ctx, config.network.networkKey);

  let controller: ZigbeeController | null = null;
  let serialBridge: { port: number; close(): Promise<void> } | null = null;
  let stopped = false;
  /** Null until the first health report, so a start that is refused still says the coordinator isn't answering. */
  let answering: boolean | null = null;
  let reconnecting = false;
  let reconnectDelayMs = RECONNECT_INITIAL_MS;
  let reconnectTimer: { cancel(): void } | null = null;
  /** Whether the running controller's adapter checks door commands' deadlines where their frames leave. */
  let doorSendsGuarded = false;
  let coordinatorIeee = config.coordinatorIeee ? normalizeIeeeAddr(config.coordinatorIeee) : null;

  /**
   * Once herdsman has opened the seeded database, the seeds have done their work: herdsman's own database is the
   * record from then on. Keeping them would bring back every moved device the person removes, at each start, so the
   * config is stored again without the moved device list and the imported database. The person's consent to replace
   * the stick's network was for this first start only, so it goes too.
   */
  const forgetOneTimeSetupParts = () => {
    const movedDevices = config.coordinatorBackup?.devices.length ?? 0;
    if (movedDevices === 0 && config.importedDatabase === undefined && !config.replaceStickNetwork) return;
    const { importedDatabase: _imported, replaceStickNetwork: _replace, ...rest } = config;
    const next: ZigbeeConfig = {
      ...rest,
      ...(config.coordinatorBackup
        ? { coordinatorBackup: { ...config.coordinatorBackup, devices: [] } }
        : {}),
    };
    config = next;
    events.config?.(next);
  };

  const runtimeDevices = new Map<string, DeviceRuntime>();
  const inFlightInterviews = new Set<string>();
  const pendingEmberConfigure = new Set<string>();
  /** Moved Ember routers still to set up, started once the instance answers (`startWaitingSetUps`). */
  let setUpsWaiting: ZigbeeDeviceLike[] = [];
  const pairingWaiters = new Set<{
    /** When the pairing window opened: only devices that joined since then finish this setup. */
    openedAt: number;
    onDevice: (entry: DeviceRuntime) => void;
    onStop: () => void;
  }>();
  /** When each device last joined the network (herdsman's `deviceJoined`: a new or re-added device). */
  const joinedAt = new Map<string, number>();
  /** How many of Whombat's own requests to each device are running (set-up, reads, earlier commands). */
  const trafficTo = new Map<string, number>();

  /** Counts `work` as traffic to the device until it settles, so a door command never waits behind it. */
  const trackTraffic = <T>(ieee: string, work: Promise<T>): Promise<T> => {
    trafficTo.set(ieee, (trafficTo.get(ieee) ?? 0) + 1);
    const done = () => {
      const left = (trafficTo.get(ieee) ?? 1) - 1;
      if (left > 0) trafficTo.set(ieee, left);
      else trafficTo.delete(ieee);
    };
    work.then(done, done);
    return work;
  };

  /**
   * True while Whombat's own requests to the device run (an interview, its set-up, a read, an earlier command):
   * herdsman sends one request per device at a time, so a door command would wait behind them.
   */
  const busyWithOwnTraffic = (entry: DeviceRuntime): boolean =>
    entry.zhDevice.interviewState === 'IN_PROGRESS' ||
    inFlightInterviews.has(entry.ieeeAddr) ||
    (trafficTo.get(entry.ieeeAddr) ?? 0) > 0;

  const currentDeviceList = (): NativeDevice[] => [...runtimeDevices.values()].map((d) => d.mapped.device);

  /**
   * A network coordinator found through mDNS keeps its mDNS name when the router gives it another address: look it up
   * before each start, connect to the address it has now, and store that address with its name. When it doesn't
   * answer mDNS, the stored address is used.
   */
  const followCoordinatorAddress = async (
    transport: Extract<ZigbeeTransportConfig, { kind: 'tcp' }>,
  ): Promise<{ host: string; port: number }> => {
    const stored = { host: transport.host, port: transport.port };
    if (!transport.mdnsHost && !transport.mdnsKey) return stored;
    const serviceTypes = transport.mdnsService ? [transport.mdnsService] : ZIGBEE_MDNS_SERVICES;
    const answers = await Promise.allSettled(
      serviceTypes.map(async (serviceType) => ({
        serviceType,
        services: await ctx.mdns(serviceType, MDNS_FOLLOW_WAIT_MS),
      })),
    );
    const seen = answers.flatMap((answer) =>
      answer.status === 'fulfilled'
        ? answer.value.services.map((service) => ({ serviceType: answer.value.serviceType, service }))
        : [],
    );
    const match =
      seen.find(
        ({ service }) => transport.mdnsHost && normalizeMdnsHostname(service.host) === transport.mdnsHost,
      ) ?? seen.find(({ service }) => transport.mdnsKey && mdnsFoundKey(service) === transport.mdnsKey);
    const host = match ? preferredMdnsHost(match.service) : null;
    if (!match || !host) return stored;
    const mdnsHost = normalizeMdnsHostname(match.service.host);
    if (
      host !== transport.host ||
      (mdnsHost && mdnsHost !== transport.mdnsHost) ||
      match.serviceType !== transport.mdnsService
    ) {
      const next: ZigbeeConfig = {
        ...config,
        transport: {
          ...transport,
          host,
          ...(mdnsHost ? { mdnsHost } : {}),
          mdnsService: match.serviceType,
        },
      };
      config = next;
      events.config?.(next);
    }
    return { host, port: transport.port };
  };

  /**
   * Herdsman forms its own network over a stick that holds another one. A network coordinator's address can come to
   * point at another stick (the router hands it out again), so before each start the stick says what it holds: one
   * holding another network, or one that can't say, is never started. Only the first start after the person agreed in
   * setup to replace the stick's network may form over it.
   */
  const checkStickNetwork = async (address: { host: string; port: number }) => {
    const probe = deps.probeTcp ?? probeZigbeeTcp;
    const check = await probe(address.host, address.port, {
      adapter: config.adapter,
      timeoutMs: START_PROBE_TIMEOUT_MS,
      signal: ctx.signal,
    });
    const held = compareStickNetwork(check, config.network, config.adapter);
    if (held === 'same' || held === 'empty' || config.replaceStickNetwork) return;
    throw new StickNetworkRefusedError(held);
  };

  const emitHealth = (next: boolean, reason?: 'unreachable' | 'auth_revoked') => {
    if (answering === next) return;
    answering = next;
    if (reason) events.health(next, reason);
    else events.health(next);
  };

  const makeDeviceExposesChanged = (zhDevice: ZigbeeDeviceLike) => () => {
    if (stopped || ctx.signal.aborted) return;
    void registerDevice(zhDevice, false).then((changed) => {
      if (changed && !stopped && !ctx.signal.aborted) events.devices(currentDeviceList());
    });
  };

  const invokeOnEvent = (
    entry: DeviceRuntime,
    eventType:
      | 'start'
      | 'stop'
      | 'deviceJoined'
      | 'deviceAnnounce'
      | 'deviceNetworkAddressChanged'
      | 'deviceInterview',
    interviewStatus?: 'started' | 'successful' | 'failed',
  ) => {
    const handler = entry.definition?.onEvent;
    if (typeof handler !== 'function') return;
    try {
      const result =
        eventType === 'stop'
          ? handler({ type: 'stop', data: { ieeeAddr: entry.ieeeAddr } })
          : eventType === 'deviceInterview'
            ? handler({
                type: 'deviceInterview',
                data: {
                  status: interviewStatus ?? 'successful',
                  device: entry.zhDevice as never,
                  deviceExposesChanged: makeDeviceExposesChanged(entry.zhDevice),
                  state: entry.rawState,
                  options: {},
                },
              })
            : handler({
                type: eventType,
                data: {
                  device: entry.zhDevice as never,
                  deviceExposesChanged: makeDeviceExposesChanged(entry.zhDevice),
                  state: entry.rawState,
                  options: {},
                },
              });
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void trackTraffic(entry.ieeeAddr, result as Promise<void>).catch((err) => {
          ctx.log.warn('Zigbee definition onEvent hook failed', {
            ieee: entry.ieeeAddr,
            eventType,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    } catch (err) {
      ctx.log.warn('Zigbee definition onEvent hook threw', {
        ieee: entry.ieeeAddr,
        eventType,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const runDeviceConfigure = async (
    zhDevice: ZigbeeDeviceLike,
    definition: ZhcDefinition,
    ieee: string,
  ): Promise<boolean> => {
    if (typeof definition.configure !== 'function' || !controller) return false;
    const coord = controller.getDevices().find((d) => d.type === 'Coordinator');
    const coordEp = coord?.getEndpoint(1) ?? coord?.endpoints[0];
    if (!coordEp) return false;
    try {
      await trackTraffic(
        ieee,
        Promise.resolve(definition.configure(zhDevice as never, coordEp as never, definition)),
      );
      if (config.adapter === 'ember') {
        zhDevice.meta._whombatEmberConfigured = true;
        zhDevice.save?.();
      }
      return true;
    } catch (err) {
      ctx.log.warn('Zigbee device configure step failed (device still added)', {
        ieee,
        model: definition.model,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  };

  const registerDevice = async (
    zhDevice: ZigbeeDeviceLike,
    configureIfNew: boolean,
  ): Promise<DeviceRuntime | null> => {
    if (stopped || ctx.signal.aborted) return null;
    const ieee = normalizeIeeeAddr(zhDevice.ieeeAddr);
    if (zhDevice.type === 'Coordinator') {
      coordinatorIeee = ieee;
      const mapped = buildCoordinatorDevice({
        ieeeAddr: ieee,
        name: 'Zigbee coordinator',
        model: zhDevice.modelID ?? config.adapter,
      });
      const permitOpen = controller?.getPermitJoin() ?? false;
      const nowIso = new Date(ctx.now()).toISOString();
      const rawState: Record<string, unknown> = { [COORDINATOR_PAIRING_OPEN_KEY]: permitOpen };
      const capStates = new Map<string, HouseCapabilityState>();
      const openBinding = mapped.bindings.get(COORDINATOR_PAIRING_OPEN_KEY);
      if (openBinding) {
        capStates.set(
          COORDINATOR_PAIRING_OPEN_KEY,
          buildCapabilityState(openBinding, rawState, { available: true, stale: false, lastChanged: nowIso }),
        );
      }
      const entry: DeviceRuntime = {
        ieeeAddr: ieee,
        zhDevice,
        definition: null,
        mapped,
        rawState,
        capabilityStates: capStates,
        isCoordinator: true,
      };
      runtimeDevices.set(ieee, entry);
      return entry;
    }

    let definition: ZhcDefinition | undefined;
    try {
      definition = await findDefinition(zhDevice);
    } catch (err) {
      ctx.log.warn('Failed to resolve Zigbee device definition', {
        ieee,
        modelID: zhDevice.modelID,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
    if (stopped || ctx.signal.aborted || !definition) return null;

    if (configureIfNew) {
      await runDeviceConfigure(zhDevice, definition, ieee);
      if (stopped || ctx.signal.aborted) return null;
    }

    const exposes = resolveDefinitionExposes(definition, zhDevice);
    const mapped = mapZigbeeDevice({
      ieeeAddr: ieee,
      name: definition.description || definition.model,
      manufacturer: definition.vendor || zhDevice.manufacturerName || null,
      model: definition.model || zhDevice.modelID || null,
      description: definition.description,
      exposes,
    });
    const existing = runtimeDevices.get(ieee);
    const entry: DeviceRuntime = {
      ieeeAddr: ieee,
      zhDevice,
      definition,
      mapped,
      rawState: existing?.rawState ?? {},
      capabilityStates: existing?.capabilityStates ?? new Map(),
      isCoordinator: false,
    };
    runtimeDevices.set(ieee, entry);
    invokeOnEvent(entry, 'start');
    return entry;
  };

  const notifyPairingWaiters = (entry: DeviceRuntime) => {
    // A moved device waking up, or one interviewed again, is already part of the network: it doesn't end a pairing.
    const joined = joinedAt.get(entry.ieeeAddr);
    if (joined === undefined) return;
    for (const waiter of [...pairingWaiters]) {
      if (joined >= waiter.openedAt) waiter.onDevice(entry);
    }
  };

  const scheduleDeviceInterview = (zhDevice: ZigbeeDeviceLike) => {
    if (stopped || ctx.signal.aborted || !controller) return;
    if (zhDevice.type === 'Coordinator' || zhDevice.interviewState === 'SUCCESSFUL') return;
    if (typeof zhDevice.interview !== 'function') return;
    const ieee = normalizeIeeeAddr(zhDevice.ieeeAddr);
    if (inFlightInterviews.has(ieee)) return;

    inFlightInterviews.add(ieee);
    void trackTraffic(
      ieee,
      zhDevice.interview().then(async () => {
        if (stopped || ctx.signal.aborted) return;
        const entry = await registerDevice(zhDevice, true);
        if (entry && !stopped && !ctx.signal.aborted) {
          invokeOnEvent(entry, 'deviceInterview', 'successful');
          events.devices(currentDeviceList());
          notifyPairingWaiters(entry);
        }
      }),
    )
      .catch((err) => {
        ctx.log.warn('Zigbee device interview failed', {
          ieee,
          type: zhDevice.type,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        inFlightInterviews.delete(ieee);
      });
  };

  /**
   * Sets up the moved Ember routers not set up yet, one after another in the background once the instance answers.
   * Each set-up counts as Whombat's own traffic to that device only: a door command to it answers busy meanwhile, and
   * every other device works as usual. One that fails is tried again at the next start.
   */
  const startWaitingSetUps = () => {
    const waiting = setUpsWaiting;
    setUpsWaiting = [];
    const ctrl = controller;
    if (waiting.length === 0 || !ctrl) return;
    void (async () => {
      for (const zhDevice of waiting) {
        if (stopped || ctx.signal.aborted || controller !== ctrl) return;
        if (zhDevice.meta._whombatEmberConfigured === true) continue;
        const ieee = normalizeIeeeAddr(zhDevice.ieeeAddr);
        const definition = runtimeDevices.get(ieee)?.definition;
        if (definition) await runDeviceConfigure(zhDevice, definition, ieee);
      }
    })();
  };

  const maybeConfigureSleepingEmberDevice = (zhDevice: ZigbeeDeviceLike) => {
    if (stopped || ctx.signal.aborted || config.adapter !== 'ember') return;
    const ieee = normalizeIeeeAddr(zhDevice.ieeeAddr);
    if (!pendingEmberConfigure.delete(ieee)) return;
    const entry = runtimeDevices.get(ieee);
    if (!entry?.definition) return;
    void runDeviceConfigure(zhDevice, entry.definition, ieee);
  };

  const applyConvertedPayload = (entry: DeviceRuntime, payload: Record<string, unknown>, atMs: number) => {
    const changedProps = Object.keys(payload);
    if (changedProps.length === 0) return;

    const nowIso = new Date(atMs).toISOString();
    Object.assign(entry.rawState, payload);

    for (const [capKey, binding] of entry.mapped.bindings) {
      const touches = binding.properties.some((p) => p in payload);
      if (!touches) continue;

      if (binding.isAction && binding.featureProps.value) {
        const actionVal = payload[binding.featureProps.value];
        if (typeof actionVal === 'string' && actionVal.trim()) {
          const kind = actionVal.trim();
          events.event?.(entry.ieeeAddr, capKey, { kind, at: atMs });
          const nextState = buildCapabilityState(binding, entry.rawState, {
            available: true,
            stale: false,
            lastChanged: nowIso,
          });
          entry.capabilityStates.set(capKey, nextState);
          events.state(entry.ieeeAddr, capKey, nextState);
        }
        continue;
      }

      const nextState = buildCapabilityState(binding, entry.rawState, {
        available: true,
        stale: false,
        lastChanged: nowIso,
      });
      entry.capabilityStates.set(capKey, nextState);
      events.state(entry.ieeeAddr, capKey, nextState);
    }
  };

  const handleIncomingMessage = (msg: ZigbeeMessageEvent) => {
    if (stopped || ctx.signal.aborted) return;
    try {
      const ieee = normalizeIeeeAddr(msg.device.ieeeAddr);

      // A moved sleeping EndDevice wakes up on its first message: interview or run deferred Ember configure now.
      if (
        msg.device.type !== 'Coordinator' &&
        (msg.device.interviewState === 'PENDING' || msg.device.interviewState === 'FAILED')
      ) {
        scheduleDeviceInterview(msg.device);
      } else {
        maybeConfigureSleepingEmberDevice(msg.device);
      }

      const entry = runtimeDevices.get(ieee);
      if (!entry?.definition) return;

      const matching = entry.definition.fromZigbee.filter((conv) => {
        const clusterOk = String(conv.cluster) === String(msg.cluster);
        if (!clusterOk) return false;
        const types = Array.isArray(conv.type) ? conv.type : [conv.type];
        return types.includes(msg.type as never);
      });

      const merged: Record<string, unknown> = {};
      const publish = (extra: Record<string, unknown>) => {
        if (extra && typeof extra === 'object') Object.assign(merged, extra);
      };

      for (const conv of matching) {
        try {
          const res = conv.convert(
            entry.definition,
            msg as never,
            publish,
            {},
            {
              state: entry.rawState,
              device: entry.zhDevice as never,
              deviceExposesChanged: makeDeviceExposesChanged(entry.zhDevice),
            },
          );
          if (res && typeof res === 'object' && !('then' in res)) {
            Object.assign(merged, res);
          }
        } catch (err) {
          ctx.log.warn('Zigbee fromZigbee converter error ignored', {
            ieee,
            cluster: msg.cluster,
            type: msg.type,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (Object.keys(merged).length > 0) {
        try {
          postProcessConvertedFromZigbeeMessage(entry.definition, merged, {}, entry.zhDevice as never);
        } catch (err) {
          ctx.log.warn('Zigbee post-process error ignored', {
            ieee,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        applyConvertedPayload(entry, merged, ctx.now());
      }
    } catch (err) {
      ctx.log.warn('Ignoring malformed Zigbee message', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handlePermitJoinChanged = (data: { permitted: boolean }) => {
    if (stopped || ctx.signal.aborted || !coordinatorIeee) return;
    const entry = runtimeDevices.get(coordinatorIeee);
    if (!entry) return;
    applyConvertedPayload(entry, { [COORDINATOR_PAIRING_OPEN_KEY]: Boolean(data.permitted) }, ctx.now());
  };

  const teardownActiveTransport = async () => {
    for (const entry of runtimeDevices.values()) {
      if (!entry.isCoordinator) invokeOnEvent(entry, 'stop');
    }
    const activeCtrl = controller;
    controller = null;
    if (activeCtrl) {
      try {
        activeCtrl.removeAllListeners?.();
      } catch {
        // Ignore listener cleanup errors.
      }
      try {
        await activeCtrl.stop();
      } catch (err) {
        ctx.log.warn('Error stopping Zigbee controller', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    const activeBridge = serialBridge;
    serialBridge = null;
    if (activeBridge) {
      try {
        await activeBridge.close();
      } catch (err) {
        ctx.log.warn('Error closing Zigbee serial bridge', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const scheduleReconnect = () => {
    if (stopped || ctx.signal.aborted || reconnecting) return;
    reconnecting = true;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(RECONNECT_MAX_MS, reconnectDelayMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      void attemptReconnect();
    }, delay);
  };

  const attemptReconnect = async () => {
    if (stopped || ctx.signal.aborted) {
      reconnecting = false;
      return;
    }
    try {
      await teardownActiveTransport();
      if (stopped || ctx.signal.aborted) {
        reconnecting = false;
        return;
      }
      await connectCoordinator();
      if (stopped || ctx.signal.aborted) {
        reconnecting = false;
        await teardownActiveTransport();
        return;
      }
      reconnecting = false;
      reconnectDelayMs = RECONNECT_INITIAL_MS;
      emitHealth(true);
      startWaitingSetUps();
    } catch (err) {
      reconnecting = false;
      if (stopped || ctx.signal.aborted) return;
      ctx.log.warn('Zigbee coordinator reconnect attempt failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      emitHealth(false, 'unreachable');
      scheduleReconnect();
    }
  };

  const handleCoordinatorLost = () => {
    if (stopped || ctx.signal.aborted) return;
    ctx.log.warn('Zigbee coordinator disconnected');
    emitHealth(false, 'unreachable');
    scheduleReconnect();
  };

  const connectCoordinator = async () => {
    const backupPath = materializeBackupIfNeeded(dataDir, config);
    const databasePath = join(dataDir, 'database.db');
    const databaseBackupPath = join(dataDir, 'database.db.backup');

    // Write imported Zigbee2MQTT database.db (when provided) and seed any moved backup devices before opening herdsman.
    seedHerdsmanDatabase(databasePath, {
      importedDatabase: config.importedDatabase,
      backup: config.coordinatorBackup,
    });

    let tcpPath: string;
    if (config.transport.kind === 'serial') {
      if (!ctx.serialBridge) {
        throw new Error('Serial stick bridge is not available in this house service host.');
      }
      const bridge = await ctx.serialBridge(config.transport.path, {
        baudRate: config.transport.baudRate,
        flowControl: config.transport.flowControl,
      });
      if (stopped || ctx.signal.aborted) {
        await bridge.close().catch(() => {});
        return;
      }
      serialBridge = bridge;
      tcpPath = `tcp://127.0.0.1:${bridge.port}`;
    } else {
      const address = await followCoordinatorAddress(config.transport);
      if (stopped || ctx.signal.aborted) return;
      await checkStickNetwork(address);
      if (stopped || ctx.signal.aborted) return;
      tcpPath = `tcp://${address.host}:${address.port}`;
    }

    doorSendsGuarded = false;
    const ctrl = createController({
      network: {
        panID: config.network.panId,
        extendedPanID: herdsmanExtendedPanId(config.network.extendedPanId, config.adapter),
        channelList: [config.network.channel],
        networkKey: hexToBytes(config.network.networkKey),
        networkKeyDistribute: false,
      },
      transport: {
        path: tcpPath,
        adapter: config.adapter,
      },
      databasePath,
      databaseBackupPath,
      backupPath,
      adapter: { disableLED: false },
      acceptJoiningDeviceHandler: async () => true,
    });
    controller = ctrl;

    let startResult: 'resumed' | 'reset' | 'restored';
    try {
      startResult = await ctrl.start(ctx.signal);
    } catch (err) {
      controller = null;
      try {
        ctrl.removeAllListeners?.();
      } catch {
        // Ignore cleanup errors.
      }
      await ctrl.stop().catch(() => {});
      if (serialBridge) {
        await serialBridge.close().catch(() => {});
        serialBridge = null;
      }
      throw err;
    }

    if (stopped || ctx.signal.aborted) {
      await teardownActiveTransport();
      return;
    }

    forgetOneTimeSetupParts();

    doorSendsGuarded = installDoorSendGuard(ctrl, config.adapter);
    if (!doorSendsGuarded) {
      ctx.log.warn(
        'Zigbee door commands are off: this herdsman version gives no way to stop a late door command.',
        {
          adapter: config.adapter,
        },
      );
    }

    // Ensure coordinator backup file stays 0600 if herdsman wrote/updated it.
    if (existsSync(backupPath)) {
      try {
        chmodSync(backupPath, 0o600);
      } catch {
        // Ignore on filesystems without POSIX modes.
      }
    }

    ctrl.on('message', handleIncomingMessage);
    ctrl.on('permitJoinChanged', handlePermitJoinChanged);
    ctrl.on('adapterDisconnected', handleCoordinatorLost);
    ctrl.on('deviceJoined', (ev) => {
      if (stopped || ctx.signal.aborted) return;
      const ieee = normalizeIeeeAddr(ev.device.ieeeAddr);
      joinedAt.set(ieee, ctx.now());
      const entry = runtimeDevices.get(ieee);
      if (entry) invokeOnEvent(entry, 'deviceJoined');
    });
    ctrl.on('deviceAnnounce', (ev) => {
      if (stopped || ctx.signal.aborted) return;
      const ieee = normalizeIeeeAddr(ev.device.ieeeAddr);
      if (
        ev.device.type !== 'Coordinator' &&
        (ev.device.interviewState === 'PENDING' || ev.device.interviewState === 'FAILED')
      ) {
        scheduleDeviceInterview(ev.device);
      } else {
        maybeConfigureSleepingEmberDevice(ev.device);
      }
      const entry = runtimeDevices.get(ieee);
      if (entry) invokeOnEvent(entry, 'deviceAnnounce');
    });
    ctrl.on('deviceNetworkAddressChanged', (ev) => {
      if (stopped || ctx.signal.aborted) return;
      const entry = runtimeDevices.get(normalizeIeeeAddr(ev.device.ieeeAddr));
      if (entry) invokeOnEvent(entry, 'deviceNetworkAddressChanged');
    });
    ctrl.on('deviceInterview', (ev) => {
      if (stopped || ctx.signal.aborted) return;
      const ieee = normalizeIeeeAddr(ev.device.ieeeAddr);
      if (ev.status === 'failed') {
        inFlightInterviews.delete(ieee);
        ctx.log.warn('Zigbee device interview failed', { ieee, type: ev.device.type });
        const existing = runtimeDevices.get(ieee);
        if (existing) invokeOnEvent(existing, 'deviceInterview', 'failed');
        return;
      }
      if (ev.status === 'started') {
        const existing = runtimeDevices.get(ieee);
        if (existing) invokeOnEvent(existing, 'deviceInterview', 'started');
        return;
      }
      // status === 'successful': its set-up (configure) follows and counts as traffic to it.
      void trackTraffic(ieee, registerDevice(ev.device, true)).then((entry) => {
        if (entry && !stopped && !ctx.signal.aborted) {
          invokeOnEvent(entry, 'deviceInterview', 'successful');
          events.devices(currentDeviceList());
          notifyPairingWaiters(entry);
        }
      });
    });
    ctrl.on('deviceLeave', (ev) => {
      if (stopped || ctx.signal.aborted) return;
      const ieee = normalizeIeeeAddr(ev.ieeeAddr);
      const removed = runtimeDevices.get(ieee);
      if (removed) {
        invokeOnEvent(removed, 'stop');
        runtimeDevices.delete(ieee);
        pendingEmberConfigure.delete(ieee);
        events.devices(currentDeviceList());
      }
    });

    const isEmberMove =
      config.adapter === 'ember' && (startResult === 'restored' || config.coordinatorBackup !== undefined);
    const routersToInterview: ZigbeeDeviceLike[] = [];
    setUpsWaiting = [];

    for (const dev of ctrl.getDevices()) {
      if (stopped || ctx.signal.aborted) return;
      if (dev.type === 'Coordinator') {
        await registerDevice(dev, false);
        continue;
      }
      if (dev.interviewState === 'PENDING' || dev.interviewState === 'FAILED') {
        // Seeded devices from a moved backup: interview routers/mains devices immediately; wait for sleepers to wake.
        if (dev.type !== 'EndDevice') {
          routersToInterview.push(dev);
        }
        continue;
      }
      // A moved Ember device not set up yet is set up after the instance answers (routers) or when it first speaks
      // (sleeping end devices), never while the start waits.
      const entry = await registerDevice(dev, false);
      const needsEmberConfigure =
        isEmberMove &&
        dev.meta._whombatEmberConfigured !== true &&
        typeof entry?.definition?.configure === 'function';
      if (needsEmberConfigure && dev.type === 'EndDevice') {
        pendingEmberConfigure.add(normalizeIeeeAddr(dev.ieeeAddr));
      } else if (needsEmberConfigure) {
        setUpsWaiting.push(dev);
      }
    }

    if (stopped || ctx.signal.aborted) return;
    events.devices(currentDeviceList());

    // Emit initial coordinator pairing state.
    if (coordinatorIeee) {
      const coord = runtimeDevices.get(coordinatorIeee);
      const openState = coord?.capabilityStates.get(COORDINATOR_PAIRING_OPEN_KEY);
      if (openState) {
        events.state(coordinatorIeee, COORDINATOR_PAIRING_OPEN_KEY, openState);
      }
    }

    // Kick off non-blocking interviews for moved non-sleeping devices.
    for (const dev of routersToInterview) {
      scheduleDeviceInterview(dev);
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    reconnectTimer?.cancel();
    reconnectTimer = null;
    for (const waiter of [...pairingWaiters]) {
      waiter.onStop();
    }
    pairingWaiters.clear();
    try {
      await teardownActiveTransport();
    } finally {
      releaseZigbeeInstanceLock();
    }
  };

  const onAbort = () => {
    void stop();
  };

  // Attach the abort listener before the initial connect so cancelling during startup cleans up everything.
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  try {
    await connectCoordinator();
  } catch (err) {
    if (err instanceof StickNetworkRefusedError && !stopped && !ctx.signal.aborted) {
      // Not this network's stick (yet): stay running, say the coordinator isn't answering, and look again later, in
      // case the right stick comes back at the address or under its mDNS name.
      ctx.log.warn('Zigbee coordinator not started', { reason: err.message });
      emitHealth(false, 'unreachable');
      scheduleReconnect();
    } else {
      stopped = true;
      ctx.signal.removeEventListener('abort', onAbort);
      releaseZigbeeInstanceLock();
      throw err;
    }
  }

  if (!stopped && !ctx.signal.aborted && controller) {
    emitHealth(true);
    startWaitingSetUps();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Owner-initiated device pairing (`beginSetup` / `continueSetup`) and device removal (`removeDevice`)
  // -------------------------------------------------------------------------------------------------------------

  const beginSetup = async (
    _from: { found: HouseNativeFound | null; host: string | null },
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> => {
    if (stopped || !answering || !controller) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: 'Zigbee coordinator is not answering.',
        step: null,
        state: null,
      };
    }
    if (signal.aborted) {
      return { kind: 'error', errorCode: 'timed_out', detail: 'Pairing cancelled.', step: null, state: null };
    }
    const seconds = Math.min(ZIGBEE_PERMIT_JOIN_MAX_SECONDS, ZIGBEE_PERMIT_JOIN_DEFAULT_SECONDS);
    return {
      kind: 'step',
      step: {
        kind: 'pairing_window',
        stepKey: 'zigbee.pairing_window',
        seconds,
      },
      state: { stage: 'pair', seconds } satisfies PairingSetupState,
    };
  };

  const continueSetup = async (
    rawState: unknown,
    answer: HouseSetupAnswer,
    signal: AbortSignal,
  ): Promise<InstanceSetupResult> => {
    if (stopped || !answering || !controller) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: 'Zigbee coordinator is not answering.',
        step: null,
        state: null,
      };
    }
    if (!isPairingSetupState(rawState) || answer.kind !== 'pairing_open') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Start pairing again from your Zigbee controller.',
        step: null,
        state: null,
      };
    }
    if (signal.aborted) {
      return { kind: 'error', errorCode: 'timed_out', detail: 'Pairing cancelled.', step: null, state: null };
    }

    const activeCtrl = controller;
    const duration = Math.min(ZIGBEE_PERMIT_JOIN_MAX_SECONDS, Math.max(5, Math.floor(rawState.seconds)));
    const openedAt = ctx.now();

    // Listen before opening the window, so a device that joins while the coordinator answers isn't missed.
    let finishWaiting: (entry: DeviceRuntime | null) => void = () => {};
    const paired = new Promise<DeviceRuntime | null>((resolve) => {
      let done = false;
      const finish = (entry: DeviceRuntime | null) => {
        if (done) return;
        done = true;
        timer.cancel();
        signal.removeEventListener('abort', onCancel);
        pairingWaiters.delete(waiter);
        resolve(entry);
      };
      const onCancel = () => finish(null);
      const timer = ctx.setTimeout(() => finish(null), duration * 1000);
      const waiter = {
        openedAt,
        onDevice: (entry: DeviceRuntime) => finish(entry),
        onStop: () => finish(null),
      };
      pairingWaiters.add(waiter);
      signal.addEventListener('abort', onCancel, { once: true });
      finishWaiting = finish;
    });

    try {
      try {
        await activeCtrl.permitJoin(duration);
      } catch (err) {
        // The coordinator may have opened the window before the reply failed: it is closed below all the same.
        finishWaiting(null);
        return {
          kind: 'error',
          errorCode: 'not_reached',
          detail: err instanceof Error ? err.message.slice(0, 300) : 'Could not open Zigbee pairing window.',
          step: null,
          state: null,
        };
      }

      if (signal.aborted || stopped) {
        finishWaiting(null);
        return {
          kind: 'error',
          errorCode: 'timed_out',
          detail: 'Pairing cancelled.',
          step: null,
          state: null,
        };
      }

      const entry = await paired;
      if (entry) {
        return { kind: 'done', config: null, title: entry.mapped.device.name };
      }
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: signal.aborted
          ? 'Pairing cancelled.'
          : 'No Zigbee device finished pairing before the window closed.',
        step: null,
        state: null,
      };
    } finally {
      if (controller === activeCtrl && !stopped) {
        await activeCtrl.permitJoin(0).catch(() => {});
      }
    }
  };

  const removeDevice = async (
    deviceKey: string,
    signal: AbortSignal,
  ): Promise<{ outcome: 'unpaired' | 'forgotten' } | { outcome: 'refused'; detail: string | null }> => {
    const ieee = normalizeIeeeAddr(deviceKey);
    const entry = runtimeDevices.get(ieee);
    if (!entry) {
      return { outcome: 'refused', detail: 'Zigbee device is not paired on this coordinator.' };
    }
    if (entry.isCoordinator) {
      return {
        outcome: 'refused',
        detail: 'The Zigbee coordinator cannot be removed on its own; remove the Zigbee integration instead.',
      };
    }
    if (stopped || !controller) {
      return { outcome: 'refused', detail: 'Zigbee coordinator is not running.' };
    }

    let unpaired = false;
    if (!signal.aborted && typeof entry.zhDevice.removeFromNetwork === 'function') {
      try {
        await new Promise<void>((resolve, reject) => {
          const onAbortRemove = () => reject(new Error('Device removal timed out.'));
          signal.addEventListener('abort', onAbortRemove, { once: true });
          void Promise.resolve(entry.zhDevice.removeFromNetwork?.())
            .then(() => {
              signal.removeEventListener('abort', onAbortRemove);
              resolve();
            })
            .catch((err) => {
              signal.removeEventListener('abort', onAbortRemove);
              reject(err);
            });
        });
        unpaired = true;
      } catch {
        unpaired = false;
      }
    }

    if (!unpaired) {
      try {
        entry.zhDevice.removeFromDatabase?.();
      } catch {
        // Best-effort database removal if already absent.
      }
    }

    invokeOnEvent(entry, 'stop');
    pendingEmberConfigure.delete(ieee);
    if (runtimeDevices.delete(ieee)) {
      events.devices(currentDeviceList());
    }

    return { outcome: unpaired ? 'unpaired' : 'forgotten' };
  };

  // -------------------------------------------------------------------------------------------------------------
  // Action dispatch
  // -------------------------------------------------------------------------------------------------------------

  const act = async (req: NativeActionRequest): Promise<NativeActionResult> => {
    if (stopped || !answering || !controller) {
      return {
        outcome: 'failed',
        errorCode: 'not_answering',
        detail: 'Zigbee coordinator is not answering.',
      };
    }

    const deviceKey = normalizeIeeeAddr(req.deviceKey);
    const entry = runtimeDevices.get(deviceKey);
    if (!entry) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }
    const binding = entry.mapped.bindings.get(req.capabilityKey);
    if (!binding) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }
    if (!entry.definition) {
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    const plan = buildZigbeeActionPayload(binding, req.action, entry.rawState);
    if (!plan.ok) {
      return { outcome: 'failed', errorCode: plan.errorCode, detail: plan.detail };
    }

    const rawEndpoint = resolveTargetEndpoint(entry.zhDevice, entry.definition, binding.endpointName);
    if (!rawEndpoint) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: 'Device has no usable Zigbee endpoint.' };
    }

    if (plan.isDoorCommand && !doorSendsGuarded) {
      return {
        outcome: 'failed',
        errorCode: 'failed',
        detail:
          'Door commands are off for this Zigbee coordinator: Whombat couldn’t make sure a late one never goes out.',
      };
    }
    if (plan.isDoorCommand && busyWithOwnTraffic(entry)) {
      return {
        outcome: 'failed',
        errorCode: 'busy',
        detail:
          'The device is still busy with Whombat’s own messages (such as setting it up); nothing was sent.',
      };
    }

    const targetEndpoint = plan.isDoorCommand
      ? wrapDoorEndpoint(rawEndpoint, ZIGBEE_DOOR_COMMAND_TIMEOUT_MS)
      : rawEndpoint;
    const targetDevice = plan.isDoorCommand
      ? wrapDoorDevice(entry.zhDevice, ZIGBEE_DOOR_COMMAND_TIMEOUT_MS)
      : entry.zhDevice;

    const keys = Object.keys(plan.message);
    const invokedConverters = new Set<unknown>();
    const updatedState: Record<string, unknown> = {};
    const recordEndpointState = (stateObj: Record<string, unknown>) => {
      for (const [k, v] of Object.entries(stateObj)) {
        const propKey =
          binding.endpointName && !k.endsWith(`_${binding.endpointName}`)
            ? `${k}_${binding.endpointName}`
            : k;
        const targetKey = binding.properties.includes(propKey) ? propKey : k;
        updatedState[targetKey] = v;
      }
    };
    const publish = (extra: Record<string, unknown>) => {
      if (extra && typeof extra === 'object') recordEndpointState(extra);
    };
    const converterState: Record<string, unknown> = { ...entry.rawState };
    if (binding.endpointName) {
      const suffix = `_${binding.endpointName}`;
      for (const prop of binding.properties) {
        if (prop.endsWith(suffix) && prop in entry.rawState) {
          converterState[prop.slice(0, -suffix.length)] = entry.rawState[prop];
        }
      }
    }

    const runConverters = async (): Promise<NativeActionResult> => {
      let handledAny = false;
      for (const key of keys) {
        const converter = entry.definition?.toZigbee.find(
          (c) =>
            c.convertSet &&
            c.key?.includes(key) &&
            (!c.endpoints || !binding.endpointName || c.endpoints.includes(binding.endpointName)),
        );
        if (!converter?.convertSet) continue;
        if (invokedConverters.has(converter)) {
          handledAny = true;
          continue;
        }
        invokedConverters.add(converter);
        handledAny = true;

        const result = await converter.convertSet(targetEndpoint as never, key, plan.message[key], {
          message: plan.message,
          device: targetDevice as never,
          mapped: entry.definition as ZhcDefinition,
          options: {},
          state: converterState,
          endpoint_name: binding.endpointName,
          publish,
          deviceExposesChanged: makeDeviceExposesChanged(entry.zhDevice),
        });
        if (result?.state && typeof result.state === 'object') {
          recordEndpointState(result.state);
        }
      }

      if (!handledAny) {
        return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      }

      if (Object.keys(updatedState).length > 0) {
        applyConvertedPayload(entry, updatedState, ctx.now());
      }
      return { outcome: 'done', errorCode: null, detail: null };
    };

    try {
      if (!plan.isDoorCommand) {
        return await trackTraffic(deviceKey, runConverters());
      }
      // Door commands (locks, garage doors, gates) enforce a strict 10 s deadline and never queue or retry. At the
      // deadline the gate closes: a frame still waiting in herdsman's queue is dropped there, never sent late.
      const gate: DoorSendGate = { open: true, sent: false };
      let cancelDeadline: (() => void) | undefined;
      try {
        return await Promise.race([
          trackTraffic(deviceKey, runUnderDoorGate(gate, runConverters)),
          new Promise<NativeActionResult>((resolve) => {
            const timer = ctx.setTimeout(() => {
              gate.open = false;
              resolve(
                gate.sent
                  ? {
                      outcome: 'not_confirmed',
                      errorCode: 'not_confirmed',
                      detail: 'Door command timed out after 10 seconds and was not queued.',
                    }
                  : {
                      outcome: 'failed',
                      errorCode: 'busy',
                      detail:
                        'The Zigbee stick or the device stayed busy for 10 seconds; the door command was not sent.',
                    },
              );
            }, ZIGBEE_DOOR_COMMAND_TIMEOUT_MS);
            cancelDeadline = () => timer.cancel();
          }),
        ]);
      } finally {
        cancelDeadline?.();
        gate.open = false;
      }
    } catch (err) {
      return classifyActionError(err);
    }
  };

  return {
    devices: currentDeviceList,
    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      const entry = runtimeDevices.get(normalizeIeeeAddr(deviceKey));
      return entry?.capabilityStates.get(capabilityKey) ?? null;
    },
    act,
    beginSetup,
    continueSetup,
    removeDevice,
    stop,
  };
}
