// Running Zigbee integration instance: manages the serial bridge (when USB), zigbee-herdsman Controller,
// zigbee-herdsman-converters definitions, live push state updates, action dispatch, coordinator health &
// backoff reconnection, and clean shutdown.
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HouseActionErrorCode, HouseCapabilityState } from '@whombat/core';
import { Controller as HerdsmanController, setLogger as setHerdsmanLogger } from 'zigbee-herdsman';
import {
  findByDevice,
  postProcessConvertedFromZigbeeMessage,
  setLogger as setConvertersLogger,
  type Definition as ZhcDefinition,
} from 'zigbee-herdsman-converters';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { hexToBytes, normalizeIeeeAddr, prepareBackupForAdapter } from './backup.js';
import {
  buildCapabilityState,
  buildCoordinatorDevice,
  buildZigbeeActionPayload,
  COORDINATOR_PAIRING_OPEN_KEY,
  type MappedZigbeeDevice,
  mapZigbeeDevice,
  resolveDefinitionExposes,
} from './exposes.js';
import {
  ZIGBEE_PERMIT_JOIN_DEFAULT_SECONDS,
  ZIGBEE_PERMIT_JOIN_MAX_SECONDS,
  type ZigbeeConfig,
  type ZigbeeController,
  type ZigbeeControllerOptions,
  type ZigbeeDeviceLike,
  type ZigbeeEndpointLike,
  type ZigbeeMessageEvent,
  type ZigbeeRuntimeDeps,
} from './types.js';

const HEALTH_POLL_INTERVAL_MS = 60_000;
const RECONNECT_INITIAL_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;

interface DeviceRuntime {
  ieeeAddr: string;
  zhDevice: ZigbeeDeviceLike;
  definition: ZhcDefinition | null;
  mapped: MappedZigbeeDevice;
  rawState: Record<string, unknown>;
  capabilityStates: Map<string, HouseCapabilityState>;
  isCoordinator: boolean;
}

function defaultCreateController(options: ZigbeeControllerOptions): ZigbeeController {
  return new HerdsmanController(options) as unknown as ZigbeeController;
}

async function defaultFindDefinition(device: ZigbeeDeviceLike): Promise<ZhcDefinition | undefined> {
  return await findByDevice(device as never, true);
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
    return networkKeyHex ? text.replaceAll(networkKeyHex, '[REDACTED]') : text;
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

/** Writes the sealed config's backup into `ctx.dataDir/coordinator_backup.json` (mode 0600) when absent on disk. */
function materializeBackupIfNeeded(dataDir: string, config: ZigbeeConfig): string {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const backupPath = join(dataDir, 'coordinator_backup.json');
  if (config.coordinatorBackup && !existsSync(backupPath)) {
    const prepared = prepareBackupForAdapter(config.coordinatorBackup, config.adapter);
    writeFileSync(backupPath, `${JSON.stringify(prepared, null, 2)}\n`, { mode: 0o600 });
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

export async function startZigbeeInstance(
  ctx: IntegrationContext,
  config: ZigbeeConfig,
  events: InstanceEvents,
  deps: ZigbeeRuntimeDeps = {},
): Promise<IntegrationInstance> {
  if (ctx.signal.aborted) {
    throw new Error('Zigbee instance aborted before start.');
  }
  if (!ctx.dataDir) {
    throw new Error('Zigbee instance requires ctx.dataDir for its device database.');
  }
  const dataDir = ctx.dataDir;
  const createController = deps.createController ?? defaultCreateController;
  const findDefinition = deps.findDefinition ?? defaultFindDefinition;

  wireLibraryLoggers(ctx, config.network.networkKey);

  let controller: ZigbeeController | null = null;
  let serialBridge: { port: number; close(): Promise<void> } | null = null;
  let stopped = false;
  let answering = false;
  let reconnecting = false;
  let reconnectDelayMs = RECONNECT_INITIAL_MS;
  let reconnectTimer: { cancel(): void } | null = null;
  let healthTimer: { cancel(): void } | null = null;
  let coordinatorIeee = config.coordinatorIeee ? normalizeIeeeAddr(config.coordinatorIeee) : null;

  const runtimeDevices = new Map<string, DeviceRuntime>();

  const currentDeviceList = (): NativeDevice[] => [...runtimeDevices.values()].map((d) => d.mapped.device);

  const emitHealth = (next: boolean) => {
    if (answering === next) return;
    answering = next;
    events.health(next);
  };

  const registerDevice = async (zhDevice: ZigbeeDeviceLike, configureIfNew: boolean): Promise<boolean> => {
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
      runtimeDevices.set(ieee, {
        ieeeAddr: ieee,
        zhDevice,
        definition: null,
        mapped,
        rawState,
        capabilityStates: capStates,
        isCoordinator: true,
      });
      return true;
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
      return false;
    }
    if (!definition) return false;

    if (configureIfNew && typeof definition.configure === 'function' && controller) {
      const coord = controller.getDevices().find((d) => d.type === 'Coordinator');
      const coordEp = coord?.getEndpoint(1) ?? coord?.endpoints[0];
      if (coordEp) {
        try {
          await definition.configure(zhDevice as never, coordEp as never, definition);
        } catch (err) {
          ctx.log.warn('Zigbee device configure step failed (device still added)', {
            ieee,
            model: definition.model,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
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
    runtimeDevices.set(ieee, {
      ieeeAddr: ieee,
      zhDevice,
      definition,
      mapped,
      rawState: existing?.rawState ?? {},
      capabilityStates: existing?.capabilityStates ?? new Map(),
      isCoordinator: false,
    });
    return true;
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
    if (stopped) return;
    try {
      const ieee = normalizeIeeeAddr(msg.device.ieeeAddr);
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
              deviceExposesChanged: () => {
                if (stopped) return;
                void registerDevice(entry.zhDevice, false).then((changed) => {
                  if (changed && !stopped) events.devices(currentDeviceList());
                });
              },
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
    if (stopped || !coordinatorIeee) return;
    const entry = runtimeDevices.get(coordinatorIeee);
    if (!entry) return;
    applyConvertedPayload(entry, { [COORDINATOR_PAIRING_OPEN_KEY]: Boolean(data.permitted) }, ctx.now());
  };

  const teardownActiveTransport = async () => {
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
      await connectCoordinator();
      reconnecting = false;
      reconnectDelayMs = RECONNECT_INITIAL_MS;
      emitHealth(true);
    } catch (err) {
      ctx.log.warn('Zigbee coordinator reconnect attempt failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      reconnecting = false;
      emitHealth(false);
      scheduleReconnect();
    }
  };

  const handleCoordinatorLost = () => {
    if (stopped || ctx.signal.aborted) return;
    ctx.log.warn('Zigbee coordinator disconnected');
    emitHealth(false);
    scheduleReconnect();
  };

  const connectCoordinator = async () => {
    const backupPath = materializeBackupIfNeeded(dataDir, config);
    const databasePath = join(dataDir, 'database.db');
    const databaseBackupPath = join(dataDir, 'database.db.backup');

    let tcpPath: string;
    if (config.transport.kind === 'serial') {
      if (!ctx.serialBridge) {
        throw new Error('Serial stick bridge is not available in this house service host.');
      }
      serialBridge = await ctx.serialBridge(config.transport.path, {
        baudRate: config.transport.baudRate,
        flowControl: config.transport.flowControl,
      });
      tcpPath = `tcp://127.0.0.1:${serialBridge.port}`;
    } else {
      tcpPath = `tcp://${config.transport.host}:${config.transport.port}`;
    }

    const ctrl = createController({
      network: {
        panID: config.network.panId,
        extendedPanID: hexToBytes(config.network.extendedPanId),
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

    try {
      await ctrl.start(ctx.signal);
    } catch (err) {
      controller = null;
      if (serialBridge) {
        await serialBridge.close().catch(() => {});
        serialBridge = null;
      }
      throw err;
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
    ctrl.on('deviceInterview', (ev) => {
      if (stopped || ev.status !== 'successful') return;
      void registerDevice(ev.device, true).then((added) => {
        if (added && !stopped) events.devices(currentDeviceList());
      });
    });
    ctrl.on('deviceLeave', (ev) => {
      if (stopped) return;
      const ieee = normalizeIeeeAddr(ev.ieeeAddr);
      if (runtimeDevices.delete(ieee)) {
        events.devices(currentDeviceList());
      }
    });

    for (const dev of ctrl.getDevices()) {
      if (stopped) return;
      await registerDevice(dev, false);
    }
    events.devices(currentDeviceList());
    // Emit initial coordinator pairing state.
    if (coordinatorIeee) {
      const coord = runtimeDevices.get(coordinatorIeee);
      const openState = coord?.capabilityStates.get(COORDINATOR_PAIRING_OPEN_KEY);
      if (openState) {
        events.state(coordinatorIeee, COORDINATOR_PAIRING_OPEN_KEY, openState);
      }
    }
  };

  // Start the coordinator; if initial connect succeeds report healthy, else throw to host.
  await connectCoordinator();
  emitHealth(true);

  // Periodic coordinator health check (battery end-devices are never polled or marked offline when quiet).
  healthTimer = ctx.setInterval(() => {
    if (stopped || !controller || reconnecting) return;
    void controller
      .getNetworkParameters()
      .then(() => {
        if (!stopped && !reconnecting) emitHealth(true);
      })
      .catch((err) => {
        ctx.log.warn('Zigbee coordinator health check failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        handleCoordinatorLost();
      });
  }, HEALTH_POLL_INTERVAL_MS);

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    healthTimer?.cancel();
    healthTimer = null;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    await teardownActiveTransport();
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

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

    // Coordinator pairing window control (bounded <= 254s, owner-only button).
    if (entry.isCoordinator && binding.exposeType === 'coordinator_permit_join') {
      if (req.action.kind !== 'press') {
        return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      }
      const duration = Math.min(ZIGBEE_PERMIT_JOIN_MAX_SECONDS, ZIGBEE_PERMIT_JOIN_DEFAULT_SECONDS);
      try {
        await controller.permitJoin(duration);
        const nowIso = new Date(ctx.now()).toISOString();
        const pressedState = buildCapabilityState(binding, entry.rawState, {
          available: true,
          stale: false,
          lastChanged: nowIso,
        });
        entry.capabilityStates.set(req.capabilityKey, pressedState);
        events.state(entry.ieeeAddr, req.capabilityKey, pressedState);
        return { outcome: 'done', errorCode: null, detail: null };
      } catch (err) {
        return classifyActionError(err);
      }
    }

    if (!entry.definition) {
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    const plan = buildZigbeeActionPayload(binding, req.action, entry.rawState);
    if (!plan.ok) {
      return { outcome: 'failed', errorCode: plan.errorCode, detail: plan.detail };
    }

    const endpoint = resolveTargetEndpoint(entry.zhDevice, entry.definition, binding.endpointName);
    if (!endpoint) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: 'Device has no usable Zigbee endpoint.' };
    }

    // Execute matching `toZigbee` converters once (never retrying door/lock/gate commands).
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

    try {
      let handledAny = false;
      for (const key of keys) {
        const converter = entry.definition.toZigbee.find(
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

        const result = await converter.convertSet(endpoint as never, key, plan.message[key], {
          message: plan.message,
          device: entry.zhDevice as never,
          mapped: entry.definition,
          options: {},
          state: converterState,
          endpoint_name: binding.endpointName,
          publish,
          deviceExposesChanged: () => {},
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
    stop,
  };
}
