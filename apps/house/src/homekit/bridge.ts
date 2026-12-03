// Whombat's Apple Home bridge runtime, plus production (TCP + ciao mDNS) and zero-network test transports.
import { createHash } from 'node:crypto';
import type { Server } from 'node:net';
import type { HouseDevice, HouseDeviceId, HouseRoom } from '@whombat/core';
import { type Accessory, AccessoryInfo, Bridge, Characteristic, Service, uuid } from 'hap-nodejs';
import { IdentifierCache } from 'hap-nodejs/dist/lib/model/IdentifierCache.js';
import { type BridgedDeviceHandle, buildBridgedDevice, computeDeviceSignature } from './accessory.js';
import { formatBridgeName } from './convert.js';
import { isDeviceEligible, isDevicePickedInExposure } from './policy.js';
import {
  clearBridgeStorage,
  computeSetupUri,
  loadOrCreateIdentity,
  registerBridgeStorage,
  unregisterBridgeStorage,
} from './storage.js';
import {
  EMPTY_HOMEKIT_EXPOSURE,
  HAP_ADVERTISER_CIAO,
  HAP_CATEGORIES,
  HAP_PERMISSION,
  HOMEKIT_MAX_BRIDGED_ACCESSORIES,
  type HomeKitBridge,
  type HomeKitBridgeOptions,
  type HomeKitBridgeTransport,
  type HomeKitEventStream,
  type HomeKitExposureConfig,
  type HomeKitHouseEvent,
  type HomeKitHouseSnapshot,
  type HomeKitIdentity,
  type HomeKitLog,
  type HomeKitPairedController,
  type HomeKitPairingInfo,
} from './types.js';

const NOOP_LOG: HomeKitLog = {
  info() {},
  warn() {},
  error() {},
};

const DEFAULT_LISTEN_TIMEOUT_MS = 10_000;
const TCP_CLOSE_TIMEOUT_MS = 2_000;

function validatePort(port: number): void {
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) {
    throw new RangeError(`HomeKit bridge port must be 0 or in 1024..65535 (got ${String(port)})`);
  }
}

function normalizeBind(bind: string | string[] | undefined): string | string[] {
  if (typeof bind === 'string') {
    const trimmed = bind.trim();
    if (!trimmed) {
      throw new Error(
        'HomeKit network transport requires a non-empty home-network bind interface or address',
      );
    }
    return trimmed;
  }
  if (Array.isArray(bind)) {
    const cleaned = bind.map((entry) => entry.trim()).filter((entry) => entry.length > 0);
    if (cleaned.length === 0) {
      throw new Error(
        'HomeKit network transport requires at least one home-network bind interface or address',
      );
    }
    return cleaned;
  }
  throw new Error('HomeKit network transport requires a home-network bind interface or address');
}

function isPushStream(
  stream: HomeKitEventStream | AsyncIterable<HomeKitHouseEvent>,
): stream is HomeKitEventStream {
  return 'subscribe' in stream && typeof stream.subscribe === 'function';
}

function createBridgeAccessory(bridgeName: string, identity: HomeKitIdentity): Bridge {
  const bridge = new Bridge(bridgeName, uuid.generate(`whombat:house:bridge:${identity.username}`));
  // Keep assigned AIDs/IIDs even if a device is temporarily unexposed or rebuilt so Apple Home scenes stay intact.
  bridge.disableUnusedIDPurge();
  const info = bridge.getService(Service.AccessoryInformation);
  if (info) {
    info
      .setCharacteristic(Characteristic.Manufacturer, 'Whombat')
      .setCharacteristic(Characteristic.Model, 'Whombat House Bridge')
      .setCharacteristic(Characteristic.SerialNumber, identity.username)
      .setCharacteristic(Characteristic.FirmwareRevision, '1.0.0')
      .setCharacteristic(Characteristic.Name, bridgeName);
  }
  return bridge;
}

/**
 * `hap-nodejs`'s `removeBridgedAccessory` does not remove the child accessory's `ControllerStorage` from
 * `bridge.controllerStorage.linkedAccessories`; unlink it explicitly so removed/rebuilt accessories don't leak.
 */
function unlinkAccessoryControllerStorage(bridge: Bridge, accessory: Accessory): void {
  const bridgeStorage = bridge.controllerStorage as unknown as {
    linkedAccessories?: { parent?: unknown }[];
  };
  const accStorage = accessory.controllerStorage as unknown as { parent?: unknown } | undefined;
  if (!accStorage) return;
  if (Array.isArray(bridgeStorage?.linkedAccessories)) {
    const idx = bridgeStorage.linkedAccessories.indexOf(accStorage);
    if (idx !== -1) {
      bridgeStorage.linkedAccessories.splice(idx, 1);
    }
  }
  if (accStorage.parent === bridgeStorage) {
    accStorage.parent = undefined;
  }
}

function listControllers(info: AccessoryInfo | null): HomeKitPairedController[] {
  if (!info) return [];
  return info
    .listPairings()
    .map((p) => ({
      id: p.username,
      isAdmin: p.permission === HAP_PERMISSION.ADMIN,
      publicKeyHex: p.publicKey.toString('hex'),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function removeControllersFromInfo(info: AccessoryInfo, controllerId?: string): void {
  if (!controllerId) {
    info.pairedClients = {};
    info.pairedAdminClients = 0;
    info.save();
    return;
  }
  const existing = info.pairedClients[controllerId];
  if (!existing) return;
  if (existing.permission === HAP_PERMISSION.ADMIN) {
    info.pairedAdminClients = Math.max(0, info.pairedAdminClients - 1);
  }
  delete info.pairedClients[controllerId];
  // Per HAP spec, removing the last admin controller must also drop any remaining non-admin controllers.
  if (info.pairedAdminClients === 0) {
    info.pairedClients = {};
  }
  info.save();
}

// ---------------------------------------------------------------------------------------------------------------
// Production & in-memory transports
// ---------------------------------------------------------------------------------------------------------------

export interface HapNetworkTransportOptions {
  /** Maximum time to wait for the TCP HAP listener to start listening before failing cleanly. */
  listenTimeoutMs?: number;
  log?: HomeKitLog;
}

function extractTcpServer(bridge: Bridge): Server | null {
  const hapServer = (
    bridge as unknown as {
      _server?: { httpServer?: { tcpServer?: Server } };
    }
  )._server;
  return hapServer?.httpServer?.tcpServer ?? null;
}

async function closeBridgeTransport(bridge: Bridge): Promise<void> {
  const tcpServer = extractTcpServer(bridge);
  const closePromise = tcpServer?.listening
    ? new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          tcpServer.removeListener('close', finish);
          resolve();
        };
        const timer = setTimeout(finish, TCP_CLOSE_TIMEOUT_MS);
        timer.unref();
        tcpServer.once('close', finish);
      })
    : Promise.resolve();

  const swallowError = (): void => {};
  const addedSwallow = Boolean(tcpServer && tcpServer.listenerCount('error') === 0);
  if (tcpServer && addedSwallow) {
    tcpServer.on('error', swallowError);
  }

  try {
    await bridge.unpublish();
  } finally {
    await closePromise;
    if (tcpServer && addedSwallow) {
      tcpServer.removeListener('error', swallowError);
    }
  }
}

/**
 * Production transport backed by `hap-nodejs`'s TCP HAPServer and `ciao` mDNS advertiser.
 * Requires `bind` to scope `_hap._tcp` mDNS announcements to home network interfaces; catches TCP listen
 * errors (`EADDRINUSE`, etc.) and awaits socket close on `unpublish` so restarts never crash or race.
 */
export function createHapNetworkTransport(options: HapNetworkTransportOptions = {}): HomeKitBridgeTransport {
  const listenTimeoutMs = options.listenTimeoutMs ?? DEFAULT_LISTEN_TIMEOUT_MS;
  const log = options.log ?? NOOP_LOG;

  return {
    async publish(bridge, { identity, port, bind }) {
      const normalizedBind = normalizeBind(bind);
      const publishPromise = bridge.publish({
        username: identity.username,
        pincode: identity.pincode,
        setupID: identity.setupId,
        category: HAP_CATEGORIES.BRIDGE,
        port,
        bind: normalizedBind,
        advertiser: HAP_ADVERTISER_CIAO,
        addIdentifyingMaterial: false,
      });

      const tcpServer = extractTcpServer(bridge);
      let cancelListenWait = (): void => {};
      let listenReady: Promise<void>;

      if (tcpServer && !tcpServer.listening) {
        listenReady = new Promise<void>((resolve, reject) => {
          let settled = false;
          const cleanup = (): void => {
            clearTimeout(timer);
            tcpServer.removeListener('listening', onListening);
            tcpServer.removeListener('error', onError);
          };
          const onListening = (): void => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
          };
          const onError = (err: Error): void => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
          };
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(`HomeKit bridge TCP listener timed out after ${listenTimeoutMs}ms`));
          }, listenTimeoutMs);
          timer.unref();
          cancelListenWait = () => {
            if (settled) return;
            settled = true;
            cleanup();
          };
          tcpServer.once('listening', onListening);
          tcpServer.once('error', onError);
        });
        // Prevent unhandled rejection if `publishPromise` throws before `listenReady` is awaited.
        listenReady.catch(() => {});
      } else {
        listenReady = Promise.resolve();
      }

      try {
        await publishPromise;
        await listenReady;
      } catch (err) {
        cancelListenWait();
        await closeBridgeTransport(bridge);
        throw err;
      }

      if (tcpServer) {
        tcpServer.on('error', (err) => {
          log.error('Apple Home bridge TCP server error', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }
    },
    async unpublish(bridge) {
      await closeBridgeTransport(bridge);
    },
    accessoryInfo(bridge) {
      return bridge._accessoryInfo ?? null;
    },
    updateAdvertisement(bridge) {
      bridge._advertiser?.updateAdvertisement();
    },
    refreshConfiguration(bridge) {
      if (!bridge._identifierCache || !bridge._accessoryInfo) return;
      bridge._assignIDs(bridge._identifierCache);
      const internal = (
        bridge as unknown as { internalHAPRepresentation(assignIds?: boolean): unknown }
      ).internalHAPRepresentation(false);
      if (bridge._accessoryInfo.checkForCurrentConfigurationNumberIncrement(internal as never)) {
        bridge._advertiser?.updateAdvertisement();
      }
    },
  };
}

export interface MemoryTransportTxt {
  'c#': number;
  ff: number;
  id: string;
  md: string;
  pv: string;
  's#': number;
  sf: number;
  ci: number;
  sh: string;
}

export interface MemoryHomeKitTransport extends HomeKitBridgeTransport {
  readonly published: boolean;
  readonly port: number | null;
  readonly bind: string | string[] | undefined;
  readonly publishCount: number;
  readonly unpublishCount: number;
  readonly advertisementUpdates: number;
  readonly lastTxt: MemoryTransportTxt | null;
  /** Simulates an Apple Home controller completing Pair-Setup against this bridge. */
  simulatePair(bridge: Bridge, controllerId: string, publicKey: Buffer, isAdmin?: boolean): void;
}

function buildHapTxt(info: AccessoryInfo): MemoryTransportTxt {
  const setupHash = createHash('sha512')
    .update(info.setupID + info.username.toUpperCase())
    .digest()
    .subarray(0, 4)
    .toString('base64');
  return {
    'c#': info.getConfigVersion(),
    ff: 0,
    id: info.username,
    md: info.model,
    pv: '1.1',
    's#': 1,
    sf: info.paired() ? 0 : 1,
    ci: info.category,
    sh: setupHash,
  };
}

/**
 * Zero-network transport for tests: runs `hap-nodejs`'s real `AccessoryInfo`, `IdentifierCache`,
 * `_assignIDs`, config-version hashing and TXT calculation through `HAPStorage` without opening any
 * TCP or UDP sockets.
 */
export function createMemoryTransport(): MemoryHomeKitTransport {
  let published = false;
  let boundPort: number | null = null;
  let boundInterfaces: string | string[] | undefined;
  let publishCount = 0;
  let unpublishCount = 0;
  let advertisementUpdates = 0;
  let lastTxt: MemoryTransportTxt | null = null;

  const ensureProtocolInfo = (bridge: Bridge): void => {
    let proto = bridge.getService(Service.ProtocolInformation);
    if (!proto) {
      proto = bridge.addService(Service.ProtocolInformation);
    }
    proto.setCharacteristic(Characteristic.Version, '1.1.0');
  };

  const syncConfig = (bridge: Bridge, checkFirmware: boolean): void => {
    if (!bridge._identifierCache || !bridge._accessoryInfo) return;
    bridge._assignIDs(bridge._identifierCache);
    const internal = (
      bridge as unknown as { internalHAPRepresentation(assignIds?: boolean): unknown }
    ).internalHAPRepresentation(false);
    const changed = bridge._accessoryInfo.checkForCurrentConfigurationNumberIncrement(
      internal as never,
      checkFirmware,
    );
    if (changed || !lastTxt) {
      lastTxt = buildHapTxt(bridge._accessoryInfo);
      advertisementUpdates += 1;
    }
  };

  return {
    get published() {
      return published;
    },
    get port() {
      return boundPort;
    },
    get bind() {
      return boundInterfaces;
    },
    get publishCount() {
      return publishCount;
    },
    get unpublishCount() {
      return unpublishCount;
    },
    get advertisementUpdates() {
      return advertisementUpdates;
    },
    get lastTxt() {
      return lastTxt;
    },
    async publish(bridge, { identity, port, bind }) {
      ensureProtocolInfo(bridge);
      let info = AccessoryInfo.load(identity.username);
      if (!info) {
        info = AccessoryInfo.create(identity.username);
      }
      info.setupID = identity.setupId;
      info.displayName = bridge.displayName;
      info.model = String(
        bridge.getService(Service.AccessoryInformation)?.getCharacteristic(Characteristic.Model).value ??
          'Whombat House Bridge',
      );
      info.category = HAP_CATEGORIES.BRIDGE;
      info.pincode = identity.pincode;
      info.save();

      let idCache = IdentifierCache.load(identity.username);
      if (!idCache) {
        idCache = new IdentifierCache(identity.username);
      }

      bridge._accessoryInfo = info;
      bridge._setupID = identity.setupId;
      bridge._setupURI = undefined;
      bridge._identifierCache = idCache;
      if (bridge.bridgedAccessories.length === 0) {
        bridge.disableUnusedIDPurge();
      }
      syncConfig(bridge, true);

      published = true;
      boundPort = port;
      boundInterfaces = bind;
      publishCount += 1;
      lastTxt = buildHapTxt(info);
    },
    async unpublish(bridge) {
      if (!published) return;
      published = false;
      boundPort = null;
      unpublishCount += 1;
      bridge._setupURI = undefined;
    },
    accessoryInfo(bridge) {
      return bridge._accessoryInfo ?? null;
    },
    updateAdvertisement(bridge) {
      if (!bridge._accessoryInfo) return;
      lastTxt = buildHapTxt(bridge._accessoryInfo);
      advertisementUpdates += 1;
    },
    refreshConfiguration(bridge) {
      if (!published) return;
      syncConfig(bridge, false);
    },
    simulatePair(bridge, controllerId, publicKey, isAdmin = true) {
      const info = bridge._accessoryInfo;
      if (!info) throw new Error('Bridge must be started before simulating pairing');
      info.addPairedClient(controllerId, publicKey, isAdmin ? HAP_PERMISSION.ADMIN : HAP_PERMISSION.USER);
      info.save();
      lastTxt = buildHapTxt(info);
      advertisementUpdates += 1;
      bridge.emit('paired');
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Bridge factory
// ---------------------------------------------------------------------------------------------------------------

export function createHomeKitBridge(options: HomeKitBridgeOptions): HomeKitBridge {
  validatePort(options.port);
  const log = options.log ?? NOOP_LOG;
  let bind: string | string[] | undefined = options.transport ? options.bind : normalizeBind(options.bind);
  const transport = options.transport ?? createHapNetworkTransport({ log });

  let house: HomeKitHouseSnapshot = options.initialHouse;
  let exposure: HomeKitExposureConfig = options.exposure ?? EMPTY_HOMEKIT_EXPOSURE;
  let bridgeName = formatBridgeName(options.bridgeName ?? house.houseName);

  let identity: HomeKitIdentity = loadOrCreateIdentity(options.storage);
  registerBridgeStorage(identity.username, options.storage);

  let bridge: Bridge = createBridgeAccessory(bridgeName, identity);
  const handles = new Map<HouseDeviceId, BridgedDeviceHandle>();

  let running = false;
  let unsubscribeEvents: (() => void) | null = null;
  let asyncLoopStop: (() => void) | null = null;

  interface AsyncStreamState {
    iterator: AsyncIterator<HomeKitHouseEvent>;
    pending: Promise<IteratorResult<HomeKitHouseEvent>> | null;
    owned: boolean;
    ended: boolean;
  }
  let sharedAsyncStream: AsyncStreamState | null = null;

  const onConfigurationChange = (): void => {
    if (running) {
      transport.refreshConfiguration(bridge);
    }
  };

  // Serialize lifecycle operations (start, stop, rebind, unpair, reset) so they never overlap or race.
  let lifecycleTail: Promise<void> = Promise.resolve();
  const runLifecycle = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = lifecycleTail.then(fn, fn);
    lifecycleTail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const roomMap = (): Map<string, HouseRoom> => new Map(house.rooms.map((r) => [r.id, r]));

  const removeBridged = (deviceId: HouseDeviceId, handle: BridgedDeviceHandle): void => {
    bridge.removeBridgedAccessory(handle.accessory, true);
    unlinkAccessoryControllerStorage(bridge, handle.accessory);
    handles.delete(deviceId);
  };

  const reconcile = (): void => {
    const rooms = roomMap();
    const snapshotById = new Map<HouseDeviceId, HouseDevice>(house.devices.map((d) => [d.id, d]));
    let structureChanged = false;

    // Step 1: Process already-bridged devices first so they keep their slots and AIDs under the 149-accessory cap.
    // A device missing from a partial snapshot while still picked stays bridged and is marked unavailable.
    for (const [deviceId, handle] of [...handles.entries()]) {
      if (!isDevicePickedInExposure(deviceId, exposure)) {
        removeBridged(deviceId, handle);
        structureChanged = true;
        continue;
      }

      const dev = snapshotById.get(deviceId);
      if (!dev) {
        handle.markUnavailable();
        continue;
      }

      if (!isDeviceEligible(dev, exposure)) {
        removeBridged(deviceId, handle);
        structureChanged = true;
        continue;
      }

      const roomName = dev.roomId ? (rooms.get(dev.roomId)?.name ?? null) : null;
      const sig = computeDeviceSignature(dev, roomName, house.temperatureUnit, house.climateLimits, exposure);
      if (!sig) {
        removeBridged(deviceId, handle);
        structureChanged = true;
        continue;
      }

      if (sig === handle.signature) {
        handle.updateContext({
          device: dev,
          roomName,
          houseTempUnit: house.temperatureUnit,
          houseClimateLimits: house.climateLimits,
          exposure,
        });
        continue;
      }

      // Structural change: remove old accessory, unlink its ControllerStorage, and rebuild in its slot.
      removeBridged(deviceId, handle);
      const rebuilt = buildBridgedDevice({
        device: dev,
        roomName,
        houseTempUnit: house.temperatureUnit,
        houseClimateLimits: house.climateLimits,
        exposure,
        act: options.act,
        onConfigurationChange,
      });
      if (rebuilt) {
        bridge.addBridgedAccessory(rebuilt.accessory, true);
        handles.set(deviceId, rebuilt);
      }
      structureChanged = true;
    }

    // Step 2: Add newly eligible devices until the HomeKit 149-accessory bridge limit is reached.
    let cappedCount = 0;
    for (const dev of house.devices) {
      if (handles.has(dev.id)) continue;
      if (!isDeviceEligible(dev, exposure)) continue;

      const roomName = dev.roomId ? (rooms.get(dev.roomId)?.name ?? null) : null;
      const sig = computeDeviceSignature(dev, roomName, house.temperatureUnit, house.climateLimits, exposure);
      if (!sig) continue;

      if (handles.size >= HOMEKIT_MAX_BRIDGED_ACCESSORIES) {
        cappedCount += 1;
        continue;
      }

      const created = buildBridgedDevice({
        device: dev,
        roomName,
        houseTempUnit: house.temperatureUnit,
        houseClimateLimits: house.climateLimits,
        exposure,
        act: options.act,
        onConfigurationChange,
      });
      if (!created) continue;
      bridge.addBridgedAccessory(created.accessory, true);
      handles.set(dev.id, created);
      structureChanged = true;
    }

    if (cappedCount > 0) {
      log.warn('Apple Home bridge capped exposed devices at HomeKit bridge limit', {
        limit: HOMEKIT_MAX_BRIDGED_ACCESSORIES,
        omitted: cappedCount,
      });
    }

    if (structureChanged && running) {
      transport.refreshConfiguration(bridge);
    }
  };

  // Reconcile initial accessories before first publish so IDs are assigned on startup.
  reconcile();

  const updateLocalCapabilityState = (
    deviceId: HouseDeviceId,
    capabilityId: HouseDevice['capabilities'][number]['id'],
    state: HouseDevice['capabilities'][number]['state'],
  ): void => {
    const devIdx = house.devices.findIndex((d) => d.id === deviceId);
    if (devIdx < 0) return;
    const dev = house.devices[devIdx];
    if (!dev) return;
    const capIdx = dev.capabilities.findIndex((c) => c.id === capabilityId);
    if (capIdx < 0) return;
    const nextCaps = dev.capabilities.map((c, idx) =>
      idx === capIdx ? { ...c, available: state.available, state: { ...state } } : c,
    );
    const nextDevices = house.devices.map((d, idx) =>
      idx === devIdx
        ? {
            ...d,
            available: nextCaps.some((c) => c.available),
            stale: nextCaps.length > 0 && nextCaps.every((c) => c.state.stale),
            capabilities: nextCaps,
          }
        : d,
    );
    house = { ...house, devices: nextDevices };
  };

  const applyState = (
    deviceId: HouseDeviceId,
    capabilityId: HouseDevice['capabilities'][number]['id'],
    state: HouseDevice['capabilities'][number]['state'],
  ): void => {
    updateLocalCapabilityState(deviceId, capabilityId, state);
    handles.get(deviceId)?.applyState(capabilityId, state);
  };

  const handleEvent = (event: HomeKitHouseEvent): void => {
    try {
      switch (event.kind) {
        case 'state':
          applyState(event.deviceId, event.capabilityId, event.state);
          break;
        case 'snapshot': {
          const prevHouse = house;
          const prevName = bridgeName;
          if (
            !event.snapshot ||
            !Array.isArray(event.snapshot.devices) ||
            !Array.isArray(event.snapshot.rooms)
          ) {
            throw new TypeError('Invalid house snapshot event');
          }
          house = event.snapshot;
          if (!options.bridgeName) {
            bridgeName = formatBridgeName(house.houseName);
          }
          try {
            reconcile();
          } catch (err) {
            house = prevHouse;
            bridgeName = prevName;
            throw err;
          }
          break;
        }
      }
    } catch (err) {
      log.error('Apple Home bridge failed to handle house event', {
        kind: (event as { kind?: unknown } | null)?.kind ?? 'unknown',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const STOP_SENTINEL = Symbol('stop');

  const markAllUnavailable = (): void => {
    house = {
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
    for (const handle of handles.values()) {
      handle.markUnavailable();
    }
  };

  const pumpAsyncStream = (state: AsyncStreamState): void => {
    let stopped = false;
    let triggerStop: (() => void) | null = null;
    const stopPromise = new Promise<typeof STOP_SENTINEL>((resolve) => {
      triggerStop = () => resolve(STOP_SENTINEL);
    });

    asyncLoopStop = () => {
      if (stopped) return;
      stopped = true;
      triggerStop?.();
      if (state.owned) {
        state.ended = true;
        void Promise.resolve(state.iterator.return?.()).catch(() => {});
      }
    };

    void (async () => {
      try {
        while (!stopped) {
          if (!state.pending) {
            const nextPromise = state.iterator.next();
            // Avoid unhandled rejection if the stream errors while paused between stop() and start().
            nextPromise.catch(() => {});
            state.pending = nextPromise;
          }
          const outcome = await Promise.race([state.pending, stopPromise]);
          if (outcome === STOP_SENTINEL || stopped) {
            // Keep `state.pending` parked for unowned iterables so the next start() resumes seamlessly.
            return;
          }
          state.pending = null;
          if (outcome.done) {
            state.ended = true;
            markAllUnavailable();
            log.warn('Apple Home bridge event stream ended; marking bridged devices unavailable');
            return;
          }
          handleEvent(outcome.value);
        }
      } catch (err) {
        state.pending = null;
        state.ended = true;
        if (!stopped) {
          markAllUnavailable();
          log.error('Apple Home bridge event stream failed; marking bridged devices unavailable', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
  };

  const startEventConsumer = (): void => {
    if (!options.events) return;
    if (typeof options.events === 'function') {
      const stream = options.events();
      if (isPushStream(stream)) {
        unsubscribeEvents = stream.subscribe(handleEvent);
        return;
      }
      pumpAsyncStream({
        iterator: stream[Symbol.asyncIterator](),
        pending: null,
        owned: true,
        ended: false,
      });
      return;
    }

    if (isPushStream(options.events)) {
      unsubscribeEvents = options.events.subscribe(handleEvent);
      return;
    }

    if (!sharedAsyncStream || sharedAsyncStream.ended) {
      sharedAsyncStream = {
        iterator: options.events[Symbol.asyncIterator](),
        pending: null,
        owned: false,
        ended: false,
      };
    }
    pumpAsyncStream(sharedAsyncStream);
  };

  const stopEventConsumer = (): void => {
    if (unsubscribeEvents) {
      unsubscribeEvents();
      unsubscribeEvents = null;
    }
    if (asyncLoopStop) {
      asyncLoopStop();
      asyncLoopStop = null;
    }
  };

  const currentAccessoryInfo = (): AccessoryInfo | null => {
    const live = transport.accessoryInfo(bridge);
    if (live) return live;
    registerBridgeStorage(identity.username, options.storage);
    return AccessoryInfo.load(identity.username);
  };

  const readPairingInfo = (): HomeKitPairingInfo => {
    const info = currentAccessoryInfo();
    const controllers = listControllers(info);
    return {
      username: identity.username,
      pincode: identity.pincode,
      setupId: identity.setupId,
      setupUri: computeSetupUri(identity.pincode, identity.setupId, HAP_CATEGORIES.BRIDGE),
      paired: controllers.length > 0,
      pairedControllers: controllers,
      port: options.port,
    };
  };

  return {
    start() {
      return runLifecycle(async () => {
        if (running) return readPairingInfo();
        registerBridgeStorage(identity.username, options.storage);
        try {
          await transport.publish(bridge, { identity, port: options.port, bind });
        } catch (err) {
          unregisterBridgeStorage(identity.username, options.storage);
          throw err;
        }
        running = true;
        startEventConsumer();
        log.info('Apple Home bridge started', {
          username: identity.username,
          port: options.port,
          exposed: handles.size,
        });
        return readPairingInfo();
      });
    },

    stop() {
      return runLifecycle(async () => {
        stopEventConsumer();
        if (running) {
          await transport.unpublish(bridge);
          running = false;
          log.info('Apple Home bridge stopped', { username: identity.username });
        }
        unregisterBridgeStorage(identity.username, options.storage);
      });
    },

    rebind(nextBind) {
      return runLifecycle(async () => {
        const validatedBind = normalizeBind(nextBind);
        const prevBind = bind;
        bind = validatedBind;
        if (!running) return;
        registerBridgeStorage(identity.username, options.storage);
        await transport.unpublish(bridge);
        running = false;
        try {
          await transport.publish(bridge, { identity, port: options.port, bind });
          running = true;
          log.info('Apple Home bridge rebound', { username: identity.username, port: options.port });
        } catch (err) {
          bind = prevBind;
          stopEventConsumer();
          unregisterBridgeStorage(identity.username, options.storage);
          throw err;
        }
      });
    },

    updateHouse(snapshot) {
      house = snapshot;
      if (!options.bridgeName) {
        bridgeName = formatBridgeName(house.houseName);
      }
      reconcile();
    },

    applyStateChange(deviceId, capabilityId, state) {
      applyState(deviceId, capabilityId, state);
    },

    updateExposure(nextExposure) {
      exposure = nextExposure;
      reconcile();
    },

    pairingInfo() {
      return readPairingInfo();
    },

    unpair(controllerId) {
      return runLifecycle(async () => {
        registerBridgeStorage(identity.username, options.storage);
        const info = currentAccessoryInfo();
        if (info) {
          removeControllersFromInfo(info, controllerId);
        }
        if (running) {
          // Bounce the listener so revoked controllers' open encrypted HAP sessions drop at once
          // and mDNS updates the unpaired status flag cleanly.
          await transport.unpublish(bridge);
          running = false;
          try {
            await transport.publish(bridge, { identity, port: options.port, bind });
            running = true;
          } catch (err) {
            stopEventConsumer();
            unregisterBridgeStorage(identity.username, options.storage);
            throw err;
          }
        }
        return readPairingInfo();
      });
    },

    reset() {
      return runLifecycle(async () => {
        const wasRunning = running;
        stopEventConsumer();
        if (running) {
          await transport.unpublish(bridge);
          running = false;
        }

        unregisterBridgeStorage(identity.username, options.storage);
        clearBridgeStorage(options.storage);

        handles.clear();
        identity = loadOrCreateIdentity(options.storage);
        registerBridgeStorage(identity.username, options.storage);
        bridge = createBridgeAccessory(bridgeName, identity);
        reconcile();

        if (wasRunning) {
          try {
            await transport.publish(bridge, { identity, port: options.port, bind });
          } catch (err) {
            unregisterBridgeStorage(identity.username, options.storage);
            throw err;
          }
          running = true;
          startEventConsumer();
        }
        log.info('Apple Home bridge reset', { username: identity.username });
        return readPairingInfo();
      });
    },

    exposedDeviceIds() {
      return [...handles.keys()];
    },

    bridgedAccessory(deviceId) {
      return handles.get(deviceId)?.accessory;
    },

    hapBridge() {
      return bridge;
    },
  };
}
