import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  access,
  Binary,
  Climate,
  Cover,
  type Definition,
  Enum,
  fromZigbee,
  Light,
  Lock,
  Numeric,
  Switch,
  toZigbee,
} from 'zigbee-herdsman-converters';
import type { IntegrationContext, SerialDeviceInfo } from '../integration.js';
import { type FakeContext, type FakeNetwork, fakeContext, recordEvents } from '../testing.js';
import { generateNewNetworkConfig, parseOpenCoordinatorBackup, prepareBackupForAdapter } from './backup.js';
import { COORDINATOR_PAIRING_OPEN_KEY, COORDINATOR_PERMIT_JOIN_KEY } from './exposes.js';
import {
  classifyMdnsCoordinator,
  classifySerialDevice,
  discoverZigbeeCoordinators,
  ZIGBEE_MDNS_SERVICES,
} from './hardware.js';
import { zigbee } from './index.js';
import { startZigbeeInstance } from './instance.js';
import { decodeZnpFrame, encodeZnpFrame, probeZigbeeTcp, ZNP_SYS_PING_FRAME } from './probe.js';
import { beginZigbeeSetup, continueZigbeeSetup, ZIGBEE_TEXT_KEYS } from './setup.js';
import {
  ZIGBEE_DEFAULT_CHANNEL,
  ZIGBEE_PERMIT_JOIN_MAX_SECONDS,
  type ZigbeeConfig,
  type ZigbeeController,
  type ZigbeeControllerOptions,
  type ZigbeeDeviceLike,
  type ZigbeeEndpointLike,
  type ZigbeeMessageEvent,
} from './types.js';

const tempDirs: string[] = [];
const openServers: Server[] = [];

function must<T>(value: T | undefined | null, label = 'value'): T {
  if (value === undefined || value === null) {
    throw new Error(`Expected ${label} to be defined`);
  }
  return value;
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-zigbee-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** Starts a local loopback TCP server speaking recorded TI Z-Stack ZNP UNPI `SYS:ping` frames. */
async function startFakeZnpServer(): Promise<{ port: number; received: Buffer[]; server: Server }> {
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    socket.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      received.push(buf);
      const frame = decodeZnpFrame(buf);
      if (frame && frame.type === 0x01 && frame.subsystem === 0x01 && frame.commandId === 0x01) {
        // Recorded ZNP SYS:ping SRSP: capabilities 0x0019 (SYS | ZDO | AF | UTIL)
        const srsp = encodeZnpFrame(0x03, 0x01, 0x01, Buffer.from([0x19, 0x00]));
        socket.write(srsp);
      }
    });
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { port, received, server };
}

function makeTestContext(
  opts: {
    network?: FakeNetwork;
    serialDevices?: SerialDeviceInfo[];
    serialBridge?: IntegrationContext['serialBridge'];
    dataDir?: string | null;
  } = {},
): FakeContext {
  const base = fakeContext([], Date.UTC(2026, 0, 15, 12, 0, 0), opts.network);
  const serialDevices = opts.serialDevices;
  const ctx: FakeContext = {
    ...base,
    ...(serialDevices !== undefined ? { serialDevices: async () => serialDevices } : {}),
    ...(opts.serialBridge !== undefined ? { serialBridge: opts.serialBridge } : {}),
    ...(opts.dataDir !== null ? { dataDir: opts.dataDir ?? makeTempDir() } : {}),
  };
  return ctx;
}

const SAMPLE_ZHA_BACKUP = {
  metadata: {
    format: 'zigpy/open-coordinator-backup',
    version: 1,
    source: 'zigpy@0.75.0',
  },
  stack_specific: {
    ezsp: {
      hashed_tclk: '0123456789abcdef0123456789abcdef',
    },
  },
  coordinator_ieee: '00:12:4b:00:11:22:33:44',
  pan_id: '0x2a4f',
  extended_pan_id: 'aa:bb:cc:dd:ee:ff:00:11',
  security_level: 5,
  nwk_update_id: 2,
  channel: 20,
  channel_mask: [20],
  network_key: {
    key: '11223344556677889900aabbccddeeff',
    sequence_number: 0,
    frame_counter: 42000,
  },
  devices: [
    {
      nwk_address: '0x1234',
      ieee_address: '00:15:8d:00:01:aa:bb:cc',
      is_child: false,
      link_key: null,
    },
  ],
};

// ---------------------------------------------------------------------------------------------------------------
// Fake controller + fake Zigbee devices for runtime tests (no real hardware, no sleep)
// ---------------------------------------------------------------------------------------------------------------

interface CommandCall {
  endpointId: number;
  cluster: string | number;
  command: string | number;
  payload: Record<string, unknown>;
}

interface WriteCall {
  endpointId: number;
  cluster: string | number;
  attributes: Record<string, unknown>;
}

// Named `Endpoint` and `Device` so zigbee-herdsman-converters' `isEndpoint`/`isDevice` checks recognise them.
class Endpoint implements ZigbeeEndpointLike {
  readonly ID: number;
  readonly deviceIeeeAddress: string;
  readonly commands: CommandCall[] = [];
  readonly writes: WriteCall[] = [];
  nextError: Error | null = null;
  private readonly owner: Device;

  constructor(id: number, owner: Device) {
    this.ID = id;
    this.owner = owner;
    this.deviceIeeeAddress = owner.ieeeAddr;
  }

  getDevice(): Device {
    return this.owner;
  }

  getClusterAttributeValue(): unknown {
    return undefined;
  }

  async command(
    cluster: string | number,
    command: string | number,
    payload: Record<string, unknown>,
  ): Promise<void> {
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
    this.commands.push({ endpointId: this.ID, cluster, command, payload });
  }

  async write(cluster: string | number, attributes: Record<string, unknown>): Promise<void> {
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      throw err;
    }
    this.writes.push({ endpointId: this.ID, cluster, attributes });
  }

  async read(): Promise<Record<string, unknown>> {
    return {};
  }
}

class Device implements ZigbeeDeviceLike {
  readonly ieeeAddr: string;
  readonly type: ZigbeeDeviceLike['type'];
  readonly networkAddress: number;
  readonly manufacturerName?: string;
  readonly modelID?: string;
  readonly powerSource?: string;
  readonly endpoints: Endpoint[];
  meta: Record<string, unknown> = {};

  constructor(opts: {
    ieeeAddr: string;
    type: ZigbeeDeviceLike['type'];
    networkAddress: number;
    manufacturerName?: string;
    modelID?: string;
    powerSource?: string;
    endpointIds?: number[];
  }) {
    this.ieeeAddr = opts.ieeeAddr;
    this.type = opts.type;
    this.networkAddress = opts.networkAddress;
    this.manufacturerName = opts.manufacturerName;
    this.modelID = opts.modelID;
    this.powerSource = opts.powerSource;
    this.endpoints = (opts.endpointIds ?? [1]).map((id) => new Endpoint(id, this));
  }

  getEndpoint(id: number): Endpoint | undefined {
    return this.endpoints.find((e) => e.ID === id);
  }
}

class FakeController extends EventEmitter implements ZigbeeController {
  readonly options: ZigbeeControllerOptions;
  readonly devices = new Map<string, Device>();
  started = false;
  stopped = false;
  permitJoinCalls: number[] = [];
  permitJoinOpen = false;
  failStartError: Error | null = null;
  failHealthError: Error | null = null;

  constructor(options: ZigbeeControllerOptions, initialDevices: Device[]) {
    super();
    this.options = options;
    for (const d of initialDevices) {
      this.devices.set(d.ieeeAddr.toLowerCase(), d);
    }
  }

  async start(): Promise<'resumed' | 'reset' | 'restored'> {
    if (this.failStartError) throw this.failStartError;
    this.started = true;
    return existsSync(this.options.backupPath) ? 'restored' : 'resumed';
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.started = false;
  }

  async permitJoin(time: number): Promise<void> {
    if (time > ZIGBEE_PERMIT_JOIN_MAX_SECONDS) {
      throw new Error('Cannot permit join for more than 254 seconds.');
    }
    this.permitJoinCalls.push(time);
    this.permitJoinOpen = time > 0;
    this.emit('permitJoinChanged', { permitted: this.permitJoinOpen, time });
  }

  getPermitJoin(): boolean {
    return this.permitJoinOpen;
  }

  async getNetworkParameters() {
    if (this.failHealthError) throw this.failHealthError;
    return {
      panID: this.options.network.panID,
      extendedPanID: `0x${Buffer.from(this.options.network.extendedPanID).toString('hex')}`,
      channel: this.options.network.channelList[0] ?? 25,
      nwkUpdateID: 0,
    };
  }

  async getCoordinatorVersion() {
    return { type: this.options.transport.adapter, meta: { majorrel: 2, minorrel: 7 } };
  }

  getDevices(): ZigbeeDeviceLike[] {
    return [...this.devices.values()];
  }

  getDeviceByIeeeAddr(ieeeAddr: string): ZigbeeDeviceLike | undefined {
    return this.devices.get(ieeeAddr.toLowerCase());
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe('zigbee integration metadata', () => {
  it('declares takeover sharing, serial + mDNS network needs, and valid text keys', () => {
    expect(zigbee.id).toBe('zigbee');
    expect(zigbee.sharing).toBe('takeover');
    expect(zigbee.network.serial).toBe(true);
    expect(zigbee.network.mdns).toEqual([...ZIGBEE_MDNS_SERVICES]);
    expect(zigbee.network.cloudHosts).toBeUndefined();
    expect(zigbee.network.homePorts).toContain(6638);
    for (const key of ZIGBEE_TEXT_KEYS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/);
    }
  });
});

describe('zigbee discovery', () => {
  it('detects EmberZNet, Z-Stack, deCONZ, ambiguous USB sticks, and mDNS network coordinators with dedup', async () => {
    const dongleE: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-ITEAD_SONOFF_Zigbee_3.0_USB_Dongle_Plus_V2_20260101-if00',
      vendorId: '1a86',
      productId: '55d4',
      manufacturer: 'ITEAD',
      product: 'SONOFF Zigbee 3.0 USB Dongle Plus V2',
      serialNumber: '20260101',
    };
    const skyConnect: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-Nabu_Casa_SkyConnect_v1.0_aaaa1111-if00-port0',
      vendorId: '10c4',
      productId: 'ea60',
      manufacturer: 'Nabu Casa',
      product: 'SkyConnect v1.0',
      serialNumber: 'aaaa1111',
    };
    const dongleP: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-ITead_Sonoff_Zigbee_3.0_USB_Dongle_Plus_bbbb2222-if00-port0',
      vendorId: '10c4',
      productId: 'ea60',
      manufacturer: 'ITEAD',
      product: 'Sonoff Zigbee 3.0 USB Dongle Plus',
      serialNumber: 'bbbb2222',
    };
    const conbee: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-dresden_elektronik_ConBee_II_DE111111-if00',
      vendorId: '1cf1',
      productId: '0030',
      manufacturer: 'dresden elektronik',
      product: 'ConBee II',
      serialNumber: 'DE111111',
    };
    const genericBridge: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-Silicon_Labs_CP2102N_generic_9999-if00-port0',
      vendorId: '10c4',
      productId: 'ea60',
      manufacturer: 'Silicon Labs',
      product: 'CP2102N USB to UART Bridge',
      serialNumber: '9999',
    };

    expect(classifySerialDevice(dongleE)?.adapter).toBe('ember');
    expect(classifySerialDevice(skyConnect)?.adapter).toBe('ember');
    expect(classifySerialDevice(skyConnect)?.flowControl).toBe(true);
    expect(classifySerialDevice(dongleP)?.adapter).toBe('zstack');
    expect(classifySerialDevice(conbee)?.adapter).toBe('deconz');
    expect(classifySerialDevice(genericBridge)?.adapter).toBeNull();

    const slzbService = {
      name: 'SLZB-06-Test',
      host: 'slzb-06.local',
      addresses: ['192.0.2.40'],
      port: 6638,
      txt: { radio_type: 'znp', mac: 'aa:bb:cc:dd:ee:01', model: 'SLZB-06' },
    };
    const slzbEmber = {
      name: 'SLZB-06M-Test',
      host: 'slzb-06m.local',
      addresses: ['192.0.2.41'],
      port: 6638,
      txt: { radio_type: 'ezsp', mac: 'aa:bb:cc:dd:ee:02', model: 'SLZB-06M' },
    };

    expect(classifyMdnsCoordinator('_slzb-06._tcp', slzbService).adapter).toBe('zstack');
    expect(classifyMdnsCoordinator('_slzb-06._tcp', slzbEmber).adapter).toBe('ember');

    const ctx = makeTestContext({
      serialDevices: [dongleE, skyConnect, dongleP, conbee, genericBridge],
      network: {
        mdns: {
          '_slzb-06._tcp': [slzbService, slzbEmber],
          // Duplicate announcement on a second service type deduplicates by MAC
          '_zigbee-coordinator._tcp': [slzbService],
        },
      },
    });

    const found = await discoverZigbeeCoordinators(ctx);
    expect(found).toHaveLength(7);
    expect(found.find((f) => f.key === 'net:aa:bb:cc:dd:ee:01')).toMatchObject({
      integration: 'zigbee',
      host: '192.0.2.40',
      port: 6638,
      model: 'SLZB-06 (zstack)',
    });
    expect(found.find((f) => f.key === 'net:aa:bb:cc:dd:ee:02')?.model).toBe('SLZB-06M (ember)');
  });

  it('handles missing ctx.serialDevices gracefully during discovery', async () => {
    const ctx = makeTestContext({ network: { mdns: {} } });
    expect(await discoverZigbeeCoordinators(ctx)).toEqual([]);
  });
});

describe('zigbee backup parsing and fresh network generation', () => {
  it('parses ZHA Open Coordinator Backup JSON and normalises Ember metadata', () => {
    const parsed = parseOpenCoordinatorBackup(JSON.stringify(SAMPLE_ZHA_BACKUP), '2026-01-15T12:00:00.000Z');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.network).toEqual({
      panId: 0x2a4f,
      extendedPanId: 'aabbccddeeff0011',
      channel: 20,
      networkKey: '11223344556677889900aabbccddeeff',
    });
    expect(parsed.coordinatorIeee).toBe('0x00124b0011223344');

    const forEmber = prepareBackupForAdapter(parsed.backup, 'ember');
    expect(forEmber.metadata.internal.ezspVersion).toBeGreaterThanOrEqual(12);
    expect(forEmber.stack_specific?.ezsp?.hashed_tclk).toBe('0123456789abcdef0123456789abcdef');
  });

  it('rejects malformed backup files with descriptive reasons', () => {
    expect(parseOpenCoordinatorBackup('not json').ok).toBe(false);
    expect(parseOpenCoordinatorBackup(JSON.stringify({ metadata: { format: 'other', version: 1 } })).ok).toBe(
      false,
    );
    expect(
      parseOpenCoordinatorBackup(
        JSON.stringify({
          ...SAMPLE_ZHA_BACKUP,
          metadata: { format: 'zigpy/open-coordinator-backup', version: 2 },
        }),
      ).ok,
    ).toBe(false);
    expect(parseOpenCoordinatorBackup(JSON.stringify({ ...SAMPLE_ZHA_BACKUP, channel: 99 })).ok).toBe(false);
    expect(
      parseOpenCoordinatorBackup(
        JSON.stringify({
          ...SAMPLE_ZHA_BACKUP,
          network_key: { key: 'short', sequence_number: 0, frame_counter: 0 },
        }),
      ).ok,
    ).toBe(false);
  });

  it('generates crypto-random network credentials on a Wi-Fi-friendly channel', () => {
    const a = generateNewNetworkConfig();
    const b = generateNewNetworkConfig();
    expect(a.channel).toBe(ZIGBEE_DEFAULT_CHANNEL);
    expect(a.panId).toBeGreaterThanOrEqual(1);
    expect(a.panId).toBeLessThan(0xffff);
    expect(a.panId).not.toBe(0x1a62);
    expect(a.extendedPanId).toMatch(/^[0-9a-f]{16}$/);
    expect(a.networkKey).toMatch(/^[0-9a-f]{32}$/);
    expect(a.networkKey).not.toBe(b.networkKey);
  });
});

describe('zigbee TCP ZNP probe and serialBridge loopback', () => {
  it('speaks recorded ZNP SYS:ping UNPI frames over loopback TCP', async () => {
    const fakeStick = await startFakeZnpServer();
    const res = await probeZigbeeTcp('127.0.0.1', fakeStick.port, { adapter: 'zstack', timeoutMs: 2000 });
    expect(res).toEqual({ reachable: true, detectedAdapter: 'zstack' });
    expect(Buffer.concat(fakeStick.received).includes(ZNP_SYS_PING_FRAME)).toBe(true);
  });

  it('completes USB stick setup through ctx.serialBridge with recorded ZNP frames and closes bridge', async () => {
    const fakeStick = await startFakeZnpServer();
    let bridgeClosed = false;
    const stickInfo: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-ITead_Sonoff_Zigbee_3.0_USB_Dongle_Plus_test0001-if00-port0',
      vendorId: '10c4',
      productId: 'ea60',
      manufacturer: 'ITEAD',
      product: 'Sonoff Zigbee 3.0 USB Dongle Plus',
      serialNumber: 'test0001',
    };
    const ctx = makeTestContext({
      serialDevices: [stickInfo],
      serialBridge: async (path, options) => {
        expect(path).toBe(stickInfo.path);
        expect(options.baudRate).toBe(115200);
        return {
          port: fakeStick.port,
          close: async () => {
            bridgeClosed = true;
          },
        };
      },
    });

    const found = await discoverZigbeeCoordinators(ctx);
    const stick = must(found[0], 'discovered stick');

    // Auto-detected as zstack -> skips choose_adapter and asks backup vs new
    const step1 = await beginZigbeeSetup(ctx, { found: stick, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.stepKey).toBe('zigbee.choose_setup_mode');

    const done = await continueZigbeeSetup(ctx, step1.state, { kind: 'choose', keys: ['new'] });
    expect(done.kind).toBe('done');
    expect(bridgeClosed).toBe(true);
    if (done.kind !== 'done') return;
    expect(done.config.adapter).toBe('zstack');
    expect(done.config.transport).toMatchObject({ kind: 'serial', path: stickInfo.path });
    expect(done.config.network.channel).toBe(25);
  });
});

describe('zigbee setup flows and refusals', () => {
  it('sets up a network coordinator from a typed host:port by importing an Open Coordinator Backup', async () => {
    const fakeStick = await startFakeZnpServer();
    const ctx = makeTestContext();

    const step1 = await beginZigbeeSetup(ctx, { found: null, host: `127.0.0.1:${fakeStick.port}` });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.stepKey).toBe('zigbee.choose_adapter');

    const step2 = await continueZigbeeSetup(ctx, step1.state, { kind: 'choose', keys: ['ember'] });
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step') return;
    expect(step2.step.stepKey).toBe('zigbee.choose_setup_mode');

    const step3 = await continueZigbeeSetup(ctx, step2.state, { kind: 'choose', keys: ['backup'] });
    expect(step3.kind).toBe('step');
    if (step3.kind !== 'step') return;
    expect(step3.step.kind).toBe('file');
    expect(step3.step.stepKey).toBe('zigbee.backup_file');

    // Bad file returns bad_file and lets the person try again
    const bad = await continueZigbeeSetup(ctx, step3.state, {
      kind: 'file',
      name: 'broken.json',
      contentBase64: Buffer.from('{bad', 'utf8').toString('base64'),
    });
    expect(bad.kind).toBe('error');
    if (bad.kind === 'error') {
      expect(bad.errorCode).toBe('bad_file');
      expect(bad.step?.stepKey).toBe('zigbee.backup_file');
    }

    // Valid ZHA backup succeeds
    const done = await continueZigbeeSetup(ctx, step3.state, {
      kind: 'file',
      name: 'zha_backup.json',
      contentBase64: Buffer.from(JSON.stringify(SAMPLE_ZHA_BACKUP), 'utf8').toString('base64'),
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.config.adapter).toBe('ember');
    expect(done.config.network).toEqual({
      panId: 0x2a4f,
      extendedPanId: 'aabbccddeeff0011',
      channel: 20,
      networkKey: '11223344556677889900aabbccddeeff',
    });
    expect(done.config.coordinatorBackup?.metadata.internal.ezspVersion).toBeGreaterThanOrEqual(12);
  });

  it('asks for address via form when both found and host are null, and asks adapter for ambiguous USB stick', async () => {
    const ctx = makeTestContext();
    const s1 = await beginZigbeeSetup(ctx, { found: null, host: null });
    expect(s1.kind).toBe('step');
    if (s1.kind !== 'step') return;
    expect(s1.step.kind).toBe('form');
    expect(s1.step.stepKey).toBe('zigbee.coordinator_address');

    // Invalid port returns failed with same step
    const badPort = await continueZigbeeSetup(ctx, s1.state, {
      kind: 'form',
      values: { host: '192.0.2.50', port: 99999 },
    });
    expect(badPort.kind).toBe('error');
    if (badPort.kind === 'error') expect(badPort.errorCode).toBe('failed');

    const s2 = await continueZigbeeSetup(ctx, s1.state, {
      kind: 'form',
      values: { host: '192.0.2.50', port: 6638 },
    });
    expect(s2.kind).toBe('step');
    if (s2.kind !== 'step') return;
    expect(s2.step.stepKey).toBe('zigbee.choose_adapter');

    // Unsupported adapter returns unsupported_model
    const badAdapter = await continueZigbeeSetup(ctx, s2.state, { kind: 'choose', keys: ['zigate'] });
    expect(badAdapter.kind).toBe('error');
    if (badAdapter.kind === 'error') expect(badAdapter.errorCode).toBe('unsupported_model');

    // Ambiguous generic USB stick asks choose_adapter
    const genericStick: SerialDeviceInfo = {
      path: '/dev/serial/by-id/usb-CP2102N_generic-if00-port0',
      vendorId: '10c4',
      productId: 'ea60',
      manufacturer: 'Silicon Labs',
      product: 'CP2102N',
      serialNumber: 'gen-01',
    };
    const usbCtx = makeTestContext({
      serialDevices: [genericStick],
      serialBridge: async () => ({ port: 12345, close: async () => {} }),
    });
    const usbFound = await discoverZigbeeCoordinators(usbCtx);
    const usbStep = await beginZigbeeSetup(usbCtx, { found: must(usbFound[0], 'generic stick'), host: null });
    expect(usbStep.kind).toBe('step');
    if (usbStep.kind === 'step') expect(usbStep.step.stepKey).toBe('zigbee.choose_adapter');
  });

  it('refuses cleanly with failed when ctx.dataDir or ctx.serialBridge is missing, and not_reached on refused port', async () => {
    const noDataDirCtx = makeTestContext({ dataDir: null });
    const r1 = await beginZigbeeSetup(noDataDirCtx, { found: null, host: '192.0.2.40:6638' });
    expect(r1.kind).toBe('error');
    if (r1.kind === 'error') expect(r1.errorCode).toBe('failed');

    const noSerialCtx = makeTestContext();
    const r2 = await beginZigbeeSetup(noSerialCtx, {
      found: {
        integration: 'zigbee',
        key: 'usb:10c4:ea60:abc',
        name: 'Stick',
        model: 'ember',
        host: null,
        port: null,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(r2.kind).toBe('error');
    if (r2.kind === 'error') expect(r2.errorCode).toBe('failed');

    // Unreachable coordinator returns not_reached
    const unreachableCtx = makeTestContext();
    const s1 = await beginZigbeeSetup(unreachableCtx, {
      found: {
        integration: 'zigbee',
        key: 'net:192.0.2.40:6638',
        name: 'SLZB-06',
        model: 'SLZB-06 (zstack)',
        host: '192.0.2.40',
        port: 6638,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(s1.kind).toBe('step');
    if (s1.kind !== 'step') return;
    const failedProbe = await continueZigbeeSetup(
      unreachableCtx,
      s1.state,
      { kind: 'choose', keys: ['new'] },
      {
        probeTcp: async () => {
          const { ZigbeeProbeError } = await import('./probe.js');
          throw new ZigbeeProbeError('not_reached', 'connect ECONNREFUSED 192.0.2.40:6638');
        },
      },
    );
    expect(failedProbe.kind).toBe('error');
    if (failedProbe.kind === 'error') {
      expect(failedProbe.errorCode).toBe('not_reached');
      expect(failedProbe.detail).toContain('ECONNREFUSED');
    }
  });
});

describe('zigbee running instance lifecycle, actions, battery devices, and reconnect', () => {
  function makeDefinitions(): Map<string, Definition> {
    const lightDef = {
      zigbeeModel: ['EX-LIGHT'],
      model: 'EX-LIGHT',
      vendor: 'Example',
      description: 'Tunable RGB light',
      fromZigbee: [fromZigbee.on_off, fromZigbee.brightness, fromZigbee.color_colortemp],
      toZigbee: [toZigbee.light_onoff_brightness, toZigbee.light_colortemp, toZigbee.light_color],
      exposes: [new Light().withBrightness().withColorTemp([153, 500]).withColor(['xy'])],
      version: '0.0.1',
    } as unknown as Definition;

    const lockDef = {
      zigbeeModel: ['EX-LOCK'],
      model: 'EX-LOCK',
      vendor: 'Example',
      description: 'Front door lock',
      fromZigbee: [fromZigbee.lock],
      toZigbee: [toZigbee.lock],
      exposes: [new Lock().withState('state', 'LOCK', 'UNLOCK', 'Lock').withLockState('lock_state', 'State')],
      version: '0.0.1',
    } as unknown as Definition;

    const coverDef = {
      zigbeeModel: ['EX-BLIND'],
      model: 'EX-BLIND',
      vendor: 'Example',
      description: 'Window blind',
      fromZigbee: [fromZigbee.cover_position_tilt],
      toZigbee: [toZigbee.cover_position_tilt, toZigbee.cover_state],
      exposes: [new Cover().withPosition().withTilt()],
      version: '0.0.1',
    } as unknown as Definition;

    const thermostatDef = {
      zigbeeModel: ['EX-TRV'],
      model: 'EX-TRV',
      vendor: 'Example',
      description: 'Living room thermostat',
      fromZigbee: [fromZigbee.thermostat],
      toZigbee: [toZigbee.thermostat_occupied_heating_setpoint, toZigbee.thermostat_system_mode],
      exposes: [
        new Climate()
          .withLocalTemperature()
          .withSetpoint('occupied_heating_setpoint', 5, 30, 0.5)
          .withSystemMode(['off', 'heat', 'auto']),
      ],
      version: '0.0.1',
    } as unknown as Definition;

    const sensorDef = {
      zigbeeModel: ['EX-SENSOR'],
      model: 'EX-SENSOR',
      vendor: 'Example',
      description: 'Battery contact and button sensor',
      fromZigbee: [
        fromZigbee.ias_contact_alarm_1,
        fromZigbee.command_on,
        {
          cluster: 'genBasic',
          type: ['attributeReport'],
          convert: () => {
            throw new Error('simulated corrupt frame');
          },
        },
      ],
      toZigbee: [],
      exposes: [
        new Binary('contact', access.STATE, false, true),
        new Numeric('battery', access.STATE).withUnit('%').withCategory('diagnostic'),
        new Enum('action', access.STATE, ['on', 'off']).withCategory('diagnostic'),
      ],
      version: '0.0.1',
    } as unknown as Definition;

    const switchDef = {
      zigbeeModel: ['EX-PLUG'],
      model: 'EX-PLUG',
      vendor: 'Example',
      description: 'Smart plug',
      fromZigbee: [fromZigbee.on_off],
      toZigbee: [toZigbee.on_off],
      exposes: [new Switch().withState('state', true, 'On/off')],
      version: '0.0.1',
    } as unknown as Definition;

    return new Map([
      ['EX-LIGHT', lightDef],
      ['EX-LOCK', lockDef],
      ['EX-BLIND', coverDef],
      ['EX-TRV', thermostatDef],
      ['EX-SENSOR', sensorDef],
      ['EX-PLUG', switchDef],
    ]);
  }

  it('materialises sealed backup at 0600, updates live states & actions, keeps battery devices available, handles errors, reconnects, and stops cleanly', async () => {
    const dataDir = makeTempDir();
    const parsedBackup = parseOpenCoordinatorBackup(JSON.stringify(SAMPLE_ZHA_BACKUP));
    expect(parsedBackup.ok).toBe(true);
    if (!parsedBackup.ok) return;

    const config: ZigbeeConfig = {
      adapter: 'ember',
      transport: {
        kind: 'serial',
        path: '/dev/serial/by-id/usb-ITEAD_SONOFF_V2-if00',
        baudRate: 115200,
        flowControl: false,
      },
      network: parsedBackup.network,
      coordinatorBackup: prepareBackupForAdapter(parsedBackup.backup, 'ember'),
      coordinatorIeee: parsedBackup.coordinatorIeee,
    };

    const defs = makeDefinitions();
    const coordDev = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const lightDev = new Device({
      ieeeAddr: '0x00158d0001000001',
      type: 'Router',
      networkAddress: 0x1001,
      modelID: 'EX-LIGHT',
    });
    const lockDev = new Device({
      ieeeAddr: '0x00158d0001000002',
      type: 'EndDevice',
      networkAddress: 0x1002,
      modelID: 'EX-LOCK',
      powerSource: 'Battery',
    });
    const blindDev = new Device({
      ieeeAddr: '0x00158d0001000003',
      type: 'Router',
      networkAddress: 0x1003,
      modelID: 'EX-BLIND',
    });
    const trvDev = new Device({
      ieeeAddr: '0x00158d0001000004',
      type: 'EndDevice',
      networkAddress: 0x1004,
      modelID: 'EX-TRV',
      powerSource: 'Battery',
    });
    const sleepySensor = new Device({
      ieeeAddr: '0x00158d0001000005',
      type: 'EndDevice',
      networkAddress: 0x1005,
      modelID: 'EX-SENSOR',
      powerSource: 'Battery',
    });

    const lightEp = must(lightDev.endpoints[0], 'light endpoint');
    const lockEp = must(lockDev.endpoints[0], 'lock endpoint');
    const blindEp = must(blindDev.endpoints[0], 'blind endpoint');
    const trvEp = must(trvDev.endpoints[0], 'trv endpoint');
    const sensorEp = must(sleepySensor.endpoints[0], 'sensor endpoint');

    const controllers: FakeController[] = [];
    let bridgeOpenCount = 0;
    let bridgeCloseCount = 0;

    const ctx = makeTestContext({
      dataDir,
      serialBridge: async () => {
        bridgeOpenCount++;
        return {
          port: 41234 + bridgeOpenCount,
          close: async () => {
            bridgeCloseCount++;
          },
        };
      },
    });
    const rec = recordEvents();

    const instance = await startZigbeeInstance(ctx, config, rec, {
      createController: (options) => {
        const ctrl = new FakeController(options, [
          coordDev,
          lightDev,
          lockDev,
          blindDev,
          trvDev,
          sleepySensor,
        ]);
        controllers.push(ctrl);
        return ctrl;
      },
      findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    });

    const ctrl1 = must(controllers[0], 'first controller');
    // Backup file was materialised from sealed config with 0600 permissions before controller start
    const backupFile = join(dataDir, 'coordinator_backup.json');
    expect(existsSync(backupFile)).toBe(true);
    expect(statSync(backupFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(backupFile, 'utf8')).network_key.key).toBe(
      parsedBackup.network.networkKey,
    );

    // Controller opened loopback TCP from serialBridge (never raw serial path)
    expect(ctrl1.options.transport.path).toBe('tcp://127.0.0.1:41235');
    expect(rec.healths).toEqual([true]);
    expect(instance.devices().map((d) => d.key)).toContain('0x00124b0011223344');
    expect(instance.devices()).toHaveLength(6);

    // 1. Live ZCL push update on sleeping battery contact sensor
    const contactMsg: ZigbeeMessageEvent = {
      type: 'commandStatusChangeNotification',
      device: sleepySensor,
      endpoint: sensorEp,
      cluster: 'ssIasZone',
      data: { zonestatus: 1 },
      linkquality: 120,
      groupID: 0,
      meta: { rawData: Buffer.alloc(0) },
    };
    ctrl1.emit('message', contactMsg);
    const contactState = instance.stateOf('0x00158d0001000005', 'contact');
    expect(contactState?.available).toBe(true);
    expect(contactState?.contactOpen).toBe(true);

    // Button action emits events.event + lastPressedAt
    ctrl1.emit('message', {
      type: 'commandOn',
      device: sleepySensor,
      endpoint: sensorEp,
      cluster: 'genOnOff',
      data: {},
      linkquality: 115,
      groupID: 0,
      meta: { rawData: Buffer.alloc(0) },
    });
    expect(rec.pressed).toHaveLength(1);
    expect(rec.pressed[0]).toMatchObject({
      deviceKey: '0x00158d0001000005',
      capabilityKey: 'action',
      kind: 'on',
    });
    expect(instance.stateOf('0x00158d0001000005', 'action')?.lastPressedAt).toBe('2026-01-15T12:00:00.000Z');

    // 2. Bad message throwing in a converter does not stop the instance
    ctrl1.emit('message', {
      type: 'attributeReport',
      device: sleepySensor,
      endpoint: sensorEp,
      cluster: 'genBasic',
      data: {},
      linkquality: 90,
      groupID: 0,
      meta: { rawData: Buffer.alloc(0) },
    });

    // 3. Sleeping battery sensor stays available even after hours of quiet while coordinator answers
    ctx.advance(4 * 60 * 60 * 1000);
    await Promise.resolve();
    expect(instance.stateOf('0x00158d0001000005', 'contact')?.available).toBe(true);
    expect(rec.healths).toEqual([true]);

    // 4. Actions: light on + brightness + CT, cover position (100=open -> ZCL 0), thermostat, lock door
    const lightRes = await instance.act({
      deviceKey: '0x00158d0001000001',
      capabilityKey: 'state',
      kind: 'light',
      action: { kind: 'turn_on', brightness: 50, colorTempK: 2700 },
    });
    expect(lightRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(lightEp.commands.some((c) => c.cluster === 'genLevelCtrl')).toBe(true);
    expect(lightEp.commands.some((c) => c.cluster === 'lightingColorCtrl')).toBe(true);

    const coverRes = await instance.act({
      deviceKey: '0x00158d0001000003',
      capabilityKey: 'position',
      kind: 'cover',
      action: { kind: 'set_cover', position: 100 },
    });
    expect(coverRes.outcome).toBe('done');
    expect(blindEp.commands[0]).toMatchObject({
      cluster: 'closuresWindowCovering',
      command: 'goToLiftPercentage',
      payload: { percentageliftvalue: 0 },
    });

    const trvRes = await instance.act({
      deviceKey: '0x00158d0001000004',
      capabilityKey: 'occupied_heating_setpoint',
      kind: 'climate',
      action: { kind: 'set_temperature', temperature: 21.5 },
    });
    expect(trvRes.outcome).toBe('done');
    expect(trvEp.writes[0]).toMatchObject({
      cluster: 'hvacThermostat',
      attributes: { occupiedHeatingSetpoint: 2150 },
    });

    // Lock door action succeeds once
    const lockRes = await instance.act({
      deviceKey: '0x00158d0001000002',
      capabilityKey: 'lock_state',
      kind: 'lock',
      action: { kind: 'door', command: 'unlock' },
    });
    expect(lockRes.outcome).toBe('done');
    expect(lockEp.commands).toHaveLength(1);
    expect(lockEp.commands[0]?.command).toBe('unlockDoor');

    // Lock timeout returns not_confirmed and NEVER retries
    lockEp.nextError = new Error('Timeout after 10000ms (MAC_NO_ACK)');
    const lockTimeout = await instance.act({
      deviceKey: '0x00158d0001000002',
      capabilityKey: 'lock_state',
      kind: 'lock',
      action: { kind: 'door', command: 'lock' },
    });
    expect(lockTimeout.outcome).toBe('not_confirmed');
    expect(lockTimeout.errorCode).toBe('not_confirmed');
    expect(lockEp.commands).toHaveLength(1);

    // ZCL refusal returns refused with device detail
    lightEp.nextError = new Error('ZCL status UNSUPPORTED_ATTRIBUTE');
    const refused = await instance.act({
      deviceKey: '0x00158d0001000001',
      capabilityKey: 'state',
      kind: 'light',
      action: { kind: 'turn_off' },
    });
    expect(refused).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
    expect(refused.detail).toContain('UNSUPPORTED_ATTRIBUTE');

    // Read-only, missing entity, unsupported, out_of_range, and generic failed error codes
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001000005',
          capabilityKey: 'contact',
          kind: 'binary',
          action: { kind: 'turn_on' },
        })
      ).errorCode,
    ).toBe('read_only');
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001ffffff',
          capabilityKey: 'state',
          kind: 'switch',
          action: { kind: 'turn_on' },
        })
      ).errorCode,
    ).toBe('no_entity');
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001000004',
          capabilityKey: 'occupied_heating_setpoint',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 40 },
        })
      ).errorCode,
    ).toBe('out_of_range');
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001000002',
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'turn_on' },
        })
      ).errorCode,
    ).toBe('unsupported');
    lightEp.nextError = new Error('unexpected adapter error');
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001000001',
          capabilityKey: 'state',
          kind: 'light',
          action: { kind: 'turn_off' },
        })
      ).errorCode,
    ).toBe('failed');

    // 5. Coordinator permit_join opens bounded pairing window (<= 254s) and updates pairing_open
    const joinRes = await instance.act({
      deviceKey: '0x00124b0011223344',
      capabilityKey: COORDINATOR_PERMIT_JOIN_KEY,
      kind: 'button',
      action: { kind: 'press' },
    });
    expect(joinRes.outcome).toBe('done');
    expect(ctrl1.permitJoinCalls).toEqual([180]);
    expect(must(ctrl1.permitJoinCalls[0], 'permitJoin seconds')).toBeLessThanOrEqual(
      ZIGBEE_PERMIT_JOIN_MAX_SECONDS,
    );
    expect(instance.stateOf('0x00124b0011223344', COORDINATOR_PAIRING_OPEN_KEY)?.on).toBe(true);

    // 6. Newly interviewed device appears and leaving device is removed
    const newPlug = new Device({
      ieeeAddr: '0x00158d0001000099',
      type: 'Router',
      networkAddress: 0x1099,
      modelID: 'EX-PLUG',
    });
    ctrl1.devices.set(newPlug.ieeeAddr, newPlug);
    ctrl1.emit('deviceInterview', { status: 'successful', device: newPlug });
    await Promise.resolve();
    await Promise.resolve();
    expect(instance.devices().some((d) => d.key === '0x00158d0001000099')).toBe(true);

    ctrl1.emit('deviceLeave', { ieeeAddr: '0x00158d0001000099' });
    expect(instance.devices().some((d) => d.key === '0x00158d0001000099')).toBe(false);

    // 7. Coordinator disconnect -> health(false), actions return not_answering, backoff reconnect -> health(true)
    ctrl1.emit('adapterDisconnected');
    expect(rec.healths).toEqual([true, false]);
    expect(
      (
        await instance.act({
          deviceKey: '0x00158d0001000001',
          capabilityKey: 'state',
          kind: 'light',
          action: { kind: 'turn_off' },
        })
      ).errorCode,
    ).toBe('not_answering');

    // Advance past 2000ms reconnect timer
    ctx.advance(2000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(controllers).toHaveLength(2);
    expect(ctrl1.stopped).toBe(true);
    expect(rec.healths).toEqual([true, false, true]);

    // 8. Clean stop closes controller and serial bridge
    await instance.stop();
    expect(controllers[1]?.stopped).toBe(true);
    expect(bridgeCloseCount).toBe(bridgeOpenCount);
  });

  it('closes everything when ctx.signal aborts', async () => {
    const dataDir = makeTempDir();
    let bridgeClosed = false;
    const ctx = makeTestContext({
      dataDir,
      serialBridge: async () => ({
        port: 42000,
        close: async () => {
          bridgeClosed = true;
        },
      }),
    });
    const coord = new Device({ ieeeAddr: '0x00124b0099887766', type: 'Coordinator', networkAddress: 0 });
    let ctrl: FakeController | undefined;
    const config: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'serial', path: '/dev/serial/by-id/usb-test', baudRate: 115200, flowControl: false },
      network: generateNewNetworkConfig(),
    };

    await startZigbeeInstance(ctx, config, recordEvents(), {
      createController: (options) => {
        ctrl = new FakeController(options, [coord]);
        return ctrl;
      },
      findDefinition: async () => undefined,
    });

    ctx.abort();
    await new Promise((r) => setImmediate(r));
    expect(ctrl?.stopped).toBe(true);
    expect(bridgeClosed).toBe(true);
  });

  it('retries coordinator reconnection with exponential backoff after a failed health check', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const coord = new Device({ ieeeAddr: '0x00124b0099887755', type: 'Coordinator', networkAddress: 0 });
    const controllers: FakeController[] = [];
    let attempt = 0;

    const rec = recordEvents();
    const config: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: generateNewNetworkConfig(),
    };

    const instance = await startZigbeeInstance(ctx, config, rec, {
      createController: (options) => {
        attempt++;
        const ctrl = new FakeController(options, [coord]);
        if (attempt === 2) {
          ctrl.failStartError = new Error('connect EHOSTUNREACH 192.0.2.40:6638');
        }
        controllers.push(ctrl);
        return ctrl;
      },
      findDefinition: async () => undefined,
    });

    // Trigger periodic 60s health check failure
    must(controllers[0], 'initial controller').failHealthError = new Error(
      'Timeout waiting for network parameters',
    );
    ctx.advance(60_000);
    await new Promise((r) => setImmediate(r));
    expect(rec.healths).toEqual([true, false]);

    // First reconnect attempt at 2000ms fails -> schedules 4000ms backoff
    ctx.advance(2000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(controllers).toHaveLength(2);
    expect(rec.healths).toEqual([true, false]);

    // At 2000ms later still waiting for 4000ms backoff
    ctx.advance(2000);
    await new Promise((r) => setImmediate(r));
    expect(controllers).toHaveLength(2);

    // Completing 4000ms backoff reconnects and restores health
    ctx.advance(2000);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(controllers).toHaveLength(3);
    expect(rec.healths).toEqual([true, false, true]);

    await instance.stop();
  });
});
