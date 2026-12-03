// Whombat's Apple Home bridge runtime, plus production (TCP + ciao mDNS) and zero-network test transports.
import { createHash } from 'node:crypto';
import type { HouseDevice, HouseDeviceId, HouseRoom } from '@whombat/core';
import { AccessoryInfo, Bridge, Characteristic, Service, uuid } from 'hap-nodejs';
import { IdentifierCache } from 'hap-nodejs/dist/lib/model/IdentifierCache.js';
import { type BridgedDeviceHandle, buildBridgedDevice, computeDeviceSignature } from './accessory.js';
import { formatBridgeName } from './convert.js';
import { isDeviceEligible } from './policy.js';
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

function validatePort(port: number): void {
  if (!Number.isInteger(port) || (port !== 0 && (port < 1024 || port > 65535))) {
    throw new RangeError(`HomeKit bridge port must be 0 or in 1024..65535 (got ${String(port)})`);
  }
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

/**
 * Production transport backed by `hap-nodejs`'s TCP HAPServer and `ciao` mDNS advertiser.
 * Advertises `_hap._tcp` on the home network interfaces provided in `bind`.
 */
export function createHapNetworkTransport(): HomeKitBridgeTransport {
  return {
    async publish(bridge, { identity, port, bind }) {
      await bridge.publish({
        username: identity.username,
        pincode: identity.pincode,
        setupID: identity.setupId,
        category: HAP_CATEGORIES.BRIDGE,
        port,
        ...(bind !== undefined ? { bind } : {}),
        advertiser: HAP_ADVERTISER_CIAO,
        addIdentifyingMaterial: false,
      });
    },
    async unpublish(bridge) {
      await bridge.unpublish();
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
  const transport = options.transport ?? createHapNetworkTransport();

  let house: HomeKitHouseSnapshot = options.initialHouse;
  let exposure: HomeKitExposureConfig = options.exposure ?? EMPTY_HOMEKIT_EXPOSURE;
  let bind = options.bind;
  let bridgeName = formatBridgeName(options.bridgeName ?? house.houseName);

  let identity: HomeKitIdentity = loadOrCreateIdentity(options.storage);
  registerBridgeStorage(identity.username, options.storage);

  let bridge: Bridge = createBridgeAccessory(bridgeName, identity);
  const handles = new Map<HouseDeviceId, BridgedDeviceHandle>();

  let running = false;
  let unsubscribeEvents: (() => void) | null = null;
  let asyncLoopStop: (() => void) | null = null;

  const roomMap = (): Map<string, HouseRoom> => new Map(house.rooms.map((r) => [r.id, r]));

  const reconcile = (): void => {
    const rooms = roomMap();
    const eligibleDevices: HouseDevice[] = [];
    for (const dev of house.devices) {
      if (isDeviceEligible(dev, exposure)) {
        eligibleDevices.push(dev);
      }
    }

    const desired = new Map<HouseDeviceId, { device: HouseDevice; roomName: string | null; sig: string }>();
    let cappedCount = 0;

    for (const device of eligibleDevices) {
      const roomName = device.roomId ? (rooms.get(device.roomId)?.name ?? null) : null;
      const sig = computeDeviceSignature(
        device,
        roomName,
        house.temperatureUnit,
        house.climateLimits,
        exposure,
      );
      if (!sig) continue;
      if (desired.size >= HOMEKIT_MAX_BRIDGED_ACCESSORIES) {
        cappedCount += 1;
        continue;
      }
      desired.set(device.id, { device, roomName, sig });
    }

    if (cappedCount > 0) {
      log.warn('Apple Home bridge capped exposed devices at HomeKit bridge limit', {
        limit: HOMEKIT_MAX_BRIDGED_ACCESSORIES,
        omitted: cappedCount,
      });
    }

    let structureChanged = false;

    // Remove accessories no longer exposed or whose structure changed.
    for (const [deviceId, handle] of [...handles.entries()]) {
      const next = desired.get(deviceId);
      if (!next || next.sig !== handle.signature) {
        bridge.removeBridgedAccessory(handle.accessory, true);
        handles.delete(deviceId);
        structureChanged = true;
      }
    }

    // Update unchanged accessories in place; build and add new/rebuilt ones.
    for (const [deviceId, entry] of desired.entries()) {
      const existing = handles.get(deviceId);
      if (existing) {
        existing.updateContext({
          device: entry.device,
          roomName: entry.roomName,
          houseTempUnit: house.temperatureUnit,
          houseClimateLimits: house.climateLimits,
          exposure,
        });
        continue;
      }
      const created = buildBridgedDevice({
        device: entry.device,
        roomName: entry.roomName,
        houseTempUnit: house.temperatureUnit,
        houseClimateLimits: house.climateLimits,
        exposure,
        act: options.act,
      });
      if (!created) continue;
      bridge.addBridgedAccessory(created.accessory, true);
      handles.set(deviceId, created);
      structureChanged = true;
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
            stale: nextCaps.every((c) => c.state.stale),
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
    switch (event.kind) {
      case 'state':
        applyState(event.deviceId, event.capabilityId, event.state);
        break;
      case 'button':
        handles.get(event.deviceId)?.emitButton(event.capabilityId, event.press, event.at);
        break;
      case 'snapshot':
        house = event.snapshot;
        reconcile();
        break;
    }
  };

  const startEventConsumer = (): void => {
    if (!options.events) return;
    if (isPushStream(options.events)) {
      unsubscribeEvents = options.events.subscribe(handleEvent);
      return;
    }

    const iterable = options.events;
    let cancelled = false;
    const iterator = iterable[Symbol.asyncIterator]();
    asyncLoopStop = () => {
      cancelled = true;
      void iterator.return?.();
    };

    void (async () => {
      try {
        while (!cancelled) {
          const next = await iterator.next();
          if (next.done || cancelled) break;
          handleEvent(next.value);
        }
      } catch (err) {
        if (!cancelled) {
          log.error('Apple Home bridge event stream failed', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    })();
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
    async start() {
      registerBridgeStorage(identity.username, options.storage);
      if (!running) {
        await transport.publish(bridge, { identity, port: options.port, bind });
        running = true;
        startEventConsumer();
        log.info('Apple Home bridge started', {
          username: identity.username,
          port: options.port,
          exposed: handles.size,
        });
      }
      return readPairingInfo();
    },

    async stop() {
      stopEventConsumer();
      if (running) {
        await transport.unpublish(bridge);
        running = false;
        log.info('Apple Home bridge stopped', { username: identity.username });
      }
      unregisterBridgeStorage(identity.username, options.storage);
    },

    async rebind(nextBind) {
      bind = nextBind;
      if (!running) return;
      registerBridgeStorage(identity.username, options.storage);
      await transport.unpublish(bridge);
      await transport.publish(bridge, { identity, port: options.port, bind });
      log.info('Apple Home bridge rebound', { username: identity.username, port: options.port });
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

    emitButtonEvent(deviceId, capabilityId, press, at) {
      handles.get(deviceId)?.emitButton(capabilityId, press, at);
    },

    updateExposure(nextExposure) {
      exposure = nextExposure;
      reconcile();
    },

    pairingInfo() {
      return readPairingInfo();
    },

    async unpair(controllerId) {
      registerBridgeStorage(identity.username, options.storage);
      const info = currentAccessoryInfo();
      if (info) {
        removeControllersFromInfo(info, controllerId);
      }
      if (running) {
        // Bounce the listener so revoked controllers' open encrypted HAP sessions drop at once
        // and mDNS updates the unpaired status flag cleanly.
        await transport.unpublish(bridge);
        await transport.publish(bridge, { identity, port: options.port, bind });
      }
      return readPairingInfo();
    },

    async reset() {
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
        await transport.publish(bridge, { identity, port: options.port, bind });
        running = true;
        startEventConsumer();
      }
      log.info('Apple Home bridge reset', { username: identity.username });
      return readPairingInfo();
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
