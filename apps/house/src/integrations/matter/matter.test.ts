import {
  ControllerBehavior,
  Crypto,
  Entropy,
  Environment,
  Filesystem,
  Network,
  StandardCrypto,
  StorageService,
  type UdpSocket,
  type UdpSocketOptions,
} from '@matter/main';
import {
  CommissioningFlowType,
  DiscoveryCapabilitiesSchema,
  ManualPairingCodeCodec,
  QrPairingCodeCodec,
  VendorId,
} from '@matter/main/types';
import { describe, expect, it } from 'vitest';
import type { NativeActionRequest } from '../integration.js';
import { createMemoryStore, fakeContext, recordEvents } from '../testing.js';
import {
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
  type MatterCommissionInput,
  type MatterCommissionOutcome,
  type MatterConfig,
  MatterConfigSchema,
  type MatterControllerBackend,
  type MatterRuntimeCallbacks,
  type MatterRuntimeSession,
} from './controller.js';
import { createMatterIntegration, MATTER_TEXT_KEYS, matter } from './index.js';
import { classifyCommissionError, isLikelyThreadTarget, parseMatterPairingCode } from './pairing.js';
import { WhombatMatterStorageDriver } from './storage.js';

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

function makeSampleConfig(overrides: Partial<MatterConfig> = {}): MatterConfig {
  return {
    controllerId: 'ctrl-test-01',
    adminFabricLabel: DEFAULT_FABRIC_LABEL,
    fabricId: '1234567890',
    adminNodeId: '1',
    peerNodeId: '2',
    deviceName: 'Desk Lamp',
    vendorName: 'Example Lighting',
    productName: 'Warm Bulb Pro',
    serialNumber: 'EX-LAMP-001',
    uniqueId: 'uid-lamp-001',
    fabricStorage: {
      certificates: { rootCertId: '"0"' },
      fabrics: { fabricId: '{"__object__":"BigInt","value":"1234567890"}' },
    },
    ...overrides,
  };
}

interface FakeBackendHarness {
  backend: MatterControllerBackend;
  commissionCalls: MatterCommissionInput[];
  executedOps: { nodeId: string; operation: MatterOperation }[];
  reconnectCalls: string[];
  closedCount: number;
  setCommissionBehavior(fn: (input: MatterCommissionInput) => Promise<MatterCommissionOutcome>): void;
  setExecuteBehavior(fn: (nodeId: string, op: MatterOperation) => Promise<void>): void;
  setInitialSnapshots(snaps: MatterNodeSnapshot[]): void;
  pushSnapshot(snap: MatterNodeSnapshot): void;
  pushConnection(nodeId: string, connected: boolean): void;
  pushEvent(ev: Parameters<MatterRuntimeCallbacks['onClusterEvent']>[0]): void;
}

function createFakeBackend(initialSnapshots: MatterNodeSnapshot[] = []): FakeBackendHarness {
  let snapshots = initialSnapshots;
  let callbacks: MatterRuntimeCallbacks | null = null;
  let commissionFn: (input: MatterCommissionInput) => Promise<MatterCommissionOutcome> = async (input) => ({
    config: makeSampleConfig({ controllerId: input.controllerId }),
    uniqueKey: 'matter:65521:32769:uid:uid-lamp-001',
    title: 'Desk Lamp',
    snapshot: snapshots[0] ?? { nodeId: '2', connected: true, endpoints: [makeRootEndpoint()] },
  });
  let executeFn: (nodeId: string, op: MatterOperation) => Promise<void> = async () => {};

  const harness: FakeBackendHarness = {
    commissionCalls: [],
    executedOps: [],
    reconnectCalls: [],
    closedCount: 0,
    setCommissionBehavior(fn) {
      commissionFn = fn;
    },
    setExecuteBehavior(fn) {
      executeFn = fn;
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
      async commission(_ctx, input) {
        harness.commissionCalls.push(input);
        return commissionFn(input);
      },
      async start(_ctx, _config, cb): Promise<MatterRuntimeSession> {
        callbacks = cb;
        return {
          snapshots: () => snapshots,
          async execute(nodeId, operation) {
            harness.executedOps.push({ nodeId, operation });
            await executeFn(nodeId, operation);
          },
          async reconnect(nodeId) {
            harness.reconnectCalls.push(nodeId);
          },
          async close() {
            harness.closedCount += 1;
            callbacks = null;
          },
        };
      },
    },
  };
  return harness;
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
// 1. Metadata, storage isolation, pairing codes, and color math
// ---------------------------------------------------------------------------------------------------------------

describe('Matter integration metadata & matter.js storage isolation', () => {
  it('declares shared multi-admin mode, fixed mDNS/controller firewall ports, and textKeys', () => {
    expect(matter.id).toBe('matter');
    expect(matter.configVersion).toBe(MATTER_CONFIG_VERSION);
    expect(matter.sharing).toBe('shared');
    expect(matter.network.mdns).toEqual(['_matterc._udp', '_matter._tcp', '_meshcop._udp']);
    expect(matter.network.udpListen).toEqual([
      { port: MATTER_MDNS_PORT, multicast: '224.0.0.251' },
      { port: MATTER_MDNS_PORT, multicast: 'ff02::fb' },
      { port: MATTER_CONTROLLER_PORT },
    ]);
    expect(matter.network.homePorts).toContain(5540);
    expect(matter.textKeys).toEqual(MATTER_TEXT_KEYS);
  });

  it('persists matter.js state through InstanceStore and hydrates from sealed config snapshot', async () => {
    // Commissioning phase: in-memory driver captures fabric credentials into sealed snapshot.
    const setupDriver = new WhombatMatterStorageDriver();
    await setupDriver.initialize();
    const certBytes = new Uint8Array([0x15, 0x30, 0x01, 0x02, 0x18]);
    await setupDriver.set(['certificates'], {
      rootCertId: 0n,
      rootCertBytes: certBytes,
    });
    await setupDriver.set(['fabrics', '1'], 'fabricId', 0x1122334455667788n);
    const snapshot = setupDriver.exportSnapshot();
    expect(MatterConfigSchema.shape.fabricStorage.parse(snapshot)).toEqual(snapshot);
    await setupDriver.close();

    // First runtime boot after setup or backup restore: empty InstanceStore gets seeded from sealed snapshot.
    const hostStore = createMemoryStore();
    const firstBoot = new WhombatMatterStorageDriver({ store: hostStore, seedSnapshot: snapshot });
    await firstBoot.initialize();
    expect(firstBoot.get(['certificates'], 'rootCertId')).toBe(0n);
    expect(firstBoot.get(['certificates'], 'rootCertBytes')).toEqual(certBytes);
    expect(firstBoot.get(['fabrics', '1'], 'fabricId')).toBe(0x1122334455667788n);
    expect(firstBoot.contexts([])).toContain('certificates');
    expect(firstBoot.contexts(['fabrics'])).toEqual(['1']);
    expect(hostStore.entries.size).toBe(3);

    // Runtime writes (e.g. event numbers, session tickets) go through to InstanceStore.
    await firstBoot.set(['nodes', 'peer1'], 'maxEventNumber', 42n);
    await firstBoot.delete(['fabrics', '1'], 'fabricId');
    expect(firstBoot.has(['fabrics', '1'], 'fabricId')).toBe(false);
    await firstBoot.close();

    // Second runtime boot: reads persisted InstanceStore state rather than overwriting with seedSnapshot.
    const secondBoot = new WhombatMatterStorageDriver({ store: hostStore, seedSnapshot: snapshot });
    await secondBoot.initialize();
    expect(secondBoot.get(['nodes', 'peer1'], 'maxEventNumber')).toBe(42n);
    expect(secondBoot.has(['fabrics', '1'], 'fabricId')).toBe(false);
    await secondBoot.clearAll(['nodes']);
    expect(secondBoot.keys(['nodes', 'peer1'])).toEqual([]);
    await secondBoot.close();
  });

  it('builds a real @matter/main ServerNode controller binding fixed UDP port 5541 without Filesystem or OS sockets', async () => {
    const boundSockets: UdpSocketOptions[] = [];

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

    const testRoot = new Environment('test-matter-root');
    const crypto = new StandardCrypto();
    testRoot.set(Crypto, crypto);
    testRoot.set(Entropy, crypto);
    testRoot.set(Network, new NoopNetwork());

    const hostStore = createMemoryStore();
    const { server } = await createControllerServer({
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

    await server.act(async (agent) => {
      await agent.load(ControllerBehavior);
    });
    await server.start();
    expect(server.state.network.operationalPort).toBe(MATTER_CONTROLLER_PORT);

    // Every UDP socket bound by matter.js must use one of the declared fixed ports (5353 mDNS or 5541 controller),
    // never an ephemeral port (0 or undefined).
    const listeningPorts = boundSockets.map((s) => s.listeningPort);
    expect(listeningPorts.every((p) => p === MATTER_MDNS_PORT || p === MATTER_CONTROLLER_PORT)).toBe(true);
    expect(listeningPorts).toContain(MATTER_MDNS_PORT);
    expect(listeningPorts).toContain(MATTER_CONTROLLER_PORT);

    await server.close();
    // Persisted controller & root CA state landed in hostStore, not on disk, and zero OS sockets were opened.
    expect(hostStore.entries.size).toBeGreaterThan(0);
    expect([...hostStore.entries.keys()].some((k) => k.includes('certificates'))).toBe(true);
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

    // Bad check digit, bad length, trivial passcode, bad QR payload.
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
// 2. Discovery & Setup (found, typed host, Thread detection, every refusal)
// ---------------------------------------------------------------------------------------------------------------

describe('Matter discovery and setup', () => {
  it('discovers open commissioning windows via mDNS, filters closed ones, and deduplicates', async () => {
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
          // Duplicate announcement of same device.
          {
            name: 'A1B2C3D4E5F60001',
            host: 'lamp-01.local',
            addresses: ['192.0.2.10'],
            port: 5540,
            txt: { CM: '2', D: '3840', VP: '65521+32769', DT: '269', DN: 'Desk Lamp', RI: 'AABBCCDD' },
          },
          // Closed commissioning window (CM=0) must be ignored.
          {
            name: 'CLOSED0000000001',
            host: 'closed.local',
            addresses: ['192.0.2.11'],
            port: 5540,
            txt: { CM: '0', D: '1234', DN: 'Not Pairing' },
          },
          // Thread-only device advertising IPv6 ULA only.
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
    expect(found?.[0]).toMatchObject({
      integration: 'matter',
      key: 'matter:ri:AABBCCDD',
      name: 'Desk Lamp',
      model: 'Matter color light',
      host: '192.0.2.10', // prefers IPv4 over IPv6 when dual-stack
      port: 5540,
      alreadySetUp: false,
    });
    expect(found?.[1]).toMatchObject({
      integration: 'matter',
      name: 'Front Door Lock',
      model: 'Matter lock',
      host: 'fd00:db8:1::20',
      port: 5540,
    });
  });

  it('completes multi-admin setup from a discovered device with an 11-digit manual code', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_matterc._udp': [
          {
            name: 'LAMP001',
            host: 'lamp.local',
            addresses: ['192.0.2.10'],
            port: 5540,
            txt: { CM: '2', D: '3840', VP: '65521+32769', DN: 'Desk Lamp' },
          },
        ],
      },
    });

    const foundList = (await integration.discover?.(ctx)) ?? [];
    const found = foundList[0] ?? null;
    expect(found).not.toBeNull();
    const step1 = await integration.beginSetup(ctx, { found, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step).toEqual({ kind: 'pin', stepKey: 'matter.pairing_code', length: 64 });

    const done = await integration.continueSetup(ctx, step1.state, {
      kind: 'pin',
      pin: VALID_MANUAL_11,
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.title).toBe('Desk Lamp');
    expect(done.uniqueKey).toBe('matter:65521:32769:uid:uid-lamp-001');
    expect(harness.commissionCalls[0]?.directHost).toBe('192.0.2.10');
    expect(harness.commissionCalls[0]?.directPort).toBe(5540);
  });

  it('completes setup from a typed IP address using an MT: QR payload', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();

    const step1 = await integration.beginSetup(ctx, { found: null, host: '192.0.2.42' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;

    const done = await integration.continueSetup(ctx, step1.state, {
      kind: 'pin',
      pin: VALID_QR_ON_IP,
    });
    expect(done.kind).toBe('done');
    expect(harness.commissionCalls[0]?.directHost).toBe('192.0.2.42');
    expect(harness.commissionCalls[0]?.pairing.kind).toBe('qr');
  });

  it('detects unreachable Thread devices and returns thread_not_reached', async () => {
    const harness = createFakeBackend();
    const enetunreach = Object.assign(new Error('connect ENETUNREACH fd00:db8:1::20'), {
      code: 'ENETUNREACH',
    });
    harness.setCommissionBehavior(async () => {
      throw enetunreach;
    });
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext([], undefined, {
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

    const step1 = await integration.beginSetup(ctx, { found: null, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;

    const res = await integration.continueSetup(ctx, step1.state, {
      kind: 'pin',
      pin: VALID_MANUAL_11,
    });
    expect(res.kind).toBe('error');
    if (res.kind !== 'error') return;
    expect(res.errorCode).toBe('thread_not_reached');
    expect(res.step?.kind).toBe('pin');

    // Also verify routable GUA IPv6-only + border router detection helper directly.
    expect(isLikelyThreadTarget({ addresses: ['2001:db8::99'], hasThreadBorderRouter: true })).toBe(true);
    expect(
      isLikelyThreadTarget({ addresses: ['192.0.2.10', 'fd00:db8::10'], hasThreadBorderRouter: true }),
    ).toBe(false);
    expect(
      classifyCommissionError(new Error('PASE timed out'), { likelyThread: true, foundCandidate: true })
        .errorCode,
    ).toBe('thread_not_reached');
  });

  it('returns clear refusal error codes for already_set_up, wrong_code, not_found, not_reached, timed_out, and refused', async () => {
    const harness = createFakeBackend();
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();

    // already_set_up
    const dup = await integration.beginSetup(ctx, {
      found: {
        integration: 'matter',
        key: 'matter:ri:1',
        name: 'Lamp',
        model: null,
        host: '192.0.2.10',
        port: 5540,
        alreadySetUp: true,
      },
      host: null,
    });
    expect(dup.kind).toBe('error');
    if (dup.kind === 'error') expect(dup.errorCode).toBe('already_set_up');

    const step = await integration.beginSetup(ctx, { found: null, host: null });
    if (step.kind !== 'step') throw new Error('expected step');

    // wrong_code (malformed)
    const badFormat = await integration.continueSetup(ctx, step.state, { kind: 'pin', pin: '0000-000-0000' });
    expect(badFormat.kind).toBe('error');
    if (badFormat.kind === 'error') expect(badFormat.errorCode).toBe('wrong_code');

    // wrong_code (PASE auth failure)
    harness.setCommissionBehavior(async () => {
      throw new Error('PASE SPAKE2+ authentication failed');
    });
    const badPase = await integration.continueSetup(ctx, step.state, { kind: 'pin', pin: VALID_MANUAL_11 });
    expect(badPase.kind).toBe('error');
    if (badPase.kind === 'error') expect(badPase.errorCode).toBe('wrong_code');

    // not_found (no candidate on mDNS and discovery failed)
    harness.setCommissionBehavior(async () => {
      throw new Error('No device could be commissioned');
    });
    const notFound = await integration.continueSetup(ctx, step.state, { kind: 'pin', pin: VALID_MANUAL_11 });
    expect(notFound.kind).toBe('error');
    if (notFound.kind === 'error') expect(notFound.errorCode).toBe('not_found');

    // refused (fabric table full)
    harness.setCommissionBehavior(async () => {
      throw new Error('AddNOC failed: TableFull');
    });
    const refused = await integration.continueSetup(ctx, step.state, { kind: 'pin', pin: VALID_MANUAL_11 });
    expect(refused.kind).toBe('error');
    if (refused.kind === 'error') expect(refused.errorCode).toBe('refused');

    // not_reached on non-Thread IPv4 host
    const hostStep = await integration.beginSetup(ctx, { found: null, host: '192.0.2.99' });
    if (hostStep.kind !== 'step') throw new Error('expected step');
    harness.setCommissionBehavior(async () => {
      throw Object.assign(new Error('connect EHOSTUNREACH 192.0.2.99'), { code: 'EHOSTUNREACH' });
    });
    const notReached = await integration.continueSetup(ctx, hostStep.state, {
      kind: 'pin',
      pin: VALID_MANUAL_11,
    });
    expect(notReached.kind).toBe('error');
    if (notReached.kind === 'error') expect(notReached.errorCode).toBe('not_reached');

    // timed_out on known IPv4 host
    harness.setCommissionBehavior(async () => {
      throw new Error('Commissioning timed out waiting for response');
    });
    const timedOut = await integration.continueSetup(ctx, hostStep.state, {
      kind: 'pin',
      pin: VALID_MANUAL_11,
    });
    expect(timedOut.kind).toBe('error');
    if (timedOut.kind === 'error') expect(timedOut.errorCode).toBe('timed_out');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 3. Complete cluster mapping across all required Matter clusters & bridged nodes
// ---------------------------------------------------------------------------------------------------------------

describe('Matter cluster mapping to Whombat House model', () => {
  const nowIso = '2026-01-15T12:00:00.000Z';

  it('maps lights (On/Off, Level, Color Temp, XY, Hue/Sat) and outlets/switches', () => {
    const node: MatterNodeSnapshot = {
      nodeId: '10',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Living Room Fixtures' }),
        {
          number: 1,
          deviceTypes: [0x010d], // ExtendedColorLight
          clusters: {
            onOff: { id: 'onOff', features: { lighting: true }, attributes: { onOff: true } },
            levelControl: {
              id: 'levelControl',
              features: { lighting: true },
              attributes: { currentLevel: 127 },
            },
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
          deviceTypes: [0x010a], // OnOffPlugInUnit
          clusters: {
            onOff: { id: 'onOff', features: {}, attributes: { onOff: false } },
          },
        },
        {
          number: 3,
          deviceTypes: [0x010f], // MountedOnOffControl (unclassified switch)
          clusters: {
            onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    expect(mapped.devices).toHaveLength(1);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');
    const light = dev.capabilities.find((c) => c.key === 'ep1:light');
    expect(light).toMatchObject({
      kind: 'light',
      readOnly: false,
      meta: {
        supportsBrightness: true,
        supportsColorTemp: true,
        supportsColor: true,
        minColorTempK: 2000,
        maxColorTempK: 6536,
        matter: true,
      },
    });
    expect(mapped.states.get('node:10::ep1:light')).toMatchObject({
      available: true,
      stale: false,
      on: true,
      brightness: 50,
      colorTempK: 2703,
    });

    const outlet = dev.capabilities.find((c) => c.key === 'ep2:switch');
    expect(outlet?.meta.deviceClass).toBe('outlet');
    expect(mapped.states.get('node:10::ep2:switch')?.on).toBe(false);

    const relay = dev.capabilities.find((c) => c.key === 'ep3:switch');
    expect(relay?.meta.deviceClass).toBeNull();
    expect(mapped.states.get('node:10::ep3:switch')?.on).toBe(true);
  });

  it('maps Window Covering (inverted open/closed), Thermostat, Door Lock, Fan, and Valve', () => {
    const node: MatterNodeSnapshot = {
      nodeId: '20',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Home Controls' }),
        {
          number: 1,
          deviceTypes: [0x0202],
          clusters: {
            windowCovering: {
              id: 'windowCovering',
              features: { lift: true, tilt: true, positionAwareLift: true, positionAwareTilt: true },
              attributes: {
                type: 0, // Rollershade -> shade
                currentPositionLiftPercent100ths: 3000, // 30% closed => 70% open
                currentPositionTiltPercent100ths: 2500, // 25% closed => 75% open
                operationalStatus: { global: 0, lift: 0, tilt: 0 },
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
                occupiedHeatingSetpoint: 2150,
                occupiedCoolingSetpoint: 2500,
                minHeatSetpointLimit: 700,
                maxHeatSetpointLimit: 3000,
                systemMode: 4, // Heat
                thermostatRunningState: { heat: true },
              },
            },
          },
        },
        {
          number: 3,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: { doorPositionSensor: true },
              attributes: {
                lockState: 1, // Locked
                doorState: 1, // DoorClosed
                requirePinForRemoteOperation: false,
              },
            },
          },
        },
        {
          number: 4,
          deviceTypes: [0x002b],
          clusters: {
            fanControl: {
              id: 'fanControl',
              features: {},
              attributes: { fanMode: 2, percentCurrent: 65, percentSetting: 65 },
            },
          },
        },
        {
          number: 5,
          deviceTypes: [0x0042],
          clusters: {
            valveConfigurationAndControl: {
              id: 'valveConfigurationAndControl',
              features: { level: true },
              attributes: { currentState: 1, targetState: 1, currentLevel: 80, levelStep: 5 },
            },
          },
        },
      ],
    };

    const mapped = mapNodeToDevices(node, nowIso);
    const dev = mapped.devices[0];
    if (!dev) throw new Error('expected device');

    expect(dev.capabilities.find((c) => c.key === 'ep1:cover')?.meta).toMatchObject({
      deviceClass: 'shade',
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
    });
    expect(mapped.states.get('node:20::ep1:cover')).toMatchObject({
      coverState: 'open',
      position: 70,
      tilt: 75,
    });

    expect(dev.capabilities.find((c) => c.key === 'ep2:climate')?.meta).toMatchObject({
      unit: '°C',
      min: 7,
      max: 30,
      hvacModes: ['off', 'heat', 'cool', 'auto'],
    });
    expect(mapped.states.get('node:20::ep2:climate')).toMatchObject({
      temperature: 20.5,
      targetTemp: 21.5,
      hvacMode: 'heat',
      hvacAction: 'heating',
      on: true,
    });

    expect(dev.capabilities.find((c) => c.key === 'ep3:lock')).toMatchObject({
      kind: 'lock',
      readOnly: false,
      meta: { doorKind: 'lock', needsCode: false, matter: true },
    });
    expect(mapped.states.get('node:20::ep3:lock')?.lockState).toBe('locked');
    expect(dev.capabilities.find((c) => c.key === 'ep3:door_contact')?.meta).toMatchObject({
      deviceClass: 'door',
      isContact: true,
    });
    expect(mapped.states.get('node:20::ep3:door_contact')?.contactOpen).toBe(false);

    expect(mapped.states.get('node:20::ep4:fan')).toMatchObject({ on: true, value: 65 });
    expect(dev.capabilities.find((c) => c.key === 'ep5:valve')?.meta).toMatchObject({
      deviceClass: 'water',
      min: 0,
      max: 100,
      step: 5,
    });
    expect(mapped.states.get('node:20::ep5:valve')).toMatchObject({ on: true, value: 80 });
  });

  it('maps Occupancy, Climate/Light/Pressure sensors, Boolean State (contact vs leak), Smoke/CO, Power/Energy, Air Quality, and Battery', () => {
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
              attributes: { batPercentRemaining: 170 }, // 85%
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
              attributes: { measuredValue: 20001 }, // 10^2 = 100 lx
            },
            pressureMeasurement: {
              id: 'pressureMeasurement',
              features: { extended: true },
              attributes: { measuredValue: 1013, scaledValue: 10132, scale: -1 }, // 1013.2 hPa
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x0015], // ContactSensor: false = open!
          clusters: {
            booleanState: { id: 'booleanState', features: {}, attributes: { stateValue: false } },
          },
        },
        {
          number: 3,
          deviceTypes: [0x0043], // WaterLeakDetector: true = leak!
          clusters: {
            booleanState: { id: 'booleanState', features: {}, attributes: { stateValue: true } },
          },
        },
        {
          number: 4,
          deviceTypes: [0x0076], // SmokeCoAlarm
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
          deviceTypes: [0x0510], // ElectricalSensor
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
                cumulativeEnergyImported: { energy: 123456000n }, // 123.456 kWh
                cumulativeEnergyExported: { energy: 5000000n }, // 5 kWh
              },
            },
          },
        },
        {
          number: 6,
          deviceTypes: [0x002c], // AirQualitySensor
          clusters: {
            airQuality: {
              id: 'airQuality',
              features: { fair: true, moderate: true },
              attributes: { airQuality: 2 },
            },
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

    expect(mapped.states.get('node:30::ep0:battery')).toMatchObject({ value: 85, unit: '%' });
    expect(dev.capabilities.find((c) => c.key === 'ep0:battery')?.meta.matter).toBe(false);

    expect(mapped.states.get('node:30::ep1:occupancy')).toMatchObject({ on: true, value: true });
    expect(mapped.states.get('node:30::ep1:temperature')).toMatchObject({ value: 21.45, temperature: 21.45 });
    expect(mapped.states.get('node:30::ep1:humidity')).toMatchObject({ value: 54.3, unit: '%' });
    expect(mapped.states.get('node:30::ep1:illuminance')).toMatchObject({ value: 100, unit: 'lx' });
    expect(mapped.states.get('node:30::ep1:pressure')).toMatchObject({ value: 1013.2, unit: 'hPa' });

    // Contact inverted (false -> open: true), leak non-inverted (true -> moisture: true).
    expect(mapped.states.get('node:30::ep2:boolean_state')).toMatchObject({
      on: true,
      contactOpen: true,
      value: true,
    });
    expect(dev.capabilities.find((c) => c.key === 'ep3:boolean_state')?.meta.deviceClass).toBe('moisture');
    expect(mapped.states.get('node:30::ep3:boolean_state')).toMatchObject({ on: true, value: true });

    // Smoke & CO.
    expect(mapped.states.get('node:30::ep4:smoke')).toMatchObject({ on: true, value: true });
    expect(mapped.states.get('node:30::ep4:co')).toMatchObject({ on: false, value: false });
    expect(dev.capabilities.find((c) => c.key === 'ep4:battery_alert')?.meta.matter).toBe(false);
    expect(mapped.states.get('node:30::ep4:battery_alert')?.on).toBe(true);

    // Electrical Power (mW->W) and Energy (mWh->kWh).
    expect(mapped.states.get('node:30::ep5:power')).toMatchObject({
      powerW: 425,
      value: 425,
      direction: 'import',
      unit: 'W',
    });
    expect(mapped.states.get('node:30::ep5:voltage')).toMatchObject({ value: 231.4, unit: 'V' });
    expect(mapped.states.get('node:30::ep5:current')).toMatchObject({ value: 1.84, unit: 'A' });
    expect(mapped.states.get('node:30::ep5:energy')).toMatchObject({ energyKwh: 123.456, unit: 'kWh' });
    expect(mapped.states.get('node:30::ep5:energy_exported')).toMatchObject({ energyKwh: 5, unit: 'kWh' });
    expect(dev.capabilities.find((c) => c.key === 'ep5:energy_exported')?.meta.matter).toBe(false);

    // Air Quality + concentrations.
    expect(mapped.states.get('node:30::ep6:air_quality')).toMatchObject({ value: 'fair' });
    expect(mapped.states.get('node:30::ep6:co2')).toMatchObject({ value: 640, unit: 'ppm' });
    expect(mapped.states.get('node:30::ep6:pm25')).toMatchObject({ value: 8.5, unit: 'µg/m³' });
    expect(mapped.states.get('node:30::ep6:tvoc')).toMatchObject({ value: 'medium' });
    expect(dev.capabilities.find((c) => c.key === 'ep6:tvoc')?.meta.matter).toBe(false);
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
    expect(mapped.devices[0]?.name).toBe('Hallway Bulb');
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
// 4. Runtime lifecycle: subscriptions, Switch button events, actions & errors, outages & reconnect, stop
// ---------------------------------------------------------------------------------------------------------------

describe('Matter runtime: subscriptions, events, actions, outages, and stop', () => {
  it('tracks live subscription state updates and Switch button events', async () => {
    const initialNode: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Bedside Lamp & Button' }),
        {
          number: 1,
          deviceTypes: [0x010d],
          clusters: {
            onOff: { id: 'onOff', features: { lighting: true }, attributes: { onOff: false } },
            levelControl: { id: 'levelControl', features: {}, attributes: { currentLevel: 127 } },
            colorControl: {
              id: 'colorControl',
              features: { colorTemperature: true, xy: true },
              attributes: {
                colorMode: 2,
                colorTemperatureMireds: 333,
                colorTempPhysicalMinMireds: 153,
                colorTempPhysicalMaxMireds: 500,
              },
            },
          },
        },
        {
          number: 2,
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
      ],
    };

    const harness = createFakeBackend([initialNode]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();

    const instance = await integration.start(ctx, makeSampleConfig(), ev);
    expect(ev.deviceLists).toHaveLength(1);
    expect(ev.healths).toEqual([true]);
    expect(instance.stateOf('node:2', 'ep1:light')?.on).toBe(false);

    // Push subscription update: light turned on to 100%.
    ctx.advance(2000);
    const [rootEp, lightEp, switchEp] = initialNode.endpoints;
    if (!rootEp || !lightEp || !switchEp) throw new Error('expected endpoints');
    const updated: MatterNodeSnapshot = {
      ...initialNode,
      endpoints: [
        rootEp,
        {
          ...lightEp,
          clusters: {
            ...lightEp.clusters,
            onOff: { id: 'onOff', features: { lighting: true }, attributes: { onOff: true } },
            levelControl: { id: 'levelControl', features: {}, attributes: { currentLevel: 254 } },
          },
        },
        switchEp,
      ],
    };
    harness.pushSnapshot(updated);
    expect(instance.stateOf('node:2', 'ep1:light')).toMatchObject({ on: true, brightness: 100 });

    // Switch events: initialPress suppressed when momentarySwitchRelease is supported; shortRelease & double press emit.
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'initialPress',
      payload: { newPosition: 1 },
      timestampMs: ctx.now(),
    });
    expect(ev.pressed).toHaveLength(0);

    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'shortRelease',
      payload: { previousPosition: 1 },
      timestampMs: ctx.now(),
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'multiPressComplete',
      payload: { previousPosition: 1, totalNumberOfPressesCounted: 2 },
      timestampMs: ctx.now() + 500,
    });
    harness.pushEvent({
      nodeId: '2',
      endpointNumber: 2,
      cluster: 'switch',
      eventName: 'longPress',
      payload: { newPosition: 1 },
      timestampMs: ctx.now() + 1000,
    });
    expect(ev.pressed.map((p) => p.kind)).toEqual(['single', 'double', 'long']);
    expect(instance.stateOf('node:2', 'ep2:button')?.lastPressedAt).toBeTruthy();

    await instance.stop();
    expect(harness.closedCount).toBe(1);
  });

  it('executes commands across lights, covers, thermostats, door locks, fans, and valves and handles every error code', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '2',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Control Suite' }),
        {
          number: 1,
          deviceTypes: [0x010d],
          clusters: {
            onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
            levelControl: { id: 'levelControl', features: {}, attributes: { currentLevel: 127 } },
            colorControl: {
              id: 'colorControl',
              features: { colorTemperature: true, xy: true },
              attributes: { colorTempPhysicalMinMireds: 153, colorTempPhysicalMaxMireds: 500 },
            },
          },
        },
        {
          number: 2,
          deviceTypes: [0x0202],
          clusters: {
            windowCovering: {
              id: 'windowCovering',
              features: { lift: true, tilt: true, positionAwareLift: true, positionAwareTilt: true },
              attributes: {
                type: 0,
                currentPositionLiftPercent100ths: 5000,
                operationalStatus: { global: 0 },
              },
            },
          },
        },
        {
          number: 3,
          deviceTypes: [0x0301],
          clusters: {
            thermostat: {
              id: 'thermostat',
              features: { heating: true, cooling: true, autoMode: true },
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
          number: 4,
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
          number: 5,
          deviceTypes: [0x000a],
          clusters: {
            doorLock: {
              id: 'doorLock',
              features: {},
              attributes: { lockState: 1, requirePinForRemoteOperation: true },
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
        {
          number: 7,
          deviceTypes: [0x0042],
          clusters: {
            valveConfigurationAndControl: {
              id: 'valveConfigurationAndControl',
              features: { level: true },
              attributes: { currentState: 0, currentLevel: 0 },
            },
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

    // Light brightness + color temp + RGB XY.
    expect(
      (
        await act('ep1:light', 'light', {
          kind: 'turn_on',
          brightness: 50,
          colorTempK: 3000,
          rgb: [255, 0, 0],
        })
      ).outcome,
    ).toBe('done');
    expect(
      harness.executedOps.map(
        (o) => `${o.operation.cluster}.${o.operation.kind === 'command' ? o.operation.command : 'write'}`,
      ),
    ).toEqual([
      'levelControl.moveToLevelWithOnOff',
      'colorControl.moveToColorTemperature',
      'colorControl.moveToColor',
    ]);

    // Cover position inverted (75% open -> 2500 hundredths closed).
    harness.executedOps.length = 0;
    expect((await act('ep2:cover', 'cover', { kind: 'set_cover', position: 75, tilt: 20 })).outcome).toBe(
      'done',
    );
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 2,
      cluster: 'windowCovering',
      command: 'goToLiftPercentage',
      args: { liftPercent100thsValue: 2500 },
    });
    expect(harness.executedOps[1]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 2,
      cluster: 'windowCovering',
      command: 'goToTiltPercentage',
      args: { tiltPercent100thsValue: 8000 },
    });

    // Thermostat temperature & mode + out_of_range refusal.
    harness.executedOps.length = 0;
    expect(
      (await act('ep3:climate', 'climate', { kind: 'set_temperature', temperature: 21.5 })).outcome,
    ).toBe('done');
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'write',
      endpointNumber: 3,
      cluster: 'thermostat',
      values: { occupiedHeatingSetpoint: 2150 },
    });
    expect(await act('ep3:climate', 'climate', { kind: 'set_temperature', temperature: 40 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'out_of_range',
    });
    expect((await act('ep3:climate', 'climate', { kind: 'set_climate_mode', mode: 'cool' })).outcome).toBe(
      'done',
    );

    // Door Lock: unlock succeeds; PIN-requiring lock returns needs_code; timeout returns not_confirmed without retry.
    harness.executedOps.length = 0;
    expect((await act('ep4:lock', 'lock', { kind: 'door', command: 'unlock' })).outcome).toBe('done');
    expect(harness.executedOps).toHaveLength(1);
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 4,
      cluster: 'doorLock',
      command: 'unlockDoor',
      args: {},
    });

    expect(await act('ep5:lock', 'lock', { kind: 'door', command: 'unlock' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'needs_code',
    });

    harness.executedOps.length = 0;
    harness.setExecuteBehavior(async () => {
      throw new Error('Exchange timed out with no response');
    });
    const unconfirmed = await act('ep4:lock', 'lock', { kind: 'door', command: 'lock' });
    expect(unconfirmed).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
    // Crucial safety rule: door command was sent ONCE and never retried.
    expect(harness.executedOps).toHaveLength(1);

    // Error mapping for device refusals.
    harness.setExecuteBehavior(async () => {
      throw new Error('StatusResponseError: CONSTRAINT_ERROR');
    });
    expect(await act('ep6:fan', 'fan', { kind: 'set_value', value: 80 })).toMatchObject({
      outcome: 'failed',
      errorCode: 'out_of_range',
    });

    harness.setExecuteBehavior(async () => {
      throw new Error('StatusResponseError: UNSUPPORTED_ACCESS');
    });
    expect(await act('ep7:valve', 'valve', { kind: 'turn_on' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'not_allowed',
    });

    // Restore clean execution for fan & valve + check missing entity.
    harness.setExecuteBehavior(async () => {});
    expect((await act('ep6:fan', 'fan', { kind: 'set_value', value: 75 })).outcome).toBe('done');
    expect((await act('ep7:valve', 'valve', { kind: 'set_value', value: 50 })).outcome).toBe('done');
    expect(await act('ep99:missing', 'switch', { kind: 'turn_on' })).toMatchObject({
      outcome: 'failed',
      errorCode: 'no_entity',
    });

    await instance.stop();
  });

  it('reports health loss, retries resubscription with backoff, recovers, and stops cleanly on signal abort', async () => {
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
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();

    const instance = await integration.start(ctx, makeSampleConfig(), ev);
    expect(ev.healths).toEqual([true]);

    // Device stops answering: health(false), state stale & unavailable, action refused with not_reached.
    harness.pushConnection('2', false);
    expect(ev.healths).toEqual([true, false]);
    expect(instance.stateOf('node:2', 'ep1:switch')).toMatchObject({
      available: false,
      stale: true,
      on: true, // preserves last-heard value
    });
    expect(
      await instance.act({
        deviceKey: 'node:2',
        capabilityKey: 'ep1:switch',
        kind: 'switch',
        action: { kind: 'turn_off' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_reached' });

    // Advance clock through exponential backoff: 5 s -> first attempt; wait microtask + 10 s -> second attempt.
    ctx.advance(5_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2']);

    ctx.advance(10_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.reconnectCalls).toEqual(['2', '2']);

    // Device comes back online: health(true), state fresh, no further reconnect timers fire.
    harness.pushConnection('2', true);
    expect(ev.healths).toEqual([true, false, true]);
    expect(instance.stateOf('node:2', 'ep1:switch')).toMatchObject({ available: true, stale: false });

    ctx.advance(60_000);
    await Promise.resolve();
    expect(harness.reconnectCalls).toHaveLength(2);

    // Signal abort closes the session and blocks further actions.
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

  it('handles Hue/Sat lights, Thermostat auto deadband, cover door commands, solar export, and simple switches', async () => {
    const node: MatterNodeSnapshot = {
      nodeId: '50',
      connected: true,
      endpoints: [
        makeRootEndpoint({ nodeLabel: 'Extra Coverage' }),
        {
          number: 1,
          deviceTypes: [0x010d],
          clusters: {
            onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
            colorControl: {
              id: 'colorControl',
              features: { hueSaturation: true },
              attributes: { colorMode: 0, currentHue: 85, currentSaturation: 254 },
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
                localTemperature: 2100,
                occupiedHeatingSetpoint: 1900,
                occupiedCoolingSetpoint: 2200,
                minHeatSetpointLimit: 500,
                maxHeatSetpointLimit: 3200,
                minSetpointDeadBand: 20, // 2.0 C
                systemMode: 1, // Auto
                thermostatRunningMode: 4, // Heat
              },
            },
          },
        },
        {
          number: 3,
          deviceTypes: [0x0202],
          clusters: {
            windowCovering: {
              id: 'windowCovering',
              features: { lift: true },
              attributes: { type: 6, operationalStatus: { global: 1 } }, // Shutter, opening
            },
          },
        },
        {
          number: 4,
          deviceTypes: [0x0041], // WaterFreezeDetector
          clusters: { booleanState: { id: 'booleanState', features: {}, attributes: { stateValue: true } } },
        },
        {
          number: 5,
          deviceTypes: [0x0106, 0x0305, 0x0510],
          clusters: {
            illuminanceMeasurement: {
              id: 'illuminanceMeasurement',
              features: {},
              attributes: { measuredValue: 0 },
            },
            pressureMeasurement: {
              id: 'pressureMeasurement',
              features: {},
              attributes: { measuredValue: 1015 },
            },
            electricalPowerMeasurement: {
              id: 'electricalPowerMeasurement',
              features: {},
              attributes: { activePower: -1500000n },
            },
          },
        },
        {
          number: 6,
          deviceTypes: [0x000f],
          clusters: {
            switch: {
              id: 'switch',
              features: { momentarySwitch: true },
              attributes: { numberOfPositions: 2 },
            },
          },
        },
      ],
    };

    const harness = createFakeBackend([node]);
    const integration = createMatterIntegration(harness.backend);
    const ctx = fakeContext();
    const ev = recordEvents();
    const instance = await integration.start(ctx, makeSampleConfig({ peerNodeId: '50' }), ev);

    // Hue/Sat light reads green RGB and sends moveToHueAndSaturation on set_color.
    const lightState = instance.stateOf('node:50', 'ep1:light');
    expect(lightState?.rgb?.[1]).toBeGreaterThan(200);
    expect(
      (
        await instance.act({
          deviceKey: 'node:50',
          capabilityKey: 'ep1:light',
          kind: 'light',
          action: { kind: 'set_color', rgb: [0, 0, 255] },
        })
      ).outcome,
    ).toBe('done');
    expect(harness.executedOps[0]?.operation).toMatchObject({
      cluster: 'colorControl',
      command: 'moveToHueAndSaturation',
    });

    // Thermostat in Auto mode adjusts cooling setpoint first to keep deadband >= 2 C.
    harness.executedOps.length = 0;
    expect(
      (
        await instance.act({
          deviceKey: 'node:50',
          capabilityKey: 'ep2:climate',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 21 },
        })
      ).outcome,
    ).toBe('done');
    expect(harness.executedOps.map((o) => o.operation)).toEqual([
      { kind: 'write', endpointNumber: 2, cluster: 'thermostat', values: { occupiedCoolingSetpoint: 2300 } },
      { kind: 'write', endpointNumber: 2, cluster: 'thermostat', values: { occupiedHeatingSetpoint: 2100 } },
    ]);

    // Cover door open/close/stop commands & opening state.
    expect(instance.stateOf('node:50', 'ep3:cover')?.coverState).toBe('opening');
    harness.executedOps.length = 0;
    expect(
      (
        await instance.act({
          deviceKey: 'node:50',
          capabilityKey: 'ep3:cover',
          kind: 'cover',
          action: { kind: 'door', command: 'stop' },
        })
      ).outcome,
    ).toBe('done');
    expect(harness.executedOps[0]?.operation).toEqual({
      kind: 'command',
      endpointNumber: 3,
      cluster: 'windowCovering',
      command: 'stopMotion',
    });

    // Freeze sensor, 0 lx illuminance, non-extended pressure, and negative export power.
    expect(instance.stateOf('node:50', 'ep4:boolean_state')).toMatchObject({ on: true, value: true });
    expect(instance.stateOf('node:50', 'ep5:illuminance')?.value).toBe(0);
    expect(instance.stateOf('node:50', 'ep5:pressure')?.value).toBe(1015);
    expect(instance.stateOf('node:50', 'ep5:power')).toMatchObject({ powerW: -1500, direction: 'export' });

    // Simple momentary switch (no release feature) fires 'single' on initialPress.
    harness.pushEvent({
      nodeId: '50',
      endpointNumber: 6,
      cluster: 'switch',
      eventName: 'initialPress',
      payload: { newPosition: 1 },
      timestampMs: ctx.now(),
    });
    expect(ev.pressed).toHaveLength(1);
    expect(ev.pressed[0]?.kind).toBe('single');

    await instance.stop();
  });
});
