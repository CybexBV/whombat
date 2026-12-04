import './bootstrap.js';
import {
  ControllerBehavior,
  Crypto,
  DeviceNotDiscoveredError,
  Entropy,
  Environment,
  Filesystem,
  Logger,
  Network,
  NoResponseTimeoutError,
  Seconds,
  StandardCrypto,
  StorageError,
  StorageService,
  type UdpSocket,
  type UdpSocketOptions,
} from '@matter/main';
import {
  CommissioningTimeoutError,
  DeviceAlreadyCommissionedToThisFabricError,
  DeviceAttestationCheck,
  DeviceAttestationError,
  FabricAuthority,
  FabricTableFullError,
  PasscodeMismatchError,
  PeerUnreachableError,
  SessionClosedError,
} from '@matter/main/protocol';
import {
  CommissioningFlowType,
  DiscoveryCapabilitiesSchema,
  ManualPairingCodeCodec,
  QrPairingCodeCodec,
  Status,
  StatusResponseError,
  VendorId,
} from '@matter/main/types';
import { config as matterNodeConfig } from '@matter/nodejs/config';
import { houseSetupTurnLimitMs } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { NativeActionRequest } from '../integration.js';
import { actionRequest, createMemoryStore, fakeContext, recordEvents } from '../testing.js';
import {
  classifyActionError,
  MAX_MATTER_READINGS_PER_DEVICE,
  type MatterEndpointSnapshot,
  type MatterNodeSnapshot,
  type MatterOperation,
  mapNodeToDevices,
} from './clusters.js';
import {
  kelvinToMireds,
  matterHueSatToRgb,
  matterXyToRgb,
  miredsToKelvin,
  rgbToMatterHueSat,
  rgbToMatterXy,
} from './color.js';
import {
  createControllerServer,
  createMatterJsBackend,
  DEFAULT_FABRIC_LABEL,
  MATTER_CONFIG_VERSION,
  MATTER_CONTROLLER_PORT,
  MATTER_MDNS_PORT,
  type MatterConfig,
  MatterConfigSchema,
  type MatterControllerBackend,
  type MatterDecommissionOutcome,
  type MatterExecuteOptions,
  MatterFabricMismatchError,
  type MatterInitialCommissionInput,
  type MatterInitialCommissionOutcome,
  type MatterPeerCommissionInput,
  type MatterPeerCommissionOutcome,
  type MatterPeerRecord,
  type MatterRuntimeCallbacks,
  type MatterRuntimeSession,
  SEALED_CONFIG_DEBOUNCE_MS,
  verifyLoadedFabricId,
} from './controller.js';
import {
  createMatterIntegration,
  DOOR_ACTION_DEADLINE_MS,
  MATTER_TEXT_KEYS,
  MAX_EPOCH_EVENT_AGE_MS,
  matter,
} from './index.js';
import { attachMatterLogger } from './logging.js';
import { classifyCommissionError, isLikelyThreadTarget, parseMatterPairingCode } from './pairing.js';
import {
  classifyMatterStorageContext,
  classifyMatterStorageEntry,
  MATTER_STORE_COALESCE_MS,
  MAX_FABRIC_STORAGE_BYTES,
  MAX_FABRIC_STORAGE_PAIRING_HEADROOM_BYTES,
  WhombatMatterStorageDriver,
} from './storage.js';

// ---------------------------------------------------------------------------------------------------------------
// Recorded Matter node fixtures (made-up devices + RFC 5737 / RFC 3849 / ULA example addresses)
// ---------------------------------------------------------------------------------------------------------------

function makeRootEndpoint(overrides: Record<string, unknown> = {}): MatterEndpointSnapshot {
  return {
    number: 0,
    deviceTypes: [0x0016],
    clusters: {
      basicInformation: {
        id: 'basicInformation',
        features: {},
        attributes: {
          vendorName: 'Example Lighting',
          vendorId: 0xfff1,
          productName: 'Warm Bulb Pro',
          productId: 0x8001,
          nodeLabel: 'Desk Lamp',
          serialNumber: 'EX-LAMP-001',
          uniqueId: 'uid-lamp-001',
          reachable: true,
          ...overrides,
        },
      },
    },
  };
}

function makeSamplePeer(overrides: Partial<MatterPeerRecord> = {}): MatterPeerRecord {
  return {
    nodeId: '2',
    uniqueKey: 'matter:65521:32769:uid:uid-lamp-001',
    deviceName: 'Desk Lamp',
    vendorName: 'Example Lighting',
    productName: 'Warm Bulb Pro',
    serialNumber: 'EX-LAMP-001',
    uniqueId: 'uid-lamp-001',
    vendorId: 0xfff1,
    productId: 0x8001,
    foundKey: 'matter:ri:LAMP0001',
    ...overrides,
  };
}

function makeSampleConfig(overrides: Partial<MatterConfig> = {}): MatterConfig {
  return {
    controllerId: 'matter-test-01',
    adminFabricLabel: DEFAULT_FABRIC_LABEL,
    controllerPort: MATTER_CONTROLLER_PORT,
    fabricId: '1234567890',
    adminNodeId: '1',
    peers: [makeSamplePeer()],
    fabricStorage: {
      certificates: { rootCertId: '"0"' },
      fabrics: { fabricId: '{"__object__":"BigInt","value":"1234567890"}' },
      'nodes.peer1.endpoints.0.commissioning': { peerAddress: '{"fabricIndex":1,"nodeId":2}' },
    },
    ...overrides,
  };
}

interface FakeBackendHarness {
  backend: MatterControllerBackend;
  initialCommissionCalls: MatterInitialCommissionInput[];
  peerCommissionCalls: MatterPeerCommissionInput[];
  decommissionCalls: { nodeId: string; signal: AbortSignal }[];
  removeAllCalls: { config: MatterConfig; signal: AbortSignal }[];
  executedOps: { nodeId: string; operation: MatterOperation; options?: MatterExecuteOptions }[];
  reconnectCalls: string[];
  closedCount: number;
  setInitialCommissionBehavior(
    fn: (input: MatterInitialCommissionInput) => Promise<MatterInitialCommissionOutcome>,
  ): void;
  setPeerCommissionBehavior(
    fn: (
      input: MatterPeerCommissionInput,
      callbacks: MatterRuntimeCallbacks | null,
    ) => Promise<MatterPeerCommissionOutcome>,
  ): void;
  setDecommissionBehavior(
    fn: (nodeId: string, signal: AbortSignal) => Promise<MatterDecommissionOutcome>,
  ): void;
  setExecuteBehavior(
    fn: (nodeId: string, op: MatterOperation, options?: MatterExecuteOptions) => Promise<void>,
  ): void;
  setReconnectBehavior(fn: (nodeId: string) => Promise<void>): void;
  setSessionFabricId(fabricId: string | null): void;
  setStartError(err: Error | null): void;
  setInitialSnapshots(snaps: MatterNodeSnapshot[]): void;
  pushSnapshot(snap: MatterNodeSnapshot): void;
  pushConnection(nodeId: string, connected: boolean): void;
  pushEvent(ev: Parameters<MatterRuntimeCallbacks['onClusterEvent']>[0]): void;
  pushFabricStorageChange(fabricStorage: MatterConfig['fabricStorage']): void;
  /** Queues a sealed storage change buffered in the controller (flushed on `close()` or failed op). */
  queueControllerSealedChange(fabricStorage: MatterConfig['fabricStorage']): void;
}

function createFakeBackend(initialSnapshots: MatterNodeSnapshot[] = []): FakeBackendHarness {
  let snapshots = initialSnapshots;
  let callbacks: MatterRuntimeCallbacks | null = null;
  let sessionFabricId: string | null = '1234567890';
  let startError: Error | null = null;
  let liveFabricStorage: MatterConfig['fabricStorage'] = {};
  let pendingControllerSealedFlush = false;

  let initialCommissionFn: (input: MatterInitialCommissionInput) => Promise<MatterInitialCommissionOutcome> =
    async (input) => {
      const peer = makeSamplePeer({ foundKey: input.foundKey ?? 'matter:ri:LAMP0001' });
      return {
        config: makeSampleConfig({ controllerId: input.controllerId, peers: [peer] }),
        peer,
        snapshot: snapshots[0] ?? { nodeId: '2', connected: true, endpoints: [makeRootEndpoint()] },
      };
    };

  let peerCommissionFn: (
    input: MatterPeerCommissionInput,
    cb: MatterRuntimeCallbacks | null,
  ) => Promise<MatterPeerCommissionOutcome> = async (input, cb) => {
    // Simulate matter.js writing several sealed keys during pairing before returning the final storage.
    cb?.onFabricStorageChange?.({ ...makeSampleConfig().fabricStorage, 'root.controller': { a: '1' } });
    cb?.onFabricStorageChange?.({ ...makeSampleConfig().fabricStorage, 'root.controller': { a: '2' } });
    cb?.onFabricStorageChange?.({ ...makeSampleConfig().fabricStorage, 'root.controller': { a: '3' } });

    const peer = makeSamplePeer({
      nodeId: '3',
      uniqueKey: 'matter:65521:32770:uid:uid-plug-002',
      deviceName: 'Kitchen Plug',
      productName: 'Smart Plug',
      serialNumber: 'EX-PLUG-002',
      uniqueId: 'uid-plug-002',
      productId: 0x8002,
      foundKey: input.foundKey ?? 'matter:ri:PLUG0002',
    });
    const snap: MatterNodeSnapshot = {
      nodeId: '3',
      connected: true,
      endpoints: [
        makeRootEndpoint({
          nodeLabel: 'Kitchen Plug',
          productName: 'Smart Plug',
          productId: 0x8002,
          serialNumber: 'EX-PLUG-002',
          uniqueId: 'uid-plug-002',
        }),
        {
          number: 1,
          deviceTypes: [0x010a],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: true } } },
        },
      ],
    };
    return {
      peer,
      snapshot: snap,
      fabricStorage: {
        ...makeSampleConfig().fabricStorage,
        'nodes.peer2.endpoints.0.commissioning': { peerAddress: '{"fabricIndex":1,"nodeId":3}' },
      },
    };
  };

  let decommissionFn: (nodeId: string, signal: AbortSignal) => Promise<MatterDecommissionOutcome> = async (
    _nodeId,
    signal,
  ) => ({
    outcome: signal.aborted ? 'forgotten' : 'unpaired',
    fabricStorage: { ...makeSampleConfig().fabricStorage },
  });

  let executeFn: (nodeId: string, op: MatterOperation, options?: MatterExecuteOptions) => Promise<void> =
    async () => {};
  let reconnectFn: (nodeId: string) => Promise<void> = async () => {};

  const harness: FakeBackendHarness = {
    initialCommissionCalls: [],
    peerCommissionCalls: [],
    decommissionCalls: [],
    removeAllCalls: [],
    executedOps: [],
    reconnectCalls: [],
    closedCount: 0,
    setInitialCommissionBehavior(fn) {
      initialCommissionFn = fn;
    },
    setPeerCommissionBehavior(fn) {
      peerCommissionFn = fn;
    },
    setDecommissionBehavior(fn) {
      decommissionFn = fn;
    },
    setExecuteBehavior(fn) {
      executeFn = fn;
    },
    setReconnectBehavior(fn) {
      reconnectFn = fn;
    },
    setSessionFabricId(id) {
      sessionFabricId = id;
    },
    setStartError(err) {
      startError = err;
    },
    setInitialSnapshots(snaps) {
      snapshots = snaps;
    },
    pushSnapshot(snap) {
      callbacks?.onNodeSnapshot(snap);
    },
    pushConnection(nodeId, connected) {
      callbacks?.onConnectionChange(nodeId, connected);
    },
    pushEvent(ev) {
      callbacks?.onClusterEvent(ev);
    },
    pushFabricStorageChange(fabricStorage) {
      liveFabricStorage = { ...fabricStorage };
      pendingControllerSealedFlush = false;
      callbacks?.onFabricStorageChange?.(fabricStorage);
    },
    queueControllerSealedChange(fabricStorage) {
      liveFabricStorage = { ...fabricStorage };
      pendingControllerSealedFlush = true;
    },
    backend: {
      async commissionInitial(_ctx, input) {
        harness.initialCommissionCalls.push(input);
        return initialCommissionFn(input);
      },
      async start(_ctx, config, cb): Promise<MatterRuntimeSession> {
        if (startError) throw startError;
        callbacks = cb;
        liveFabricStorage = { ...config.fabricStorage };
        pendingControllerSealedFlush = false;
        return {
          fabricId: sessionFabricId,
          snapshots: () => snapshots,
          async commissionPeer(_setupCtx, input) {
            harness.peerCommissionCalls.push(input);
            const result = await peerCommissionFn(input, callbacks);
            liveFabricStorage = { ...result.fabricStorage };
            pendingControllerSealedFlush = false;
            return result;
          },
          async decommissionPeer(_removeCtx, nodeId, signal) {
            harness.decommissionCalls.push({ nodeId, signal });
            const result = await decommissionFn(nodeId, signal);
            liveFabricStorage = { ...result.fabricStorage };
            pendingControllerSealedFlush = false;
            return result;
          },
          async execute(nodeId, operation, options) {
            harness.executedOps.push({ nodeId, operation, options });
            await executeFn(nodeId, operation, options);
          },
          async reconnect(nodeId) {
            harness.reconnectCalls.push(nodeId);
            await reconnectFn(nodeId);
          },
          exportFabricStorage: () => ({ ...liveFabricStorage }),
          async close() {
            // Match the real controller's `close()`, which calls `flushSealedChange()` before tearing down.
            if (pendingControllerSealedFlush) {
              pendingControllerSealedFlush = false;
              callbacks?.onFabricStorageChange?.({ ...liveFabricStorage });
            }
            harness.closedCount += 1;
            callbacks = null;
          },
        };
      },
      async removeAll(ctx, config) {
        harness.removeAllCalls.push({ config, signal: ctx.signal });
      },
    },
  };
  return harness;
}

function makeNoopNetwork(boundSockets: UdpSocketOptions[], closedPorts?: number[]): Network {
  class NoopNetwork extends Network {
    override getNetInterfaces() {
      return [{ name: 'eth0' }];
    }
    override getIpMac() {
      return { mac: '02:00:00:00:00:01', ipV4: ['192.0.2.5'], ipV6: ['fe80::1'] };
    }
    override async createUdpSocket(options: UdpSocketOptions): Promise<UdpSocket> {
      boundSockets.push(options);
      const port = options.listeningPort ?? 0;
      return {
        maxPayloadSize: 1280,
        addMembership() {},
        dropMembership() {},
        onData() {
          return { async close() {} };
        },
        async send() {},
        async close() {
          closedPorts?.push(port);
        },
        get port() {
          return port;
        },
        supports() {
          return false;
        },
      };
    }
  }
  return new NoopNetwork();
}

const VALID_MANUAL_11 = ManualPairingCodeCodec.encode({
  discriminator: 3840,
  passcode: 20202021,
});

const VALID_MANUAL_21 = ManualPairingCodeCodec.encode({
  discriminator: 3840,
  passcode: 20202021,
  vendorId: VendorId(0xfff1),
  productId: 0x8001,
});

const VALID_QR_ON_IP = QrPairingCodeCodec.encode([
  {
    version: 0,
    vendorId: 0xfff1,
    productId: 0x8001,
    flowType: CommissioningFlowType.Standard,
    discoveryCapabilities: DiscoveryCapabilitiesSchema.encode({ onIpNetwork: true }),
    discriminator: 3840,
    passcode: 20202021,
  },
]);

const VALID_QR_SECOND_DEVICE = QrPairingCodeCodec.encode([
  {
    version: 0,
    vendorId: 0xfff1,
    productId: 0x8002,
    flowType: CommissioningFlowType.Standard,
    discoveryCapabilities: DiscoveryCapabilitiesSchema.encode({ onIpNetwork: true }),
    discriminator: 2222,
    passcode: 20202022,
  },
]);

const VALID_QR_BLE_ONLY = QrPairingCodeCodec.encode([
  {
    version: 0,
    vendorId: 0xfff1,
    productId: 0x8001,
    flowType: CommissioningFlowType.Standard,
    discoveryCapabilities: DiscoveryCapabilitiesSchema.encode({ ble: true }),
    discriminator: 1234,
    passcode: 20202021,
  },
]);

// ---------------------------------------------------------------------------------------------------------------
// 1. Metadata, process-takeover bootstrap, logging, sealed/counter/cache storage, and color math
// ---------------------------------------------------------------------------------------------------------------

describe('Matter bootstrap, logging, metadata, and storage isolation', () => {
  it('disables matter.js process takeover before import and routes WARN+ logs to ctx.log', () => {
    expect(matterNodeConfig.trapProcessSignals).toBe(false);
    expect(matterNodeConfig.trapUnhandledErrors).toBe(false);
    expect(matterNodeConfig.setProcessExitCodeOnError).toBe(false);
    expect(matterNodeConfig.loadProcessArgv).toBe(false);
    expect(matterNodeConfig.loadProcessEnv).toBe(false);
    expect(matterNodeConfig.loadConfigFile).toBe(false);
    expect(matterNodeConfig.installFilesystem).toBe(false);
    expect(matterNodeConfig.initializeStorage).toBe(false);
    expect(Environment.default.has(Filesystem)).toBe(false);

    const logged: { level: string; msg: string; fields?: Record<string, unknown> }[] = [];
    const detach = attachMatterLogger({
      info: (msg, fields) => logged.push({ level: 'info', msg, fields }),
      warn: (msg, fields) => logged.push({ level: 'warn', msg, fields }),
      error: (msg, fields) => logged.push({ level: 'error', msg, fields }),
    });
    try {
      const log = Logger.get('TestFacility');
      log.debug('suppressed debug');
      log.info('suppressed info');
      log.notice('suppressed notice');
      log.warn('warn-line');
      log.error('error-line');
    } finally {
      detach();
    }
    expect(logged.map((l) => l.level)).toEqual(['warn', 'error']);
    expect(logged[0]?.fields?.facility).toBe('TestFacility');
    expect(String(logged[0]?.fields?.detail)).toContain('warn-line');
    expect(String(logged[1]?.fields?.detail)).toContain('error-line');
  });

  it('declares single-controller mode, shared multi-admin, fixed firewall ports, and all form textKeys', () => {
    expect(matter.id).toBe('matter');
    expect(matter.configVersion).toBe(MATTER_CONFIG_VERSION);
    expect(matter.sharing).toBe('shared');
    expect(matter.single).toBe(true);
    expect(matter.network.mdns).toEqual(['_matterc._udp', '_matter._tcp', '_meshcop._udp']);
    expect(matter.network.udpListen).toEqual([
      { port: MATTER_MDNS_PORT, multicast: '224.0.0.251' },
      { port: MATTER_MDNS_PORT, multicast: 'ff02::fb' },
      { port: MATTER_CONTROLLER_PORT },
    ]);
    expect(matter.network.homePorts).toContain(5540);
    expect(matter.textKeys).toEqual(MATTER_TEXT_KEYS);
    expect(matter.textKeys).toContain('matter.pairing_code');
    expect(matter.textKeys).toContain('matter.pairing_code.label');
    expect(matter.textKeys).toContain('matter.pairing_code.hint');
  });

  it('separates sealed keys, immediate counters (lastEventNumber & groupDataCounter), volatile sessions, and 30 s coalesced caches', async () => {
    expect(classifyMatterStorageContext('certificates')).toBe('sealed');
    expect(classifyMatterStorageContext('fabrics')).toBe('sealed');
    expect(classifyMatterStorageContext('fabrics.fabric-1')).toBe('sealed');
    expect(classifyMatterStorageContext('root.controller')).toBe('sealed');
    expect(classifyMatterStorageContext('nodes.peer1.endpoints.0.commissioning')).toBe('sealed');
    expect(classifyMatterStorageEntry('events', 'lastEventNumber')).toBe('counter');
    expect(classifyMatterStorageEntry('sessions', 'groupDataCounter')).toBe('counter');
    expect(classifyMatterStorageEntry('nodes.peer1.endpoints.0.network', 'maxEventNumber')).toBe('counter');
    expect(classifyMatterStorageEntry('sessions', 'resumptionSecret')).toBe('volatile');
    expect(classifyMatterStorageEntry('nodes.peer1.endpoints.1.onOff', 'onOff')).toBe('cache');

    const ctx = fakeContext();
    const hostStore = createMemoryStore();
    // Tamper with ctx.store by pre-inserting fake fabric credentials — they must be ignored.
    await hostStore.set('matter:kv:fabrics/fabricId', '"999999999"');

    const setupDriver = new WhombatMatterStorageDriver();
    await setupDriver.initialize();
    const certBytes = new Uint8Array([0x15, 0x30, 0x01, 0x02, 0x18]);
    await setupDriver.set(['certificates'], { rootCertId: 0n, rootCertBytes: certBytes });
    await setupDriver.set(['fabrics', 'fabric-1'], 'fabricId', 0x1122334455667788n);
    await setupDriver.set(['nodes', 'peer1', 'endpoints', '0', 'commissioning'], 'peerAddress', {
      fabricIndex: 1,
      nodeId: 2n,
    });
    await setupDriver.set(['nodes', 'peer1', 'endpoints', '1', 'onOff'], 'onOff', true);
    await setupDriver.set(['sessions'], 'resumptionSecret', 'secret-ticket');

    const sealedSnapshot = setupDriver.exportFabricSnapshot();
    expect(Object.keys(sealedSnapshot).sort()).toEqual([
      'certificates',
      'fabrics.fabric-1',
      'nodes.peer1.endpoints.0.commissioning',
    ]);
    expect(sealedSnapshot['nodes.peer1.endpoints.1.onOff']).toBeUndefined();
    expect(sealedSnapshot.sessions).toBeUndefined();
    await setupDriver.close();

    // Boot runtime driver with 30 s cache coalescing and immediate counter writes.
    let sealedMutations = 0;
    const runtimeDriver = new WhombatMatterStorageDriver({
      store: hostStore,
      sealedSnapshot,
      scheduleTimer: (fn, ms) => ctx.setTimeout(fn, ms),
      onSealedChange: () => {
        sealedMutations += 1;
      },
    });
    expect(runtimeDriver.writeCoalescingInterval).toBe(Seconds(30));
    await runtimeDriver.initialize();

    // Fabric keys loaded exclusively from sealedSnapshot, ignoring tampered ctx.store entry.
    expect(runtimeDriver.get(['certificates'], 'rootCertId')).toBe(0n);
    expect(runtimeDriver.get(['certificates'], 'rootCertBytes')).toEqual(certBytes);
    expect(runtimeDriver.get(['fabrics', 'fabric-1'], 'fabricId')).toBe(0x1122334455667788n);
    expect(runtimeDriver.has(['fabrics'], 'fabricId')).toBe(false);

    // Durable counters write STRAIGHT to ctx.store immediately (at t=0, not buffered for 30 s!).
    await runtimeDriver.set(['events'], 'lastEventNumber', 42n);
    await runtimeDriver.set(['sessions'], 'groupDataCounter', 7001);
    await runtimeDriver.set(['nodes', 'peer1', 'endpoints', '0', 'network'], 'maxEventNumber', 99n);
    expect(hostStore.entries.get('matter:kv:events/lastEventNumber')).toBeDefined();
    expect(hostStore.entries.get('matter:kv:sessions/groupDataCounter')).toBe('7001');
    expect(hostStore.entries.get('matter:kv:nodes.peer1.endpoints.0.network/maxEventNumber')).toBeDefined();

    // Volatile session resumption secrets stay in memory only (never in ctx.store).
    await runtimeDriver.set(['sessions'], 'resumptionSecret', 'secret-ticket');
    expect(hostStore.entries.has('matter:kv:sessions/resumptionSecret')).toBe(false);

    // Sealed context mutation fires onSealedChange and NEVER writes to ctx.store.
    await runtimeDriver.set(['root', 'controller'], 'nextNodeId', 3n);
    expect(sealedMutations).toBe(1);

    // Attribute cache writes are coalesced over 30 s.
    const cacheKey = 'matter:kv:nodes.peer1.endpoints.1.onOff/onOff';
    await runtimeDriver.set(['nodes', 'peer1', 'endpoints', '1', 'onOff'], 'onOff', true);
    await runtimeDriver.set(['nodes', 'peer1', 'endpoints', '1', 'onOff'], 'onOff', false);
    await runtimeDriver.set(['nodes', 'peer1', 'endpoints', '1', 'onOff'], 'onOff', true);
    expect(hostStore.entries.has(cacheKey)).toBe(false);

    ctx.advance(MATTER_STORE_COALESCE_MS - 1);
    expect(hostStore.entries.has(cacheKey)).toBe(false);

    ctx.advance(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(hostStore.entries.get(cacheKey)).toBe('true');

    // Counters reload cleanly on next boot without needing sealed config.
    await runtimeDriver.close();
    const rebooted = new WhombatMatterStorageDriver({ store: hostStore, sealedSnapshot });
    await rebooted.initialize();
    expect(rebooted.get(['events'], 'lastEventNumber')).toBe(42n);
    expect(rebooted.get(['sessions'], 'groupDataCounter')).toBe(7001);
    expect(rebooted.get(['nodes', 'peer1', 'endpoints', '0', 'network'], 'maxEventNumber')).toBe(99n);
    expect(rebooted.has(['sessions'], 'resumptionSecret')).toBe(false);
    await rebooted.close();

    // Size cap enforcement in both driver export and MatterConfigSchema.
    const bloatedDriver = new WhombatMatterStorageDriver();
    await bloatedDriver.initialize();
    await bloatedDriver.set(['certificates'], 'huge', 'x'.repeat(MAX_FABRIC_STORAGE_BYTES + 1024));
    expect(() => bloatedDriver.exportFabricSnapshot()).toThrow(StorageError);
    await bloatedDriver.close();

    const badConfig = makeSampleConfig({
      fabricStorage: { certificates: { huge: 'x'.repeat(MAX_FABRIC_STORAGE_BYTES + 1024) } },
    });
    expect(MatterConfigSchema.safeParse(badConfig).success).toBe(false);
  });

  it('builds a real @matter/main ServerNode on UDP 5541 with random nodeIdAssignment, verifies fabricId, and releases UDP 5541 on abort', async () => {
    const boundSockets: UdpSocketOptions[] = [];
    const closedPorts: number[] = [];
    const testRoot = new Environment('test-matter-root');
    const crypto = new StandardCrypto();
    testRoot.set(Crypto, crypto);
    testRoot.set(Entropy, crypto);
    testRoot.set(Network, makeNoopNetwork(boundSockets, closedPorts));

    const hostStore = createMemoryStore();
    const { server, driver } = await createControllerServer({
      controllerId: 'ctrl-unit-test',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      store: hostStore,
      parentEnvironment: testRoot,
      autoStartCommissionedPeers: false,
    });
    expect(server.env.has(Filesystem)).toBe(false);
    expect(server.env.get(StorageService).hasFilesystem).toBe(false);
    expect(server.stateOf(ControllerBehavior).adminFabricLabel).toBe('Whombat');
    expect(server.stateOf(ControllerBehavior).ble).toBe(false);
    expect(server.stateOf(ControllerBehavior).nodeIdAssignment).toBe('random');
    expect(server.state.network.port).toBe(MATTER_CONTROLLER_PORT);

    const authority = await server.env.load(FabricAuthority);
    const fabric = await authority.defaultFabric({ adminFabricLabel: DEFAULT_FABRIC_LABEL });
    const fabricId = String(fabric.fabricId);

    await server.start();
    expect(server.state.network.operationalPort).toBe(MATTER_CONTROLLER_PORT);

    const listeningPorts = boundSockets.map((s) => s.listeningPort);
    expect(listeningPorts.every((p) => p === MATTER_MDNS_PORT || p === MATTER_CONTROLLER_PORT)).toBe(true);
    expect(listeningPorts).toContain(MATTER_MDNS_PORT);
    expect(listeningPorts).toContain(MATTER_CONTROLLER_PORT);

    await server.close();
    expect(closedPorts).toContain(MATTER_CONTROLLER_PORT);

    const sealed = driver.exportFabricSnapshot();
    expect(sealed.certificates).toBeDefined();
    expect(sealed.fabrics).toBeDefined();
    expect([...hostStore.entries.keys()].some((k) => k.includes('certificates'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('fabrics'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('operationalCredentials'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('passcode'))).toBe(false);

    // Matching fabricId succeeds.
    const reopened = await createControllerServer({
      controllerId: 'ctrl-unit-test',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      store: createMemoryStore(),
      sealedSnapshot: sealed,
      parentEnvironment: testRoot,
      autoStartCommissionedPeers: false,
    });
    expect(await verifyLoadedFabricId(reopened.server, fabricId)).toBe(fabricId);
    await reopened.server.close();

    // Wrong fabricId or empty sealed snapshot throws MatterFabricMismatchError and creates 0 fabrics.
    const emptySealed = await createControllerServer({
      controllerId: 'ctrl-unit-empty',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      store: createMemoryStore(),
      sealedSnapshot: {},
      parentEnvironment: testRoot,
      autoStartCommissionedPeers: false,
    });
    await expect(verifyLoadedFabricId(emptySealed.server, fabricId)).rejects.toThrow(
      MatterFabricMismatchError,
    );
    expect((await emptySealed.server.env.load(FabricAuthority)).fabrics).toHaveLength(0);
    await emptySealed.server.close();
  });

  it('reports health(false) with an error log if fabricId mismatches at integration.start()', async () => {
    const harness = createFakeBackend();
    harness.setSessionFabricId('9876543210');
    const integration = createMatterIntegration(harness.backend);
    const errors: { msg: string; fields?: Record<string, unknown> }[] = [];
    const ctx = fakeContext();
    ctx.log.error = (msg, fields) => errors.push({ msg, fields });
    const ev = recordEvents();

    const instance = await integration.start(ctx, makeSampleConfig({ fabricId: '1234567890' }), ev);
    expect(ev.healths).toEqual([false]);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.fields).toMatchObject({
      expectedFabricId: '1234567890',
      actualFabricId: '9876543210',
    });
    expect(harness.closedCount).toBe(1);
    expect(instance.devices()).toEqual([]);
    expect(
      await instance.act(
        actionRequest({
          deviceKey: 'node:2',
          capabilityKey: 'ep1:light',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
  });

  it('parses manual pairing codes and MT: QR payloads and rejects invalid ones', () => {
    const manual11 = parseMatterPairingCode(
      `${VALID_MANUAL_11.slice(0, 4)}-${VALID_MANUAL_11.slice(4, 7)}-${VALID_MANUAL_11.slice(7)}`,
    );
    expect(manual11.ok).toBe(true);
    if (manual11.ok) {
      expect(manual11.parsed.kind).toBe('manual');
      expect(manual11.parsed.passcode).toBe(20202021);
      expect(manual11.parsed.shortDiscriminator).toBe(3840 >> 8);
      expect(manual11.parsed.bleOnly).toBe(false);
    }

    const manual21 = parseMatterPairingCode(VALID_MANUAL_21);
    expect(manual21.ok).toBe(true);
    if (manual21.ok) {
      expect(manual21.parsed.vendorId).toBe(0xfff1);
      expect(manual21.parsed.productId).toBe(0x8001);
    }

    const qrOnIp = parseMatterPairingCode(`  ${VALID_QR_ON_IP.toLowerCase()}  `);
    expect(qrOnIp.ok).toBe(true);
    if (qrOnIp.ok) {
      expect(qrOnIp.parsed.kind).toBe('qr');
      expect(qrOnIp.parsed.discriminator).toBe(3840);
      expect(qrOnIp.parsed.bleOnly).toBe(false);
    }

    const qrBle = parseMatterPairingCode(VALID_QR_BLE_ONLY);
    expect(qrBle.ok).toBe(true);
    if (qrBle.ok) {
      expect(qrBle.parsed.bleOnly).toBe(true);
    }

    const flippedLastDigit = `${VALID_MANUAL_11.slice(0, -1)}${(Number(VALID_MANUAL_11.at(-1)) + 1) % 10}`;
    expect(parseMatterPairingCode(flippedLastDigit).ok).toBe(false);
    expect(parseMatterPairingCode('12345').ok).toBe(false);
    expect(parseMatterPairingCode('MT:INVALID').ok).toBe(false);
    expect(parseMatterPairingCode('').ok).toBe(false);
  });

  it('converts color temperature, CIE XY, and Hue/Saturation cleanly', () => {
    expect(miredsToKelvin(250)).toBe(4000);
    expect(kelvinToMireds(2700, 153, 500)).toBe(370);
    expect(kelvinToMireds(1000, 153, 500)).toBe(500);
    expect(kelvinToMireds(10000, 153, 500)).toBe(153);

    const xyRed = rgbToMatterXy([255, 0, 0]);
    const backRed = matterXyToRgb(xyRed.colorX, xyRed.colorY);
    expect(backRed[0]).toBeGreaterThan(240);
    expect(backRed[1]).toBeLessThan(20);
    expect(backRed[2]).toBeLessThan(20);

    const hsBlue = rgbToMatterHueSat([0, 0, 255]);
    const backBlue = matterHueSatToRgb(hsBlue.hue, hsBlue.saturation);
    expect(backBlue[2]).toBeGreaterThan(240);
    expect(backBlue[0]).toBeLessThan(20);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Discovery, single-controller setup, debounced config, headroom & missing-config guards, unpairing
// ---------------------------------------------------------------------------------------------------------------

describe('Matter discovery, single-controller setup, config coalescing, and unpairing', () => {
  it('discovers open commissioning windows via mDNS with model: null (no invented English prose)', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'A1B2C3D4E5F60001',
            host: 'lamp-01.local',
            addresses: ['2001:db8::10', '192.0.2.10'],
            port: 5540,
            txt: { CM: '2', D: '3840', VP: '65521+32769', DT: '269', DN: 'Desk Lamp', RI: 'AABBCCDD' },
          },
          {
            name: 'A1B2C3D4E5F60001',
            host: 'lamp-01.local',
            addresses: ['192.0.2.10'],
            port: 5540,
            txt: { CM: '2', D: '3840', VP: '65521+32769', DT: '269', DN: 'Desk Lamp', RI: 'AABBCCDD' },
          },
          {
            name: 'CLOSED0000000001',
            host: 'closed.local',
            addresses: ['192.0.2.11'],
            port: 5540,
            txt: { CM: '0', D: '1234', DN: 'Not Pairing' },
          },
          {
            name: 'THREAD0000000001',
            host: 'thread-lock.local',
            addresses: ['fd00:db8:1::20'],
            port: 5540,
            txt: { CM: '2', D: '2048', VP: '65521+32770', DT: '10', DN: 'Front Door Lock' },
          },
        ],
      },
    });

    const found = await integration.discover?.(ctx);
    expect(found).toHaveLength(2);
    expect(found?.[0]).toEqual({
      integration: 'matter',
      key: 'matter:ri:AABBCCDD',
      name: 'Desk Lamp',
      model: null,
      host: '192.0.2.10',
      port: 5540,
      alreadySetUp: false,
    });
    expect(found?.[1]).toEqual({
      integration: 'matter',
      key: 'matter:vp:65521:32770:d:2048',
      name: 'Front Door Lock',
      model: null,
      host: 'fd00:db8:1::20',
      port: 5540,
      alreadySetUp: false,
    });
  });

  it('uses a form step, discovers found devices without directHost, and uses directHost only when typed', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'LAMP001',
            host: 'lamp.local',
            addresses: ['2001:db8::10', '192.0.2.10'],
            port: 5540,
            txt: { CM: '2', D: '3840', VP: '65521+32769', DN: 'Desk Lamp' },
          },
        ],
      },
    });

    const found = (await integration.discover?.(ctx))?.[0] ?? null;
    expect(found).not.toBeNull();
    const step1 = await integration.beginSetup(ctx, { found, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step).toEqual({
      kind: 'form',
      stepKey: 'matter.pairing_code',
      // Pairing may take its whole 90 s, so the step says so and its turn gets that long.
      seconds: 90,
      fields: [
        {
          key: 'code',
          kind: 'text',
          labelKey: 'matter.pairing_code.label',
          hintKey: 'matter.pairing_code.hint',
          optional: false,
        },
      ],
    });
    expect(houseSetupTurnLimitMs(step1.step)).toBeGreaterThan(90_000);

    const done = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.title).toBe('Matter');
    expect(done.uniqueKey).toBe('matter');
    expect(harness.initialCommissionCalls[0]?.directHost).toBeNull();
    expect(harness.initialCommissionCalls[0]?.directPort).toBeNull();

    const typedStep = await integration.beginSetup(ctx, { found: null, host: '[2001:db8::42]:5540' });
    if (typedStep.kind !== 'step') throw new Error('expected step');
    const typedDone = await integration.continueSetup(ctx, typedStep.state, {
      kind: 'form',
      values: { code: VALID_QR_ON_IP },
    });
    expect(typedDone.kind).toBe('done');
    expect(harness.initialCommissionCalls[1]?.directHost).toBe('2001:db8::42');
    expect(harness.initialCommissionCalls[1]?.directPort).toBe(5540);
  });

  it('coalesces multi-key pairing writes into ONE events.config update, returns full config in done, debounces address refreshes, and guards missing events.config & full fabricStorage', async () => {
    const firstNode: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Desk Lamp' }),
        {
          number: 1,
          deviceTypes: [0x0100],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: true } } },
        },
      ],
    };
    const harness = createFakeBackend([firstNode]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();
    const setupSignal = new AbortController().signal;

    const instance = await integration.start(ctx, makeSampleConfig(), ev);

    // 1. Pairing writes 3 intermediate sealed keys inside commissionPeer -> must emit ONLY ONE events.config
    // holding the new peer, AND return the whole new config in `done.config`!
    const addStep = await instance.beginSetup?.({ found: null, host: null }, setupSignal);
    expect(addStep?.kind).toBe('step');
    if (addStep?.kind !== 'step') return;
    const addDone = await instance.continueSetup?.(
      addStep.state,
      { kind: 'form', values: { code: VALID_QR_SECOND_DEVICE } },
      setupSignal,
    );
    expect(addDone?.kind).toBe('done');
    if (addDone?.kind !== 'done') return;
    expect(addDone.title).toBe('Kitchen Plug');
    expect(ev.configs).toHaveLength(1);
    const savedConfig = ev.configs[0] as MatterConfig;
    expect(savedConfig.peers.map((p) => p.nodeId)).toEqual(['2', '3']);
    expect(addDone.config).toEqual(savedConfig);
    expect(instance.devices().map((d) => d.key)).toEqual(['node:2', 'node:3']);

    // 2. Background burst of sealed storage refreshes (e.g. peer address updates) debounces into ONE update.
    harness.pushFabricStorageChange({ ...savedConfig.fabricStorage, 'root.controller': { rev: '1' } });
    harness.pushFabricStorageChange({ ...savedConfig.fabricStorage, 'root.controller': { rev: '2' } });
    harness.pushFabricStorageChange({ ...savedConfig.fabricStorage, 'root.controller': { rev: '3' } });
    expect(ev.configs).toHaveLength(1);
    ctx.advance(SEALED_CONFIG_DEBOUNCE_MS);
    expect(ev.configs).toHaveLength(2);
    expect((ev.configs[1] as MatterConfig).fabricStorage['root.controller']).toEqual({ rev: '3' });

    // 3. Duplicate check keeps only found-key / alreadySetUp locally, and relies on device's own
    // DeviceAlreadyCommissionedToThisFabricError otherwise (no IP/VID/PID heuristics).
    const dupFound = await instance.beginSetup?.(
      {
        found: {
          integration: 'matter',
          key: 'matter:ri:LAMP0001',
          name: 'Desk Lamp',
          model: null,
          host: '192.0.2.10',
          port: 5540,
          alreadySetUp: false,
        },
        host: null,
      },
      setupSignal,
    );
    expect(dupFound?.kind).toBe('error');
    if (dupFound?.kind === 'error') expect(dupFound.errorCode).toBe('already_set_up');
    expect(harness.peerCommissionCalls).toHaveLength(1);

    // Typed IP matching another device is NOT blocked client-side; device returns DeviceAlreadyCommissionedToThisFabricError -> already_set_up.
    harness.setPeerCommissionBehavior(async () => {
      throw new DeviceAlreadyCommissionedToThisFabricError('Already on this fabric');
    });
    const devDupStep = await instance.beginSetup?.({ found: null, host: '192.0.2.10' }, setupSignal);
    if (devDupStep?.kind !== 'step') throw new Error('expected step');
    const devDupRes = await instance.continueSetup?.(
      devDupStep.state,
      { kind: 'form', values: { code: VALID_QR_ON_IP } },
      setupSignal,
    );
    expect(devDupRes?.kind).toBe('error');
    if (devDupRes?.kind === 'error') expect(devDupRes.errorCode).toBe('already_set_up');
    expect(harness.peerCommissionCalls).toHaveLength(2);

    await instance.stop();

    // 4. Refuse instance setups when `events.config` is missing!
    const noConfigEvents = {
      devices() {},
      state() {},
      health() {},
    };
    const instanceWithoutConfig = await integration.start(ctx, makeSampleConfig(), noConfigEvents);
    const refusedNoConfig = await instanceWithoutConfig.beginSetup?.(
      { found: null, host: null },
      setupSignal,
    );
    expect(refusedNoConfig?.kind).toBe('error');
    if (refusedNoConfig?.kind === 'error') expect(refusedNoConfig.errorCode).toBe('failed');
    await instanceWithoutConfig.stop();

    // 5. Refuse new pairings when fabricStorage is near MAX_FABRIC_STORAGE_BYTES (no headroom).
    const nearFullConfig = makeSampleConfig({
      fabricStorage: {
        certificates: {
          blob: 'a'.repeat(MAX_FABRIC_STORAGE_BYTES - MAX_FABRIC_STORAGE_PAIRING_HEADROOM_BYTES + 100),
        },
      },
    });
    const nearFullInstance = await integration.start(ctx, nearFullConfig, recordEvents());
    const refusedFull = await nearFullInstance.beginSetup?.({ found: null, host: null }, setupSignal);
    expect(refusedFull?.kind).toBe('error');
    if (refusedFull?.kind === 'error') expect(refusedFull.errorCode).toBe('refused');
    await nearFullInstance.stop();
  });

  it('persists a sealed change still waiting in the controller when the instance stops', async () => {
    // 1. Reviewer repro: backend whose close() flushes a pending change through onFabricStorageChange
    // (even when exportFabricStorage() returns an empty object).
    const reproCfg: MatterConfig = {
      controllerId: 'matter-test-01',
      adminFabricLabel: 'Whombat',
      controllerPort: MATTER_CONTROLLER_PORT,
      fabricId: '1',
      adminNodeId: '1',
      peers: [
        {
          nodeId: '2',
          uniqueKey: 'k',
          deviceName: 'Lamp',
          vendorName: null,
          productName: null,
          serialNumber: null,
          uniqueId: null,
        },
      ],
      fabricStorage: { fabrics: { a: '"old"' } },
    };
    const reproBackend: MatterControllerBackend = {
      async commissionInitial() {
        throw new Error('n/a');
      },
      async removeAll() {},
      async start(_ctx, _config, callbacks) {
        return {
          fabricId: '1',
          snapshots: () => [{ nodeId: '2', connected: true, endpoints: [] }],
          async commissionPeer() {
            throw new Error('n/a');
          },
          async decommissionPeer() {
            throw new Error('n/a');
          },
          async execute() {},
          async reconnect() {},
          exportFabricStorage: () => ({}),
          async close() {
            callbacks.onFabricStorageChange?.({ fabrics: { a: '"new"' } });
          },
        };
      },
    };
    const reproEv = recordEvents();
    const reproInst = await createMatterIntegration(reproBackend).start(fakeContext(), reproCfg, reproEv);
    await reproInst.stop();
    expect(reproEv.configs).toHaveLength(1);
    expect((reproEv.configs[0] as MatterConfig).fabricStorage).toEqual({ fabrics: { a: '"new"' } });

    // 2. Fake backend matching the real controller: queued sealed change flushes once on stop() with no duplicate.
    const harness = createFakeBackend();
    const ev = recordEvents();
    const inst = await createMatterIntegration(harness.backend).start(fakeContext(), makeSampleConfig(), ev);
    harness.queueControllerSealedChange({
      ...makeSampleConfig().fabricStorage,
      'root.controller': { pending: '"on-stop"' },
    });
    expect(ev.configs).toHaveLength(0);
    await inst.stop();
    expect(ev.configs).toHaveLength(1);
    expect((ev.configs[0] as MatterConfig).fabricStorage['root.controller']).toEqual({
      pending: '"on-stop"',
    });
  });

  it('preserves pending and partial fabric storage changes across failed or cancelled pairing and removal', async () => {
    const setupSignal = new AbortController().signal;

    // 1. Reviewer repro: a change pending before a failed pairing (and updated during it) is not lost.
    const ctx1 = fakeContext();
    let cbRef: MatterRuntimeCallbacks | null = null;
    const reproBackend: MatterControllerBackend = {
      async commissionInitial() {
        throw new Error('n/a');
      },
      async removeAll() {},
      async start(_ctx, _config, callbacks) {
        cbRef = callbacks;
        return {
          fabricId: '1',
          snapshots: () => [{ nodeId: '2', connected: true, endpoints: [] }],
          async commissionPeer() {
            callbacks.onFabricStorageChange?.({ fabrics: { a: '"during-pairing"' } });
            throw new Error('wrong passcode');
          },
          async decommissionPeer() {
            throw new Error('n/a');
          },
          async execute() {},
          async reconnect() {},
          exportFabricStorage: () => ({}),
          async close() {},
        };
      },
    };
    const reproCfg: MatterConfig = {
      controllerId: 'matter-test-01',
      adminFabricLabel: 'Whombat',
      controllerPort: MATTER_CONTROLLER_PORT,
      fabricId: '1',
      adminNodeId: '1',
      peers: [
        {
          nodeId: '2',
          uniqueKey: 'k',
          deviceName: 'Lamp',
          vendorName: null,
          productName: null,
          serialNumber: null,
          uniqueId: null,
        },
      ],
      fabricStorage: { fabrics: { a: '"old"' } },
    };
    const ev1 = recordEvents();
    const inst1 = await createMatterIntegration(reproBackend).start(ctx1, reproCfg, ev1);
    (cbRef as MatterRuntimeCallbacks | null)?.onFabricStorageChange?.({
      fabrics: { a: '"before-pairing"' },
    });
    const step1 = await inst1.beginSetup?.({ found: null, host: null }, setupSignal);
    if (step1?.kind !== 'step') throw new Error('expected step');
    const res1 = await inst1.continueSetup?.(
      step1.state,
      { kind: 'form', values: { code: VALID_MANUAL_11 } },
      setupSignal,
    );
    expect(res1).toMatchObject({ kind: 'error', detail: expect.stringContaining('wrong passcode') });
    expect(ev1.configs).toHaveLength(1);
    expect((ev1.configs[0] as MatterConfig).fabricStorage).toEqual({ fabrics: { a: '"during-pairing"' } });
    ctx1.advance(10_000);
    await inst1.stop();
    expect(ev1.configs).toHaveLength(1);

    // 2. Cancelled pairing after the device accepted Whombat's fabric (storage mutated without callback):
    // exported fabricStorage is still persisted so a restart does not forget the device.
    const harness2 = createFakeBackend();
    const cancelAc = new AbortController();
    harness2.setPeerCommissionBehavior(async () => {
      harness2.queueControllerSealedChange({
        ...makeSampleConfig().fabricStorage,
        'nodes.peer9.endpoints.0.commissioning': { peerAddress: '{"fabricIndex":1,"nodeId":9}' },
      });
      cancelAc.abort();
      throw new CommissioningTimeoutError('Cancelled after AddNOC');
    });
    const ev2 = recordEvents();
    const inst2 = await createMatterIntegration(harness2.backend).start(
      fakeContext(),
      makeSampleConfig(),
      ev2,
    );
    const step2 = await inst2.beginSetup?.({ found: null, host: null }, cancelAc.signal);
    if (step2?.kind !== 'step') throw new Error('expected step');
    const res2 = await inst2.continueSetup?.(
      step2.state,
      { kind: 'form', values: { code: VALID_MANUAL_11 } },
      cancelAc.signal,
    );
    expect(res2?.kind).toBe('error');
    expect(ev2.configs).toHaveLength(1);
    expect((ev2.configs[0] as MatterConfig).fabricStorage['nodes.peer9.endpoints.0.commissioning']).toEqual({
      peerAddress: '{"fabricIndex":1,"nodeId":9}',
    });
    await inst2.stop();

    // 3. removeDevice when decommissionPeer throws still flushes pending/updated fabric storage.
    const harness3 = createFakeBackend([{ nodeId: '2', connected: true, endpoints: [makeRootEndpoint()] }]);
    harness3.setDecommissionBehavior(async () => {
      throw new Error('storage export interrupted');
    });
    const ev3 = recordEvents();
    const inst3 = await createMatterIntegration(harness3.backend).start(
      fakeContext(),
      makeSampleConfig(),
      ev3,
    );
    harness3.pushFabricStorageChange({
      ...makeSampleConfig().fabricStorage,
      'root.controller': { rev: '"before-remove"' },
    });
    expect(ev3.configs).toHaveLength(0);
    await expect(inst3.removeDevice?.('node:2', setupSignal)).rejects.toThrow('storage export interrupted');
    expect(ev3.configs).toHaveLength(1);
    expect((ev3.configs[0] as MatterConfig).fabricStorage['root.controller']).toEqual({
      rev: '"before-remove"',
    });
    await inst3.stop();
  });

  it('real matterJsBackend flushes sealed changes made during start, before stop(), and across failed pairings', async () => {
    const boundSockets: UdpSocketOptions[] = [];
    const testRoot = new Environment('test-matter-flush-root');
    const crypto = new StandardCrypto();
    testRoot.set(Crypto, crypto);
    testRoot.set(Entropy, crypto);
    testRoot.set(Network, makeNoopNetwork(boundSockets));

    // Seed a valid fabric snapshot once using createControllerServer (zero OS sockets).
    const seeded = await createControllerServer({
      controllerId: 'ctrl-flush-test',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      store: createMemoryStore(),
      parentEnvironment: testRoot,
      autoStartCommissionedPeers: false,
    });
    const authority = await seeded.server.env.load(FabricAuthority);
    const fabric = await authority.defaultFabric({ adminFabricLabel: DEFAULT_FABRIC_LABEL });
    const fabricId = String(fabric.fabricId);
    const adminNodeId = String(fabric.nodeId);
    await seeded.server.close();
    const baseConfig: MatterConfig = {
      controllerId: 'ctrl-flush-test',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      controllerPort: MATTER_CONTROLLER_PORT,
      fabricId,
      adminNodeId,
      peers: [],
      fabricStorage: seeded.driver.exportFabricSnapshot(),
    };

    // 1. Sealed write during startup (before ready=true) is marked dirty and flushed once ready.
    let activeDriver: WhombatMatterStorageDriver | null = null;
    const startupBackend = createMatterJsBackend({
      parentEnvironment: testRoot,
      onStartServer({ driver }) {
        activeDriver = driver;
        void driver.set(['root', 'controller'], 'startupNote', 'from-start');
      },
    });
    const ctx1 = fakeContext();
    const ev1 = recordEvents();
    const inst1 = await createMatterIntegration(startupBackend).start(ctx1, baseConfig, ev1);
    expect(ev1.configs).toHaveLength(0);
    ctx1.advance(SEALED_CONFIG_DEBOUNCE_MS);
    ctx1.advance(SEALED_CONFIG_DEBOUNCE_MS);
    expect(ev1.configs).toHaveLength(1);
    expect((ev1.configs[0] as MatterConfig).fabricStorage['root.controller']?.startupNote).toBe(
      '"from-start"',
    );

    // 2. Sealed write waiting in controller debounce timer before failed/cancelled pairing is flushed when op ends.
    expect(activeDriver).not.toBeNull();
    await (activeDriver as unknown as WhombatMatterStorageDriver).set(
      ['root', 'controller'],
      'beforeFailedPair',
      'kept',
    );
    const step = await inst1.beginSetup?.({ found: null, host: null }, new AbortController().signal);
    if (step?.kind !== 'step') throw new Error('expected step');
    const aborted = new AbortController();
    aborted.abort();
    const pairRes = await inst1.continueSetup?.(
      step.state,
      { kind: 'form', values: { code: VALID_MANUAL_11 } },
      aborted.signal,
    );
    expect(pairRes?.kind).toBe('error');
    expect(ev1.configs).toHaveLength(2);
    expect((ev1.configs[1] as MatterConfig).fabricStorage['root.controller']?.beforeFailedPair).toBe(
      '"kept"',
    );

    // 3. Sealed write made WHILE commissionPeer is in-flight (activeFabricOps > 0) is marked dirty
    // instead of ignored, and flushed when the pairing cancels.
    const inFlightAbort = new AbortController();
    const inFlightPair = inst1.continueSetup?.(
      step.state,
      { kind: 'form', values: { code: VALID_MANUAL_11 } },
      inFlightAbort.signal,
    );
    // Let probeMdnsForPairing settle so commissionPeer is actively running on the real ServerNode.
    for (let i = 0; i < 6; i++) await Promise.resolve();
    await (activeDriver as unknown as WhombatMatterStorageDriver).set(
      ['root', 'controller'],
      'duringCancelledPair',
      'preserved',
    );
    // Still quiet while pairing is active.
    expect(ev1.configs).toHaveLength(2);
    inFlightAbort.abort();
    const cancelledRes = await inFlightPair;
    expect(cancelledRes?.kind).toBe('error');
    expect(ev1.configs).toHaveLength(3);
    expect((ev1.configs[2] as MatterConfig).fabricStorage['root.controller']?.duringCancelledPair).toBe(
      '"preserved"',
    );

    // 4. Sealed write waiting in controller debounce timer when stop() runs is flushed once before close finishes.
    await (activeDriver as unknown as WhombatMatterStorageDriver).set(
      ['root', 'controller'],
      'waitingAtStop',
      'flushed',
    );
    await inst1.stop();
    expect(ev1.configs).toHaveLength(4);
    expect((ev1.configs[3] as MatterConfig).fabricStorage['root.controller']?.waitingAtStop).toBe(
      '"flushed"',
    );
  });

  it('refuses removeDevice on bridged keys, exposes bridge node as removable, reports unpaired/forgotten, and honours abort signals', async () => {
    const bridgeNode: MatterNodeSnapshot = {
      nodeId: '40',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Example Bridge', productName: 'Matter Bridge' }),
        { number: 1, deviceTypes: [0x000e], partsList: [2], clusters: {} },
        {
          number: 2,
          deviceTypes: [0x0013, 0x0100],
          clusters: {
            bridgedDeviceBasicInformation: {
              id: 'bridgedDeviceBasicInformation',
              features: {},
              attributes: { nodeLabel: 'Hallway Bulb', uniqueId: 'br-hall-1', reachable: true },
            },
            onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
          },
        },
      ],
    };
    const harness = createFakeBackend([bridgeNode]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();

    const cfg = makeSampleConfig({
      peers: [makeSamplePeer({ nodeId: '40', deviceName: 'Example Bridge' })],
    });
    const instance = await integration.start(ctx, cfg, ev);

    // Bridge itself AND its bridged device are both exposed.
    expect(instance.devices().map((d) => d.key)).toEqual(['node:40', 'node:40:bridge:br-hall-1']);

    // Removing a bridged key is REFUSED with guidance to remove the bridge.
    const ac = new AbortController();
    const bridgedRemove = await instance.removeDevice?.('node:40:bridge:br-hall-1', ac.signal);
    expect(bridgedRemove).toEqual({
      outcome: 'refused',
      detail: 'Remove the bridge to unpair its bridged devices.',
    });
    expect(harness.decommissionCalls).toHaveLength(0);

    // Removing the bridge node itself unpairs it and removes both entries.
    const bridgeRemove = await instance.removeDevice?.('node:40', ac.signal);
    expect(bridgeRemove).toEqual({ outcome: 'unpaired' });
    expect(harness.decommissionCalls).toHaveLength(1);
    expect(harness.decommissionCalls[0]?.nodeId).toBe('40');
    expect(instance.devices()).toEqual([]);

    await instance.stop();

    // Unreachable / aborted peer reports `forgotten` (and remove() forwards ctx.signal).
    const harness2 = createFakeBackend([bridgeNode]);
    harness2.setDecommissionBehavior(async (_nodeId, signal) => ({
      outcome: signal.aborted ? 'forgotten' : 'forgotten',
      fabricStorage: cfg.fabricStorage,
    }));
    const integration2 = createMatterIntegration(harness2.backend);
    const instance2 = await integration2.start(ctx, cfg, recordEvents());
    const abortedAc = new AbortController();
    abortedAc.abort();
    expect(await instance2.removeDevice?.('node:40', abortedAc.signal)).toEqual({ outcome: 'forgotten' });
    await instance2.stop();

    await integration2.remove?.(ctx, cfg);
    expect(harness2.removeAllCalls).toHaveLength(1);
    expect(harness2.removeAllCalls[0]?.signal).toBe(ctx.signal);
  });

  it('classifies real matter.js commissioning errors and detects unreachable Thread devices', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);

    harness.setInitialCommissionBehavior(async () => {
      throw new PeerUnreachableError(Seconds(5));
    });
    const threadCtx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'THREADLOCK',
            host: 'lock.local',
            addresses: ['fd00:db8:1::20'],
            port: 5540,
            txt: { CM: '2', D: '3840', DN: 'Front Door Lock' },
          },
        ],
        '_meshcop._udp': [
          {
            name: 'HomePod Border Router',
            host: 'homepod.local',
            addresses: ['192.0.2.5'],
            port: 49191,
            txt: { nn: 'MyHomeThread' },
          },
        ],
      },
    });
    const tStep = await integration.beginSetup(threadCtx, { found: null, host: null });
    if (tStep.kind !== 'step') throw new Error('expected step');
    const tRes = await integration.continueSetup(threadCtx, tStep.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(tRes.kind).toBe('error');
    if (tRes.kind === 'error') {
      expect(tRes.errorCode).toBe('thread_not_reached');
      expect(tRes.step?.kind).toBe('form');
    }

    expect(isLikelyThreadTarget({ addresses: ['2001:db8::99'], hasThreadBorderRouter: true })).toBe(true);
    expect(
      isLikelyThreadTarget({ addresses: ['192.0.2.10', 'fd00:db8::10'], hasThreadBorderRouter: true }),
    ).toBe(false);

    const ctx = fakeContext();
    const step = await integration.beginSetup(ctx, { found: null, host: null });
    if (step.kind !== 'step') throw new Error('expected step');

    harness.setInitialCommissionBehavior(async () => {
      throw new PasscodeMismatchError('Invalid setup passcode');
    });
    const wrongPass = await integration.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(wrongPass.kind).toBe('error');
    if (wrongPass.kind === 'error') expect(wrongPass.errorCode).toBe('wrong_code');

    harness.setInitialCommissionBehavior(async () => {
      throw new DeviceNotDiscoveredError('Commissionable device not discovered');
    });
    const notFound = await integration.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(notFound.kind).toBe('error');
    if (notFound.kind === 'error') expect(notFound.errorCode).toBe('not_found');

    expect(
      classifyCommissionError(new FabricTableFullError('Table full'), {
        likelyThread: false,
        foundCandidate: true,
      }).errorCode,
    ).toBe('refused');
    expect(
      classifyCommissionError(
        new DeviceAttestationError(DeviceAttestationCheck.ValidationError, 'DAC rejected'),
        { likelyThread: false, foundCandidate: true },
      ).errorCode,
    ).toBe('refused');
    expect(
      classifyCommissionError(new DeviceAlreadyCommissionedToThisFabricError('Already on fabric'), {
        likelyThread: false,
        foundCandidate: true,
      }).errorCode,
    ).toBe('already_set_up');

    const hostStep = await integration.beginSetup(ctx, { found: null, host: '192.0.2.99' });
    if (hostStep.kind !== 'step') throw new Error('expected step');
    harness.setInitialCommissionBehavior(async () => {
      throw new CommissioningTimeoutError('Commissioning timed out');
    });
    const timedOut = await integration.continueSetup(ctx, hostStep.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(timedOut.kind).toBe('error');
    if (timedOut.kind === 'error') expect(timedOut.errorCode).toBe('timed_out');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Cluster mapping: names (nameKey/nameNumber), 4-reading cap, AutoMode thermostat, bridges
// ---------------------------------------------------------------------------------------------------------------

describe('Matter cluster mapping, capability naming, reading cap, and Thermostat AutoMode', () => {
  const nowIso = '2026-01-15T12:00:00.000Z';

  it('uses HOUSE_NAME_KEYS for Whombat-named capabilities, disambiguates with nameNumber, and preserves device labels without nameKey', () => {
    const node: MatterNodeSnapshot = {
      nodeId: '10',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Living Room Fixtures' }),
        {
          number: 1,
          deviceTypes: [0x010d],
          clusters: {
            userLabel: {
              id: 'userLabel',
              features: {},
              attributes: { labelList: [{ label: 'name', value: 'Reading Spot' }] },
            },
            onOff: { id: 'onOff', features: { lighting: true }, attributes: { onOff: true } },
            levelControl: { id: 'levelControl', features: {}, attributes: { currentLevel: 127 } },
            colorControl: {
              id: 'colorControl',
              features: { colorTemperature: true, xy: true },
              attributes: {
                colorMode: 2,
                colorTemperatureMireds: 370,
                colorTempPhysicalMinMireds: 153,
                colorTempPhysicalMaxMireds: 500,
              },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x010a],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: false } } },
        },
        {
          number: 3,
          deviceTypes: [0x010f],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: true } } },
        },
        {
          number: 4,
          deviceTypes: [0x010f],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: false } } },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');

    const light = dev.capabilities.find((c) => c.key === 'ep1:light');
    expect(light?.name).toBe('Reading Spot');
    expect(light?.meta.nameKey).toBeUndefined();
    expect(light?.meta.nameNumber).toBeUndefined();

    const outlet = dev.capabilities.find((c) => c.key === 'ep2:switch');
    expect(outlet?.meta.nameKey).toBe('outlet');
    expect(outlet?.meta.nameNumber).toBeUndefined();

    const sw1 = dev.capabilities.find((c) => c.key === 'ep3:switch');
    const sw2 = dev.capabilities.find((c) => c.key === 'ep4:switch');
    expect(sw1?.meta.nameKey).toBe('switch');
    expect(sw1?.meta.nameNumber).toBe(1);
    expect(sw2?.meta.nameKey).toBe('switch');
    expect(sw2?.meta.nameNumber).toBe(2);
  });

  it('exposes Thermostat auto mode ONLY when the AutoMode feature is supported', () => {
    const node: MatterNodeSnapshot = {
      nodeId: '21',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Dual Thermostat' }),
        {
          number: 1,
          deviceTypes: [0x0301],
          clusters: {
            thermostat: {
              id: 'thermostat',
              features: { heating: true, cooling: true },
              attributes: {
                controlSequenceOfOperation: 4,
                localTemperature: 2050,
                occupiedHeatingSetpoint: 2100,
                occupiedCoolingSetpoint: 2500,
                systemMode: 4,
              },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x0301],
          clusters: {
            thermostat: {
              id: 'thermostat',
              features: { heating: true, cooling: true, autoMode: true },
              attributes: {
                localTemperature: 2050,
                occupiedHeatingSetpoint: 2100,
                occupiedCoolingSetpoint: 2500,
                systemMode: 1,
              },
            },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');
    expect(dev.capabilities.find((c) => c.key === 'ep1:climate')?.meta.hvacModes).toEqual([
      'off',
      'heat',
      'cool',
    ]);
    expect(dev.capabilities.find((c) => c.key === 'ep2:climate')?.meta.hvacModes).toEqual([
      'off',
      'heat',
      'cool',
      'auto',
    ]);
  });

  it('caps matter: true readings at four per device on multi-sensors while mapping all clusters accurately', () => {
    const node: MatterNodeSnapshot = {
      nodeId: '30',
      connected: true,
      endpoints: [
        {
          ...makeRootEndpoint({ nodeLabel: 'Multi-Sensor' }),
          clusters: {
            ...makeRootEndpoint({ nodeLabel: 'Multi-Sensor' }).clusters,
            powerSource: {
              id: 'powerSource',
              features: { battery: true },
              attributes: { batPercentRemaining: 170 },
            },
          },
        },
        {
          number: 1,
          deviceTypes: [0x0107, 0x0302, 0x0307, 0x0106, 0x0305],
          clusters: {
            occupancySensing: {
              id: 'occupancySensing',
              features: {},
              attributes: { occupancy: { occupied: true } },
            },
            temperatureMeasurement: {
              id: 'temperatureMeasurement',
              features: {},
              attributes: { measuredValue: 2145 },
            },
            relativeHumidityMeasurement: {
              id: 'relativeHumidityMeasurement',
              features: {},
              attributes: { measuredValue: 5430 },
            },
            illuminanceMeasurement: {
              id: 'illuminanceMeasurement',
              features: {},
              attributes: { measuredValue: 20001 },
            },
            pressureMeasurement: {
              id: 'pressureMeasurement',
              features: { extended: true },
              attributes: { measuredValue: 1013, scaledValue: 10132, scale: -1 },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x0015],
          clusters: { booleanState: { id: 'booleanState', features: {}, attributes: { stateValue: false } } },
        },
        {
          number: 3,
          deviceTypes: [0x0043],
          clusters: { booleanState: { id: 'booleanState', features: {}, attributes: { stateValue: true } } },
        },
        {
          number: 4,
          deviceTypes: [0x0076],
          clusters: {
            smokeCoAlarm: {
              id: 'smokeCoAlarm',
              features: { smokeAlarm: true, coAlarm: true },
              attributes: { smokeState: 2, coState: 0, batteryAlert: 1, hardwareFaultAlert: false },
            },
          },
        },
        {
          number: 5,
          deviceTypes: [0x0510],
          clusters: {
            electricalPowerMeasurement: {
              id: 'electricalPowerMeasurement',
              features: { alternatingCurrent: true },
              attributes: { activePower: 425000n, rmsVoltage: 231400n, rmsCurrent: 1840n },
            },
            electricalEnergyMeasurement: {
              id: 'electricalEnergyMeasurement',
              features: { importedEnergy: true, exportedEnergy: true, cumulativeEnergy: true },
              attributes: {
                cumulativeEnergyImported: { energy: 123456000n },
                cumulativeEnergyExported: { energy: 5000000n },
              },
            },
          },
        },
        {
          number: 6,
          deviceTypes: [0x002c],
          clusters: {
            airQuality: { id: 'airQuality', features: { fair: true }, attributes: { airQuality: 2 } },
            carbonDioxideConcentrationMeasurement: {
              id: 'carbonDioxideConcentrationMeasurement',
              features: { numericMeasurement: true },
              attributes: { measuredValue: 640, measurementUnit: 0 },
            },
            pm25ConcentrationMeasurement: {
              id: 'pm25ConcentrationMeasurement',
              features: { numericMeasurement: true },
              attributes: { measuredValue: 8.5, measurementUnit: 4 },
            },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');

    const primaryReadings = dev.capabilities.filter(
      (c) => (c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy') && c.meta.matter === true,
    );
    expect(primaryReadings.length).toBeLessThanOrEqual(MAX_MATTER_READINGS_PER_DEVICE);
    expect(primaryReadings).toHaveLength(4);
    expect(mapped.states.get('node:30::ep0:battery')).toMatchObject({ value: 85, unit: '%' });
    expect(mapped.states.get('node:30::ep1:temperature')).toMatchObject({ value: 21.45, temperature: 21.45 });
    expect(mapped.states.get('node:30::ep1:pressure')).toMatchObject({ value: 1013.2, unit: 'hPa' });
    expect(mapped.states.get('node:30::ep2:boolean_state')).toMatchObject({ on: true, contactOpen: true });
    expect(mapped.states.get('node:30::ep3:boolean_state')).toMatchObject({ on: true, value: true });
    expect(mapped.states.get('node:30::ep5:power')).toMatchObject({ powerW: 425, direction: 'import' });
    expect(mapped.states.get('node:30::ep5:energy')).toMatchObject({ energyKwh: 123.456, unit: 'kWh' });
    expect(mapped.states.get('node:30::ep6:co2')).toMatchObject({ value: 640, unit: 'ppm' });
  });

  it('expands Matter Bridges into the removable bridge node plus one NativeDevice per bridged node', () => {
    const bridgeNode: MatterNodeSnapshot = {
      nodeId: '40',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Example Bridge', productName: 'Matter Bridge' }),
        { number: 1, deviceTypes: [0x000e], partsList: [2, 4], clusters: {} },
        {
          number: 2,
          deviceTypes: [0x0013],
          partsList: [3],
          clusters: {
            bridgedDeviceBasicInformation: {
              id: 'bridgedDeviceBasicInformation',
              features: {},
              attributes: {
                nodeLabel: 'Hallway Bulb',
                vendorName: 'Example Lighting',
                productName: 'Spot',
                uniqueId: 'br-hall-1',
                reachable: true,
              },
            },
          },
        },
        {
          number: 3,
          deviceTypes: [0x0101],
          clusters: {
            onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
            levelControl: { id: 'levelControl', features: {}, attributes: { currentLevel: 254 } },
          },
        },
        {
          number: 4,
          deviceTypes: [0x0013, 0x010a],
          clusters: {
            bridgedDeviceBasicInformation: {
              id: 'bridgedDeviceBasicInformation',
              features: {},
              attributes: { nodeLabel: 'Unplugged Outlet', uniqueId: 'br-plug-2', reachable: false },
            },
            onOff: { id: 'onOff', features: {}, attributes: { onOff: false } },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(bridgeNode, nowIso);
    expect(mapped.devices).toHaveLength(3);
    expect(mapped.devices[0]?.key).toBe('node:40');
    expect(mapped.devices[0]?.name).toBe('Example Bridge');
    expect(mapped.devices[1]?.key).toBe('node:40:bridge:br-hall-1');
    expect(mapped.states.get('node:40:bridge:br-hall-1::ep3:light')).toMatchObject({
      available: true,
      on: true,
      brightness: 100,
    });
    expect(mapped.devices[2]?.key).toBe('node:40:bridge:br-plug-2');
    expect(mapped.states.get('node:40:bridge:br-plug-2::ep4:switch')).toMatchObject({
      available: false,
      stale: false,
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Runtime: events (system/skewed clocks, priming drops, count 0), DoorLock Unbolting & 10 s deadline
// ---------------------------------------------------------------------------------------------------------------

describe('Matter runtime: event hygiene, DoorLock Unbolting & 10 s abort deadline, and single-flight reconnect', () => {
  it('handles battery-button system and skewed epoch timestamps, drops priming/count-0 replays, and suppresses duplicate shortRelease', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Battery Button' }),
        {
          number: 1,
          deviceTypes: [0x000f],
          clusters: {
            switch: {
              id: 'switch',
              features: {
                momentarySwitch: true,
                momentarySwitchRelease: true,
                momentarySwitchMultiPress: true,
              },
              attributes: { numberOfPositions: 2, currentPosition: 0 },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x000f],
          clusters: {
            switch: {
              id: 'switch',
              features: { momentarySwitch: true, momentarySwitchRelease: true },
              attributes: { numberOfPositions: 2, currentPosition: 0 },
            },
          },
        },
      ],
    };

    const harness = createFakeBackend([node]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();

    const instance = await integration.start(ctx, makeSampleConfig(), ev);

    // 1. Replay during subscription's first priming report (subscriptionActive: false) -> DROPPED!
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 1 },
      timestampKind: 'epoch',
      resolvedTimestamp: ctx.now() - 1000,
      subscriptionActive: false,
    });
    expect(ev.pressed).toHaveLength(0);

    // 2. Live event from a device whose epoch clock runs more than 30 s behind (or ahead) is NOT dropped:
    // priming reports already block replays, so skewed clocks are stamped with ctx.now().
    const behindNow = ctx.now();
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 1 },
      timestampKind: 'epoch',
      resolvedTimestamp: behindNow - MAX_EPOCH_EVENT_AGE_MS - 15_000,
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(1);
    expect(ev.pressed[0]).toMatchObject({ kind: 'single', at: behindNow });

    const aheadNow = ctx.now();
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampKind: 'epoch',
      resolvedTimestamp: aheadNow + MAX_EPOCH_EVENT_AGE_MS + 15_000,
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(2);
    expect(ev.pressed[1]).toMatchObject({ kind: 'single', at: aheadNow });

    // 3. multiPressComplete with count 0 -> DROPPED!
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 0 },
      timestampKind: 'epoch',
      resolvedTimestamp: ctx.now(),
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(2);

    // 4. Multi-press button suppresses initialPress and shortRelease.
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'initialPress',
      payload: { newPosition: 1 },
      timestampKind: 'system',
      resolvedTimestamp: 12_345,
      subscriptionActive: true,
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampKind: 'system',
      resolvedTimestamp: 12_445,
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(2);

    // 5. Battery button sending system (uptime) timestamp uses ctx.now(), NOT 12_500 (1970)!
    const expectedNow = ctx.now();
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 2 },
      timestampKind: 'system',
      resolvedTimestamp: 12_500,
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(3);
    expect(ev.pressed[2]).toMatchObject({ kind: 'double', at: expectedNow });

    // 6. Fresh epoch event (5 s old) preserves the device's epoch timestamp.
    const recentEpoch = ctx.now() - 5_000;
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampKind: 'epoch',
      resolvedTimestamp: recentEpoch,
      subscriptionActive: true,
    });
    expect(ev.pressed).toHaveLength(4);
    expect(ev.pressed[3]).toMatchObject({ kind: 'single', at: recentEpoch });

    await instance.stop();
  });

  it('keeps door and other commands to the action’s deadline and signal', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Control Suite' }),
        {
          number: 1,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: {},
              attributes: { lockState: 1, requirePinForRemoteOperation: false },
            },
          },
        },
        {
          number: 4,
          deviceTypes: [0x002b],
          clusters: {
            fanControl: { id: 'fanControl', features: {}, attributes: { fanMode: 1, percentSetting: 30 } },
          },
        },
      ],
    };
    const harness = createFakeBackend([node]);
    const ctx = fakeContext();
    const instance = await createMatterIntegration(harness.backend).start(
      ctx,
      makeSampleConfig(),
      recordEvents(),
    );
    const unlock = (extra: { notAfter?: number; signal?: AbortSignal } = {}) =>
      instance.act(
        actionRequest({
          deviceKey: 'node:2',
          capabilityKey: 'ep1:lock',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
          ...extra,
        }),
      );
    const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };

    // Too late, or given up, before the command: nothing goes to the lock.
    expect(await unlock({ notAfter: ctx.now() })).toEqual(notReached);
    const gaveUp = new AbortController();
    gaveUp.abort();
    expect(await unlock({ signal: gaveUp.signal })).toEqual(notReached);
    expect(harness.executedOps).toHaveLength(0);

    let captured: AbortSignal | undefined;
    harness.setExecuteBehavior(async (_nodeId, _op, options) => {
      captured = options?.signal;
      return new Promise<void>(() => {
        // Never resolves: a session that is still being set up.
      });
    });

    // The door's own 10 s limit ends at the action's deadline when that comes first.
    const short = unlock({ notAfter: ctx.now() + 3_000 });
    ctx.advance(2_999);
    expect(captured?.aborted).toBe(false);
    ctx.advance(1);
    expect(captured?.aborted).toBe(true);
    expect(await short).toMatchObject({ outcome: 'not_confirmed' });

    // Given up while the command waits for its session: the wait is abandoned at once.
    const giveUp = new AbortController();
    const waiting = unlock({ signal: giveUp.signal });
    await Promise.resolve();
    giveUp.abort();
    expect(captured?.aborted).toBe(true);
    expect(await waiting).toMatchObject({ outcome: 'not_confirmed' });

    // Other commands carry the action's signal too, and aren't sent once it's too late.
    harness.executedOps.length = 0;
    harness.setExecuteBehavior(async () => {});
    const live = new AbortController();
    const fan = (extra: { notAfter?: number; signal?: AbortSignal }) =>
      instance.act(
        actionRequest({
          deviceKey: 'node:2',
          capabilityKey: 'ep4:fan',
          kind: 'fan',
          action: { kind: 'set_value', value: 80 },
          ...extra,
        }),
      );
    expect(await fan({ notAfter: ctx.now() - 1 })).toEqual(notReached);
    expect(harness.executedOps).toHaveLength(0);
    expect(await fan({ signal: live.signal })).toMatchObject({ outcome: 'done' });
    const sentSignal = harness.executedOps[0]?.options?.signal;
    expect(sentSignal?.aborted).toBe(false);
    live.abort();
    expect(sentSignal?.aborted).toBe(true);

    await instance.stop();
  });

  it('enforces DoorLock Unbolting safety and a hard 10 s abort deadline on door commands (never sent late)', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Control Suite' }),
        {
          number: 1,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: { unbolting: true },
              attributes: { lockState: 1, requirePinForRemoteOperation: false },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: {},
              attributes: { lockState: 1, requirePinForRemoteOperation: false },
            },
          },
        },
        {
          number: 3,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: { unbolting: true },
              attributes: { lockState: 1, requirePinForRemoteOperation: true },
            },
          },
        },
        {
          number: 4,
          deviceTypes: [0x002b],
          clusters: {
            fanControl: { id: 'fanControl', features: {}, attributes: { fanMode: 1, percentSetting: 30 } },
          },
        },
      ],
    };

    const harness = createFakeBackend([node]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const instance = await integration.start(ctx, makeSampleConfig(), recordEvents());

    const act = (
      capabilityKey: string,
      kind: NativeActionRequest['kind'],
      action: NativeActionRequest['action'],
    ) => instance.act(actionRequest({ deviceKey: 'node:2', capabilityKey, kind, action }));

    // SAFETY: Unbolting lock: unlock -> unboltDoor; open -> unlockDoor; lock -> lockDoor.
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'unlock' })).outcome).toBe('done');
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'open' })).outcome).toBe('done');
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'lock' })).outcome).toBe('done');
    expect(harness.executedOps.map((o) => o.operation)).toEqual([
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'unboltDoor', args: {} },
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'unlockDoor', args: {} },
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'lockDoor', args: {} },
    ]);
    expect(harness.executedOps.every((o) => o.options?.isDoor === true && Boolean(o.options?.signal))).toBe(
      true,
    );

    // Standard lock without Unbolting: unlock -> unlockDoor; open -> unsupported.
    harness.executedOps.length = 0;
    expect((await act('ep2:lock', 'lock', { kind: 'door', command: 'unlock' })).outcome).toBe('done');
    expect(harness.executedOps[0]?.operation).toMatchObject({ command: 'unlockDoor' });
    expect(await act('ep2:lock', 'lock', { kind: 'door', command: 'open' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });

    // PIN-requiring lock: needs_code.
    expect(await act('ep3:lock', 'lock', { kind: 'door', command: 'unlock' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'needs_code',
    });

    // Hard 10 s deadline on hanging door command: aborts signal at 10 s, answers not_confirmed, sent ONCE.
    harness.executedOps.length = 0;
    let capturedDoorSignal: AbortSignal | undefined;
    harness.setExecuteBehavior(async (_nodeId, _op, options) => {
      capturedDoorSignal = options?.signal;
      return new Promise<void>(() => {
        // Never resolves: simulates a hung transport / reconnect wait.
      });
    });

    const pendingUnlock = act('ep1:lock', 'lock', { kind: 'door', command: 'unlock' });
    ctx.advance(DOOR_ACTION_DEADLINE_MS - 1);
    expect(capturedDoorSignal?.aborted).toBe(false);
    ctx.advance(1);
    expect(capturedDoorSignal?.aborted).toBe(true);
    expect(await pendingUnlock).toMatchObject({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
    });
    expect(harness.executedOps).toHaveLength(1);

    // Dropped session on door command (requireExistingSession) -> not_reached (never sent!).
    harness.setExecuteBehavior(async () => {
      throw new SessionClosedError('No active session');
    });
    expect(await act('ep1:lock', 'lock', { kind: 'door', command: 'lock' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'not_reached',
    });

    // Real matter.js status & transport errors.
    harness.setExecuteBehavior(async () => {
      throw new NoResponseTimeoutError('Exchange timed out');
    });
    expect(await act('ep4:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
    });

    expect(
      classifyActionError(new StatusResponseError('Out of bounds', Status.ConstraintError)).errorCode,
    ).toBe('out_of_range');
    expect(classifyActionError(new StatusResponseError('Denied', Status.UnsupportedAccess)).errorCode).toBe(
      'not_allowed',
    );
    expect(classifyActionError(new StatusResponseError('Bad state', Status.InvalidInState)).errorCode).toBe(
      'unsupported',
    );
    expect(classifyActionError(new StatusResponseError('No cmd', Status.UnsupportedCommand)).errorCode).toBe(
      'unsupported',
    );
    expect(classifyActionError(new PeerUnreachableError(Seconds(5))).errorCode).toBe('not_reached');

    await instance.stop();
  });

  it('tracks in-flight reconnect per node so a second disconnect never starts a duplicate reconnect loop', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint(),
        {
          number: 1,
          deviceTypes: [0x010a],
          clusters: { onOff: { id: 'onOff', features: {}, attributes: { onOff: true } } },
        },
      ],
    };

    const harness = createFakeBackend([node]);
    let resolveFirstReconnect: (() => void) | null = null;
    harness.setReconnectBehavior(
      () =>
        new Promise<void>((resolve) => {
          resolveFirstReconnect = resolve;
        }),
    );

    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();

    const instance = await integration.start(ctx, makeSampleConfig(), ev);
    expect(ev.healths).toEqual([true]);

    harness.pushConnection('2', false);
    expect(ev.healths).toEqual([true, false]);

    ctx.advance(5_000);
    await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2']);

    // Second disconnect while reconnect is in-flight must NOT start a second loop.
    harness.pushConnection('2', false);
    ctx.advance(60_000);
    await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2']);

    const finishFirst = resolveFirstReconnect as (() => void) | null;
    if (finishFirst) finishFirst();
    harness.setReconnectBehavior(async () => {});
    for (let i = 0; i < 6; i++) await Promise.resolve();

    ctx.advance(9_999);
    expect(harness.reconnectCalls).toEqual(['2']);
    ctx.advance(1);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2', '2']);

    harness.pushConnection('2', true);
    expect(ev.healths).toEqual([true, false, true]);
    ctx.advance(60_000);
    expect(harness.reconnectCalls).toHaveLength(2);

    ctx.abort();
    await Promise.resolve();
    expect(harness.closedCount).toBe(1);
    expect(
      await instance.act(
        actionRequest({
          deviceKey: 'node:2',
          capabilityKey: 'ep1:switch',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
  });
});
