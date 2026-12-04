import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nib as zStackNib } from 'zigbee-herdsman/dist/adapter/z-stack/structs/entries/nib.js';
import { AsyncMutex } from 'zigbee-herdsman/dist/utils/async-mutex.js';
import { Queue as HerdsmanQueue } from 'zigbee-herdsman/dist/utils/queue.js';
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
import type { IntegrationContext, IntegrationInstance, SerialDeviceInfo } from '../integration.js';
import { actionRequest, type FakeContext, type FakeNetwork, fakeContext, recordEvents } from '../testing.js';
import {
  generateNewNetworkConfig,
  parseCoordinatorBackup,
  parseZigbee2MqttDatabase,
  prepareBackupForAdapter,
  seedHerdsmanDatabase,
  ZIGBEE_FRAME_COUNTER_MARGIN,
} from './backup.js';
import {
  type DeconzApsQueueEntry,
  type DeconzDriverLike,
  DoorSendStoppedError,
  guardDeconzDriver,
  installDoorSendGuard,
  runUnderDoorGate,
} from './door-send-guard.js';
import { COORDINATOR_PAIRING_OPEN_KEY } from './exposes.js';
import {
  classifyMdnsCoordinator,
  classifySerialDevice,
  discoverZigbeeCoordinators,
  ZIGBEE_MDNS_SERVICES,
} from './hardware.js';
import { zigbee } from './index.js';
import { redactZigbeeLogMessage, startZigbeeInstance, wrapDoorDevice } from './instance.js';
import {
  ASH_RST_FRAME,
  ashDataControl,
  compareStickNetwork,
  DECONZ_PARAM_APS_USE_EXTENDED_PANID,
  DECONZ_PARAM_NWK_EXTENDED_PANID,
  DECONZ_PARAM_NWK_PANID,
  DECONZ_PARAM_STK_NETWORK_KEY,
  DECONZ_VERSION_FRAME,
  decodeAshFrames,
  decodeDeconzFrames,
  decodeEzspExtended,
  decodeZnpFrames,
  EMBER_EZSP_VERSION_FRAME,
  EMBER_MIN_EZSP_VERSION,
  EZSP_ID_GET_NETWORK_PARAMETERS,
  EZSP_ID_NETWORK_INIT,
  EZSP_ID_STACK_STATUS_HANDLER,
  EZSP_ID_VERSION,
  encodeAshFrame,
  encodeDeconzFrame,
  encodeZnpFrame,
  parseZStackNib,
  probeZigbeeTcp,
  ZigbeeProbeError,
  ZNP_HAS_CONFIGURED_VALUE,
  ZNP_NV_HAS_CONFIGURED_ZSTACK3,
  ZNP_NV_NIB,
  ZNP_SYS_PING_FRAME,
} from './probe.js';
import { releaseZigbeeInstanceLock } from './runtime-lock.js';
import { beginZigbeeSetup, continueZigbeeSetup, stickSafeForBackup, ZIGBEE_TEXT_KEYS } from './setup.js';
import {
  ZIGBEE_DEFAULT_CHANNEL,
  ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
  ZIGBEE_PERMIT_JOIN_MAX_SECONDS,
  type ZigbeeConfig,
  type ZigbeeController,
  type ZigbeeControllerOptions,
  type ZigbeeDeviceLike,
  type ZigbeeEndpointLike,
  type ZigbeeMessageEvent,
  type ZigbeeProbeResult,
  zigbeeConfigSchema,
} from './types.js';

const tempDirs: string[] = [];
const openServers: Array<{ server: Server; sockets: Set<Socket> }> = [];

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
  releaseZigbeeInstanceLock();
  while (openServers.length > 0) {
    const entry = openServers.pop();
    if (entry) {
      for (const sock of entry.sockets) sock.destroy();
      await new Promise<void>((resolve) => entry.server.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// Local loopback protocol servers (Z-Stack ZNP, Ember ASH/EZSP, deCONZ SLIP, and silent black-hole)
// ---------------------------------------------------------------------------------------------------------------

async function listenLocal(server: Server): Promise<number> {
  const sockets = new Set<Socket>();
  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.once('close', () => sockets.delete(sock));
  });
  openServers.push({ server, sockets });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  return typeof addr === 'object' && addr ? addr.port : 0;
}

const localRequire = createRequire(import.meta.url);

function herdsmanRequire(): NodeRequire {
  const pkgPath = realpathSync(localRequire.resolve('zigbee-herdsman/package.json'));
  return createRequire(pkgPath);
}

/** A network as a stick stores it: PAN ID and extended PAN ID written out big-endian (Whombat's order). */
interface FakeStickNetwork {
  panId: number;
  extendedPanId: string;
}

/**
 * Starts a loopback TCP server speaking TI Z-Stack ZNP: `SYS:ping`, `SYS:osalNvLength` (0 for a missing item) and
 * `SYS:osalNvReadExt` in chunks, with the NIB laid out by herdsman's own NIB struct (or raw bytes, for a layout herdsman
 * doesn't know). `silentNv` answers ping only; `failNvReads` knows the items' lengths but fails reading them.
 */
async function startFakeZnpServer(
  opts: {
    hasConfigured?: boolean;
    nib?: FakeStickNetwork | Buffer;
    silentNv?: boolean;
    failNvReads?: boolean;
  } = {},
): Promise<{ port: number; received: Buffer[] }> {
  const received: Buffer[] = [];
  let nibBytes: Buffer | null = null;
  if (Buffer.isBuffer(opts.nib)) {
    nibBytes = opts.nib;
  } else if (opts.nib) {
    const built = zStackNib();
    built.nwkPanId = opts.nib.panId;
    built.extendedPANID = Buffer.from(opts.nib.extendedPanId, 'hex');
    nibBytes = built.serialize('aligned');
  }
  const nvItem = (nvId: number): Buffer | null => {
    if (nvId === ZNP_NV_HAS_CONFIGURED_ZSTACK3 && opts.hasConfigured)
      return Buffer.from([ZNP_HAS_CONFIGURED_VALUE]);
    if (nvId === ZNP_NV_NIB && nibBytes) return nibBytes;
    return null;
  };
  const server = createServer((socket) => {
    let rx: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      received.push(buf);
      rx = Buffer.concat([rx, buf]);
      const { frames, rest } = decodeZnpFrames(rx);
      rx = rest;
      for (const frame of frames) {
        if (frame.type !== 0x01 || frame.subsystem !== 0x01) continue;
        if (frame.commandId === 0x01) {
          // Recorded ZNP SYS:ping SRSP: capabilities 0x0019 (SYS | ZDO | AF | UTIL)
          socket.write(encodeZnpFrame(0x03, 0x01, 0x01, Buffer.from([0x19, 0x00])));
        } else if (frame.commandId === 0x13 && frame.data.length >= 2 && !opts.silentNv) {
          // SYS:osalNvLength SRSP: the item's length, 0 when it doesn't exist
          const item = nvItem(frame.data.readUInt16LE(0));
          const length = Buffer.alloc(2);
          length.writeUInt16LE(item?.length ?? 0, 0);
          socket.write(encodeZnpFrame(0x03, 0x01, 0x13, length));
        } else if (frame.commandId === 0x1c && frame.data.length >= 4 && !opts.silentNv) {
          // SYS:osalNvReadExt SRSP: status, length, up to 64 bytes from the offset
          const item = nvItem(frame.data.readUInt16LE(0));
          const offset = frame.data.readUInt16LE(2);
          const chunk = item?.subarray(offset, offset + 64);
          socket.write(
            encodeZnpFrame(
              0x03,
              0x01,
              0x1c,
              chunk && chunk.length > 0 && !opts.failNvReads
                ? Buffer.concat([Buffer.from([0x00, chunk.length]), chunk])
                : Buffer.from([0x0a, 0x00]), // NV_OPER_FAILED
            ),
          );
        }
      }
    });
  });
  const port = await listenLocal(server);
  return { port, received };
}

/**
 * Starts a loopback TCP server speaking Ember ASH v2 + EZSP: RSTACK, the legacy `version`, then extended frames for
 * `version`, `networkInit` (with its `stackStatusHandler` callback in the same write when a network comes up) and
 * `getNetworkParameters`, whose extended PAN ID is in the stick's own (little-endian) order. Statuses are an
 * EmberStatus byte before EZSP 14 and a 32-bit SLStatus from 14 on.
 */
async function startFakeEmberServer(
  opts: { ezspVersion?: number; network?: FakeStickNetwork; silentAfterVersion?: boolean } = {},
): Promise<{ port: number; received: Buffer[]; frameIds: number[] }> {
  const received: Buffer[] = [];
  const frameIds: number[] = [];
  const version = opts.ezspVersion ?? 13;
  const status = (code: { ember: number; sl: number }) =>
    version < 14 ? Buffer.from([code.ember]) : Buffer.from(Uint32Array.of(code.sl).buffer);
  const SUCCESS = { ember: 0x00, sl: 0x00 };
  const NOT_JOINED = { ember: 0x93, sl: 0x17 };
  const NETWORK_UP = { ember: 0x90, sl: 0x15 };
  const server = createServer((socket) => {
    let rx: Buffer = Buffer.alloc(0);
    let ncpFrame = 0;
    const sendData = (hostAck: number, ezsp: Buffer) => {
      socket.write(encodeAshFrame(ashDataControl(ncpFrame, hostAck), ezsp));
      ncpFrame = (ncpFrame + 1) & 0x07;
    };
    socket.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      received.push(buf);
      rx = Buffer.concat([rx, buf]);
      const { frames, rest } = decodeAshFrames(rx);
      rx = rest;
      for (const frame of frames) {
        if (frame.control === 0xc0) {
          // ASH RSTACK: version=0x02, resetCode=0x0b (software reset)
          ncpFrame = 0;
          socket.write(encodeAshFrame(0xc1, Buffer.from([0x02, 0x0b]), true));
          continue;
        }
        if ((frame.control & 0x80) !== 0) continue; // ACK / NAK
        const hostAck = (((frame.control >> 4) & 0x07) + 1) & 0x07;
        const data = frame.data;
        if (data.length === 4 && data[2] === 0x00) {
          // Legacy VERSION reply: seq, frame control (response), id 0, protocol version, stack type, stack version
          frameIds.push(EZSP_ID_VERSION);
          sendData(hostAck, Buffer.from([data[0] ?? 0, 0x80, 0x00, version, 0x02, 0x10, 0x74]));
          continue;
        }
        const ezsp = decodeEzspExtended(data);
        if (!ezsp || opts.silentAfterVersion) continue;
        frameIds.push(ezsp.frameId);
        const reply = (params: Buffer) =>
          Buffer.concat([
            Buffer.from([ezsp.seq, 0x80, 0x01, ezsp.frameId & 0xff, (ezsp.frameId >> 8) & 0xff]),
            params,
          ]);
        if (ezsp.frameId === EZSP_ID_VERSION) {
          sendData(hostAck, reply(Buffer.from([version, 0x02, 0x10, 0x74])));
        } else if (ezsp.frameId === EZSP_ID_NETWORK_INIT) {
          if (!opts.network) {
            sendData(hostAck, reply(status(NOT_JOINED)));
            continue;
          }
          // The reply and the network-up callback arrive in one write, as a fast stick sends them.
          const replyFrame = encodeAshFrame(ashDataControl(ncpFrame, hostAck), reply(status(SUCCESS)));
          ncpFrame = (ncpFrame + 1) & 0x07;
          const callbackFrame = encodeAshFrame(
            ashDataControl(ncpFrame, hostAck),
            Buffer.concat([
              Buffer.from([0x00, 0x90, 0x01, EZSP_ID_STACK_STATUS_HANDLER, 0x00]),
              status(NETWORK_UP),
            ]),
          );
          ncpFrame = (ncpFrame + 1) & 0x07;
          socket.write(Buffer.concat([replyFrame, callbackFrame]));
        } else if (ezsp.frameId === EZSP_ID_GET_NETWORK_PARAMETERS) {
          const network = opts.network ?? { panId: 0xffff, extendedPanId: 'ffffffffffffffff' };
          const params = Buffer.alloc(18);
          Buffer.from(network.extendedPanId, 'hex').reverse().copy(params, 0); // the stick's own byte order
          params.writeUInt16LE(network.panId, 8);
          params.writeUInt8(3, 10); // tx power
          params.writeUInt8(15, 11); // channel
          params.writeUInt32LE(1 << 15, 14); // channel mask
          sendData(hostAck, reply(Buffer.concat([status(SUCCESS), Buffer.from([0x01]), params])));
        }
      }
    });
  });
  const port = await listenLocal(server);
  return { port, received, frameIds };
}

/**
 * Starts a loopback TCP server speaking deCONZ SLIP: VERSION (0x0D) and READ_PARAMETER (0x0A) for the PAN ID, the
 * extended PAN IDs (64-bit little-endian on the wire) and the network key (key index, then 16 bytes).
 */
async function startFakeDeconzServer(
  opts: { stored?: FakeStickNetwork & { networkKey: string }; silentParameters?: boolean } = {},
): Promise<{ port: number; received: Buffer[]; parameterIds: number[] }> {
  const received: Buffer[] = [];
  const parameterIds: number[] = [];
  const u64 = (hex: string) => {
    const out = Buffer.alloc(8);
    out.writeBigUInt64LE(BigInt(`0x${hex}`));
    return out;
  };
  const server = createServer((socket) => {
    let rx: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk);
      received.push(buf);
      rx = Buffer.concat([rx, buf]);
      const { frames, rest } = decodeDeconzFrames(rx);
      rx = rest;
      for (const frame of frames) {
        if (frame[0] === 0x0d) {
          // VERSION response: cmd=0x0d, seq, status=0x00, len=9, fw=0x26780700 (LE)
          socket.write(
            encodeDeconzFrame(Buffer.from([0x0d, frame[1] ?? 1, 0x00, 0x09, 0x00, 0x00, 0x07, 0x78, 0x26])),
          );
        } else if (frame[0] === 0x0a && !opts.silentParameters) {
          const parameterId = frame[7] ?? 0;
          parameterIds.push(parameterId);
          const stored = opts.stored;
          let value: Buffer;
          if (parameterId === DECONZ_PARAM_NWK_PANID) {
            value = Buffer.from(Uint16Array.of(stored?.panId ?? 0).buffer);
          } else if (parameterId === DECONZ_PARAM_APS_USE_EXTENDED_PANID) {
            value = u64('0'); // "use the stick's own", as deCONZ stores it after forming
          } else if (parameterId === DECONZ_PARAM_NWK_EXTENDED_PANID) {
            value = u64(stored?.extendedPanId ?? '0');
          } else if (parameterId === DECONZ_PARAM_STK_NETWORK_KEY) {
            value = Buffer.concat([
              Buffer.from([0x00]),
              Buffer.from(stored?.networkKey ?? '00'.repeat(16), 'hex'),
            ]);
          } else {
            continue;
          }
          const frameLength = 8 + value.length;
          const payloadLength = 1 + value.length;
          socket.write(
            encodeDeconzFrame(
              Buffer.concat([
                Buffer.from([
                  0x0a,
                  frame[1] ?? 0,
                  0x00,
                  frameLength & 0xff,
                  frameLength >> 8,
                  payloadLength & 0xff,
                  payloadLength >> 8,
                  parameterId,
                ]),
                value,
              ]),
            ),
          );
        }
      }
    });
  });
  const port = await listenLocal(server);
  return { port, received, parameterIds };
}

/** Starts a loopback TCP server that accepts connections but never answers any protocol frame. */
async function startSilentServer(): Promise<{ port: number }> {
  const server = createServer(() => {
    // Intentionally silent to confirm probes fail instead of succeeding on bare TCP connect.
  });
  const port = await listenLocal(server);
  return { port };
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

/** A network coordinator that holds no network yet: the instance's check before each start lets it start. */
const blankStick = async (): Promise<ZigbeeProbeResult> => ({ reachable: true, existingNetwork: 'none' });

/** Sample Open Coordinator Backup v1 (`zigpy/open-coordinator-backup`) exported by Zigbee2MQTT / open backup tools. */
const SAMPLE_OPEN_COORDINATOR_BACKUP = {
  metadata: {
    format: 'zigpy/open-coordinator-backup',
    version: 1,
    source: 'zigbee-herdsman@11.3.0',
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
  channel_mask: [15, 20, 25],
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
    {
      nwk_address: '0x2345',
      ieee_address: '00:15:8d:00:01:aa:bb:dd',
      is_child: true,
      link_key: null,
    },
  ],
};

/** Sample Home Assistant ZHA native backup download (zigpy JSON schema). */
const SAMPLE_ZHA_ZIGPY_BACKUP = {
  version: 1,
  backup_time: '2026-01-15T11:30:00.000Z',
  network_info: {
    pan_id: '3b5c',
    extended_pan_id: '11:22:33:44:55:66:77:88',
    channel: 15,
    channel_mask: [15],
    network_key: {
      key: 'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99',
      tx_counter: 55000,
      seq: 3,
    },
    key_table: [
      {
        partner_ieee: '00:15:8d:00:02:00:00:01',
        key: '01:02:03:04:05:06:07:08:09:0a:0b:0c:0d:0e:0f:10',
        tx_counter: 12,
        rx_counter: 34,
      },
    ],
    children: ['00:15:8d:00:02:00:00:02'],
    nwk_addresses: {
      '00:15:8d:00:02:00:00:01': '0x4001',
      '00:15:8d:00:02:00:00:02': '0x4002',
    },
  },
  node_info: {
    ieee: '00:12:4b:00:aa:bb:cc:dd',
    nwk: '0000',
  },
};

const SAMPLE_Z2M_DATABASE_DB = [
  JSON.stringify({
    id: 1,
    type: 'Coordinator',
    ieeeAddr: '0x00124b0011223344',
    nwkAddr: 0,
    manufId: 0,
    epList: [1, 242],
    endpoints: {
      1: {
        profId: 260,
        epId: 1,
        devId: 5,
        inClusterList: [0],
        outClusterList: [],
        clusters: {},
        binds: [],
        configuredReportings: [],
        meta: {},
      },
    },
    interviewCompleted: true,
    interviewState: 'SUCCESSFUL',
    meta: {},
  }),
  JSON.stringify({
    id: 2,
    type: 'EndDevice',
    ieeeAddr: '0x00158d0001aabbdd',
    nwkAddr: 0x2345,
    manufId: 4447,
    manufName: 'LUMI',
    powerSource: 'Battery',
    modelId: 'lumi.sensor_magnet.aq2',
    epList: [1],
    endpoints: {
      1: {
        profId: 260,
        epId: 1,
        devId: 24321,
        inClusterList: [0, 6],
        outClusterList: [],
        clusters: {},
        binds: [],
        configuredReportings: [],
        meta: {},
      },
    },
    interviewCompleted: true,
    interviewState: 'SUCCESSFUL',
    meta: {},
  }),
].join('\n');

// ---------------------------------------------------------------------------------------------------------------
// Fake controller + fake Zigbee devices for runtime tests (faithful to herdsman caching & request queueing)
// ---------------------------------------------------------------------------------------------------------------

interface CommandCall {
  endpointId: number;
  cluster: string | number;
  command: string | number;
  payload: Record<string, unknown>;
  options?: Record<string, unknown>;
}

interface WriteCall {
  endpointId: number;
  cluster: string | number;
  attributes: Record<string, unknown>;
  options?: Record<string, unknown>;
}

// Named `Endpoint` and `Device` so zigbee-herdsman-converters' `isEndpoint`/`isDevice` checks recognise them.
class Endpoint implements ZigbeeEndpointLike {
  readonly ID: number;
  readonly deviceIeeeAddress: string;
  readonly commands: CommandCall[] = [];
  readonly writes: WriteCall[] = [];
  /** Records requests that zigbee-herdsman would queue for later delivery (sleeping device without sendPolicy:'immediate'). */
  readonly queuedRequests: Array<{
    kind: 'command' | 'write';
    cluster: string | number;
    target: string | number;
  }> = [];
  /** Non-zero simulates a sleeping device with `pendingRequestTimeout > 0` in herdsman's `Endpoint.sendRequest`. */
  pendingRequestTimeout = 0;
  /** What herdsman keeps for this sleeping device: it goes out, and its sender hears back, when the device wakes. */
  private readonly untilWake: (() => void)[] = [];
  nextError: Error | null = null;
  hangNextCommand = false;
  private readonly owner: Device;

  constructor(id: number, owner: Device) {
    this.ID = id;
    this.owner = owner;
    this.deviceIeeeAddress = owner.ieeeAddr;
  }

  getDevice(): Device {
    return this.owner;
  }

  /** The sleeping device checks in: herdsman sends what it kept. */
  wake(): void {
    for (const send of this.untilWake.splice(0)) send();
  }

  /** Like herdsman's `pendingRequests.queue`: settles once the device woke and got the request again. */
  private keepUntilWake(resend: () => void): Promise<void> {
    return new Promise<void>((resolve) => {
      this.untilWake.push(() => {
        resend();
        resolve();
      });
    });
  }

  getClusterAttributeValue(): unknown {
    return undefined;
  }

  /** Like herdsman's adapters: a request leaves inside the adapter queue's job for the device's network address. */
  private async viaAdapterQueue(send: () => Promise<void>): Promise<void> {
    const queue = this.owner.adapterQueue;
    return queue ? await queue.execute(send, this.owner.networkAddress) : await send();
  }

  /** Like Z-Stack's `znp.request` and Ember's EZSP send: the frame is written under the stick-wide lock. */
  private async writeFrame(record: () => void): Promise<void> {
    const lock = this.owner.stickLock;
    if (lock) {
      await lock.run(async () => record());
    } else {
      record();
    }
  }

  async command(
    cluster: string | number,
    command: string | number,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<void> {
    return await this.viaAdapterQueue(() => this.sendCommand(cluster, command, payload, options));
  }

  private async sendCommand(
    cluster: string | number,
    command: string | number,
    payload: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<void> {
    await this.writeFrame(() =>
      this.commands.push({ endpointId: this.ID, cluster, command, payload, options }),
    );
    // The frame left; what follows is the device's reply (or its absence), outside the stick lock.
    if (this.hangNextCommand) {
      this.hangNextCommand = false;
      return await new Promise<void>(() => {
        // Intentionally never settles so the 10 s door deadline must abort it cleanly.
      });
    }
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      // Mirror zigbee-herdsman `Endpoint.sendRequest`: queue on failure unless `sendPolicy === 'immediate'`.
      if (this.pendingRequestTimeout > 0 && options?.sendPolicy !== 'immediate') {
        this.queuedRequests.push({ kind: 'command', cluster, target: command });
        return await this.keepUntilWake(() =>
          this.commands.push({ endpointId: this.ID, cluster, command, payload, options }),
        );
      }
      throw err;
    }
  }

  async write(
    cluster: string | number,
    attributes: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<void> {
    return await this.viaAdapterQueue(() => this.sendWrite(cluster, attributes, options));
  }

  private async sendWrite(
    cluster: string | number,
    attributes: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<void> {
    await this.writeFrame(() => this.writes.push({ endpointId: this.ID, cluster, attributes, options }));
    if (this.nextError) {
      const err = this.nextError;
      this.nextError = null;
      if (this.pendingRequestTimeout > 0 && options?.sendPolicy !== 'immediate') {
        this.queuedRequests.push({ kind: 'write', cluster, target: Object.keys(attributes).join(',') });
        return await this.keepUntilWake(() =>
          this.writes.push({ endpointId: this.ID, cluster, attributes, options }),
        );
      }
      throw err;
    }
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
  modelID?: string;
  readonly powerSource?: string;
  interviewState: string;
  readonly endpoints: Endpoint[];
  meta: Record<string, unknown> = {};
  interviewCalls = 0;
  removeFromNetworkCalls = 0;
  removeFromDatabaseCalls = 0;
  onInterview?: (device: Device) => Promise<void>;
  failRemoveFromNetwork = false;
  /** The controller's adapter queue (herdsman's real `Queue`), which every request to this device goes through. */
  adapterQueue?: HerdsmanQueue;
  /** The stick-wide lock (herdsman's real `AsyncMutex`) every frame is written under. */
  stickLock?: AsyncMutex;
  /** Non-zero for a sleeping device herdsman keeps requests for until it wakes. */
  readonly pendingRequestTimeout: number;

  constructor(opts: {
    ieeeAddr: string;
    type: ZigbeeDeviceLike['type'];
    networkAddress: number;
    manufacturerName?: string;
    modelID?: string;
    powerSource?: string;
    interviewState?: string;
    endpointIds?: number[];
    pendingRequestTimeout?: number;
  }) {
    this.ieeeAddr = opts.ieeeAddr;
    this.type = opts.type;
    this.networkAddress = opts.networkAddress;
    this.manufacturerName = opts.manufacturerName;
    this.modelID = opts.modelID;
    this.powerSource = opts.powerSource;
    this.interviewState = opts.interviewState ?? 'SUCCESSFUL';
    this.pendingRequestTimeout = opts.pendingRequestTimeout ?? 0;
    this.endpoints = (opts.endpointIds ?? [1]).map((id) => {
      const ep = new Endpoint(id, this);
      ep.pendingRequestTimeout = opts.pendingRequestTimeout ?? 0;
      return ep;
    });
  }

  getEndpoint(id: number): Endpoint | undefined {
    return this.endpoints.find((e) => e.ID === id);
  }

  async interview(): Promise<void> {
    this.interviewCalls += 1;
    if (this.onInterview) {
      await this.onInterview(this);
    }
    this.interviewState = 'SUCCESSFUL';
  }

  async removeFromNetwork(): Promise<void> {
    this.removeFromNetworkCalls += 1;
    if (this.failRemoveFromNetwork) {
      throw new Error('Timeout waiting for leave response');
    }
    this.removeFromDatabase();
  }

  removeFromDatabase(): void {
    this.removeFromDatabaseCalls += 1;
  }

  save(): void {
    // No-op in fake device.
  }
}

class FakeController extends EventEmitter implements ZigbeeController {
  readonly options: ZigbeeControllerOptions;
  readonly devices = new Map<string, Device>();
  started = false;
  stopped = false;
  permitJoinCalls: number[] = [];
  permitJoinOpen = false;
  /** Opens the window and then throws, like a coordinator whose reply to permit join got lost. */
  permitJoinErrorAfterOpen: Error | null = null;
  failStartError: Error | null = null;
  onStart?: () => Promise<void>;
  /**
   * Herdsman's adapter as Z-Stack and Ember have it: one request per network address at a time (`queue`), and every
   * frame written under one stick-wide lock (`znp.queue`, Ember's `ezsp.queue`).
   */
  adapter: { queue: HerdsmanQueue; znp?: { queue: AsyncMutex }; ezsp?: { queue: AsyncMutex } } | undefined;
  private cachedNetworkParams: {
    panID: number;
    extendedPanID: string;
    channel: number;
    nwkUpdateID: number;
  } | null = null;

  constructor(options: ZigbeeControllerOptions, initialDevices: Device[]) {
    super();
    this.options = options;
    const stickLock = { queue: new AsyncMutex() };
    this.adapter = {
      queue: new HerdsmanQueue(16),
      ...(options.transport.adapter === 'ember' ? { ezsp: stickLock } : { znp: stickLock }),
    };
    for (const d of initialDevices) {
      this.devices.set(d.ieeeAddr.toLowerCase(), d);
      d.adapterQueue = this.adapter.queue;
      d.stickLock = stickLock.queue;
    }
  }

  async start(): Promise<'resumed' | 'reset' | 'restored'> {
    if (this.onStart) await this.onStart();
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
    if (time > 0 && this.permitJoinErrorAfterOpen) {
      const err = this.permitJoinErrorAfterOpen;
      this.permitJoinErrorAfterOpen = null;
      throw err;
    }
  }

  getPermitJoin(): boolean {
    return this.permitJoinOpen;
  }

  /** Faithful to real zigbee-herdsman: caches network parameters after the first call. */
  async getNetworkParameters() {
    if (!this.cachedNetworkParams) {
      this.cachedNetworkParams = {
        panID: this.options.network.panID,
        extendedPanID: `0x${Buffer.from(this.options.network.extendedPanID).toString('hex')}`,
        channel: this.options.network.channelList[0] ?? 25,
        nwkUpdateID: 0,
      };
    }
    return this.cachedNetworkParams;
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

function makeDefinitions(hooks?: {
  onConfigure?: (model: string, ieee: string) => void;
  onEventCalls?: Array<{ model: string; type: string; status?: string }>;
}): Map<string, Definition> {
  const attachHooks = (def: Record<string, unknown>, model: string) => {
    if (hooks?.onConfigure) {
      def.configure = async (device: ZigbeeDeviceLike) => {
        hooks.onConfigure?.(model, device.ieeeAddr);
      };
    }
    if (hooks?.onEventCalls) {
      def.onEvent = (event: { type: string; data?: { status?: string } }) => {
        hooks.onEventCalls?.push({
          model,
          type: event.type,
          ...(event.data?.status ? { status: event.data.status } : {}),
        });
      };
    }
    return def as unknown as Definition;
  };

  const lightDef = attachHooks(
    {
      zigbeeModel: ['EX-LIGHT'],
      model: 'EX-LIGHT',
      vendor: 'Example',
      description: 'Tunable RGB light',
      fromZigbee: [fromZigbee.on_off, fromZigbee.brightness, fromZigbee.color_colortemp],
      toZigbee: [toZigbee.light_onoff_brightness, toZigbee.light_colortemp, toZigbee.light_color],
      exposes: [new Light().withBrightness().withColorTemp([153, 500]).withColor(['xy'])],
      version: '0.0.1',
    },
    'EX-LIGHT',
  );

  const lockDef = attachHooks(
    {
      zigbeeModel: ['EX-LOCK'],
      model: 'EX-LOCK',
      vendor: 'Example',
      description: 'Front door lock',
      fromZigbee: [fromZigbee.lock],
      toZigbee: [toZigbee.lock],
      exposes: [new Lock().withState('state', 'LOCK', 'UNLOCK', 'Lock').withLockState('lock_state', 'State')],
      version: '0.0.1',
    },
    'EX-LOCK',
  );

  const garageDef = attachHooks(
    {
      zigbeeModel: ['EX-GARAGE'],
      model: 'EX-GARAGE',
      vendor: 'Example',
      description: 'Tuya garage door opener',
      fromZigbee: [],
      toZigbee: [
        {
          key: ['trigger'],
          convertSet: async (entity: ZigbeeEndpointLike, _key: string, value: unknown) => {
            await entity.command?.('manuSpecificTuya', 'dataRequest', { dp: 1, data: [value ? 1 : 0] });
            return { state: { trigger: Boolean(value) } };
          },
        },
      ],
      exposes: [new Binary('trigger', access.STATE_SET, true, false)],
      version: '0.0.1',
    },
    'EX-GARAGE',
  );

  const coverDef = attachHooks(
    {
      zigbeeModel: ['EX-BLIND'],
      model: 'EX-BLIND',
      vendor: 'Example',
      description: 'Window blind',
      fromZigbee: [fromZigbee.cover_position_tilt],
      toZigbee: [toZigbee.cover_position_tilt, toZigbee.cover_state],
      exposes: [new Cover().withPosition().withTilt()],
      version: '0.0.1',
    },
    'EX-BLIND',
  );

  const thermostatDef = attachHooks(
    {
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
    },
    'EX-TRV',
  );

  const sensorDef = attachHooks(
    {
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
    },
    'EX-SENSOR',
  );

  const switchDef = attachHooks(
    {
      zigbeeModel: ['EX-PLUG'],
      model: 'EX-PLUG',
      vendor: 'Example',
      description: 'Smart plug',
      fromZigbee: [fromZigbee.on_off],
      toZigbee: [toZigbee.on_off],
      exposes: [new Switch().withState('state', true, 'On/off')],
      version: '0.0.1',
    },
    'EX-PLUG',
  );

  const valveDef = attachHooks(
    {
      zigbeeModel: ['EX-VALVE'],
      model: 'EX-VALVE',
      vendor: 'Example',
      description: 'Battery water valve',
      fromZigbee: [],
      toZigbee: [
        {
          key: ['valve_switch'],
          convertSet: async (entity: ZigbeeEndpointLike, _key: string, value: unknown) => {
            await entity.command?.('genOnOff', value === 'OPEN' ? 'on' : 'off', {});
            return { state: { valve_switch: value } };
          },
        },
      ],
      exposes: [new Binary('valve_switch', access.STATE_SET, 'OPEN', 'CLOSE')],
      version: '0.0.1',
    },
    'EX-VALVE',
  );

  return new Map([
    ['EX-VALVE', valveDef],
    ['EX-LIGHT', lightDef],
    ['EX-LOCK', lockDef],
    ['EX-GARAGE', garageDef],
    ['EX-BLIND', coverDef],
    ['EX-TRV', thermostatDef],
    ['EX-SENSOR', sensorDef],
    ['EX-PLUG', switchDef],
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------

describe('zigbee integration metadata', () => {
  it('declares single takeover integration, serial + mDNS network needs, and valid catalog text keys', () => {
    expect(zigbee.id).toBe('zigbee');
    expect(zigbee.sharing).toBe('takeover');
    expect(zigbee.single).toBe(true);
    expect(zigbee.network.serial).toBe(true);
    expect(zigbee.network.mdns).toEqual([...ZIGBEE_MDNS_SERVICES]);
    expect(zigbee.network.cloudHosts).toBeUndefined();
    expect(zigbee.network.homePorts).toEqual([6638, 20108, 8888]);
    for (const key of ZIGBEE_TEXT_KEYS) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/);
    }
  });
});

describe('zigbee-on-host MIT stub and Green Power CCM* crypto', () => {
  it('resolves our MIT stub from zigbee-herdsman and decrypts a known Zigbee Green Power test vector', () => {
    const req = herdsmanRequire();
    const resolvedPath = req.resolve('zigbee-on-host/dist/zigbee/zigbee');
    expect(resolvedPath).toContain('zigbee-on-host');

    const { aes128CcmStar } = req('zigbee-on-host/dist/zigbee/zigbee') as {
      aes128CcmStar: (m: number, key: Buffer, nonce: Buffer, data: Buffer) => [Buffer, Buffer];
    };
    const { GreenPower } = req('./dist/controller/greenPower') as {
      GreenPower: new (
        adapter: unknown,
      ) => {
        decryptPayload(sourceID: number, frameCounter: number, securityKey: Buffer, payload: Buffer): Buffer;
      };
    };

    // Zigbee Green Power spec (14-0563-19) A.4.2.3.1 Security Level 3 vector:
    // Key = C0..CF, SrcID = 0x12345678, FrameCounter = 2, SecurityControl = 0x05 -> Nonce = 78563412785634120200000005
    // Plaintext command 0x20 (ON) encrypts to ciphertext 0x5d with tag mask 267704a4.
    const key = Buffer.from('c0c1c2c3c4c5c6c7c8c9cacbcccdcecf', 'hex');
    const nonce = Buffer.from('78563412785634120200000005', 'hex');
    const [tagOut, encrypted] = aes128CcmStar(4, key, nonce, Buffer.from('2000000000', 'hex'));
    expect(encrypted.toString('hex')).toBe('5d');
    expect(tagOut.toString('hex')).toBe('267704a4');

    // Verify end-to-end through zigbee-herdsman's real GreenPower.decryptPayload().
    const gp = new GreenPower({});
    const decrypted = gp.decryptPayload(0x12345678, 2, key, Buffer.from('5d00000000', 'hex'));
    expect(decrypted.toString('hex')).toBe('20');

    // Multi-block round-trip across >16 bytes.
    const multi = Buffer.from('00112233445566778899aabbccddeeff1020304050607080aabbccdd', 'hex');
    const [mTag, mCipher] = aes128CcmStar(4, key, nonce, multi);
    const [rtTag, rtPlain] = aes128CcmStar(4, key, nonce, Buffer.concat([mCipher, mTag]));
    expect(rtPlain.equals(multi.subarray(0, -4))).toBe(true);
    expect(rtTag.equals(multi.subarray(-4))).toBe(true);

    // Unused zoh exports are cleanly stubbed.
    const zoh = req('zigbee-on-host') as { OTRCPDriver: new () => unknown };
    expect(() => new zoh.OTRCPDriver()).toThrow(/not included/i);
    const zohLogger = req('zigbee-on-host/dist/utils/logger') as { setLogger: (l: unknown) => void };
    expect(() => zohLogger.setLogger({})).not.toThrow();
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

describe('zigbee backup parsing, adapter preparation, and real herdsman database seeding', () => {
  it('parses Open Coordinator Backup v1 and applies frame-counter margin + Z-Stack channel_mask / Ember fields', () => {
    const parsed = parseCoordinatorBackup(
      JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP),
      '2026-01-15T12:00:00.000Z',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sourceFormat).toBe('open-coordinator');
    expect(parsed.network).toEqual({
      panId: 0x2a4f,
      extendedPanId: 'aabbccddeeff0011',
      channel: 20,
      networkKey: '11223344556677889900aabbccddeeff',
    });
    expect(parsed.coordinatorIeee).toBe('0x00124b0011223344');

    const forZStack = prepareBackupForAdapter(parsed.backup, 'zstack');
    expect(forZStack.channel_mask).toEqual([20]);
    expect(forZStack.network_key.frame_counter).toBe(42000 + ZIGBEE_FRAME_COUNTER_MARGIN);

    const forEmber = prepareBackupForAdapter(parsed.backup, 'ember');
    expect(forEmber.metadata.internal.ezspVersion).toBeGreaterThanOrEqual(12);
    expect(forEmber.stack_specific?.ezsp?.hashed_tclk).toBe('0123456789abcdef0123456789abcdef');
    expect(forEmber.network_key.frame_counter).toBe(42000 + ZIGBEE_FRAME_COUNTER_MARGIN);
  });

  it('parses Home Assistant ZHA native zigpy backup downloads', () => {
    const parsed = parseCoordinatorBackup(
      JSON.stringify(SAMPLE_ZHA_ZIGPY_BACKUP),
      '2026-01-15T12:00:00.000Z',
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.sourceFormat).toBe('zha-zigpy');
    expect(parsed.coordinatorIeee).toBe('0x00124b00aabbccdd');
    expect(parsed.network).toEqual({
      panId: 0x3b5c,
      extendedPanId: '1122334455667788',
      channel: 15,
      networkKey: 'aabbccddeeff00112233445566778899',
    });
    expect(parsed.backup.network_key).toEqual({
      key: 'aabbccddeeff00112233445566778899',
      sequence_number: 3,
      frame_counter: 55000,
    });
    expect(parsed.backup.devices).toHaveLength(2);
    const router = parsed.backup.devices.find((d) => d.ieee_address === '00158d0002000001');
    const child = parsed.backup.devices.find((d) => d.ieee_address === '00158d0002000002');
    expect(router).toMatchObject({
      nwk_address: '4001',
      is_child: false,
      link_key: {
        key: '0102030405060708090a0b0c0d0e0f10',
        tx_counter: 12,
        rx_counter: 34,
      },
    });
    expect(child).toMatchObject({ nwk_address: '4002', is_child: true });
  });

  it('seeds moved backup devices and imported Zigbee2MQTT database.db into the real zigbee-herdsman Database', () => {
    const req = herdsmanRequire();
    const { Database } = req('./dist/controller/database') as {
      Database: { open(path: string): unknown };
    };
    const { default: Entity } = req('./dist/controller/model/entity') as {
      default: { injectDatabase(db: unknown): void };
    };
    const { Device: RealDevice } = req('./dist/controller/model/device') as {
      Device: {
        resetCache(): void;
        all(): Array<{
          ieeeAddr: string;
          networkAddress: number;
          type: string;
          interviewState: string;
          modelID?: string;
        }>;
        byIeeeAddr(
          ieee: string,
        ): { networkAddress: number; type: string; interviewState: string; modelID?: string } | undefined;
        byNetworkAddress(nwk: number): { ieeeAddr: string } | undefined;
      };
    };

    // 1. Seed purely from a ZHA zigpy backup (no prior database.db) and open with real zigbee-herdsman Database + Device.
    const zhaParsed = parseCoordinatorBackup(JSON.stringify(SAMPLE_ZHA_ZIGPY_BACKUP));
    expect(zhaParsed.ok).toBe(true);
    if (!zhaParsed.ok) return;

    const zhaDbPath = join(makeTempDir(), 'database.db');
    const seededCount = seedHerdsmanDatabase(zhaDbPath, { backup: zhaParsed.backup });
    expect(seededCount).toBe(2);
    expect(statSync(zhaDbPath).mode & 0o777).toBe(0o600);

    try {
      RealDevice.resetCache();
      Entity.injectDatabase(Database.open(zhaDbPath));
      const loadedRouter = RealDevice.byIeeeAddr('0x00158d0002000001');
      const loadedChild = RealDevice.byIeeeAddr('0x00158d0002000002');
      expect(loadedRouter).toBeDefined();
      expect(loadedRouter?.networkAddress).toBe(0x4001);
      expect(loadedRouter?.type).toBe('Unknown');
      expect(loadedRouter?.interviewState).toBe('PENDING');
      expect(loadedChild).toBeDefined();
      expect(loadedChild?.networkAddress).toBe(0x4002);
      expect(loadedChild?.type).toBe('EndDevice');
      expect(loadedChild?.interviewState).toBe('PENDING');
      expect(RealDevice.byNetworkAddress(0x4001)?.ieeeAddr).toBe('0x00158d0002000001');
    } finally {
      RealDevice.resetCache();
    }

    // 2. Import Zigbee2MQTT database.db + backup (existing device keeps its full interview, missing backup device is seeded).
    const ocParsed = parseCoordinatorBackup(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP));
    expect(ocParsed.ok).toBe(true);
    if (!ocParsed.ok) return;
    const dbParsed = parseZigbee2MqttDatabase(SAMPLE_Z2M_DATABASE_DB);
    expect(dbParsed.ok).toBe(true);
    if (!dbParsed.ok) return;
    expect(dbParsed.deviceCount).toBe(1);

    const z2mDbPath = join(makeTempDir(), 'database.db');
    const extraSeeded = seedHerdsmanDatabase(z2mDbPath, {
      importedDatabase: dbParsed.normalizedJsonl,
      backup: ocParsed.backup,
    });
    expect(extraSeeded).toBe(1); // Only 0x00158d0001aabbcc was missing from database.db

    try {
      RealDevice.resetCache();
      Entity.injectDatabase(Database.open(z2mDbPath));
      const existingSleeper = RealDevice.byIeeeAddr('0x00158d0001aabbdd');
      const addedRouter = RealDevice.byIeeeAddr('0x00158d0001aabbcc');
      expect(existingSleeper?.interviewState).toBe('SUCCESSFUL');
      expect(existingSleeper?.modelID).toBe('lumi.sensor_magnet.aq2');
      expect(addedRouter?.interviewState).toBe('PENDING');
      expect(addedRouter?.networkAddress).toBe(0x1234);
    } finally {
      RealDevice.resetCache();
    }
  });

  it('keeps herdsman’s real Device getters working through the door wrapper', () => {
    const req = herdsmanRequire();
    const { Database } = req('./dist/controller/database') as { Database: { open(path: string): unknown } };
    const { default: Entity } = req('./dist/controller/model/entity') as {
      default: { injectDatabase(db: unknown): void };
    };
    const { Device: RealDevice } = req('./dist/controller/model/device') as {
      Device: { resetCache(): void; byIeeeAddr(ieee: string): ZigbeeDeviceLike | undefined };
    };
    const lockRecord = {
      id: 1,
      type: 'EndDevice',
      ieeeAddr: '0x00158d0001ab0001',
      nwkAddr: 0x5001,
      manufId: 4660,
      manufName: 'Example Locks',
      powerSource: 'Battery',
      modelId: 'EX-LOCK',
      epList: [1],
      endpoints: {
        1: {
          profId: 260,
          epId: 1,
          devId: 10,
          inClusterList: [0, 257],
          outClusterList: [],
          clusters: {},
          binds: [],
          configuredReportings: [],
          meta: {},
        },
      },
      interviewCompleted: true,
      interviewState: 'SUCCESSFUL',
      meta: {},
    };
    const dbPath = join(makeTempDir(), 'database.db');
    writeFileSync(dbPath, `${JSON.stringify(lockRecord)}\n`);

    try {
      RealDevice.resetCache();
      Entity.injectDatabase(Database.open(dbPath));
      const real = must(RealDevice.byIeeeAddr(lockRecord.ieeeAddr), 'real herdsman device');
      // Without the fix these getters threw "Cannot read private member" because `this` was the proxy.
      const wrapped = wrapDoorDevice(real);
      expect(wrapped.manufacturerName).toBe('Example Locks');
      expect(wrapped.modelID).toBe('EX-LOCK');
      expect(wrapped.powerSource).toBe('Battery');
      expect(wrapped.interviewState).toBe('SUCCESSFUL');
      expect(wrapped.networkAddress).toBe(0x5001);

      // Endpoints still come out door-wrapped: every command is forced immediate, without recovery, within 10 s.
      const realEp = must(real.getEndpoint(1), 'real endpoint');
      const sent: unknown[][] = [];
      Object.assign(realEp, {
        command: async (...args: unknown[]) => {
          sent.push(args);
        },
      });
      const viaGet = must(wrapped.getEndpoint(1), 'wrapped endpoint');
      const viaList = must(wrapped.endpoints[0], 'wrapped endpoint from list');
      expect(viaGet.ID).toBe(1);
      expect((viaGet as unknown as { binds: unknown[] }).binds).toEqual([]);
      void viaGet.command?.('closuresDoorLock', 'unlockDoor', { pincodevalue: '' }, { timeout: 30_000 });
      void viaList.command?.('closuresDoorLock', 'lockDoor', { pincodevalue: '' });
      expect(sent).toHaveLength(2);
      for (const call of sent) {
        expect(call[3]).toMatchObject({ sendPolicy: 'immediate', disableRecovery: true });
        expect(Number((call[3] as { timeout: number }).timeout)).toBeLessThanOrEqual(
          ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
        );
      }
    } finally {
      RealDevice.resetCache();
    }
  });

  it('rejects malformed backup files and malformed database.db files', () => {
    expect(parseCoordinatorBackup('not json').ok).toBe(false);
    expect(parseCoordinatorBackup(JSON.stringify({ metadata: { format: 'other', version: 1 } })).ok).toBe(
      false,
    );
    expect(
      parseCoordinatorBackup(
        JSON.stringify({
          ...SAMPLE_OPEN_COORDINATOR_BACKUP,
          metadata: { format: 'zigpy/open-coordinator-backup', version: 2 },
        }),
      ).ok,
    ).toBe(false);
    expect(
      parseCoordinatorBackup(JSON.stringify({ ...SAMPLE_OPEN_COORDINATOR_BACKUP, channel: 99 })).ok,
    ).toBe(false);
    expect(
      parseCoordinatorBackup(
        JSON.stringify({
          ...SAMPLE_ZHA_ZIGPY_BACKUP,
          network_info: { ...SAMPLE_ZHA_ZIGPY_BACKUP.network_info, channel: 99 },
        }),
      ).ok,
    ).toBe(false);
    expect(parseZigbee2MqttDatabase('').ok).toBe(false);
    expect(parseZigbee2MqttDatabase('{bad json').ok).toBe(false);
    expect(
      parseZigbee2MqttDatabase(JSON.stringify({ id: 1, type: 'Router', ieeeAddr: 'bad', nwkAddr: 1 })).ok,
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

  it('hands herdsman the extended PAN ID in each adapter’s byte order, for zigpy and herdsman Ember backups', async () => {
    const req = herdsmanRequire();
    const { BackupUtils } = req('./dist/utils') as {
      BackupUtils: { fromUnifiedBackup(b: unknown): { networkOptions: { extendedPanId: Buffer } } };
    };

    /** Starts an instance on `config` and returns the controller options and the backup file herdsman reads. */
    const startAndCapture = async (config: ZigbeeConfig) => {
      releaseZigbeeInstanceLock();
      const dataDir = makeTempDir();
      let options: ZigbeeControllerOptions | undefined;
      const instance = await startZigbeeInstance(makeTestContext({ dataDir }), config, recordEvents(), {
        probeTcp: blankStick,
        createController: (opts) => {
          options = opts;
          return new FakeController(opts, [
            new Device({ ieeeAddr: '0x00124b00aabbccdd', type: 'Coordinator', networkAddress: 0 }),
          ]);
        },
        findDefinition: async () => undefined,
      });
      await instance.stop();
      const file = JSON.parse(readFileSync(join(dataDir, 'coordinator_backup.json'), 'utf8')) as {
        extended_pan_id: string;
      };
      const herdsmanView = BackupUtils.fromUnifiedBackup(file);
      return { options: must(options, 'controller options'), file, herdsmanView };
    };

    // 1. ZHA (zigpy) writes the extended PAN ID big-endian: Whombat keeps that order.
    const zha = parseCoordinatorBackup(JSON.stringify(SAMPLE_ZHA_ZIGPY_BACKUP));
    expect(zha.ok).toBe(true);
    if (!zha.ok) return;
    expect(zha.network.extendedPanId).toBe('1122334455667788');

    const onEmber = await startAndCapture({
      adapter: 'ember',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: zha.network,
      coordinatorBackup: prepareBackupForAdapter(zha.backup, 'ember'),
      coordinatorIeee: zha.coordinatorIeee,
    });
    // Ember compares and forms with the stick's raw EZSP bytes: reversed in the options and in the backup file.
    expect(onEmber.options.network.extendedPanID).toEqual([0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11]);
    expect(onEmber.file.extended_pan_id).toBe('8877665544332211');
    // emberAdapter forms from the backup only when config and backup bytes agree.
    expect(
      Buffer.from(onEmber.options.network.extendedPanID).equals(
        onEmber.herdsmanView.networkOptions.extendedPanId,
      ),
    ).toBe(true);

    const onZStack = await startAndCapture({
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: zha.network,
      coordinatorBackup: prepareBackupForAdapter(zha.backup, 'zstack'),
      coordinatorIeee: zha.coordinatorIeee,
    });
    // Z-Stack's NIB parser and deCONZ already read big-endian: passed through as is.
    expect(onZStack.options.network.extendedPanID).toEqual([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
    expect(onZStack.file.extended_pan_id).toBe('1122334455667788');

    // 2. Zigbee2MQTT on an Ember stick: herdsman's own backup is in stick order (ids reversed) and is converted first.
    const herdsmanEmberBackup = {
      ...SAMPLE_OPEN_COORDINATOR_BACKUP,
      metadata: {
        format: 'zigpy/open-coordinator-backup',
        version: 1,
        source: 'zigbee-herdsman@11.3.0',
        internal: { date: '2026-01-15T11:00:00.000Z', ezspVersion: 13 },
      },
      coordinator_ieee: 'ddccbbaa004b1200',
      extended_pan_id: '8877665544332211',
      devices: [{ nwk_address: null, ieee_address: 'ccbbaa01008d1500', is_child: false }],
    };
    const fromZ2mEmber = parseCoordinatorBackup(JSON.stringify(herdsmanEmberBackup));
    expect(fromZ2mEmber.ok).toBe(true);
    if (!fromZ2mEmber.ok) return;
    expect(fromZ2mEmber.network.extendedPanId).toBe('1122334455667788');
    expect(fromZ2mEmber.coordinatorIeee).toBe('0x00124b00aabbccdd');
    expect(fromZ2mEmber.backup.devices[0]?.ieee_address).toBe('00158d0001aabbcc');

    const backOnEmber = await startAndCapture({
      adapter: 'ember',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: fromZ2mEmber.network,
      coordinatorBackup: prepareBackupForAdapter(fromZ2mEmber.backup, 'ember'),
      coordinatorIeee: fromZ2mEmber.coordinatorIeee,
    });
    // Moving an Ember network to an Ember stick ends with the very bytes the old stick had.
    expect(Buffer.from(backOnEmber.options.network.extendedPanID).toString('hex')).toBe('8877665544332211');
    expect(backOnEmber.file.extended_pan_id).toBe('8877665544332211');

    // A Zigbee2MQTT backup from a Z-Stack stick (znpVersion, no ezspVersion) is big-endian already and stays.
    const fromZ2mZStack = parseCoordinatorBackup(
      JSON.stringify({
        ...SAMPLE_OPEN_COORDINATOR_BACKUP,
        metadata: { ...SAMPLE_OPEN_COORDINATOR_BACKUP.metadata, internal: { znpVersion: 2 } },
      }),
    );
    expect(fromZ2mZStack.ok && fromZ2mZStack.network.extendedPanId).toBe('aabbccddeeff0011');
  });
});

describe('zigbee strict TCP probes (Z-Stack, Ember, deCONZ) and serialBridge loopback', () => {
  it('requires real ZNP SYS:ping reply on Z-Stack and reads the network from NVRAM with herdsman’s NIB layout', async () => {
    const blankStick = await startFakeZnpServer({ hasConfigured: false });
    const blankRes = await probeZigbeeTcp('127.0.0.1', blankStick.port, {
      adapter: 'zstack',
      timeoutMs: 1500,
    });
    expect(blankRes).toEqual({ reachable: true, detectedAdapter: 'zstack', existingNetwork: 'none' });
    expect(Buffer.concat(blankStick.received).includes(ZNP_SYS_PING_FRAME)).toBe(true);

    // A NIB without `hasConfigured` still holds a network (a stick formed by other software).
    const formedStick = await startFakeZnpServer({
      nib: { panId: 0x1a62, extendedPanId: 'dddddddddddddd01' },
    });
    const formedRes = await probeZigbeeTcp('127.0.0.1', formedStick.port, {
      adapter: 'zstack',
      timeoutMs: 1500,
    });
    expect(formedRes).toEqual({
      reachable: true,
      detectedAdapter: 'zstack',
      existingNetwork: 'present',
      network: { panId: 0x1a62, extendedPanId: 'dddddddddddddd01' },
    });

    const configuredStick = await startFakeZnpServer({ hasConfigured: true });
    const configuredRes = await probeZigbeeTcp('127.0.0.1', configuredStick.port, {
      adapter: 'zstack',
      timeoutMs: 1500,
    });
    expect(configuredRes).toEqual({ reachable: true, detectedAdapter: 'zstack', existingNetwork: 'present' });

    // A stick that answers ping but not the NV reads, or stores a NIB herdsman can't read, is never called empty.
    const silentNv = await startFakeZnpServer({ silentNv: true });
    expect(await probeZigbeeTcp('127.0.0.1', silentNv.port, { adapter: 'zstack', timeoutMs: 400 })).toEqual({
      reachable: true,
      detectedAdapter: 'zstack',
      existingNetwork: 'unknown',
    });
    // Items that exist but can't be read are a failed read, not an empty stick (herdsman goes by the length).
    const failingReads = await startFakeZnpServer({
      nib: { panId: 0x1a62, extendedPanId: 'dddddddddddddd01' },
      failNvReads: true,
    });
    expect(
      await probeZigbeeTcp('127.0.0.1', failingReads.port, { adapter: 'zstack', timeoutMs: 1500 }),
    ).toEqual({ reachable: true, detectedAdapter: 'zstack', existingNetwork: 'unknown' });
    const oddNib = await startFakeZnpServer({ nib: Buffer.from([0x12, 0x34, 0x19, 0x01]) });
    expect(await probeZigbeeTcp('127.0.0.1', oddNib.port, { adapter: 'zstack', timeoutMs: 1500 })).toEqual({
      reachable: true,
      detectedAdapter: 'zstack',
      existingNetwork: 'unknown',
    });
    expect(parseZStackNib(Buffer.alloc(116))).toBe('blank');

    const silent = await startSilentServer();
    await expect(
      probeZigbeeTcp('127.0.0.1', silent.port, { adapter: 'zstack', timeoutMs: 150 }),
    ).rejects.toThrow(ZigbeeProbeError);
  });

  it('asks an Ember stick over EZSP whether it holds a network and reads it big-endian, on EZSP 13 and 14', async () => {
    const emptyStick = await startFakeEmberServer({ ezspVersion: 13 });
    const emptyRes = await probeZigbeeTcp('127.0.0.1', emptyStick.port, {
      adapter: 'ember',
      timeoutMs: 1500,
    });
    expect(emptyRes).toEqual({
      reachable: true,
      detectedAdapter: 'ember',
      existingNetwork: 'none',
      ezspVersion: 13,
    });
    const rxAll = Buffer.concat(emptyStick.received);
    expect(rxAll.includes(ASH_RST_FRAME)).toBe(true);
    expect(rxAll.includes(EMBER_EZSP_VERSION_FRAME)).toBe(true);
    expect(emptyStick.frameIds).toEqual([EZSP_ID_VERSION, EZSP_ID_VERSION, EZSP_ID_NETWORK_INIT]);

    for (const ezspVersion of [13, 14]) {
      const formedStick = await startFakeEmberServer({
        ezspVersion,
        network: { panId: 0x2a4f, extendedPanId: 'aabbccddeeff0011' },
      });
      const formedRes = await probeZigbeeTcp('127.0.0.1', formedStick.port, {
        adapter: 'ember',
        timeoutMs: 1500,
      });
      expect(formedRes).toEqual({
        reachable: true,
        detectedAdapter: 'ember',
        existingNetwork: 'present',
        network: { panId: 0x2a4f, extendedPanId: 'aabbccddeeff0011' },
        ezspVersion,
      });
      expect(formedStick.frameIds).toContain(EZSP_ID_GET_NETWORK_PARAMETERS);
    }
    const emptyV14 = await startFakeEmberServer({ ezspVersion: 14 });
    expect(await probeZigbeeTcp('127.0.0.1', emptyV14.port, { adapter: 'ember', timeoutMs: 1500 })).toEqual({
      reachable: true,
      detectedAdapter: 'ember',
      existingNetwork: 'none',
      ezspVersion: 14,
    });
    // An older stick says which EZSP it speaks, so setup can turn it away before herdsman would.
    const oldStick = await startFakeEmberServer({ ezspVersion: 12 });
    expect(
      await probeZigbeeTcp('127.0.0.1', oldStick.port, { adapter: 'ember', timeoutMs: 1500 }),
    ).toMatchObject({
      reachable: true,
      detectedAdapter: 'ember',
      ezspVersion: 12,
    });

    // A stick that answers the version but nothing after it is never called empty.
    const quiet = await startFakeEmberServer({ silentAfterVersion: true });
    expect(await probeZigbeeTcp('127.0.0.1', quiet.port, { adapter: 'ember', timeoutMs: 400 })).toEqual({
      reachable: true,
      detectedAdapter: 'ember',
      existingNetwork: 'unknown',
      ezspVersion: 13,
    });

    const silent = await startSilentServer();
    await expect(
      probeZigbeeTcp('127.0.0.1', silent.port, { adapter: 'ember', timeoutMs: 150 }),
    ).rejects.toThrow(ZigbeeProbeError);
  });

  it('reads a deCONZ stick’s stored network and key (connected or not) and rejects silent ports', async () => {
    const formed = await startFakeDeconzServer({
      stored: {
        panId: 0x2a4f,
        extendedPanId: '00212effff012345',
        networkKey: '11223344556677889900aabbccddeeff',
      },
    });
    const res = await probeZigbeeTcp('127.0.0.1', formed.port, { adapter: 'deconz', timeoutMs: 1500 });
    expect(res).toEqual({
      reachable: true,
      detectedAdapter: 'deconz',
      existingNetwork: 'present',
      network: { panId: 0x2a4f, extendedPanId: '00212effff012345' },
    });
    expect(Buffer.concat(formed.received).includes(DECONZ_VERSION_FRAME)).toBe(true);
    expect(formed.parameterIds).toEqual([
      DECONZ_PARAM_NWK_PANID,
      DECONZ_PARAM_APS_USE_EXTENDED_PANID,
      DECONZ_PARAM_NWK_EXTENDED_PANID,
      DECONZ_PARAM_STK_NETWORK_KEY,
    ]);

    const blank = await startFakeDeconzServer();
    expect(await probeZigbeeTcp('127.0.0.1', blank.port, { adapter: 'deconz', timeoutMs: 1500 })).toEqual({
      reachable: true,
      detectedAdapter: 'deconz',
      existingNetwork: 'none',
    });

    const quiet = await startFakeDeconzServer({ silentParameters: true });
    expect(await probeZigbeeTcp('127.0.0.1', quiet.port, { adapter: 'deconz', timeoutMs: 400 })).toEqual({
      reachable: true,
      detectedAdapter: 'deconz',
      existingNetwork: 'unknown',
    });

    const silent = await startSilentServer();
    await expect(
      probeZigbeeTcp('127.0.0.1', silent.port, { adapter: 'deconz', timeoutMs: 150 }),
    ).rejects.toThrow(ZigbeeProbeError);
  });

  it('asks confirmation before erasing a stick with an existing network, or lets the person switch to moving it', async () => {
    const activeStick = await startFakeZnpServer({ hasConfigured: true });
    let bridgeCloseCount = 0;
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
      serialBridge: async () => ({
        port: activeStick.port,
        close: async () => {
          bridgeCloseCount += 1;
        },
      }),
    });

    const found = await discoverZigbeeCoordinators(ctx);
    const stick = must(found[0], 'discovered stick');

    const step1 = await beginZigbeeSetup(ctx, { found: stick, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.kind).toBe('form');
    expect(step1.step.stepKey).toBe('zigbee.choose_setup_mode');
    if (step1.step.kind === 'form') {
      const modeField = step1.step.fields.find((f) => f.key === 'mode');
      expect(modeField?.kind).toBe('select');
      expect(modeField?.options).toEqual(['backup', 'new']);
    }

    // Requesting a new network on a stick holding an existing network pauses for explicit confirmation.
    const confirmStep = await continueZigbeeSetup(ctx, step1.state, {
      kind: 'form',
      values: { mode: 'new', include_database: false },
    });
    expect(confirmStep.kind).toBe('step');
    expect(bridgeCloseCount).toBe(1);
    if (confirmStep.kind !== 'step') return;
    expect(confirmStep.step.kind).toBe('form');
    expect(confirmStep.step.stepKey).toBe('zigbee.confirm_erase_network');

    // Choosing `move_existing` redirects cleanly to backup upload without erasing.
    const moveRedirect = await continueZigbeeSetup(ctx, confirmStep.state, {
      kind: 'form',
      values: { action: 'move_existing' },
    });
    expect(moveRedirect.kind).toBe('step');
    if (moveRedirect.kind === 'step') {
      expect(moveRedirect.step.stepKey).toBe('zigbee.backup_file');
    }

    // Explicitly confirming `erase_and_start_new` proceeds to create a fresh network.
    const erased = await continueZigbeeSetup(ctx, confirmStep.state, {
      kind: 'form',
      values: { action: 'erase_and_start_new' },
    });
    expect(erased.kind).toBe('done');
    if (erased.kind === 'done') {
      expect(erased.config.adapter).toBe('zstack');
      expect(erased.config.network.channel).toBe(25);
    }
  });
});

describe('zigbee setup flows, port allowlist, Z2M database.db upload, and refusals', () => {
  it('sets up a network coordinator by importing a ZHA backup and optional Zigbee2MQTT database.db', async () => {
    const ctx = makeTestContext();
    const okProbe = async () => ({
      reachable: true as const,
      detectedAdapter: 'ember' as const,
      existingNetwork: 'none' as const,
    });

    const step1 = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.40:6638' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.kind).toBe('form');
    expect(step1.step.stepKey).toBe('zigbee.choose_adapter');
    if (step1.step.kind === 'form') {
      expect(step1.step.fields[0]?.kind).toBe('select');
      expect(step1.step.fields[0]?.options).toEqual(['ember', 'zstack', 'deconz']);
    }

    const step2 = await continueZigbeeSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { adapter: 'ember' } },
      { probeTcp: okProbe },
    );
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step') return;
    expect(step2.step.stepKey).toBe('zigbee.choose_setup_mode');

    const step3 = await continueZigbeeSetup(
      ctx,
      step2.state,
      { kind: 'form', values: { mode: 'backup', include_database: true } },
      { probeTcp: okProbe },
    );
    expect(step3.kind).toBe('step');
    if (step3.kind !== 'step') return;
    expect(step3.step.stepKey).toBe('zigbee.backup_file');

    const step4 = await continueZigbeeSetup(
      ctx,
      step3.state,
      {
        kind: 'file',
        name: 'coordinator_backup.json',
        contentBase64: Buffer.from(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP), 'utf8').toString('base64'),
      },
      { probeTcp: okProbe },
    );
    expect(step4.kind).toBe('step');
    if (step4.kind !== 'step') return;
    expect(step4.step.stepKey).toBe('zigbee.database_file');

    const badDb = await continueZigbeeSetup(
      ctx,
      step4.state,
      { kind: 'file', name: 'database.db', contentBase64: Buffer.from('corrupt', 'utf8').toString('base64') },
      { probeTcp: okProbe },
    );
    expect(badDb.kind).toBe('error');
    if (badDb.kind === 'error') expect(badDb.errorCode).toBe('bad_file');

    const done = await continueZigbeeSetup(
      ctx,
      step4.state,
      {
        kind: 'file',
        name: 'database.db',
        contentBase64: Buffer.from(SAMPLE_Z2M_DATABASE_DB, 'utf8').toString('base64'),
      },
      { probeTcp: okProbe },
    );
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.config.adapter).toBe('ember');
    expect(done.config.importedDatabase).toContain('lumi.sensor_magnet.aq2');
    expect(done.config.coordinatorBackup?.network_key.frame_counter).toBe(
      42000 + ZIGBEE_FRAME_COUNTER_MARGIN,
    );
  });

  it('never erases a stick without asking: a new network asks unless the stick is empty, a move asks unless it holds the back-up’s network', async () => {
    const ctx = makeTestContext();
    let probeCalls = 0;
    const probeSaying =
      (result: {
        existingNetwork: 'none' | 'present' | 'unknown';
        network?: { panId: number; extendedPanId: string };
      }) =>
      async () => {
        probeCalls += 1;
        return { reachable: true as const, detectedAdapter: 'zstack' as const, ...result };
      };
    const backupUpload = {
      kind: 'file' as const,
      name: 'coordinator_backup.json',
      contentBase64: Buffer.from(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP), 'utf8').toString('base64'),
    };
    const backupNetwork = { panId: 0x2a4f, extendedPanId: 'aabbccddeeff0011' };
    const otherNetwork = { panId: 0x1a62, extendedPanId: 'dddddddddddddd01' };

    const toModeStep = async () => {
      const begun = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.40:6638' });
      if (begun.kind !== 'step') throw new Error('expected the adapter step');
      const adapter = await continueZigbeeSetup(ctx, begun.state, {
        kind: 'form',
        values: { adapter: 'zstack' },
      });
      if (adapter.kind !== 'step') throw new Error('expected the mode step');
      return adapter.state;
    };
    const toBackupStep = async (includeDatabase: boolean) => {
      const mode = await continueZigbeeSetup(ctx, await toModeStep(), {
        kind: 'form',
        values: { mode: 'backup', include_database: includeDatabase },
      });
      if (mode.kind !== 'step') throw new Error('expected the back-up step');
      expect(mode.step.stepKey).toBe('zigbee.backup_file');
      return mode.state;
    };

    // New network: only a stick that said it holds nothing goes ahead; one that couldn't be read asks.
    const newOnEmpty = await continueZigbeeSetup(
      ctx,
      await toModeStep(),
      { kind: 'form', values: { mode: 'new', include_database: false } },
      { probeTcp: probeSaying({ existingNetwork: 'none' }) },
    );
    expect(newOnEmpty.kind).toBe('done');
    // Only a stick the person agreed to erase may be formed over, and only at the first start.
    if (newOnEmpty.kind === 'done') expect(newOnEmpty.config.replaceStickNetwork).toBeUndefined();
    const newOnUnknown = await continueZigbeeSetup(
      ctx,
      await toModeStep(),
      { kind: 'form', values: { mode: 'new', include_database: false } },
      { probeTcp: probeSaying({ existingNetwork: 'unknown' }) },
    );
    expect(newOnUnknown.kind).toBe('step');
    if (newOnUnknown.kind !== 'step') return;
    expect(newOnUnknown.step.stepKey).toBe('zigbee.confirm_erase_unchecked');
    const erased = await continueZigbeeSetup(ctx, newOnUnknown.state, {
      kind: 'form',
      values: { action: 'erase_and_start_new' },
    });
    expect(erased.kind).toBe('done');
    if (erased.kind === 'done') expect(erased.config.replaceStickNetwork).toBe(true);

    // Move onto an empty stick, or onto the stick that already holds this network: no question.
    for (const stick of [
      { existingNetwork: 'none' as const },
      { existingNetwork: 'present' as const, network: backupNetwork },
    ]) {
      const moved = await continueZigbeeSetup(ctx, await toBackupStep(false), backupUpload, {
        probeTcp: probeSaying(stick),
      });
      expect(moved.kind).toBe('done');
      if (moved.kind === 'done') {
        expect(moved.config.coordinatorBackup?.extended_pan_id).toBe('aabbccddeeff0011');
        expect(moved.config.replaceStickNetwork).toBeUndefined();
      }
    }

    // Move onto a stick holding another network, or one that couldn't be read: ask, and stop leaves it alone.
    for (const stick of [
      { existingNetwork: 'present' as const, network: otherNetwork },
      { existingNetwork: 'present' as const },
      { existingNetwork: 'unknown' as const },
    ]) {
      const asked = await continueZigbeeSetup(ctx, await toBackupStep(false), backupUpload, {
        probeTcp: probeSaying(stick),
      });
      expect(asked.kind).toBe('step');
      if (asked.kind !== 'step') return;
      expect(asked.step.stepKey).toBe('zigbee.confirm_replace_network');
      if (asked.step.kind === 'form') {
        expect(asked.step.fields[0]?.options).toEqual(['replace_with_backup', 'stop']);
        expect(asked.step.fields[0]?.value).toBe('stop');
      }

      const stopped = await continueZigbeeSetup(ctx, asked.state, {
        kind: 'form',
        values: { action: 'stop' },
      });
      expect(stopped).toMatchObject({ kind: 'error', errorCode: 'failed', state: null });
      const unanswered = await continueZigbeeSetup(ctx, asked.state, { kind: 'form', values: {} });
      expect(unanswered.kind).toBe('error');
      if (unanswered.kind === 'error')
        expect(unanswered.step?.stepKey).toBe('zigbee.confirm_replace_network');
      const replaced = await continueZigbeeSetup(ctx, asked.state, {
        kind: 'form',
        values: { action: 'replace_with_backup' },
      });
      expect(replaced.kind).toBe('done');
      if (replaced.kind === 'done') expect(replaced.config.replaceStickNetwork).toBe(true);
    }

    // With a Zigbee2MQTT database the question comes before it, and the stick is checked once.
    probeCalls = 0;
    const askedFirst = await continueZigbeeSetup(ctx, await toBackupStep(true), backupUpload, {
      probeTcp: probeSaying({ existingNetwork: 'present', network: otherNetwork }),
    });
    expect(askedFirst.kind).toBe('step');
    if (askedFirst.kind !== 'step') return;
    expect(askedFirst.step.stepKey).toBe('zigbee.confirm_replace_network');
    const dbStep = await continueZigbeeSetup(ctx, askedFirst.state, {
      kind: 'form',
      values: { action: 'replace_with_backup' },
    });
    expect(dbStep.kind).toBe('step');
    if (dbStep.kind !== 'step') return;
    expect(dbStep.step.stepKey).toBe('zigbee.database_file');
    const done = await continueZigbeeSetup(
      ctx,
      dbStep.state,
      {
        kind: 'file',
        name: 'database.db',
        contentBase64: Buffer.from(SAMPLE_Z2M_DATABASE_DB, 'utf8').toString('base64'),
      },
      { probeTcp: probeSaying({ existingNetwork: 'present', network: otherNetwork }) },
    );
    expect(done.kind).toBe('done');
    if (done.kind === 'done') expect(done.config.importedDatabase).toContain('lumi.sensor_magnet.aq2');
    expect(probeCalls).toBe(1);

    expect(
      stickSafeForBackup(
        { existingNetwork: 'present', network: { ...backupNetwork, panId: 0x2a50 } },
        backupNetwork,
      ),
    ).toBe(false);
  });

  it('turns away an Ember stick whose firmware is older than herdsman starts, on both paths that check the stick', async () => {
    // Setup's limit is herdsman's own: a stick below it would pass setup and then never start.
    const consts = herdsmanRequire()('zigbee-herdsman/dist/adapter/ember/ezsp/consts.js') as {
      EZSP_MIN_PROTOCOL_VERSION: number;
    };
    expect(EMBER_MIN_EZSP_VERSION).toBe(consts.EZSP_MIN_PROTOCOL_VERSION);

    const ctx = makeTestContext();
    const stickSpeaking = (ezspVersion: number) => ({
      probeTcp: async () => ({
        reachable: true as const,
        detectedAdapter: 'ember' as const,
        existingNetwork: 'none' as const,
        ezspVersion,
      }),
    });
    const toModeStep = async () => {
      const begun = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.40:6638' });
      if (begun.kind !== 'step') throw new Error('expected the adapter step');
      const adapter = await continueZigbeeSetup(ctx, begun.state, {
        kind: 'form',
        values: { adapter: 'ember' },
      });
      if (adapter.kind !== 'step') throw new Error('expected the mode step');
      return adapter.state;
    };
    const newNetwork = { kind: 'form' as const, values: { mode: 'new', include_database: false } };

    const refusedNew = await continueZigbeeSetup(ctx, await toModeStep(), newNetwork, stickSpeaking(12));
    expect(refusedNew).toMatchObject({ kind: 'error', errorCode: 'unsupported_model' });
    if (refusedNew.kind !== 'error') return;
    expect(refusedNew.step?.stepKey).toBe('zigbee.update_firmware');
    expect(refusedNew.detail).toContain('12');
    // After the update, answering the same step checks the stick again and goes on.
    const afterUpdate = await continueZigbeeSetup(ctx, refusedNew.state, newNetwork, stickSpeaking(13));
    expect(afterUpdate.kind).toBe('done');

    const backupState = await continueZigbeeSetup(ctx, await toModeStep(), {
      kind: 'form',
      values: { mode: 'backup', include_database: false },
    });
    if (backupState.kind !== 'step') throw new Error('expected the back-up step');
    const backupUpload = {
      kind: 'file' as const,
      name: 'coordinator_backup.json',
      contentBase64: Buffer.from(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP), 'utf8').toString('base64'),
    };
    const refusedMove = await continueZigbeeSetup(ctx, backupState.state, backupUpload, stickSpeaking(12));
    expect(refusedMove).toMatchObject({ kind: 'error', errorCode: 'unsupported_model' });
    if (refusedMove.kind !== 'error') return;
    expect(refusedMove.step).toMatchObject({ kind: 'file', stepKey: 'zigbee.update_firmware' });
    const moved = await continueZigbeeSetup(ctx, refusedMove.state, backupUpload, stickSpeaking(14));
    expect(moved.kind).toBe('done');
  });

  it('refuses typed ports outside 6638, 20108, and 8888 with a clear detail', async () => {
    const ctx = makeTestContext();
    const badHost = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.40:9999' });
    expect(badHost.kind).toBe('error');
    if (badHost.kind === 'error') {
      expect(badHost.errorCode).toBe('refused');
      expect(badHost.detail).toContain('6638');
      expect(badHost.detail).toContain('20108');
      expect(badHost.detail).toContain('8888');
    }

    const s1 = await beginZigbeeSetup(ctx, { found: null, host: null });
    expect(s1.kind).toBe('step');
    if (s1.kind !== 'step') return;
    const badFormPort = await continueZigbeeSetup(ctx, s1.state, {
      kind: 'form',
      values: { host: '192.0.2.50', port: 1234 },
    });
    expect(badFormPort.kind).toBe('error');
    if (badFormPort.kind === 'error') {
      expect(badFormPort.errorCode).toBe('refused');
      expect(badFormPort.detail).toContain('6638');
    }

    const okFormPort = await continueZigbeeSetup(ctx, s1.state, {
      kind: 'form',
      values: { host: '192.0.2.50', port: 20108 },
    });
    expect(okFormPort.kind).toBe('step');
    if (okFormPort.kind === 'step') expect(okFormPort.step.stepKey).toBe('zigbee.choose_adapter');
  });

  it('returns already_set_up on a second setup while a Zigbee instance is running', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const coord = new Device({ ieeeAddr: '0x00124b0099887700', type: 'Coordinator', networkAddress: 0 });
    const config: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: generateNewNetworkConfig(),
    };
    const instance = await startZigbeeInstance(ctx, config, recordEvents(), {
      probeTcp: blankStick,
      createController: (options) => new FakeController(options, [coord]),
      findDefinition: async () => undefined,
    });

    try {
      const secondSetup = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.41:6638' });
      expect(secondSetup.kind).toBe('error');
      if (secondSetup.kind === 'error') {
        expect(secondSetup.errorCode).toBe('already_set_up');
      }
      await expect(
        startZigbeeInstance(ctx, config, recordEvents(), {
          probeTcp: blankStick,
          createController: (options) => new FakeController(options, [coord]),
          findDefinition: async () => undefined,
        }),
      ).rejects.toThrow(/already running/i);
    } finally {
      await instance.stop();
    }

    const afterStop = await beginZigbeeSetup(ctx, { found: null, host: '192.0.2.41:6638' });
    expect(afterStop.kind).toBe('step');
  });
});

describe('zigbee running instance: pairing, removeDevice, door safety, moved interviews, log redaction, and robustness', () => {
  it('masks any 32-hex key run and 16-byte colon key in library logs while keeping 16-hex IEEE addresses readable', () => {
    const activeKey = '11223344556677889900aabbccddeeff';
    const oldZStackKey = 'fedcba98765432100123456789abcdef';
    const precfgKey = '0x00112233445566778899aabbccddeeff';
    const colonKey = 'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99';
    const ieee = '0x00158d0001aabbcc';

    const redacted = redactZigbeeLogMessage(
      `Device ${ieee} active=${activeKey} old=${oldZStackKey} pre=${precfgKey} colon=${colonKey}`,
      activeKey,
    );
    expect(redacted).toContain(ieee);
    expect(redacted).not.toContain(activeKey);
    expect(redacted).not.toContain(oldZStackKey);
    expect(redacted).not.toContain('00112233445566778899aabbccddeeff');
    expect(redacted).not.toContain(colonKey);
    expect(redacted.match(/\[REDACTED\]/g)).toHaveLength(4);
  });

  it('never queues failed or hanging door/lock/garage commands and enforces sendPolicy immediate + disableRecovery + 10 s deadline', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const lockDev = new Device({
      ieeeAddr: '0x00158d0001000002',
      type: 'EndDevice',
      networkAddress: 0x1002,
      modelID: 'EX-LOCK',
      powerSource: 'Battery',
      pendingRequestTimeout: 86_400_000, // Sleeping lock with 1-day herdsman queue timeout
    });
    const garageDev = new Device({
      ieeeAddr: '0x00158d0001000009',
      type: 'Router',
      networkAddress: 0x1009,
      modelID: 'EX-GARAGE',
      pendingRequestTimeout: 60_000,
    });
    const lockEp = must(lockDev.endpoints[0], 'lock ep');
    const garageEp = must(garageDev.endpoints[0], 'garage ep');

    const config: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: generateNewNetworkConfig(),
    };
    const instance = await startZigbeeInstance(ctx, config, recordEvents(), {
      probeTcp: blankStick,
      createController: (options) => new FakeController(options, [coord, lockDev, garageDev]),
      findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    });

    try {
      // 1. Failed unlock injects sendPolicy:'immediate', disableRecovery:true, timeout<=10000 and is NEVER queued!
      lockEp.nextError = new Error('Timeout after 10000ms (MAC_NO_ACK)');
      const failedUnlock = await instance.act(
        actionRequest({
          deviceKey: lockDev.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      );
      expect(failedUnlock.outcome).toBe('not_confirmed');
      expect(failedUnlock.errorCode).toBe('not_confirmed');
      expect(lockEp.commands).toHaveLength(1);
      expect(lockEp.commands[0]?.options).toMatchObject({
        sendPolicy: 'immediate',
        disableRecovery: true,
      });
      expect(Number(lockEp.commands[0]?.options?.timeout)).toBeLessThanOrEqual(
        ZIGBEE_DOOR_COMMAND_TIMEOUT_MS,
      );
      expect(lockEp.queuedRequests).toHaveLength(0);

      // 2. Hanging unlock hits the 10 s deadline and returns not_confirmed without queueing.
      lockEp.hangNextCommand = true;
      const hangingPromise = instance.act(
        actionRequest({
          deviceKey: lockDev.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      );
      await Promise.resolve();
      ctx.advance(ZIGBEE_DOOR_COMMAND_TIMEOUT_MS);
      const timedOut = await hangingPromise;
      expect(timedOut.outcome).toBe('not_confirmed');
      expect(timedOut.errorCode).toBe('not_confirmed');
      expect(lockEp.queuedRequests).toHaveLength(0);

      // 3. Tuya garage opener exposed as writable binary `trigger` also gets door endpoint wrapping.
      garageEp.nextError = new Error('APS_NO_ACK');
      const failedGarage = await instance.act(
        actionRequest({
          deviceKey: garageDev.ieeeAddr,
          capabilityKey: 'trigger',
          kind: 'switch',
          action: { kind: 'door', command: 'open' },
        }),
      );
      expect(failedGarage.outcome).toBe('not_confirmed');
      expect(garageEp.commands[0]?.options).toMatchObject({
        sendPolicy: 'immediate',
        disableRecovery: true,
      });
      expect(garageEp.queuedRequests).toHaveLength(0);
    } finally {
      await instance.stop();
    }
  });

  it('answers busy while Whombat’s own traffic to a door device runs, and never sends a door command after its deadline', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const lockDev = new Device({
      ieeeAddr: '0x00158d0001000002',
      type: 'Router',
      networkAddress: 0x1002,
      modelID: 'EX-LOCK',
    });
    const lockEp = must(lockDev.endpoints[0], 'lock ep');
    let ctrl: FakeController | undefined;
    const instance = await startZigbeeInstance(
      ctx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      recordEvents(),
      {
        probeTcp: blankStick,
        createController: (options) => {
          ctrl = new FakeController(options, [coord, lockDev]);
          return ctrl;
        },
        findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
      },
    );
    const unlock = () =>
      instance.act(
        actionRequest({
          deviceKey: lockDev.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      );
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

    try {
      const activeCtrl = must(ctrl, 'controller');
      const adapterQueue = must(activeCtrl.adapter, 'adapter').queue;
      // A stand-in for herdsman's own request to the lock that holds the adapter queue for ~25 s (retries).
      let releaseHeld: () => void = () => {};
      const holdQueue = () =>
        adapterQueue.execute(
          () =>
            new Promise<void>((resolve) => {
              releaseHeld = resolve;
            }),
          lockDev.networkAddress,
        );

      // 1. The unlock waits behind it; at 10 s Whombat answers, and since nothing went out, the answer is busy.
      const held = holdQueue();
      const waiting = unlock();
      await settle();
      expect(lockEp.commands).toHaveLength(0);
      ctx.advance(ZIGBEE_DOOR_COMMAND_TIMEOUT_MS);
      expect(await waiting).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      // The held request ends later: the queue gives the unlock its turn, and it is dropped there, never sent.
      releaseHeld();
      await held;
      await settle();
      expect(lockEp.commands).toHaveLength(0);

      // 2. Below the device's queue, another device's request holds the stick-wide lock past the deadline: the
      // unlock got its turn in the queue but waits for the lock, and when the lock frees up it never reaches the wire.
      const stickLock = must(activeCtrl.adapter?.znp, 'stick lock').queue;
      let releaseLock: () => void = () => {};
      const lockHeld = stickLock.run(
        () =>
          new Promise<void>((resolve) => {
            releaseLock = resolve;
          }),
      );
      const waitingForLock = unlock();
      await settle();
      ctx.advance(ZIGBEE_DOOR_COMMAND_TIMEOUT_MS);
      expect(await waitingForLock).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      releaseLock();
      await lockHeld;
      await settle();
      expect(lockEp.commands).toHaveLength(0);

      // With the queue and the lock free, the unlock goes out.
      expect(await unlock()).toMatchObject({ outcome: 'done', errorCode: null });
      expect(lockEp.commands).toHaveLength(1);

      // 3. While Whombat sets the lock up again after an interview, a door command answers busy and sends nothing.
      let finishConfigure: () => void = () => {};
      (must(defs.get('EX-LOCK'), 'lock definition') as unknown as Record<string, unknown>).configure = () =>
        new Promise<void>((resolve) => {
          finishConfigure = resolve;
        });
      activeCtrl.emit('deviceInterview', { status: 'successful', device: lockDev });
      await settle();
      expect(await unlock()).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      expect(lockEp.commands).toHaveLength(1);
      finishConfigure();
      await settle();

      // 4. Same while herdsman interviews it.
      lockDev.interviewState = 'IN_PROGRESS';
      expect(await unlock()).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      lockDev.interviewState = 'SUCCESSFUL';
      expect(lockEp.commands).toHaveLength(1);

      // 5. An earlier door command still waiting counts too; when the queue frees up in time, that one goes out.
      const heldAgain = holdQueue();
      const first = unlock();
      await settle();
      expect(await unlock()).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      releaseHeld();
      await heldAgain;
      expect(await first).toMatchObject({ outcome: 'done' });
      expect(lockEp.commands).toHaveLength(2);
    } finally {
      await instance.stop();
    }
  });

  it('installs the door guard on herdsman’s real Z-Stack and Ember adapters, stick locks included', async () => {
    const req = herdsmanRequire();
    const { ZStackAdapter } = req('./dist/adapter/z-stack/adapter/zStackAdapter.js');
    const { EmberAdapter } = req('./dist/adapter/ember/adapter/emberAdapter.js');
    const dir = makeTempDir();
    const network = generateNewNetworkConfig();
    const networkOptions = {
      panID: network.panId,
      extendedPanID: [...Buffer.from(network.extendedPanId, 'hex')],
      channelList: [network.channel],
      networkKey: [...Buffer.from(network.networkKey, 'hex')],
      networkKeyDistribute: false,
    };
    const transport = (adapter: string) => ({ path: 'tcp://192.0.2.40:6638', adapter });

    // Z-Stack makes its per-device queue in start(), once the stick answered its version: herdsman's own start runs
    // here against a stand-in for the stick's replies, and stops at the next request.
    const zstack = new ZStackAdapter(networkOptions, transport('zstack'), join(dir, 'zstack-backup.json'), {
      disableLED: false,
    });
    let zstackReplies = 0;
    zstack.znp.open = async () => {};
    zstack.znp.request = async () => {
      zstackReplies += 1;
      if (zstackReplies > 1) throw new Error('stand-in stick: no more replies');
    };
    zstack.znp.requestWithReply = async () => {
      zstackReplies += 1;
      if (zstackReplies > 2) throw new Error('stand-in stick: no more replies');
      return {
        payload: { transportrev: 2, product: 1, majorrel: 2, minorrel: 7, maintrel: 1, revision: 20240710 },
      };
    };
    await zstack.start().catch(() => {});
    const ember = new EmberAdapter(networkOptions, transport('ember'), join(dir, 'ember-backup.json'), {
      disableLED: false,
    });

    for (const [kind, adapter, stickLock] of [
      ['zstack', zstack, zstack.znp.queue],
      ['ember', ember, ember.ezsp.queue],
    ] as const) {
      expect(installDoorSendGuard({ adapter }, kind)).toBe(true);
      const wire: string[] = [];
      // What the adapters do for a ZCL frame: a job in the per-device queue, the write under the stick lock.
      const send = (label: string) =>
        adapter.queue.execute(() => stickLock.run(async () => void wire.push(label)), 0x1002);

      let release: () => void = () => {};
      const held = adapter.queue.execute(
        () =>
          stickLock.run(
            () =>
              new Promise<void>((resolve) => {
                release = resolve;
              }),
          ),
        0x2001,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      const lateGate = { open: true, sent: false };
      const late = runUnderDoorGate(lateGate, () => send('late unlock'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      lateGate.open = false; // the 10 s deadline
      release();
      await held;
      await expect(late).rejects.toBeInstanceOf(DoorSendStoppedError);
      expect(lateGate.sent).toBe(false);

      const inTimeGate = { open: true, sent: false };
      await runUnderDoorGate(inTimeGate, () => send('unlock'));
      expect(inTimeGate.sent).toBe(true);
      await send('light on'); // traffic outside a door command is untouched
      expect(wire).toEqual(['unlock', 'light on']);
    }

    // Without the stick lock this herdsman version has, the guard isn't installed (and door commands are refused).
    expect(installDoorSendGuard({ adapter: { queue: new HerdsmanQueue() } }, 'zstack')).toBe(false);
    expect(installDoorSendGuard({ adapter: { queue: new HerdsmanQueue(), znp: {} } }, 'zstack')).toBe(false);
  });

  it.skipIf(process.platform !== 'linux')(
    'loads zigbee-herdsman and its three adapters without any native addon',
    () => {
      const herdsmanPackage = realpathSync(localRequire.resolve('zigbee-herdsman/package.json'));
      const script = `
      const { createRequire } = require('node:module');
      const req = createRequire(${JSON.stringify(herdsmanPackage)});
      req('./dist/index.js');
      req('./dist/adapter/transport.js');
      req('./dist/adapter/z-stack/adapter/zStackAdapter.js');
      req('./dist/adapter/ember/adapter/emberAdapter.js');
      req('./dist/adapter/deconz/adapter/deconzAdapter.js');
      const binding = req('@serialport/bindings-cpp').autoDetect();
      const mapped = require('node:fs').readFileSync('/proc/self/maps', 'utf8').split('\\n');
      const native = [...new Set(mapped.map((l) => l.trim().split(/\\s+/)[5]).filter((p) => p && p.endsWith('.node')))];
      binding.list().then(
        (ports) => console.log(JSON.stringify({ native, list: ports })),
        () => console.log(JSON.stringify({ native, list: 'refused' })),
      );
    `;
      const out = JSON.parse(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }).trim()) as {
        native: string[];
        list: unknown;
      };
      expect(out.native).toEqual([]);
      expect(out.list).toEqual([]);
    },
  );

  it('drops a deCONZ door request whose deadline passed when herdsman’s driver reaches it, and refuses door commands it can’t guard', async () => {
    const herdsmanDriver = herdsmanRequire()('./dist/adapter/deconz/driver/driver.js') as {
      default: { prototype: object };
      apsQueue: DeconzApsQueueEntry[];
      apsBusyQueue: unknown[];
    };
    // Herdsman's own queueing and sending code, with the serial write replaced by a list.
    const sent: object[] = [];
    const driver = Object.assign(Object.create(herdsmanDriver.default.prototype) as DeconzDriverLike, {
      txState: 0, // TxState.Idle: the stick has a free slot
      seqNumber: 0,
      emitStateEvent: () => {},
      sendEnqueueApsDataRequest: (request: object) => {
        sent.push(request);
      },
    });
    guardDeconzDriver(driver, herdsmanDriver.apsQueue);
    try {
      const lateGate = { open: true, sent: false };
      const lateUnlock = { destAddr16: 0x1002, requestId: 1 };
      const late = runUnderDoorGate(lateGate, () => driver.enqueueApsDataRequest(lateUnlock));
      const plain = { destAddr16: 0x2001, requestId: 2 };
      void driver.enqueueApsDataRequest(plain);
      lateGate.open = false; // the deadline passed before the stick had room for it
      driver.processApsQueue();
      await expect(late).rejects.toBeInstanceOf(DoorSendStoppedError);
      expect(sent).toEqual([plain]);
      expect(lateGate.sent).toBe(false);

      const inTimeGate = { open: true, sent: false };
      const inTime = { destAddr16: 0x1002, requestId: 3 };
      void runUnderDoorGate(inTimeGate, () => driver.enqueueApsDataRequest(inTime));
      driver.processApsQueue();
      expect(sent).toEqual([plain, inTime]);
      expect(inTimeGate.sent).toBe(true);
    } finally {
      herdsmanDriver.apsQueue.length = 0;
      herdsmanDriver.apsBusyQueue.length = 0;
    }

    // An adapter without the queue this herdsman version has: door commands are refused, nothing is sent.
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const lockDev = new Device({
      ieeeAddr: '0x00158d0001000002',
      type: 'Router',
      networkAddress: 0x1002,
      modelID: 'EX-LOCK',
    });
    const instance = await startZigbeeInstance(
      ctx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      recordEvents(),
      {
        probeTcp: blankStick,
        createController: (options) => {
          const unguarded = new FakeController(options, [coord, lockDev]);
          unguarded.adapter = undefined;
          return unguarded;
        },
        findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
      },
    );
    try {
      const refused = await instance.act(
        actionRequest({
          deviceKey: lockDev.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      );
      expect(refused).toMatchObject({ outcome: 'failed', errorCode: 'failed' });
      expect(must(lockDev.endpoints[0], 'lock ep').commands).toHaveLength(0);
    } finally {
      await instance.stop();
    }
  });

  it('pairs devices via instance beginSetup/continueSetup (closing permitJoin on finish or abort) and supports removeDevice', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const plug = new Device({
      ieeeAddr: '0x00158d0001000010',
      type: 'Router',
      networkAddress: 0x1010,
      modelID: 'EX-PLUG',
    });
    const sleepy = new Device({
      ieeeAddr: '0x00158d0001000011',
      type: 'EndDevice',
      networkAddress: 0x1011,
      modelID: 'EX-SENSOR',
      powerSource: 'Battery',
    });
    sleepy.failRemoveFromNetwork = true;

    let ctrl: FakeController | undefined;
    const rec = recordEvents();
    const config: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: generateNewNetworkConfig(),
    };
    const instance = await startZigbeeInstance(ctx, config, rec, {
      probeTcp: blankStick,
      createController: (options) => {
        ctrl = new FakeController(options, [coord, plug, sleepy]);
        return ctrl;
      },
      findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    });
    const activeCtrl = must(ctrl, 'controller');

    try {
      // Coordinator has only read-only pairing_open (no permit_join button).
      const coordCard = must(instance.devices().find((d) => d.key === coord.ieeeAddr));
      expect(coordCard.capabilities.map((c) => c.key)).toEqual([COORDINATOR_PAIRING_OPEN_KEY]);

      // 1. Instance beginSetup -> pairing_window (180 s, <= 254 s).
      const ac1 = new AbortController();
      const begin = await must(instance.beginSetup)({ found: null, host: null }, ac1.signal);
      expect(begin.kind).toBe('step');
      if (begin.kind !== 'step') return;
      expect(begin.step).toEqual({
        kind: 'pairing_window',
        stepKey: 'zigbee.pairing_window',
        seconds: 180,
      });

      // 2. continueSetup opens permitJoin(180), waits for deviceInterview, names the device, and closes with permitJoin(0).
      const pairingPromise = must(instance.continueSetup)(begin.state, { kind: 'pairing_open' }, ac1.signal);
      await Promise.resolve();
      expect(activeCtrl.permitJoinCalls).toEqual([180]);
      expect(instance.stateOf(coord.ieeeAddr, COORDINATOR_PAIRING_OPEN_KEY)?.on).toBe(true);

      const newLight = new Device({
        ieeeAddr: '0x00158d0001000099',
        type: 'Router',
        networkAddress: 0x1099,
        modelID: 'EX-LIGHT',
      });
      activeCtrl.devices.set(newLight.ieeeAddr, newLight);
      // Herdsman announces a new device with deviceJoined before it interviews it.
      activeCtrl.emit('deviceJoined', { device: newLight });
      activeCtrl.emit('deviceInterview', { status: 'successful', device: newLight });
      const pairDone = await pairingPromise;
      expect(pairDone).toEqual({ kind: 'done', config: null, title: 'Tunable RGB light' });
      expect(activeCtrl.permitJoinCalls).toEqual([180, 0]);
      expect(instance.stateOf(coord.ieeeAddr, COORDINATOR_PAIRING_OPEN_KEY)?.on).toBe(false);

      // 3. Aborting during pairing immediately closes joining with permitJoin(0).
      const ac2 = new AbortController();
      const begin2 = await must(instance.beginSetup)({ found: null, host: null }, ac2.signal);
      expect(begin2.kind).toBe('step');
      if (begin2.kind !== 'step') return;
      const abortedPromise = must(instance.continueSetup)(begin2.state, { kind: 'pairing_open' }, ac2.signal);
      await Promise.resolve();
      ac2.abort();
      const abortRes = await abortedPromise;
      expect(abortRes.kind).toBe('error');
      if (abortRes.kind === 'error') expect(abortRes.errorCode).toBe('timed_out');
      expect(activeCtrl.permitJoinCalls).toEqual([180, 0, 180, 0]);

      // 4. removeDevice: refuses coordinator, unpairs responding router, forgets sleeping sensor, updates events.devices.
      const removeCoord = await must(instance.removeDevice)(coord.ieeeAddr, new AbortController().signal);
      expect(removeCoord.outcome).toBe('refused');

      const removePlug = await must(instance.removeDevice)(plug.ieeeAddr, new AbortController().signal);
      expect(removePlug).toEqual({ outcome: 'unpaired' });
      expect(plug.removeFromNetworkCalls).toBe(1);
      expect(instance.devices().some((d) => d.key === plug.ieeeAddr)).toBe(false);

      const removeSleepy = await must(instance.removeDevice)(sleepy.ieeeAddr, new AbortController().signal);
      expect(removeSleepy).toEqual({ outcome: 'forgotten' });
      expect(sleepy.removeFromNetworkCalls).toBe(1);
      expect(sleepy.removeFromDatabaseCalls).toBe(1);
      expect(instance.devices().some((d) => d.key === sleepy.ieeeAddr)).toBe(false);
    } finally {
      await instance.stop();
    }
  });

  it('ends a pairing only for a device that joined after the window opened, and closes a window whose opening failed', async () => {
    const ctx = makeTestContext({ dataDir: makeTempDir() });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const movedSleeper = new Device({
      ieeeAddr: '0x00158d0001000021',
      type: 'EndDevice',
      networkAddress: 0x1021,
      interviewState: 'PENDING',
    });
    movedSleeper.onInterview = async (d) => {
      d.modelID = 'EX-SENSOR';
    };
    let ctrl: FakeController | undefined;
    const instance = await startZigbeeInstance(
      ctx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      recordEvents(),
      {
        probeTcp: blankStick,
        createController: (options) => {
          ctrl = new FakeController(options, [coord, movedSleeper]);
          return ctrl;
        },
        findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
      },
    );
    const activeCtrl = must(ctrl, 'controller');
    const settle = async () => {
      for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    };

    try {
      // A plug that joined before the window opened finishes its interview only now.
      const earlyPlug = new Device({
        ieeeAddr: '0x00158d0001000022',
        type: 'Router',
        networkAddress: 0x1022,
        modelID: 'EX-PLUG',
      });
      activeCtrl.devices.set(earlyPlug.ieeeAddr, earlyPlug);
      activeCtrl.emit('deviceJoined', { device: earlyPlug });
      ctx.advance(1000);

      const ac = new AbortController();
      const begin = await must(instance.beginSetup)({ found: null, host: null }, ac.signal);
      if (begin.kind !== 'step') throw new Error('expected a pairing step');
      let result: unknown = null;
      const pairing = must(instance.continueSetup)(begin.state, { kind: 'pairing_open' }, ac.signal).then(
        (r) => {
          result = r;
          return r;
        },
      );
      await settle();
      expect(activeCtrl.permitJoinCalls).toEqual([180]);

      // The moved sleeper wakes up and gets interviewed; the early plug's interview ends: neither ends the setup.
      activeCtrl.emit('message', {
        type: 'commandStatusChangeNotification',
        device: movedSleeper,
        endpoint: must(movedSleeper.endpoints[0]),
        cluster: 'ssIasZone',
        data: { zonestatus: 1 },
        linkquality: 100,
        groupID: 0,
        meta: { rawData: Buffer.alloc(0) },
      });
      activeCtrl.emit('deviceInterview', { status: 'successful', device: earlyPlug });
      await settle();
      expect(movedSleeper.interviewCalls).toBe(1);
      expect(instance.devices().some((d) => d.key === movedSleeper.ieeeAddr)).toBe(true);
      expect(result).toBeNull();

      // A light that joins now is the one the person is adding.
      const newLight = new Device({
        ieeeAddr: '0x00158d0001000023',
        type: 'Router',
        networkAddress: 0x1023,
        modelID: 'EX-LIGHT',
      });
      activeCtrl.devices.set(newLight.ieeeAddr, newLight);
      activeCtrl.emit('deviceJoined', { device: newLight });
      activeCtrl.emit('deviceInterview', { status: 'successful', device: newLight });
      expect(await pairing).toEqual({ kind: 'done', config: null, title: 'Tunable RGB light' });
      expect(activeCtrl.permitJoinCalls).toEqual([180, 0]);

      // The coordinator opens the window but its reply fails: the setup says so and the window is closed anyway.
      activeCtrl.permitJoinErrorAfterOpen = new Error('SREQ timeout for ZDO mgmtPermitJoinReq');
      const ac2 = new AbortController();
      const begin2 = await must(instance.beginSetup)({ found: null, host: null }, ac2.signal);
      if (begin2.kind !== 'step') throw new Error('expected a pairing step');
      const failed = await must(instance.continueSetup)(begin2.state, { kind: 'pairing_open' }, ac2.signal);
      expect(failed.kind).toBe('error');
      if (failed.kind === 'error') expect(failed.errorCode).toBe('not_reached');
      expect(activeCtrl.permitJoinCalls).toEqual([180, 0, 180, 0]);
      expect(activeCtrl.getPermitJoin()).toBe(false);
      expect(instance.stateOf(coord.ieeeAddr, COORDINATOR_PAIRING_OPEN_KEY)?.on).toBe(false);
    } finally {
      await instance.stop();
    }
  });

  it('interviews moved routers immediately, waits for sleeping EndDevices to speak, and runs Ember configure + onEvent hooks', async () => {
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const configured: Array<{ model: string; ieee: string }> = [];
    const onEventCalls: Array<{ model: string; type: string; status?: string }> = [];
    const defs = makeDefinitions({
      onConfigure: (model, ieee) => configured.push({ model, ieee }),
      onEventCalls,
    });

    const parsedBackup = parseCoordinatorBackup(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP));
    expect(parsedBackup.ok).toBe(true);
    if (!parsedBackup.ok) return;

    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const movedRouter = new Device({
      ieeeAddr: '0x00158d0001aabbcc',
      type: 'Unknown',
      networkAddress: 0x1234,
      interviewState: 'PENDING',
    });
    movedRouter.onInterview = async (d) => {
      d.modelID = 'EX-PLUG';
    };
    const movedSleeper = new Device({
      ieeeAddr: '0x00158d0001aabbdd',
      type: 'EndDevice',
      networkAddress: 0x2345,
      interviewState: 'PENDING',
    });
    movedSleeper.onInterview = async (d) => {
      d.modelID = 'EX-SENSOR';
    };
    const alreadyKnownEmberRouter = new Device({
      ieeeAddr: '0x00158d0001aabbee',
      type: 'Router',
      networkAddress: 0x3456,
      modelID: 'EX-LIGHT',
      interviewState: 'SUCCESSFUL',
    });

    let ctrl: FakeController | undefined;
    const config: ZigbeeConfig = {
      adapter: 'ember',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: parsedBackup.network,
      coordinatorBackup: prepareBackupForAdapter(parsedBackup.backup, 'ember'),
      coordinatorIeee: parsedBackup.coordinatorIeee,
    };

    const instance = await startZigbeeInstance(ctx, config, recordEvents(), {
      probeTcp: blankStick,
      createController: (options) => {
        ctrl = new FakeController(options, [coord, movedRouter, movedSleeper, alreadyKnownEmberRouter]);
        return ctrl;
      },
      findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    });
    const activeCtrl = must(ctrl, 'controller');

    try {
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      // Non-sleeping moved router was interviewed immediately and configured; sleeping EndDevice was NOT hammered yet.
      expect(movedRouter.interviewCalls).toBe(1);
      expect(movedSleeper.interviewCalls).toBe(0);
      expect(instance.devices().some((d) => d.key === movedRouter.ieeeAddr)).toBe(true);
      expect(configured.some((c) => c.ieee === alreadyKnownEmberRouter.ieeeAddr)).toBe(true);
      expect(configured.some((c) => c.ieee === movedRouter.ieeeAddr)).toBe(true);

      // Failed interview event is handled without crashing.
      activeCtrl.emit('deviceInterview', { status: 'failed', device: movedSleeper });

      // When the sleeping moved EndDevice sends its first message, it gets interviewed & configured.
      activeCtrl.emit('message', {
        type: 'commandStatusChangeNotification',
        device: movedSleeper,
        endpoint: must(movedSleeper.endpoints[0]),
        cluster: 'ssIasZone',
        data: { zonestatus: 1 },
        linkquality: 100,
        groupID: 0,
        meta: { rawData: Buffer.alloc(0) },
      });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(movedSleeper.interviewCalls).toBe(1);
      expect(instance.devices().some((d) => d.key === movedSleeper.ieeeAddr)).toBe(true);

      // Announce triggers definition.onEvent hook.
      activeCtrl.emit('deviceAnnounce', { device: alreadyKnownEmberRouter });
      expect(onEventCalls.some((e) => e.model === 'EX-LIGHT' && e.type === 'start')).toBe(true);
      expect(onEventCalls.some((e) => e.model === 'EX-LIGHT' && e.type === 'deviceAnnounce')).toBe(true);
    } finally {
      await instance.stop();
    }
    expect(onEventCalls.some((e) => e.model === 'EX-LIGHT' && e.type === 'stop')).toBe(true);
  });

  it('sets up moved Ember routers in the background after answering, only those not set up yet, with door commands busy for that device only', async () => {
    const settle = async () => {
      for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
    };
    const parsedBackup = parseCoordinatorBackup(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP));
    if (!parsedBackup.ok) throw new Error('expected the sample back-up to parse');
    const config: ZigbeeConfig = {
      adapter: 'ember',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: parsedBackup.network,
      coordinatorBackup: prepareBackupForAdapter(parsedBackup.backup, 'ember'),
      coordinatorIeee: parsedBackup.coordinatorIeee,
    };
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    const frontDoor = new Device({
      ieeeAddr: '0x00158d0001000011',
      type: 'Router',
      networkAddress: 0x1011,
      modelID: 'EX-LOCK',
    });
    const backDoor = new Device({
      ieeeAddr: '0x00158d0001000012',
      type: 'Router',
      networkAddress: 0x1012,
      modelID: 'EX-LOCK',
    });
    backDoor.meta._whombatEmberConfigured = true;
    const light = new Device({
      ieeeAddr: '0x00158d0001000013',
      type: 'Router',
      networkAddress: 0x1013,
      modelID: 'EX-LIGHT',
    });
    light.meta._whombatEmberConfigured = true;

    const order: string[] = [];
    const finishSetUp: Array<() => void> = [];
    const defs = makeDefinitions();
    for (const model of ['EX-LOCK', 'EX-LIGHT']) {
      (must(defs.get(model), model) as unknown as Record<string, unknown>).configure = (
        device: ZigbeeDeviceLike,
      ) => {
        order.push(`set-up ${device.ieeeAddr}`);
        return new Promise<void>((resolve) => finishSetUp.push(resolve));
      };
    }
    const events = {
      ...recordEvents(),
      devices: () => {
        order.push('devices');
      },
      health: (answering: boolean) => {
        order.push(`answering ${answering}`);
      },
    };
    const deps = {
      probeTcp: blankStick,
      createController: (options: ZigbeeControllerOptions) =>
        new FakeController(options, [coord, frontDoor, backDoor, light]),
      findDefinition: async (dev: ZigbeeDeviceLike) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    };
    const dataDir = makeTempDir();
    const unlock = (instance: IntegrationInstance, device: Device) =>
      instance.act(
        actionRequest({
          deviceKey: device.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      );

    // The start doesn't wait for the set-up: it answers first, and only the device not set up yet is set up.
    const instance = await startZigbeeInstance(makeTestContext({ dataDir }), config, events, deps);
    try {
      await settle();
      expect(order).toEqual(['devices', 'answering true', `set-up ${frontDoor.ieeeAddr}`]);

      // While its set-up runs, a door command to that lock answers busy; the other lock works as usual.
      expect(await unlock(instance, frontDoor)).toMatchObject({ outcome: 'failed', errorCode: 'busy' });
      expect(must(frontDoor.endpoints[0], 'front door ep').commands).toHaveLength(0);
      expect(await unlock(instance, backDoor)).toMatchObject({ outcome: 'done', errorCode: null });

      must(finishSetUp[0], 'set-up')();
      await settle();
      expect(frontDoor.meta._whombatEmberConfigured).toBe(true);
      expect(await unlock(instance, frontDoor)).toMatchObject({ outcome: 'done', errorCode: null });
    } finally {
      await instance.stop();
    }

    // The next start sets nothing up again.
    order.length = 0;
    const restarted = await startZigbeeInstance(makeTestContext({ dataDir }), config, events, deps);
    try {
      await settle();
      expect(order).toEqual(['devices', 'answering true']);
    } finally {
      await restarted.stop();
    }
  });

  it('materialises sealed backup at 0600, updates live states & actions, keeps quiet battery sensors available, and maps every action error code', async () => {
    const dataDir = makeTempDir();
    const parsedBackup = parseCoordinatorBackup(JSON.stringify(SAMPLE_OPEN_COORDINATOR_BACKUP));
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

    const lightEp = must(lightDev.endpoints[0], 'light ep');
    const blindEp = must(blindDev.endpoints[0], 'blind ep');
    const trvEp = must(trvDev.endpoints[0], 'trv ep');
    const sensorEp = must(sleepySensor.endpoints[0], 'sensor ep');

    let bridgeClosed = false;
    let ctrl: FakeController | undefined;
    const ctx = makeTestContext({
      dataDir,
      serialBridge: async () => ({
        port: 41235,
        close: async () => {
          bridgeClosed = true;
        },
      }),
    });
    const rec = recordEvents();

    const instance = await startZigbeeInstance(ctx, config, rec, {
      probeTcp: blankStick,
      createController: (options) => {
        ctrl = new FakeController(options, [coordDev, lightDev, blindDev, trvDev, sleepySensor]);
        return ctrl;
      },
      findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
    });

    try {
      const activeCtrl = must(ctrl, 'controller');
      const backupFile = join(dataDir, 'coordinator_backup.json');
      expect(existsSync(backupFile)).toBe(true);
      expect(statSync(backupFile).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(backupFile, 'utf8')).network_key.frame_counter).toBe(
        42000 + ZIGBEE_FRAME_COUNTER_MARGIN,
      );
      expect(activeCtrl.options.transport.path).toBe('tcp://127.0.0.1:41235');

      // Live ZCL push update on sleeping battery contact + button sensor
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
      activeCtrl.emit('message', contactMsg);
      expect(instance.stateOf(sleepySensor.ieeeAddr, 'contact')?.contactOpen).toBe(true);

      activeCtrl.emit('message', {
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
      expect(rec.pressed[0]?.kind).toBe('on');

      // Malformed / throwing converter message is ignored without crashing
      activeCtrl.emit('message', {
        type: 'attributeReport',
        device: sleepySensor,
        endpoint: sensorEp,
        cluster: 'genBasic',
        data: {},
        linkquality: 90,
        groupID: 0,
        meta: { rawData: Buffer.alloc(0) },
      });

      // Quiet sleeping sensor remains available hours later
      ctx.advance(4 * 60 * 60 * 1000);
      expect(instance.stateOf(sleepySensor.ieeeAddr, 'contact')?.available).toBe(true);

      // Light, cover (100=open -> ZCL 0), thermostat actions
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: lightDev.ieeeAddr,
              capabilityKey: 'state',
              kind: 'light',
              action: { kind: 'turn_on', brightness: 50, colorTempK: 2700 },
            }),
          )
        ).outcome,
      ).toBe('done');
      expect(lightEp.commands.some((c) => c.cluster === 'genLevelCtrl')).toBe(true);

      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: blindDev.ieeeAddr,
              capabilityKey: 'position',
              kind: 'cover',
              action: { kind: 'set_cover', position: 100 },
            }),
          )
        ).outcome,
      ).toBe('done');
      expect(blindEp.commands[0]?.payload).toEqual({ percentageliftvalue: 0 });

      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: trvDev.ieeeAddr,
              capabilityKey: 'occupied_heating_setpoint',
              kind: 'climate',
              action: { kind: 'set_temperature', temperature: 21.5 },
            }),
          )
        ).outcome,
      ).toBe('done');
      expect(trvEp.writes[0]?.attributes).toEqual({ occupiedHeatingSetpoint: 2150 });

      // Error codes: refused, read_only, no_entity, out_of_range, unsupported, failed
      lightEp.nextError = new Error('ZCL status UNSUPPORTED_ATTRIBUTE');
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: lightDev.ieeeAddr,
              capabilityKey: 'state',
              kind: 'light',
              action: { kind: 'turn_off' },
            }),
          )
        ).errorCode,
      ).toBe('refused');
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: sleepySensor.ieeeAddr,
              capabilityKey: 'contact',
              kind: 'binary',
              action: { kind: 'turn_on' },
            }),
          )
        ).errorCode,
      ).toBe('read_only');
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: '0x00158d0001ffffff',
              capabilityKey: 'state',
              kind: 'switch',
              action: { kind: 'turn_on' },
            }),
          )
        ).errorCode,
      ).toBe('no_entity');
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: trvDev.ieeeAddr,
              capabilityKey: 'occupied_heating_setpoint',
              kind: 'climate',
              action: { kind: 'set_temperature', temperature: 45 },
            }),
          )
        ).errorCode,
      ).toBe('out_of_range');
      lightEp.nextError = new Error('unexpected adapter error');
      expect(
        (
          await instance.act(
            actionRequest({
              deviceKey: lightDev.ieeeAddr,
              capabilityKey: 'state',
              kind: 'light',
              action: { kind: 'turn_off' },
            }),
          )
        ).errorCode,
      ).toBe('failed');
    } finally {
      await instance.stop();
    }
    expect(bridgeClosed).toBe(true);
  });

  it('seeds a moved network’s devices once, so a removed device stays removed after a reconnect or restart', async () => {
    const parsed = parseCoordinatorBackup(JSON.stringify(SAMPLE_ZHA_ZIGPY_BACKUP));
    const db = parseZigbee2MqttDatabase(SAMPLE_Z2M_DATABASE_DB);
    expect(parsed.ok && db.ok).toBe(true);
    if (!parsed.ok || !db.ok) return;

    const dataDir = makeTempDir();
    const dbPath = join(dataDir, 'database.db');
    const ieeesInDatabase = () =>
      readFileSync(dbPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => (JSON.parse(line) as { ieeeAddr?: string }).ieeeAddr);
    const removedRouter = '0x00158d0002000001';

    const configs: unknown[] = [];
    const events = { ...recordEvents(), config: (next: unknown) => configs.push(next) };
    const controllers: FakeController[] = [];
    const deps = {
      probeTcp: blankStick,
      createController: (options: ZigbeeControllerOptions) => {
        const ctrl = new FakeController(options, [
          new Device({ ieeeAddr: '0x00124b00aabbccdd', type: 'Coordinator', networkAddress: 0 }),
        ]);
        controllers.push(ctrl);
        return ctrl;
      },
      findDefinition: async () => undefined,
    };
    const moved: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network: parsed.network,
      coordinatorBackup: prepareBackupForAdapter(parsed.backup, 'zstack'),
      importedDatabase: db.normalizedJsonl,
      coordinatorIeee: parsed.coordinatorIeee,
    };

    const ctx = makeTestContext({ dataDir });
    const instance = await startZigbeeInstance(ctx, moved, events, deps);
    try {
      // First start: the moved devices and the imported database are in herdsman's database…
      expect(ieeesInDatabase()).toEqual(expect.arrayContaining([removedRouter, '0x00158d0001aabbdd']));
      // …and the config comes back once, without the seeds, keeping the network and its keys.
      expect(configs).toHaveLength(1);
      const stored = zigbeeConfigSchema.parse(configs[0]);
      expect(stored.coordinatorBackup?.devices).toEqual([]);
      expect(stored.importedDatabase).toBeUndefined();
      expect(stored.network).toEqual(moved.network);
      expect(stored.coordinatorBackup?.network_key).toEqual(moved.coordinatorBackup?.network_key);

      // The person removes the moved router: herdsman takes it out of its database.
      writeFileSync(
        dbPath,
        readFileSync(dbPath, 'utf8')
          .split('\n')
          .filter((line) => !line.includes(removedRouter))
          .join('\n'),
      );

      // A reconnect inside the running instance doesn't bring it back.
      must(controllers[0], 'first controller').emit('adapterDisconnected');
      ctx.advance(2000);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(controllers).toHaveLength(2);
      expect(ieeesInDatabase()).not.toContain(removedRouter);
      expect(configs).toHaveLength(1);
    } finally {
      await instance.stop();
    }

    // Nor does a restart from the config the host stored.
    const restarted = await startZigbeeInstance(
      makeTestContext({ dataDir }),
      zigbeeConfigSchema.parse(configs.at(-1)),
      events,
      deps,
    );
    try {
      expect(ieeesInDatabase()).not.toContain(removedRouter);
      expect(ieeesInDatabase()).toContain('0x00158d0002000002');
      expect(configs).toHaveLength(1);
    } finally {
      await restarted.stop();
    }
  });

  it('tracks health via adapterDisconnected with exponential backoff, cleans up on failed start, and handles abort during connect', async () => {
    // 1. Failed ctrl.start() stops the controller, closes serialBridge, and releases the single-instance lock.
    let failedBridgeClosed = false;
    let failedCtrl: FakeController | undefined;
    const failCtx = makeTestContext({
      serialBridge: async () => ({
        port: 43001,
        close: async () => {
          failedBridgeClosed = true;
        },
      }),
    });
    const serialConfig: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'serial', path: '/dev/serial/by-id/usb-test', baudRate: 115200, flowControl: false },
      network: generateNewNetworkConfig(),
    };
    await expect(
      startZigbeeInstance(failCtx, serialConfig, recordEvents(), {
        createController: (options) => {
          failedCtrl = new FakeController(options, []);
          failedCtrl.failStartError = new Error('stick busy');
          return failedCtrl;
        },
      }),
    ).rejects.toThrow('stick busy');
    expect(failedCtrl?.stopped).toBe(true);
    expect(failedBridgeClosed).toBe(true);

    // 2. Abort while connectCoordinator() is awaiting ctrl.start() tears down cleanly and never emits health(true).
    const abortCtx = makeTestContext();
    const abortRec = recordEvents();
    let abortCtrl: FakeController | undefined;
    const abortInstance = await startZigbeeInstance(
      abortCtx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      abortRec,
      {
        probeTcp: blankStick,
        createController: (options) => {
          abortCtrl = new FakeController(options, [
            new Device({ ieeeAddr: '0x00124b0099887744', type: 'Coordinator', networkAddress: 0 }),
          ]);
          abortCtrl.onStart = async () => {
            abortCtx.abort();
          };
          return abortCtrl;
        },
      },
    );
    await new Promise((r) => setImmediate(r));
    expect(abortCtrl?.stopped).toBe(true);
    expect(abortRec.healths).toEqual([]);
    await abortInstance.stop();

    // 3. adapterDisconnected drives health(false) -> backoff 2 s (fails) -> 4 s (succeeds) -> health(true).
    const dataDir = makeTempDir();
    const ctx = makeTestContext({ dataDir });
    const coord = new Device({ ieeeAddr: '0x00124b0099887755', type: 'Coordinator', networkAddress: 0 });
    const controllers: FakeController[] = [];
    let attempt = 0;
    const rec = recordEvents();

    const instance = await startZigbeeInstance(
      ctx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      rec,
      {
        probeTcp: blankStick,
        createController: (options) => {
          attempt += 1;
          const ctrl = new FakeController(options, [coord]);
          if (attempt === 2) {
            ctrl.failStartError = new Error('connect EHOSTUNREACH 192.0.2.40:6638');
          }
          controllers.push(ctrl);
          return ctrl;
        },
        findDefinition: async () => undefined,
      },
    );

    try {
      expect(rec.healths).toEqual([true]);
      must(controllers[0], 'initial controller').emit('adapterDisconnected');
      expect(rec.healths).toEqual([true, false]);

      // First reconnect at 2000ms fails -> stops failed controller and schedules 4000ms backoff.
      ctx.advance(2000);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(controllers).toHaveLength(2);
      expect(controllers[1]?.stopped).toBe(true);
      expect(rec.healths).toEqual([true, false]);

      // Still waiting at +2000ms (needs full 4000ms).
      ctx.advance(2000);
      await new Promise((r) => setImmediate(r));
      expect(controllers).toHaveLength(2);

      // Completing 4000ms backoff reconnects and restores health(true).
      ctx.advance(2000);
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      expect(controllers).toHaveLength(3);
      expect(rec.healths).toEqual([true, false, true]);
    } finally {
      await instance.stop();
    }
  });

  it('never forms over another network at a network coordinator’s address, follows it through mDNS only to its own stick, and replaces a stick’s network only at the first start the person agreed to', async () => {
    const settle = async () => {
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
    };
    const network = generateNewNetworkConfig();
    const ours = { panId: network.panId, extendedPanId: network.extendedPanId };
    const other = { panId: network.panId === 0x1a62 ? 0x1a63 : 0x1a62, extendedPanId: 'dddddddddddddd01' };
    // Z-Stack's start also takes the extended PAN ID reversed (older herdsman wrote it so); the others don't.
    const reversed = {
      ...ours,
      extendedPanId: Buffer.from(ours.extendedPanId, 'hex').reverse().toString('hex'),
    };
    expect(compareStickNetwork({ existingNetwork: 'present', network: reversed }, ours, 'zstack')).toBe(
      'same',
    );
    expect(compareStickNetwork({ existingNetwork: 'present', network: reversed }, ours, 'ember')).toBe(
      'other',
    );
    expect(compareStickNetwork({ existingNetwork: 'present' }, ours, 'zstack')).toBe('unknown');
    let stick: Pick<ZigbeeProbeResult, 'existingNetwork' | 'network'> = {
      existingNetwork: 'present',
      network: other,
    };
    /** What the stick at an address holds, when it differs from `stick`; `silent` when nothing answers there. */
    const sticksAt = new Map<string, Pick<ZigbeeProbeResult, 'existingNetwork' | 'network'> | 'silent'>();
    const probed: string[] = [];
    const controllers: FakeController[] = [];
    const deps = {
      probeTcp: async (host: string, port: number): Promise<ZigbeeProbeResult> => {
        probed.push(`${host}:${port}`);
        const there = sticksAt.get(host) ?? stick;
        if (there === 'silent') throw new ZigbeeProbeError('not_reached', `Could not reach ${host}:${port}.`);
        return { reachable: true, ...there };
      },
      createController: (options: ZigbeeControllerOptions) => {
        const ctrl = new FakeController(options, [
          new Device({ ieeeAddr: '0x00124b0099887766', type: 'Coordinator', networkAddress: 0 }),
        ]);
        controllers.push(ctrl);
        return ctrl;
      },
      findDefinition: async () => undefined,
    };
    const watch = () => {
      const healths: [boolean, string | undefined][] = [];
      const configs: ZigbeeConfig[] = [];
      const events = {
        ...recordEvents(),
        health: (answering: boolean, reason?: string) => {
          healths.push([answering, reason]);
        },
        config: (next: unknown) => {
          configs.push(zigbeeConfigSchema.parse(next));
        },
      };
      return { healths, configs, events };
    };
    const atAddress: ZigbeeConfig = {
      adapter: 'zstack',
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
      network,
    };

    // 1. Another network at the stored address: the instance runs, says it isn't answering, and herdsman never opens.
    const ctx = makeTestContext();
    const first = watch();
    const instance = await startZigbeeInstance(ctx, atAddress, first.events, deps);
    try {
      expect(controllers).toHaveLength(0);
      expect(first.healths).toEqual([[false, 'unreachable']]);
      expect(probed).toEqual(['192.0.2.40:6638']);
      // A stick that can't say which network it holds isn't started either.
      stick = { existingNetwork: 'unknown' };
      ctx.advance(2000);
      await settle();
      expect(probed).toHaveLength(2);
      expect(controllers).toHaveLength(0);
      // Once the network's own stick answers there again, it starts.
      stick = { existingNetwork: 'present', network: ours };
      ctx.advance(4000);
      await settle();
      expect(controllers).toHaveLength(1);
      expect(first.healths).toEqual([
        [false, 'unreachable'],
        [true, undefined],
      ]);
      // After a drop, another network at the address keeps it down.
      stick = { existingNetwork: 'present', network: other };
      must(controllers[0], 'controller').emit('adapterDisconnected');
      ctx.advance(2000);
      await settle();
      expect(controllers).toHaveLength(1);
      expect(first.healths.at(-1)).toEqual([false, 'unreachable']);
    } finally {
      await instance.stop();
    }

    // 2. The person agreed in setup to replace the stick's network: the first start forms over it, once.
    controllers.length = 0;
    const consented = watch();
    const replaceCtx = makeTestContext();
    const replacing = await startZigbeeInstance(
      replaceCtx,
      { ...atAddress, replaceStickNetwork: true },
      consented.events,
      deps,
    );
    try {
      expect(controllers).toHaveLength(1);
      expect(consented.configs).toHaveLength(1);
      expect(consented.configs[0]?.replaceStickNetwork).toBeUndefined();
      must(controllers[0], 'controller').emit('adapterDisconnected');
      replaceCtx.advance(2000);
      await settle();
      expect(controllers).toHaveLength(1);
      expect(consented.healths.at(-1)).toEqual([false, 'unreachable']);
    } finally {
      await replacing.stop();
    }

    // 3. Set up from mDNS: what mDNS says is only a candidate. An address is used once its stick says it holds this
    // network, and stored only then.
    stick = { existingNetwork: 'present', network: ours };
    const service = (host: string, address: string, txt: Record<string, string> = {}) => ({
      name: 'SLZB-06 Hall',
      host,
      addresses: [address],
      port: 6638,
      txt,
    });
    const announcing = (...services: ReturnType<typeof service>[]) =>
      makeTestContext({ network: { mdns: { '_slzb-06._tcp': services } } });
    const startOnce = async (startCtx: FakeContext, startConfig: ZigbeeConfig) => {
      const seen = watch();
      probed.length = 0;
      controllers.length = 0;
      const started = await startZigbeeInstance(startCtx, startConfig, seen.events, deps);
      await started.stop();
      return { ...seen, path: controllers[0]?.options.transport.path ?? null };
    };
    const ownId = { mac: 'AA:BB:CC:00:11:22' };
    const viaMdns: ZigbeeConfig = {
      ...atAddress,
      transport: { kind: 'tcp', host: '192.0.2.40', port: 6638, mdnsKey: 'net:aa:bb:cc:00:11:22' },
    };

    // a. The stick moved: the stored address doesn't answer, and where its own mDNS id answers, it holds this network.
    sticksAt.set('192.0.2.40', 'silent');
    const moved = await startOnce(announcing(service('slzb-06-hall.local.', '192.0.2.57', ownId)), viaMdns);
    expect(probed).toEqual(['192.0.2.40:6638', '192.0.2.57:6638']);
    expect(moved.path).toBe('tcp://192.0.2.57:6638');
    const stored = must(moved.configs.at(-1), 'stored config').transport;
    if (stored.kind !== 'tcp') throw new Error('expected a network coordinator');
    expect(stored).toMatchObject({
      host: '192.0.2.57',
      mdnsHost: 'slzb-06-hall.local',
      mdnsService: '_slzb-06._tcp',
    });
    const afterMove: ZigbeeConfig = { ...viaMdns, transport: stored };

    // b. Another coordinator took the host name and holds another network, while the stored address still holds this
    // one: it starts at the stored address and keeps it.
    sticksAt.clear();
    sticksAt.set('192.0.2.41', { existingNetwork: 'present', network: other });
    const nameTaken = await startOnce(
      announcing(service('slzb-06-hall.local', '192.0.2.41'), service('slzb-06-hall-2.local', '192.0.2.57')),
      afterMove,
    );
    expect(nameTaken.path).toBe('tcp://192.0.2.57:6638');
    expect(nameTaken.configs).toEqual([]);
    // …and when the stored address doesn't answer, it doesn't start at all, and nothing is stored.
    sticksAt.set('192.0.2.57', 'silent');
    const nothingSafe = await startOnce(announcing(service('slzb-06-hall.local', '192.0.2.41')), afterMove);
    expect(nothingSafe.path).toBeNull();
    expect(nothingSafe.configs).toEqual([]);
    expect(nothingSafe.healths).toEqual([[false, 'unreachable']]);

    // c. The id in its own mDNS data counts before the host name.
    const byOwnId = await startOnce(
      announcing(
        service('slzb-06-hall.local', '192.0.2.41'),
        service('slzb-06-new.local', '192.0.2.58', ownId),
      ),
      afterMove,
    );
    expect(byOwnId.path).toBe('tcp://192.0.2.58:6638');
    expect(byOwnId.configs.at(-1)?.transport).toMatchObject({
      host: '192.0.2.58',
      mdnsHost: 'slzb-06-new.local',
    });

    // d. An empty stick, or the person's consent to replace a network, counts only at the stored address.
    sticksAt.clear();
    sticksAt.set('192.0.2.40', 'silent');
    sticksAt.set('192.0.2.57', { existingNetwork: 'none' });
    const emptyElsewhere = await startOnce(
      announcing(service('slzb-06-hall.local', '192.0.2.57', ownId)),
      viaMdns,
    );
    expect(emptyElsewhere.path).toBeNull();
    sticksAt.set('192.0.2.57', { existingNetwork: 'present', network: other });
    const consentElsewhere = await startOnce(announcing(service('slzb-06-hall.local', '192.0.2.57', ownId)), {
      ...viaMdns,
      replaceStickNetwork: true,
    });
    expect(consentElsewhere.path).toBeNull();
    expect(consentElsewhere.configs).toEqual([]);
    sticksAt.set('192.0.2.40', { existingNetwork: 'present', network: other });
    const consentHere = await startOnce(announcing(service('slzb-06-hall.local', '192.0.2.57', ownId)), {
      ...viaMdns,
      replaceStickNetwork: true,
    });
    expect(consentHere.path).toBe('tcp://192.0.2.40:6638');
    expect(consentHere.configs.at(-1)?.transport).toMatchObject({ host: '192.0.2.40' });
    expect(consentHere.configs.at(-1)?.replaceStickNetwork).toBeUndefined();

    // e. Nothing answers mDNS: the stored address is used.
    sticksAt.clear();
    const silent = await startOnce(makeTestContext(), afterMove);
    expect(silent.path).toBe('tcp://192.0.2.57:6638');

    // 4. A coordinator that doesn't answer at the first start: the instance runs, says so, and starts once it answers.
    sticksAt.set('192.0.2.40', 'silent');
    controllers.length = 0;
    const quietCtx = makeTestContext();
    const quiet = watch();
    const waiting = await startZigbeeInstance(quietCtx, atAddress, quiet.events, deps);
    try {
      expect(controllers).toHaveLength(0);
      expect(quiet.healths).toEqual([[false, 'unreachable']]);
      sticksAt.delete('192.0.2.40');
      quietCtx.advance(2000);
      await settle();
      expect(controllers).toHaveLength(1);
      expect(quiet.healths.at(-1)).toEqual([true, undefined]);
    } finally {
      await waiting.stop();
    }
  });
});

describe('zigbee action deadlines', () => {
  const start = async (devices: Device[]) => {
    const ctx = makeTestContext({ dataDir: makeTempDir() });
    const defs = makeDefinitions();
    const coord = new Device({ ieeeAddr: '0x00124b0011223344', type: 'Coordinator', networkAddress: 0 });
    let ctrl: FakeController | undefined;
    const instance = await startZigbeeInstance(
      ctx,
      {
        adapter: 'zstack',
        transport: { kind: 'tcp', host: '192.0.2.40', port: 6638 },
        network: generateNewNetworkConfig(),
      },
      recordEvents(),
      {
        probeTcp: blankStick,
        createController: (options) => {
          ctrl = new FakeController(options, [coord, ...devices]);
          return ctrl;
        },
        findDefinition: async (dev) => (dev.modelID ? defs.get(dev.modelID) : undefined),
      },
    );
    const queue = must(must(ctrl, 'controller').adapter, 'adapter').queue;
    // A stand-in for herdsman's own request to the device that holds its turn in the adapter queue.
    const hold = (dev: Device) => {
      let release: () => void = () => {};
      const held = queue.execute(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
        dev.networkAddress,
      );
      return async () => {
        release();
        await held;
        await new Promise<void>((resolve) => setImmediate(resolve));
      };
    };
    return { ctx, instance, hold };
  };
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };

  it('drops a door command whose deadline passed, or that was given up, while it waited in the queue', async () => {
    const lockDev = new Device({
      ieeeAddr: '0x00158d0001000002',
      type: 'Router',
      networkAddress: 0x1002,
      modelID: 'EX-LOCK',
    });
    const lockEp = must(lockDev.endpoints[0], 'lock ep');
    const { ctx, instance, hold } = await start([lockDev]);
    const unlock = (extra: { notAfter?: number; signal?: AbortSignal }) =>
      instance.act(
        actionRequest({
          deviceKey: lockDev.ieeeAddr,
          capabilityKey: 'lock_state',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
          ...extra,
        }),
      );

    try {
      // The deadline comes before the door's own 10 s.
      const releaseFirst = hold(lockDev);
      const late = unlock({ notAfter: ctx.now() + 3_000 });
      await settle();
      ctx.advance(3_000);
      await releaseFirst();
      expect(await late).toEqual(notReached);
      expect(lockEp.commands).toHaveLength(0);

      const releaseSecond = hold(lockDev);
      const given = new AbortController();
      const aborted = unlock({ signal: given.signal });
      await settle();
      given.abort();
      await releaseSecond();
      expect(await aborted).toEqual(notReached);
      expect(lockEp.commands).toHaveLength(0);

      expect(await unlock({})).toMatchObject({ outcome: 'done' });
      expect(lockEp.commands).toHaveLength(1);
    } finally {
      await instance.stop();
    }
  });

  it('sends a valve command at once or not at all, even to a sleeping valve', async () => {
    const valveDev = new Device({
      ieeeAddr: '0x00158d0001000004',
      type: 'EndDevice',
      networkAddress: 0x1004,
      modelID: 'EX-VALVE',
      pendingRequestTimeout: 60_000,
    });
    const valveEp = must(valveDev.endpoints[0], 'valve ep');
    const { ctx, instance, hold } = await start([valveDev]);
    const open = (notAfter?: number) =>
      instance.act(
        actionRequest({
          deviceKey: valveDev.ieeeAddr,
          capabilityKey: 'valve_switch',
          kind: 'valve',
          action: { kind: 'turn_on' },
          ...(notAfter !== undefined ? { notAfter } : {}),
        }),
      );

    try {
      // The valve is asleep: the command fails now and herdsman keeps nothing for later.
      valveEp.nextError = new Error('Timeout after 10000ms (MAC_NO_ACK)');
      expect((await open()).outcome).toBe('not_confirmed');
      expect(valveEp.commands[0]?.options).toMatchObject({ sendPolicy: 'immediate' });
      expect(valveEp.queuedRequests).toHaveLength(0);
      valveEp.wake();
      expect(valveEp.commands).toHaveLength(1);

      // Waiting in the queue past its deadline, it is dropped there.
      const release = hold(valveDev);
      const late = open(ctx.now() + 2_000);
      await settle();
      ctx.advance(2_000);
      await release();
      expect(await late).toEqual(notReached);
      expect(valveEp.commands).toHaveLength(1);
    } finally {
      await instance.stop();
    }
  });

  it('drops an everyday command that waited past its deadline, and keeps one for a sleeping device until it wakes', async () => {
    const lightDev = new Device({
      ieeeAddr: '0x00158d0001000001',
      type: 'Router',
      networkAddress: 0x1001,
      modelID: 'EX-LIGHT',
    });
    const sleepyLight = new Device({
      ieeeAddr: '0x00158d0001000003',
      type: 'EndDevice',
      networkAddress: 0x1003,
      modelID: 'EX-LIGHT',
      pendingRequestTimeout: 60_000,
    });
    const lightEp = must(lightDev.endpoints[0], 'light ep');
    const sleepyEp = must(sleepyLight.endpoints[0], 'sleepy ep');
    const { ctx, instance, hold } = await start([lightDev, sleepyLight]);
    const turnOn = (dev: Device, notAfter: number) =>
      instance.act(
        actionRequest({
          deviceKey: dev.ieeeAddr,
          capabilityKey: 'state',
          kind: 'light',
          action: { kind: 'turn_on' },
          notAfter,
        }),
      );

    try {
      // A device that always listens: the command waiting past its deadline is dropped, never sent.
      const release = hold(lightDev);
      const late = turnOn(lightDev, ctx.now() + 2_000);
      await settle();
      ctx.advance(2_000);
      await release();
      expect(await late).toEqual(notReached);
      expect(lightEp.commands).toHaveLength(0);

      // A sleeping one: herdsman keeps the command, the answer says so, and the device gets it when it wakes.
      sleepyEp.nextError = new Error('Timeout after 10000ms (MAC_NO_ACK)');
      const kept = turnOn(sleepyLight, ctx.now() + 5_000);
      await settle();
      ctx.advance(5_000);
      const answer = await kept;
      expect(answer).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });
      expect(answer.detail).toMatch(/wakes/);
      expect(sleepyEp.queuedRequests).toHaveLength(1);
      expect(sleepyEp.commands[0]?.options?.sendPolicy).not.toBe('immediate');
      sleepyEp.wake();
      expect(sleepyEp.commands).toHaveLength(2);
    } finally {
      await instance.stop();
    }
  });
});
