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
import { describe, expect, it } from 'vitest';
import type { NativeActionRequest } from '../integration.js';
import { createMemoryStore, fakeContext, recordEvents } from '../testing.js';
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
  DEFAULT_FABRIC_LABEL,
  MATTER_CONFIG_VERSION,
  MATTER_CONTROLLER_PORT,
  MATTER_MDNS_PORT,
  type MatterConfig,
  MatterConfigSchema,
  type MatterControllerBackend,
  MatterFabricMismatchError,
  type MatterInitialCommissionInput,
  type MatterInitialCommissionOutcome,
  type MatterPeerCommissionInput,
  type MatterPeerCommissionOutcome,
  type MatterPeerRecord,
  type MatterRuntimeCallbacks,
  type MatterRuntimeSession,
  verifyLoadedFabricId,
} from './controller.js';
import { createMatterIntegration, MATTER_TEXT_KEYS, matter } from './index.js';
import { attachMatterLogger } from './logging.js';
import { classifyCommissionError, isLikelyThreadTarget, parseMatterPairingCode } from './pairing.js';
import {
  classifyMatterStorageContext,
  MATTER_STORE_COALESCE_MS,
  MAX_FABRIC_STORAGE_BYTES,
  WhombatMatterStorageDriver,
} from './storage.js';

// ---------------------------------------------------------------------------------------------------------------
// Recorded Matter node fixtures (made-up devices + RFC 5737 / ULA example addresses)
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
    addresses: ['192.0.2.10'],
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
  decommissionCalls: string[];
  removeAllCalls: MatterConfig[];
  executedOps: { nodeId: string; operation: MatterOperation }[];
  reconnectCalls: string[];
  closedCount: number;
  setInitialCommissionBehavior(
    fn: (input: MatterInitialCommissionInput) => Promise<MatterInitialCommissionOutcome>,
  ): void;
  setPeerCommissionBehavior(
    fn: (input: MatterPeerCommissionInput) => Promise<MatterPeerCommissionOutcome>,
  ): void;
  setExecuteBehavior(fn: (nodeId: string, op: MatterOperation) => Promise<void>): void;
  setReconnectBehavior(fn: (nodeId: string) => Promise<void>): void;
  setSessionFabricId(fabricId: string | null): void;
  setStartError(err: Error | null): void;
  setPeerAddresses(nodeId: string, addresses: string[]): void;
  setInitialSnapshots(snaps: MatterNodeSnapshot[]): void;
  pushSnapshot(snap: MatterNodeSnapshot): void;
  pushConnection(nodeId: string, connected: boolean): void;
  pushEvent(ev: Parameters<MatterRuntimeCallbacks['onClusterEvent']>[0]): void;
}

function createFakeBackend(initialSnapshots: MatterNodeSnapshot[] = []): FakeBackendHarness {
  let snapshots = initialSnapshots;
  let callbacks: MatterRuntimeCallbacks | null = null;
  let sessionFabricId: string | null = '1234567890';
  let startError: Error | null = null;
  const peerAddressMap = new Map<string, string[]>();

  let initialCommissionFn: (input: MatterInitialCommissionInput) => Promise<MatterInitialCommissionOutcome> =
    async (input) => {
      const peer = makeSamplePeer({ foundKey: input.foundKey ?? 'matter:ri:LAMP0001' });
      return {
        config: makeSampleConfig({ controllerId: input.controllerId, peers: [peer] }),
        peer,
        snapshot: snapshots[0] ?? { nodeId: '2', connected: true, endpoints: [makeRootEndpoint()] },
      };
    };

  let peerCommissionFn: (input: MatterPeerCommissionInput) => Promise<MatterPeerCommissionOutcome> = async (
    input,
  ) => {
    const peer = makeSamplePeer({
      nodeId: '3',
      uniqueKey: 'matter:65521:32770:uid:uid-plug-002',
      deviceName: 'Kitchen Plug',
      productName: 'Smart Plug',
      serialNumber: 'EX-PLUG-002',
      uniqueId: 'uid-plug-002',
      productId: 0x8002,
      foundKey: input.foundKey ?? 'matter:ri:PLUG0002',
      addresses: ['192.0.2.20'],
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

  let executeFn: (nodeId: string, op: MatterOperation) => Promise<void> = async () => {};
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
    setPeerAddresses(nodeId, addresses) {
      peerAddressMap.set(nodeId, addresses);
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
    backend: {
      async commissionInitial(_ctx, input) {
        harness.initialCommissionCalls.push(input);
        return initialCommissionFn(input);
      },
      async start(_ctx, config, cb): Promise<MatterRuntimeSession> {
        if (startError) throw startError;
        callbacks = cb;
        return {
          fabricId: sessionFabricId,
          snapshots: () => snapshots,
          peerAddresses: (nodeId) => peerAddressMap.get(nodeId) ?? [],
          async commissionPeer(_setupCtx, input) {
            harness.peerCommissionCalls.push(input);
            return peerCommissionFn(input);
          },
          async decommissionPeer(_removeCtx, nodeId) {
            harness.decommissionCalls.push(nodeId);
            return { ...config.fabricStorage };
          },
          async execute(nodeId, operation) {
            harness.executedOps.push({ nodeId, operation });
            await executeFn(nodeId, operation);
          },
          async reconnect(nodeId) {
            harness.reconnectCalls.push(nodeId);
            await reconnectFn(nodeId);
          },
          exportFabricStorage: () => ({ ...config.fabricStorage }),
          async close() {
            harness.closedCount += 1;
            callbacks = null;
          },
        };
      },
      async removeAll(_ctx, config) {
        harness.removeAllCalls.push(config);
      },
    },
  };
  return harness;
}

function makeNoopNetwork(boundSockets: UdpSocketOptions[]): Network {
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
        async close() {},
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
// 1. Metadata, process-takeover bootstrap, logging, sealed vs coalesced storage, and color math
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

  it('keeps fabric keys strictly in sealed config, coalesces cache writes (~30 s), and caps fabricStorage size', async () => {
    expect(classifyMatterStorageContext('certificates')).toBe('sealed');
    expect(classifyMatterStorageContext('fabrics')).toBe('sealed');
    expect(classifyMatterStorageContext('fabrics.fabric-1')).toBe('sealed');
    expect(classifyMatterStorageContext('root.controller')).toBe('sealed');
    expect(classifyMatterStorageContext('nodes.peer1.endpoints.0.commissioning')).toBe('sealed');
    expect(classifyMatterStorageContext('sessions')).toBe('volatile');
    expect(classifyMatterStorageContext('sessions.resumptionRecords')).toBe('volatile');
    expect(classifyMatterStorageContext('nodes.peer1.endpoints.1.onOff')).toBe('cache');
    expect(classifyMatterStorageContext('nodes.peer1.cache')).toBe('cache');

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
    // Attribute cache and session tickets must NOT leak into exportFabricSnapshot().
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

    // Boot with coalesced store writes (30 s interval, never Instant).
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

    // Mutate sealed context: fires onSealedChange, NEVER writes sealed keys into unsealed ctx.store.
    await runtimeDriver.set(['root', 'controller'], 'nextNodeId', 3n);
    expect(sealedMutations).toBe(1);
    // Write attribute cache repeatedly: buffered until 30 s elapse.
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
    // Verify no sealed keys ever landed in hostStore.
    expect([...hostStore.entries.keys()].some((k) => k.includes('certificates'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('root.controller'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('commissioning'))).toBe(false);
    await runtimeDriver.close();

    // Verify size cap enforcement in both driver export and MatterConfigSchema.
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

  it('builds a real @matter/main ServerNode on UDP 5541, verifies fabricId on start, and never creates a silent new fabric', async () => {
    const boundSockets: UdpSocketOptions[] = [];
    const testRoot = new Environment('test-matter-root');
    const crypto = new StandardCrypto();
    testRoot.set(Crypto, crypto);
    testRoot.set(Entropy, crypto);
    testRoot.set(Network, makeNoopNetwork(boundSockets));

    // Step 1: Create initial controller fabric and export sealed snapshot.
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
    const sealed = driver.exportFabricSnapshot();
    expect(sealed.certificates).toBeDefined();
    expect(sealed.fabrics).toBeDefined();
    // Unsealed hostStore must hold zero sealed key contexts (certs, fabrics, NOCs, group keys, passcodes).
    expect([...hostStore.entries.keys()].some((k) => k.includes('certificates'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('fabrics'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('operationalCredentials'))).toBe(false);
    expect([...hostStore.entries.keys()].some((k) => k.includes('passcode'))).toBe(false);

    // Step 2: Re-open from sealed snapshot with matching fabricId -> passes verification.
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

    // Step 3: Re-open with WRONG fabricId -> throws MatterFabricMismatchError, never creates a new fabric.
    const wrongId = await createControllerServer({
      controllerId: 'ctrl-unit-mismatch',
      adminFabricLabel: DEFAULT_FABRIC_LABEL,
      store: createMemoryStore(),
      sealedSnapshot: sealed,
      parentEnvironment: testRoot,
      autoStartCommissionedPeers: false,
    });
    await expect(verifyLoadedFabricId(wrongId.server, '999999999999')).rejects.toThrow(
      MatterFabricMismatchError,
    );
    await wrongId.server.close();

    // Step 4: Re-open with EMPTY sealed snapshot -> throws MatterFabricMismatchError, fabric count remains 0.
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
      await instance.act({
        deviceKey: 'node:2',
        capabilityKey: 'ep1:light',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });

    // Also verify when backend itself throws MatterFabricMismatchError before starting.
    const harness2 = createFakeBackend();
    harness2.setStartError(new MatterFabricMismatchError('1234567890', []));
    const integration2 = createMatterIntegration(harness2.backend);
    const ev2 = recordEvents();
    const errors2: string[] = [];
    const ctx2 = fakeContext();
    ctx2.log.error = (msg) => errors2.push(msg);
    await integration2.start(ctx2, makeSampleConfig(), ev2);
    expect(ev2.healths).toEqual([false]);
    expect(errors2).toHaveLength(1);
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
// 2. Discovery, single-controller setup, multi-device commissioning, pre-pairing duplicate check, unpairing
// ---------------------------------------------------------------------------------------------------------------

describe('Matter discovery, single-controller setup, duplicate prevention, and unpairing', () => {
  it('discovers open commissioning windows via mDNS with model: null (no invented English prose)', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'A1B2C3D4E5F60001',
            host: 'lamp-01.local',
            addresses: ['fd00:db8::10', '192.0.2.10'],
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

  it('uses a form step, discovers found devices without directHost (tries all IPv6/IPv4), and uses directHost only when typed', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'LAMP001',
            host: 'lamp.local',
            addresses: ['fd00:db8::10', '192.0.2.10'],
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

    const done = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.title).toBe('Matter');
    expect(done.uniqueKey).toBe('matter');
    // Crucial: found device commissions via matter.js discovery (`directHost: null`), NOT `forDescriptor`.
    expect(harness.initialCommissionCalls[0]?.directHost).toBeNull();
    expect(harness.initialCommissionCalls[0]?.directPort).toBeNull();

    // Explicitly typed host uses directHost (and parses host:port or [IPv6]:port).
    const typedStep = await integration.beginSetup(ctx, { found: null, host: '[fd00:db8::42]:5540' });
    if (typedStep.kind !== 'step') throw new Error('expected step');
    const typedDone = await integration.continueSetup(ctx, typedStep.state, {
      kind: 'form',
      values: { code: VALID_QR_ON_IP },
    });
    expect(typedDone.kind).toBe('done');
    expect(harness.initialCommissionCalls[1]?.directHost).toBe('fd00:db8::42');
    expect(harness.initialCommissionCalls[1]?.directPort).toBe(5540);
    expect(harness.initialCommissionCalls[1]?.pairing.kind).toBe('qr');
  });

  it('commissions additional devices onto the running single controller, blocks duplicates BEFORE pairing, and unpairs on removeDevice/remove', async () => {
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
    harness.setPeerAddresses('2', ['192.0.2.10']);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'PLUG002',
            host: 'plug.local',
            addresses: ['192.0.2.20'],
            port: 5540,
            txt: { CM: '2', D: '2222', VP: '65521+32770', DN: 'Kitchen Plug', RI: 'PLUG0002' },
          },
        ],
      },
    });
    const ev = recordEvents();

    const initialConfig = makeSampleConfig();
    const instance = await integration.start(ctx, initialConfig, ev);
    expect(instance.devices().map((d) => d.key)).toEqual(['node:2']);

    // Duplicate check BEFORE pairing #1: found device with already-recorded foundKey rejected in beginSetup.
    const dupBegin = await instance.beginSetup?.({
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
    });
    expect(dupBegin?.kind).toBe('error');
    if (dupBegin?.kind === 'error') expect(dupBegin.errorCode).toBe('already_set_up');
    expect(harness.peerCommissionCalls).toHaveLength(0);

    // Duplicate check BEFORE pairing #2: typed IP of already-commissioned peer rejected before calling commissionPeer.
    const dupHostStep = await instance.beginSetup?.({ found: null, host: '192.0.2.10' });
    if (dupHostStep?.kind !== 'step') throw new Error('expected step');
    const dupHostResult = await instance.continueSetup?.(dupHostStep.state, {
      kind: 'form',
      values: { code: VALID_QR_ON_IP },
    });
    expect(dupHostResult?.kind).toBe('error');
    if (dupHostResult?.kind === 'error') expect(dupHostResult.errorCode).toBe('already_set_up');
    expect(harness.peerCommissionCalls).toHaveLength(0);

    // Add a genuinely new second device on the same running controller.
    const addStep = await instance.beginSetup?.({ found: null, host: null });
    expect(addStep?.kind).toBe('step');
    if (addStep?.kind !== 'step') return;
    const addDone = await instance.continueSetup?.(addStep.state, {
      kind: 'form',
      values: { code: VALID_QR_SECOND_DEVICE },
    });
    expect(addDone?.kind).toBe('done');
    if (addDone?.kind !== 'done') return;
    expect(addDone.uniqueKey).toBe('matter');
    expect(addDone.title).toBe('Kitchen Plug');
    expect(harness.peerCommissionCalls).toHaveLength(1);
    expect(harness.peerCommissionCalls[0]?.directHost).toBeNull();
    expect(instance.devices().map((d) => d.key)).toEqual(['node:2', 'node:3']);
    expect(ev.configs).toHaveLength(1);
    const updatedConfig = ev.configs[0] as MatterConfig;
    expect(updatedConfig.peers.map((p) => p.nodeId)).toEqual(['2', '3']);

    // removeDevice sends RemoveFabric (decommissionPeer) and forgets the peer, updating devices & sealed config.
    await instance.removeDevice?.('node:3');
    expect(harness.decommissionCalls).toEqual(['3']);
    expect(instance.devices().map((d) => d.key)).toEqual(['node:2']);
    expect(ev.configs).toHaveLength(2);
    expect((ev.configs[1] as MatterConfig).peers.map((p) => p.nodeId)).toEqual(['2']);

    await instance.stop();

    // remove() on the definition unpairs all devices on the fabric.
    await integration.remove?.(ctx, ev.configs[1] as MatterConfig);
    expect(harness.removeAllCalls).toHaveLength(1);
  });

  it('classifies real matter.js commissioning errors and detects unreachable Thread devices', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);

    // Unreachable Thread device (IPv6 ULA + border router) with real PeerUnreachableError.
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

    // Test every real matter.js error class directly and through continueSetup.
    const ctx = fakeContext();
    const step = await integration.beginSetup(ctx, { found: null, host: null });
    if (step.kind !== 'step') throw new Error('expected step');

    // Malformed code
    const badFormat = await integration.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { code: '0000-000-0000' },
    });
    expect(badFormat.kind).toBe('error');
    if (badFormat.kind === 'error') expect(badFormat.errorCode).toBe('wrong_code');

    // Real PasscodeMismatchError -> wrong_code
    harness.setInitialCommissionBehavior(async () => {
      throw new PasscodeMismatchError('Invalid setup passcode');
    });
    const wrongPass = await integration.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(wrongPass.kind).toBe('error');
    if (wrongPass.kind === 'error') expect(wrongPass.errorCode).toBe('wrong_code');

    // Real DeviceNotDiscoveredError -> not_found (or thread_not_reached on Thread)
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
      classifyCommissionError(new DeviceNotDiscoveredError('missing'), {
        likelyThread: true,
        foundCandidate: false,
      }).errorCode,
    ).toBe('thread_not_reached');

    // Real FabricTableFullError & DeviceAttestationError -> refused
    expect(
      classifyCommissionError(new FabricTableFullError('Table full'), {
        likelyThread: false,
        foundCandidate: true,
      }).errorCode,
    ).toBe('refused');
    expect(
      classifyCommissionError(
        new DeviceAttestationError(DeviceAttestationCheck.ValidationError, 'DAC rejected'),
        {
          likelyThread: false,
          foundCandidate: true,
        },
      ).errorCode,
    ).toBe('refused');

    // Real DeviceAlreadyCommissionedToThisFabricError -> already_set_up
    expect(
      classifyCommissionError(new DeviceAlreadyCommissionedToThisFabricError('Already on fabric'), {
        likelyThread: false,
        foundCandidate: true,
      }).errorCode,
    ).toBe('already_set_up');

    // Real PeerUnreachableError & CommissioningTimeoutError on known IPv4 host
    const hostStep = await integration.beginSetup(ctx, { found: null, host: '192.0.2.99' });
    if (hostStep.kind !== 'step') throw new Error('expected step');
    harness.setInitialCommissionBehavior(async () => {
      throw new PeerUnreachableError(Seconds(5));
    });
    const unreach = await integration.continueSetup(ctx, hostStep.state, {
      kind: 'form',
      values: { code: VALID_MANUAL_11 },
    });
    expect(unreach.kind).toBe('error');
    if (unreach.kind === 'error') expect(unreach.errorCode).toBe('not_reached');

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
// 3. Cluster mapping: names (nameKey/nameNumber), 4-reading cap, AutoMode thermostat, bridges, all clusters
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

    // Device-labeled endpoint keeps its own label and has NO nameKey / nameNumber.
    const light = dev.capabilities.find((c) => c.key === 'ep1:light');
    expect(light?.name).toBe('Reading Spot');
    expect(light?.meta.nameKey).toBeUndefined();
    expect(light?.meta.nameNumber).toBeUndefined();

    // Unique Whombat-named capability gets nameKey with no nameNumber.
    const outlet = dev.capabilities.find((c) => c.key === 'ep2:switch');
    expect(outlet?.meta.nameKey).toBe('outlet');
    expect(outlet?.meta.nameNumber).toBeUndefined();
    expect(outlet?.meta.deviceClass).toBe('outlet');

    // Two unlabeled switches share nameKey 'switch' -> numbered 1 and 2 via meta.nameNumber.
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
              // Heating + cooling WITHOUT AutoMode feature!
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
            totalVolatileOrganicCompoundsConcentrationMeasurement: {
              id: 'totalVolatileOrganicCompoundsConcentrationMeasurement',
              features: { levelIndication: true },
              attributes: { levelValue: 2 },
            },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');

    // Enforce calm cap: at most four `matter: true` readings per device, prioritizing safety alarms.
    const primaryReadings = dev.capabilities.filter(
      (c) => (c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy') && c.meta.matter === true,
    );
    expect(primaryReadings.length).toBeLessThanOrEqual(MAX_MATTER_READINGS_PER_DEVICE);
    expect(primaryReadings).toHaveLength(4);
    expect(primaryReadings.map((c) => c.key)).toEqual([
      'ep2:boolean_state',
      'ep3:boolean_state',
      'ep4:smoke',
      'ep4:co',
    ]);
    // Lower-priority readings move under More detail (`matter: false`) while preserving exact values & units.
    expect(dev.capabilities.find((c) => c.key === 'ep1:illuminance')?.meta.matter).toBe(false);
    expect(dev.capabilities.find((c) => c.key === 'ep1:pressure')?.meta.matter).toBe(false);
    expect(dev.capabilities.find((c) => c.key === 'ep0:battery')?.meta.matter).toBe(false);
    expect(mapped.states.get('node:30::ep0:battery')).toMatchObject({ value: 85, unit: '%' });
    expect(mapped.states.get('node:30::ep1:temperature')).toMatchObject({ value: 21.45, temperature: 21.45 });
    expect(mapped.states.get('node:30::ep1:humidity')).toMatchObject({ value: 54.3, unit: '%' });
    expect(mapped.states.get('node:30::ep1:illuminance')).toMatchObject({ value: 100, unit: 'lx' });
    expect(mapped.states.get('node:30::ep1:pressure')).toMatchObject({ value: 1013.2, unit: 'hPa' });
    expect(mapped.states.get('node:30::ep2:boolean_state')).toMatchObject({
      on: true,
      contactOpen: true,
      value: true,
    });
    expect(mapped.states.get('node:30::ep3:boolean_state')).toMatchObject({ on: true, value: true });
    expect(mapped.states.get('node:30::ep5:power')).toMatchObject({
      powerW: 425,
      direction: 'import',
      unit: 'W',
    });
    expect(mapped.states.get('node:30::ep5:energy')).toMatchObject({ energyKwh: 123.456, unit: 'kWh' });
    expect(mapped.states.get('node:30::ep6:co2')).toMatchObject({ value: 640, unit: 'ppm' });
    expect(mapped.states.get('node:30::ep6:pm25')).toMatchObject({ value: 8.5, unit: 'µg/m³' });
  });

  it('expands Matter Bridges into one NativeDevice per bridged node with per-device reachability', () => {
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
              attributes: {
                nodeLabel: 'Unplugged Outlet',
                uniqueId: 'br-plug-2',
                reachable: false,
              },
            },
            onOff: { id: 'onOff', features: {}, attributes: { onOff: false } },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(bridgeNode, nowIso);
    expect(mapped.devices).toHaveLength(2);
    expect(mapped.devices[0]?.key).toBe('node:40:bridge:br-hall-1');
    expect(mapped.states.get('node:40:bridge:br-hall-1::ep3:light')).toMatchObject({
      available: true,
      on: true,
      brightness: 100,
    });
    expect(mapped.devices[1]?.key).toBe('node:40:bridge:br-plug-2');
    expect(mapped.states.get('node:40:bridge:br-plug-2::ep4:switch')).toMatchObject({
      available: false,
      stale: false,
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 4. Runtime: multi-press switches, DoorLock Unbolting, real action errors, single-flight reconnects
// ---------------------------------------------------------------------------------------------------------------

describe('Matter runtime: multi-press buttons, DoorLock Unbolting, real error classes, and single-flight reconnect', () => {
  it('suppresses shortRelease on momentarySwitchMultiPress buttons so single presses emit only via multiPressComplete', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Wireless Buttons' }),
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

    // Multi-press button (ep1): initialPress AND shortRelease must be suppressed; only multiPressComplete + longPress emit.
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'initialPress',
      payload: { newPosition: 1 },
      timestampMs: ctx.now(),
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampMs: ctx.now() + 100,
    });
    expect(ev.pressed).toHaveLength(0);

    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 1 },
      timestampMs: ctx.now() + 300,
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 2 },
      timestampMs: ctx.now() + 800,
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 3 },
      timestampMs: ctx.now() + 1400,
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 1,
      cluster: 'switch',
      eventName: 'longPress',
      payload: { newPosition: 1 },
      timestampMs: ctx.now() + 2000,
    });
    expect(ev.pressed.map((p) => p.kind)).toEqual(['single', 'double', 'multi_3', 'long']);

    // Release-only button without multi-press (ep2): shortRelease emits 'single'.
    ev.pressed.length = 0;
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampMs: ctx.now() + 2500,
    });
    expect(ev.pressed.map((p) => p.kind)).toEqual(['single']);

    await instance.stop();
  });

  it('sends unboltDoor for unlock and unlockDoor only for open on Unbolting locks, and maps real matter.js action errors', async () => {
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
          deviceTypes: [0x0301],
          clusters: {
            thermostat: {
              id: 'thermostat',
              features: { heating: true, cooling: true },
              attributes: {
                localTemperature: 2000,
                occupiedHeatingSetpoint: 2000,
                occupiedCoolingSetpoint: 2400,
                minHeatSetpointLimit: 500,
                maxHeatSetpointLimit: 3000,
                systemMode: 4,
              },
            },
          },
        },
        {
          number: 5,
          deviceTypes: [0x0202],
          clusters: {
            windowCovering: {
              id: 'windowCovering',
              features: { lift: true, positionAwareLift: true },
              attributes: {
                type: 0,
                currentPositionLiftPercent100ths: 5000,
                operationalStatus: { global: 0 },
              },
            },
          },
        },
        {
          number: 6,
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
    ) => instance.act({ deviceKey: 'node:2', capabilityKey, kind, action });

    // SAFETY: Unbolting lock (ep1): unlock -> unboltDoor (does NOT pull latch); open -> unlockDoor; lock -> lockDoor.
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'unlock' })).outcome).toBe('done');
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'open' })).outcome).toBe('done');
    expect((await act('ep1:lock', 'lock', { kind: 'door', command: 'lock' })).outcome).toBe('done');
    expect(harness.executedOps.map((o) => o.operation)).toEqual([
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'unboltDoor', args: {} },
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'unlockDoor', args: {} },
      { kind: 'command', endpointNumber: 1, cluster: 'doorLock', command: 'lockDoor', args: {} },
    ]);

    // Standard lock without Unbolting (ep2): unlock -> unlockDoor; open -> unsupported.
    harness.executedOps.length = 0;
    expect((await act('ep2:lock', 'lock', { kind: 'door', command: 'unlock' })).outcome).toBe('done');
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 2,
      cluster: 'doorLock',
      command: 'unlockDoor',
      args: {},
    });
    expect(await act('ep2:lock', 'lock', { kind: 'door', command: 'open' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });

    // PIN-requiring lock (ep3): always needs_code.
    expect(await act('ep3:lock', 'lock', { kind: 'door', command: 'unlock' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'needs_code',
    });

    // Thermostat without AutoMode rejects 'auto'.
    expect(await act('ep4:climate', 'climate', { kind: 'set_climate_mode', mode: 'auto' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });

    // Cover polarity: 75% open -> 2500 hundredths closed.
    harness.executedOps.length = 0;
    expect((await act('ep5:cover', 'cover', { kind: 'set_cover', position: 75 })).outcome).toBe('done');
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 5,
      cluster: 'windowCovering',
      command: 'goToLiftPercentage',
      args: { liftPercent100thsValue: 2500 },
    });

    // Real matter.js error classes on actions (never retried on timeout!).
    harness.executedOps.length = 0;
    harness.setExecuteBehavior(async () => {
      throw new NoResponseTimeoutError('Exchange timed out');
    });
    expect(await act('ep1:lock', 'lock', { kind: 'door', command: 'lock' })).toMatchObject({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
    });
    expect(harness.executedOps).toHaveLength(1);

    harness.setExecuteBehavior(async () => {
      throw new StatusResponseError('Out of bounds', Status.ConstraintError);
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'out_of_range',
    });

    harness.setExecuteBehavior(async () => {
      throw new StatusResponseError('Access denied', Status.UnsupportedAccess);
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'not_allowed',
    });

    harness.setExecuteBehavior(async () => {
      throw new StatusResponseError('Wrong state', Status.InvalidInState);
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });

    harness.setExecuteBehavior(async () => {
      throw new StatusResponseError('No such command', Status.UnsupportedCommand);
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'unsupported',
    });

    harness.setExecuteBehavior(async () => {
      throw new PeerUnreachableError(Seconds(5));
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'not_reached',
    });

    // Direct unit checks for wrapped cause error chains.
    expect(
      classifyActionError(new Error('Wrapper', { cause: new StatusResponseError('Busy', Status.Busy) }))
        .errorCode,
    ).toBe('refused');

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

    // First disconnect -> schedules 5 s timer.
    harness.pushConnection('2', false);
    expect(ev.healths).toEqual([true, false]);

    // Advance 5 s -> first reconnect starts and stays in-flight!
    ctx.advance(5_000);
    await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2']);

    // Second disconnect arrives WHILE first reconnect is still in-flight!
    harness.pushConnection('2', false);
    ctx.advance(60_000);
    await Promise.resolve();
    // Must NOT have started a second parallel reconnect loop!
    expect(harness.reconnectCalls).toEqual(['2']);

    // Once the in-flight reconnect finishes (still offline), next single backoff attempt runs after 10 s.
    const finishFirst = resolveFirstReconnect as (() => void) | null;
    if (finishFirst) finishFirst();
    harness.setReconnectBehavior(async () => {});
    for (let i = 0; i < 6; i++) await Promise.resolve();

    ctx.advance(9_999);
    expect(harness.reconnectCalls).toEqual(['2']);
    ctx.advance(1);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2', '2']);

    // Comes back online -> cancels backoff; signal abort closes cleanly.
    harness.pushConnection('2', true);
    expect(ev.healths).toEqual([true, false, true]);
    ctx.advance(60_000);
    expect(harness.reconnectCalls).toHaveLength(2);

    ctx.abort();
    await Promise.resolve();
    expect(harness.closedCount).toBe(1);
    expect(
      await instance.act({
        deviceKey: 'node:2',
        capabilityKey: 'ep1:switch',
        kind: 'switch',
        action: { kind: 'turn_off' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'unavailable' });
  });
});
