// Running Z-Wave integration instance: manages the zwave-js Driver over a loopback TCP bridge or
// network host:port, maintains mapped devices and live states, forwards Central Scene events, runs
// confirmed actions and S2 inclusion/exclusion, tracks controller-only health, and reconnects with backoff.
import type { HouseCapabilityState } from '@whombat/core';
import type { Driver, PartialZWaveOptions, ZWaveNode } from 'zwave-js';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { DEFAULT_CONFIRM_TIMEOUT_MS, executeZwaveAction, wrapZwaveNodeForActions } from './actions.js';
import { sanitizeDetail, type ZwaveConfig } from './config.js';
import { createZwaveDriver, type OpenedTransport, openZwaveTransport } from './driver.js';
import { DEFAULT_PAIRING_WINDOW_MS, InclusionCoordinator, type ZwavePairingController } from './inclusion.js';
import {
  CONTROLLER_DEVICE_KEY,
  nodeDeviceKey,
  parseNodeIdFromDeviceKey,
  valueCapabilityKey,
  valueLookupKey,
} from './keys.js';
import {
  buildControllerDevice,
  computeCapabilityState,
  type MappedNodeResult,
  mapCentralSceneKey,
  mapZwaveNode,
  normalizeNodeStatus,
  snapshotFromZwaveNode,
  ZWAVE_CC,
  type ZwaveNodeSnapshot,
  type ZwaveValueEntry,
} from './mapper.js';

const DEFAULT_RECONNECT_BASE_MS = 1000;
const DEFAULT_RECONNECT_MAX_MS = 30_000;
const DEFAULT_START_TIMEOUT_MS = 15_000;

export interface ZwaveInstanceOptions {
  /** Extra Driver options (used in tests for fast mock controller/interview settings). */
  driverOptions?: PartialZWaveOptions;
  /** Confirmation wait timeout for unsupervised actions. */
  confirmTimeoutMs?: number;
  /** Initial reconnect delay in ms (doubles up to `reconnectMaxMs`). */
  reconnectBaseMs?: number;
  /** Maximum reconnect delay in ms. */
  reconnectMaxMs?: number;
  /** Pairing window auto-stop timeout in ms. */
  pairingWindowMs?: number;
  /** Timeout for initial driver startup attempt before falling back to background reconnect. */
  startTimeoutMs?: number;
}

interface TrackedNode {
  node: ZWaveNode;
  snapshot: ZwaveNodeSnapshot;
  valueIndex: Map<string, ZwaveValueEntry>;
  mapped: MappedNodeResult;
  cleanup: () => void;
}

function capabilityShapeSignature(device: NativeDevice): string {
  return JSON.stringify({
    name: device.name,
    manufacturer: device.manufacturer,
    model: device.model,
    suggestedRoom: device.suggestedRoom,
    capabilities: device.capabilities,
  });
}

/** Starts one Z-Wave controller instance and returns its `IntegrationInstance` handle. */
export async function startZwaveInstance(
  ctx: IntegrationContext,
  config: ZwaveConfig,
  events: InstanceEvents,
  options: ZwaveInstanceOptions = {},
): Promise<IntegrationInstance> {
  if (!ctx.dataDir) {
    throw new Error('dataDir is required to start the Z-Wave integration');
  }
  if (config.transport.kind === 'usb' && !ctx.serialBridge) {
    throw new Error('serialBridge is required to start a USB Z-Wave stick');
  }

  const cacheDir = ctx.dataDir;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const reconnectBaseMs = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;

  let stopped = false;
  let stopPromise: Promise<void> | null = null;
  let answering: boolean | null = null;
  let reconnectDelayMs = reconnectBaseMs;
  let reconnectTimer: { cancel(): void } | null = null;
  let connectAttemptId = 0;

  let activeTransport: OpenedTransport | null = null;
  let activeDriver: Driver | null = null;
  let controllerCleanup: (() => void) | null = null;

  const trackedNodes = new Map<number, TrackedNode>();
  let controllerDevice: NativeDevice = buildControllerDevice({
    name:
      config.transport.kind === 'usb'
        ? config.transport.model?.trim() || 'Z-Wave Controller'
        : `Z-Wave Controller (${config.transport.host})`,
    manufacturer: null,
    model: config.transport.kind === 'usb' ? (config.transport.model ?? null) : null,
  });

  const getPairingController = (): ZwavePairingController | null => {
    if (!activeDriver || answering !== true) return null;
    try {
      return activeDriver.controller;
    } catch {
      return null;
    }
  };

  const inclusion = new InclusionCoordinator(
    ctx,
    events,
    getPairingController,
    options.pairingWindowMs ?? DEFAULT_PAIRING_WINDOW_MS,
  );

  const buildDeviceList = (): NativeDevice[] => {
    const out: NativeDevice[] = [controllerDevice];
    const nodeIds = [...trackedNodes.keys()].sort((a, b) => a - b);
    for (const id of nodeIds) {
      const tracked = trackedNodes.get(id);
      if (tracked && tracked.mapped.device.capabilities.length > 0) {
        out.push(tracked.mapped.device);
      }
    }
    return out;
  };

  const emitDevices = () => {
    if (stopped) return;
    events.devices(buildDeviceList());
  };

  const setHealth = (next: boolean) => {
    if (stopped) return;
    if (answering === next) return;
    answering = next;
    events.health(next);

    // Refresh stale flag on cached capability states when controller health transitions.
    for (const tracked of trackedNodes.values()) {
      for (const [capKey, binding] of tracked.mapped.bindings) {
        const nextState = computeCapabilityState(binding, tracked.valueIndex, tracked.snapshot.status, !next);
        tracked.mapped.states.set(capKey, nextState);
        events.state(tracked.mapped.device.key, capKey, nextState);
      }
    }
  };

  const rebuildNodeMapping = (node: ZWaveNode, forceEmitDevices = false) => {
    const existing = trackedNodes.get(node.id);
    const snapshot = snapshotFromZwaveNode(node);
    const valueIndex = new Map<string, ZwaveValueEntry>();
    for (const v of snapshot.values) {
      valueIndex.set(valueLookupKey(v), v);
    }
    const mapped = mapZwaveNode(snapshot, answering !== true);
    const prevSig = existing ? capabilityShapeSignature(existing.mapped.device) : null;
    const nextSig = capabilityShapeSignature(mapped.device);

    if (existing) {
      existing.snapshot = snapshot;
      existing.valueIndex = valueIndex;
      existing.mapped = mapped;
    } else {
      trackedNodes.set(node.id, {
        node,
        snapshot,
        valueIndex,
        mapped,
        cleanup: () => {},
      });
    }

    if (forceEmitDevices || prevSig !== nextSig) {
      emitDevices();
    }
    for (const [capKey, state] of mapped.states) {
      events.state(mapped.device.key, capKey, state);
    }
  };

  const attachNode = (node: ZWaveNode, controllerNodeId: number) => {
    if (node.id === controllerNodeId) return;
    const prev = trackedNodes.get(node.id);
    if (prev) {
      prev.cleanup();
    }

    rebuildNodeMapping(node, false);

    const safe = (label: string, fn: () => void) => {
      if (stopped) return;
      try {
        fn();
      } catch (err) {
        ctx.log.warn(`Z-Wave node ${node.id} ${label} handler failed`, {
          nodeId: node.id,
          detail: sanitizeDetail(err instanceof Error ? err.message : String(err), config.securityKeys),
        });
      }
    };

    const onReady = () => safe('ready', () => rebuildNodeMapping(node, false));
    const onInterviewCompleted = () => safe('interview completed', () => rebuildNodeMapping(node, false));
    const onValueAdded = () => safe('value added', () => rebuildNodeMapping(node, false));
    const onValueRemoved = () => safe('value removed', () => rebuildNodeMapping(node, false));

    const onValueUpdated = (
      _n: ZWaveNode,
      args: {
        commandClass: number;
        endpoint?: number;
        property: string | number;
        propertyKey?: string | number;
        newValue: unknown;
      },
    ) =>
      safe('value updated', () => {
        const tracked = trackedNodes.get(node.id);
        if (!tracked) {
          rebuildNodeMapping(node, true);
          return;
        }
        const vid = {
          commandClass: args.commandClass,
          endpoint: args.endpoint ?? 0,
          property: args.property,
          ...(args.propertyKey !== undefined ? { propertyKey: args.propertyKey } : {}),
        };
        const lk = valueLookupKey(vid);
        const existingEntry = tracked.valueIndex.get(lk);
        const nowTs = ctx.now();
        if (existingEntry) {
          existingEntry.value = args.newValue;
          existingEntry.timestamp = nowTs;
        } else {
          // A previously unseen value arrived; rebuild mapping so new capabilities appear cleanly.
          rebuildNodeMapping(node, false);
          return;
        }

        const affectedCaps = tracked.mapped.valueToCaps.get(lk);
        if (!affectedCaps || affectedCaps.length === 0) return;

        for (const capKey of affectedCaps) {
          const binding = tracked.mapped.bindings.get(capKey);
          if (!binding) continue;
          const nextState = computeCapabilityState(
            binding,
            tracked.valueIndex,
            tracked.snapshot.status,
            answering !== true,
          );
          tracked.mapped.states.set(capKey, nextState);
          events.state(tracked.mapped.device.key, capKey, nextState);
        }
      });

    const onValueNotification = (
      _n: ZWaveNode,
      args: {
        commandClass: number;
        endpoint?: number;
        property: string | number;
        propertyKey?: string | number;
        value: unknown;
      },
    ) =>
      safe('value notification', () => {
        if (args.commandClass !== ZWAVE_CC.CentralScene || args.property !== 'scene') return;
        const vid = {
          commandClass: args.commandClass,
          endpoint: args.endpoint ?? 0,
          property: args.property,
          ...(args.propertyKey !== undefined ? { propertyKey: args.propertyKey } : {}),
        };
        const capKey = valueCapabilityKey(node.id, vid);
        let tracked = trackedNodes.get(node.id);
        if (!tracked?.mapped.bindings.has(capKey)) {
          rebuildNodeMapping(node, false);
          tracked = trackedNodes.get(node.id);
        }
        const at = ctx.now();
        const iso = new Date(at).toISOString();
        const kind = mapCentralSceneKey(args.value);
        const devKey = nodeDeviceKey(node.id);
        events.event?.(devKey, capKey, { kind, at });
        if (tracked) {
          const state: HouseCapabilityState = {
            available: tracked.snapshot.status !== 'dead',
            stale: answering !== true,
            lastChanged: iso,
            lastPressedAt: iso,
          };
          tracked.mapped.states.set(capKey, state);
          events.state(devKey, capKey, state);
        }
      });

    const updateNodeStatus = (status: 'alive' | 'awake' | 'asleep' | 'dead') => {
      const tracked = trackedNodes.get(node.id);
      if (!tracked) return;
      const prevStatus = tracked.snapshot.status;
      tracked.snapshot.status = status;
      // Sleeping and waking battery nodes stay available and never trigger health or availability churn.
      const prevDead = prevStatus === 'dead';
      const nextDead = status === 'dead';
      if (prevDead === nextDead) return;
      for (const [capKey, binding] of tracked.mapped.bindings) {
        const nextState = computeCapabilityState(
          binding,
          tracked.valueIndex,
          tracked.snapshot.status,
          answering !== true,
        );
        tracked.mapped.states.set(capKey, nextState);
        events.state(tracked.mapped.device.key, capKey, nextState);
      }
    };

    const onDead = () => safe('dead', () => updateNodeStatus('dead'));
    const onAlive = () => safe('alive', () => updateNodeStatus('alive'));
    const onSleep = () => safe('sleep', () => updateNodeStatus('asleep'));
    const onWakeUp = () => safe('wake up', () => updateNodeStatus('awake'));

    node.on('ready', onReady);
    node.on('interview completed', onInterviewCompleted);
    node.on('value added', onValueAdded);
    node.on('value removed', onValueRemoved);
    node.on('value updated', onValueUpdated);
    node.on('value notification', onValueNotification);
    node.on('dead', onDead);
    node.on('alive', onAlive);
    node.on('sleep', onSleep);
    node.on('wake up', onWakeUp);

    const tracked = trackedNodes.get(node.id);
    if (tracked) {
      tracked.cleanup = () => {
        node.off('ready', onReady);
        node.off('interview completed', onInterviewCompleted);
        node.off('value added', onValueAdded);
        node.off('value removed', onValueRemoved);
        node.off('value updated', onValueUpdated);
        node.off('value notification', onValueNotification);
        node.off('dead', onDead);
        node.off('alive', onAlive);
        node.off('sleep', onSleep);
        node.off('wake up', onWakeUp);
      };
    }
  };

  const detachAllNodes = () => {
    for (const tracked of trackedNodes.values()) {
      tracked.cleanup();
    }
  };

  const teardownActiveDriver = async () => {
    inclusion.reset();
    controllerCleanup?.();
    controllerCleanup = null;
    detachAllNodes();
    const drv = activeDriver;
    activeDriver = null;
    if (drv) {
      await drv.destroy().catch(() => {});
    }
    const transport = activeTransport;
    activeTransport = null;
    if (transport) {
      await transport.close().catch(() => {});
    }
  };

  const scheduleReconnect = () => {
    if (stopped || ctx.signal.aborted || reconnectTimer) return;
    const delay = reconnectDelayMs;
    reconnectDelayMs = Math.min(reconnectMaxMs, reconnectDelayMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      if (!stopped && !ctx.signal.aborted) {
        void connectOnce(false);
      }
    }, delay);
  };

  const connectOnce = async (isInitial: boolean): Promise<void> => {
    if (stopped || ctx.signal.aborted) return;
    const myAttempt = ++connectAttemptId;

    await teardownActiveDriver();
    if (stopped || ctx.signal.aborted || myAttempt !== connectAttemptId) return;

    let transport: OpenedTransport;
    try {
      transport = await openZwaveTransport(ctx, config.transport);
    } catch (err) {
      ctx.log.warn('Z-Wave transport failed to open', {
        detail: sanitizeDetail(err instanceof Error ? err.message : String(err), config.securityKeys),
      });
      setHealth(false);
      scheduleReconnect();
      return;
    }

    if (stopped || ctx.signal.aborted || myAttempt !== connectAttemptId) {
      await transport.close().catch(() => {});
      return;
    }
    activeTransport = transport;

    const driver = createZwaveDriver(transport.tcpUrl, {
      cacheDir,
      securityKeys: config.securityKeys,
      inclusionUserCallbacks: inclusion.userCallbacks,
      extraOptions: options.driverOptions,
    });
    activeDriver = driver;

    let readyReached = false;

    const handleFatalDisconnect = (reason: string) => {
      if (stopped || myAttempt !== connectAttemptId) return;
      ctx.log.warn('Z-Wave driver disconnected', {
        detail: sanitizeDetail(reason, config.securityKeys),
      });
      setHealth(false);
      void teardownActiveDriver().then(() => {
        if (!stopped && !ctx.signal.aborted && myAttempt === connectAttemptId) {
          scheduleReconnect();
        }
      });
    };

    const startupResult = await new Promise<'ready' | 'failed'>((resolve) => {
      let settled = false;
      const finish = (outcome: 'ready' | 'failed') => {
        if (settled) return;
        settled = true;
        timer?.cancel();
        resolve(outcome);
      };

      const timer = isInitial
        ? ctx.setTimeout(() => {
            finish('failed');
            handleFatalDisconnect('Timed out waiting for Z-Wave controller');
          }, startTimeoutMs)
        : null;

      driver.once('driver ready', () => {
        if (stopped || myAttempt !== connectAttemptId) {
          finish('failed');
          return;
        }
        readyReached = true;
        reconnectDelayMs = reconnectBaseMs;

        const ctrl = driver.controller;
        const ownNodeId = ctrl.ownNodeId ?? 1;
        const ctrlNode = ctrl.nodes.get(ownNodeId);
        controllerDevice = buildControllerDevice({
          name:
            ctrlNode?.deviceConfig?.label ||
            (config.transport.kind === 'usb'
              ? config.transport.model?.trim() || 'Z-Wave Controller'
              : `Z-Wave Controller (${config.transport.host})`),
          manufacturer: ctrlNode?.deviceConfig?.manufacturer ?? null,
          model: ctrlNode?.deviceConfig?.label ?? null,
        });

        const onStatusChanged = (status: number) => {
          if (stopped || myAttempt !== connectAttemptId) return;
          // ControllerStatus: Ready = 0, Unresponsive = 1, Jammed = 2.
          if (status === 1) setHealth(false);
          else if (status === 0) setHealth(true);
        };

        const onNodeAdded = (node: ZWaveNode) => {
          if (stopped || myAttempt !== connectAttemptId) return;
          try {
            attachNode(node, ownNodeId);
            emitDevices();
            inclusion.onControllerEvent('node_added');
          } catch (err) {
            ctx.log.warn('Z-Wave node added handler failed', {
              detail: sanitizeDetail(err instanceof Error ? err.message : String(err), config.securityKeys),
            });
          }
        };

        const onNodeRemoved = (node: ZWaveNode) => {
          if (stopped || myAttempt !== connectAttemptId) return;
          try {
            const tracked = trackedNodes.get(node.id);
            tracked?.cleanup();
            trackedNodes.delete(node.id);
            emitDevices();
            inclusion.onControllerEvent('node_removed');
          } catch (err) {
            ctx.log.warn('Z-Wave node removed handler failed', {
              detail: sanitizeDetail(err instanceof Error ? err.message : String(err), config.securityKeys),
            });
          }
        };

        const onInclusionStarted = () => inclusion.onControllerEvent('inclusion_started');
        const onInclusionStopped = () => inclusion.onControllerEvent('inclusion_stopped');
        const onInclusionFailed = () => inclusion.onControllerEvent('inclusion_failed');
        const onExclusionStarted = () => inclusion.onControllerEvent('exclusion_started');
        const onExclusionStopped = () => inclusion.onControllerEvent('exclusion_stopped');
        const onExclusionFailed = () => inclusion.onControllerEvent('exclusion_failed');

        ctrl.on('status changed', onStatusChanged);
        ctrl.on('node added', onNodeAdded);
        ctrl.on('node removed', onNodeRemoved);
        ctrl.on('inclusion started', onInclusionStarted);
        ctrl.on('inclusion stopped', onInclusionStopped);
        ctrl.on('inclusion failed', onInclusionFailed);
        ctrl.on('exclusion started', onExclusionStarted);
        ctrl.on('exclusion stopped', onExclusionStopped);
        ctrl.on('exclusion failed', onExclusionFailed);

        controllerCleanup = () => {
          ctrl.off('status changed', onStatusChanged);
          ctrl.off('node added', onNodeAdded);
          ctrl.off('node removed', onNodeRemoved);
          ctrl.off('inclusion started', onInclusionStarted);
          ctrl.off('inclusion stopped', onInclusionStopped);
          ctrl.off('inclusion failed', onInclusionFailed);
          ctrl.off('exclusion started', onExclusionStarted);
          ctrl.off('exclusion stopped', onExclusionStopped);
          ctrl.off('exclusion failed', onExclusionFailed);
        };

        // Remove stale nodes that are no longer on the controller before attaching current ones.
        for (const existingId of [...trackedNodes.keys()]) {
          if (!ctrl.nodes.has(existingId)) {
            trackedNodes.get(existingId)?.cleanup();
            trackedNodes.delete(existingId);
          }
        }
        for (const node of ctrl.nodes.values()) {
          if (node.id === ownNodeId) continue;
          attachNode(node, ownNodeId);
        }

        setHealth(true);
        emitDevices();
        finish('ready');
      });

      driver.on('error', (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!readyReached) {
          finish('failed');
        }
        handleFatalDisconnect(msg);
      });

      driver.start().catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (!readyReached) {
          finish('failed');
        }
        handleFatalDisconnect(msg);
      });
    });

    if (startupResult === 'failed' && !stopped && !ctx.signal.aborted && myAttempt === connectAttemptId) {
      setHealth(false);
    }
  };

  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopped = true;
    connectAttemptId++;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    ctx.signal.removeEventListener('abort', onAbort);
    stopPromise = teardownActiveDriver();
    return stopPromise;
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  await connectOnce(true);

  return {
    devices(): NativeDevice[] {
      return buildDeviceList();
    },

    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      if (deviceKey === CONTROLLER_DEVICE_KEY) {
        return inclusion.stateOf(capabilityKey, answering === true);
      }
      const nodeId = parseNodeIdFromDeviceKey(deviceKey);
      if (nodeId === null) return null;
      return trackedNodes.get(nodeId)?.mapped.states.get(capabilityKey) ?? null;
    },

    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: 'Instance stopped' };
      }
      if (req.deviceKey === CONTROLLER_DEVICE_KEY) {
        return inclusion.act(req, answering === true);
      }
      if (answering !== true || !activeDriver) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }

      const nodeId = parseNodeIdFromDeviceKey(req.deviceKey);
      if (nodeId === null) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const tracked = trackedNodes.get(nodeId);
      if (!tracked) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const binding = tracked.mapped.bindings.get(req.capabilityKey);
      if (!binding) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }

      const currentState = tracked.mapped.states.get(req.capabilityKey) ?? null;
      const actionNode = wrapZwaveNodeForActions(tracked.node, () =>
        normalizeNodeStatus(tracked.node.status),
      );

      return executeZwaveAction({
        ctx,
        node: actionNode,
        binding,
        currentState,
        req,
        confirmTimeoutMs,
        keys: config.securityKeys,
      });
    },

    stop,
  };
}
