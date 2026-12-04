import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyCapability, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { createNibeIntegration, nibe } from './index.js';
import { buildModbusTcpFrame, ModbusError, type TcpConnector, type TcpSocketLike } from './modbus.js';
import {
  buildIncomingNibeGwFrame,
  NIBE_CMD_DATA,
  NIBE_CMD_PRODUCT_INFO,
  NIBE_CMD_READ_RESP,
  NIBE_CMD_WRITE_RESP,
  NIBE_MODBUS40_ADDR,
  NIBE_PROBE_FALLBACK_REGISTER,
  NIBE_WORD_SWAP_REGISTER,
  type UdpSocketLike,
} from './nibegw.js';
import { NibeConfig } from './schema.js';
import { detectRouteIpv4 } from './setup.js';

const HERE = dirname(fileURLToPath(import.meta.url));

const F_SERIES_EXPORT = [
  'NIBE ModbusManager',
  'Model: F1255-12',
  'Title;Info;ID;Unit;Size;Factor;Min;Max;Default;Mode',
  'BT1 Outdoor temp;Outdoor temperature;40004;°C;s16;10;0;0;0;R',
  'BT2 Supply temp S1;Supply line temp;40008;°C;s16;10;0;0;0;R',
  'BT3 Return temp;Return line temp;40012;°C;s16;10;0;0;0;R',
  'BT7 Hot water top;Hot water temp;40013;°C;s16;10;0;0;0;R',
  'BT50 Room temp S1;Room temperature;40033;°C;s16;10;0;0;0;R',
  'Current compressor frequency;Compressor frequency;43136;Hz;u16;1;0;0;0;R',
  'Degree minutes;Current degree minutes;40940;DM;s16;10;0;0;0;R',
  'Degree minutes setpoint;Writable DM;43005;DM;s16;10;-30000;3000;0;R/W',
  'BF1 Heat medium flow;Heat medium flow;40072;l/m;u16;10;0;0;0;R',
  'Int. el.add. power;Electrical addition;43084;kW;s16;100;0;0;0;R',
  'Current power;Total power;41778;W;u32;1;0;0;0;R',
  'Power high word slot;Adjacent slot for 32-bit LOG.SET test;41779;W;u16;1;0;0;0;R',
  'Heat Offset S1;Heating curve offset;47011;;s8;1;-10;10;0;R/W',
  'Temporary Lux;Hot water boost (0=Off, 1=3 hours, 2=6 hours, 3=12 hours, 4=One time increase);48132;;u8;1;0;4;0;R/W',
  'Unparseable mode;0=Auto, 1=Manual, 9=Invalid;47371;;u8;1;0;2;0;R/W',
  'Unbounded setting;0=Off, 1=On;49001;;u8;1;0;0;0;R/W',
].join('\n');

// Made-up TAB-separated S-series export with numeric variable sizes (1=s8, 2=s16, 3=s32, 4=u8, 5=u16, 6=u32).
const S_SERIES_EXPORT = [
  'NIBE S1155 Modbus register export',
  'Title\tInfo\tID\tUnit\tSize of variable\tDivision factor\tMin value\tMax value\tDefault value\tMode\tRegister type',
  'Outdoor temperature (BT1)\tOutdoor sensor\t1\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Supply line (BT2)\tSupply line\t5\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Hot water top (BT7)\tHot water\t8\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Current power\tPower\t2166\tW\t6\t1\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Missing optional sensor\tUnsupported by firmware\t999\t°C\t2\t10\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
  'Degree minutes\tSigned 32-bit DM\t11\tDM\t3\t10\t-30000\t3000\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'Heating offset climate system 1\tCurve offset\t30\t\t1\t1\t-10\t10\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'Temporary Lux\tMenu 2.1: 0=Off, 1=3h, 2=6h, 3=12h, 4=One time increase\t225\t\t4\t1\t0\t4\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'Room temp setpoint S1\tScaled setting\t200\t°C\t2\t10\t50\t300\t200\tR/W\tMODBUS_HOLDING_REGISTER',
  'External power limit\tPower cap\t6007\tW\t6\t1\t0\t15000\t0\tR/W\tMODBUS_HOLDING_REGISTER',
  'id:44444\tUntitled internal\t44444\t\t2\t1\t0\t0\t0\tR\tMODBUS_INPUT_REGISTER',
].join('\n');

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function createFakeUdpHarness(opts?: {
  bindError?: Error;
  wordSwapReply?: number | null;
  fallbackReply?: number | null;
  sendProductInfoOnRead?: string;
}) {
  const sockets: {
    sent: { data: Uint8Array; port: number; host: string }[];
    closed: boolean;
    boundPort: number | null;
    emit(msg: Uint8Array, address?: string): void;
  }[] = [];

  const factory = (): UdpSocketLike => {
    let onMsg: ((msg: Uint8Array, rinfo: { address: string; port: number }) => void) | null = null;
    const entry = {
      sent: [] as { data: Uint8Array; port: number; host: string }[],
      closed: false,
      boundPort: null as number | null,
      emit(msg: Uint8Array, address = '192.0.2.20') {
        onMsg?.(msg, { address, port: 9999 });
      },
    };
    sockets.push(entry);
    return {
      async bind(port) {
        if (opts?.bindError) throw opts.bindError;
        entry.boundPort = port;
      },
      async send(data, port, host) {
        entry.sent.push({ data: new Uint8Array(data), port, host });
        if (data[1] !== 0x69) return;
        const reqId = (data[3] ?? 0) | ((data[4] ?? 0) << 8);
        if (opts?.sendProductInfoOnRead && reqId === NIBE_WORD_SWAP_REGISTER) {
          const prod = buildIncomingNibeGwFrame(
            NIBE_MODBUS40_ADDR,
            NIBE_CMD_PRODUCT_INFO,
            Uint8Array.from([0x00, 0x25, 0x10, ...Buffer.from(`${opts.sendProductInfoOnRead}\0`, 'ascii')]),
          );
          queueMicrotask(() => entry.emit(prod, host));
        }
        if (
          reqId === NIBE_WORD_SWAP_REGISTER &&
          opts?.wordSwapReply !== undefined &&
          opts.wordSwapReply !== null
        ) {
          const val = opts.wordSwapReply;
          const reply = buildIncomingNibeGwFrame(
            NIBE_MODBUS40_ADDR,
            NIBE_CMD_READ_RESP,
            Uint8Array.from([reqId & 0xff, (reqId >>> 8) & 0xff, val & 0xff, 0, 0, 0]),
          );
          queueMicrotask(() => entry.emit(reply, host));
        }
        if (
          reqId === NIBE_PROBE_FALLBACK_REGISTER &&
          opts?.fallbackReply !== undefined &&
          opts.fallbackReply !== null
        ) {
          const val = opts.fallbackReply;
          const reply = buildIncomingNibeGwFrame(
            NIBE_MODBUS40_ADDR,
            NIBE_CMD_READ_RESP,
            Uint8Array.from([reqId & 0xff, (reqId >>> 8) & 0xff, val & 0xff, (val >>> 8) & 0xff, 0, 0]),
          );
          queueMicrotask(() => entry.emit(reply, host));
        }
      },
      onMessage(h) {
        onMsg = h;
      },
      onError() {},
      async close() {
        entry.closed = true;
      },
    };
  };

  return {
    factory,
    sockets,
    latest: () => sockets[sockets.length - 1],
  };
}

interface FakeModbusServerState {
  connectError: ModbusError | null;
  connectCount: number;
  pendingConnect: { resolve(): void } | null;
  pauseNextConnect: boolean;
  product: string | null;
  inputs: Map<number, number>;
  holdings: Map<number, number>;
  exceptionRegs: Map<string, number>;
  timeoutNextReads: number;
  dropNextWrite: boolean;
  readLog: { table: string; addr: number; at: number }[];
  writeLog: { fc: number; addr: number; values: number[] }[];
  sockets: { destroy(): void; closeFromPeer(): void; destroyed: boolean }[];
}

function createFakeModbusHarness(now: () => number) {
  const state: FakeModbusServerState = {
    connectError: null,
    connectCount: 0,
    pendingConnect: null,
    pauseNextConnect: false,
    product: 'NIBE S1155-12',
    inputs: new Map(),
    holdings: new Map(),
    exceptionRegs: new Map(),
    timeoutNextReads: 0,
    dropNextWrite: false,
    readLog: [],
    writeLog: [],
    sockets: [],
  };

  const connector: TcpConnector = async ({ timeoutMs, ctx }) => {
    state.connectCount++;
    if (state.pauseNextConnect) {
      state.pauseNextConnect = false;
      await new Promise<void>((resolve) => {
        state.pendingConnect = { resolve };
      });
      state.pendingConnect = null;
    }
    if (state.connectError) {
      if (state.connectError.reason === 'timeout') {
        return new Promise((_resolve, reject) => {
          ctx.setTimeout(() => reject(state.connectError), timeoutMs);
        });
      }
      throw state.connectError;
    }

    let onData: ((chunk: Uint8Array) => void) | null = null;
    let onClose: (() => void) | null = null;
    const sockRec = {
      destroyed: false,
      destroy() {
        if (this.destroyed) return;
        this.destroyed = true;
        onClose?.();
      },
      closeFromPeer() {
        if (this.destroyed) return;
        this.destroyed = true;
        onClose?.();
      },
    };
    state.sockets.push(sockRec);

    const socket: TcpSocketLike = {
      write(chunk) {
        const req = Buffer.from(chunk);
        const tid = req.readUInt16BE(0);
        const unit = req[6] ?? 1;
        const pdu = req.subarray(7);
        const fc = pdu[0] ?? 0;

        if (fc === 0x2b && pdu[1] === 0x0e) {
          if (!state.product) {
            onData?.(buildModbusTcpFrame(tid, unit, Uint8Array.from([0x2b | 0x80, 1])));
            return;
          }
          const prod = Buffer.from(state.product);
          onData?.(
            buildModbusTcpFrame(
              tid,
              unit,
              Buffer.concat([
                Buffer.from([0x2b, 0x0e, 0x01, 0x01, 0x00, 0x00, 0x01, 0x01, prod.length]),
                prod,
              ]),
            ),
          );
          return;
        }

        if (fc === 3 || fc === 4) {
          const table = fc === 4 ? 'input' : 'holding';
          const addr = pdu.readUInt16BE(1);
          const qty = pdu.readUInt16BE(3);
          state.readLog.push({ table, addr, at: now() });
          if (state.timeoutNextReads > 0) {
            state.timeoutNextReads--;
            return;
          }
          const ex = state.exceptionRegs.get(`${table}:${addr}`);
          if (ex !== undefined) {
            onData?.(buildModbusTcpFrame(tid, unit, Uint8Array.from([fc | 0x80, ex])));
            return;
          }
          const map = fc === 4 ? state.inputs : state.holdings;
          const out = Buffer.alloc(2 + qty * 2);
          out[0] = fc;
          out[1] = qty * 2;
          for (let i = 0; i < qty; i++) {
            out.writeUInt16BE((map.get(addr + i) ?? 0) & 0xffff, 2 + i * 2);
          }
          onData?.(buildModbusTcpFrame(tid, unit, out));
          return;
        }

        if (fc === 6 || fc === 16) {
          const addr = pdu.readUInt16BE(1);
          if (state.dropNextWrite) {
            state.dropNextWrite = false;
            sockRec.closeFromPeer();
            return;
          }
          const ex = state.exceptionRegs.get(`write:${addr}`);
          if (ex !== undefined) {
            onData?.(buildModbusTcpFrame(tid, unit, Uint8Array.from([fc | 0x80, ex])));
            return;
          }
          if (fc === 6) {
            const val = pdu.readUInt16BE(3);
            state.holdings.set(addr, val);
            state.writeLog.push({ fc, addr, values: [val] });
            onData?.(buildModbusTcpFrame(tid, unit, pdu));
          } else {
            const qty = pdu.readUInt16BE(3);
            const vals: number[] = [];
            for (let i = 0; i < qty; i++) {
              const v = pdu.readUInt16BE(6 + i * 2);
              state.holdings.set(addr + i, v);
              vals.push(v);
            }
            state.writeLog.push({ fc, addr, values: vals });
            onData?.(buildModbusTcpFrame(tid, unit, pdu.subarray(0, 5)));
          }
        }
      },
      onData(h) {
        onData = h;
      },
      onClose(h) {
        onClose = h;
      },
      onError() {},
      destroy() {
        sockRec.destroy();
      },
    };
    return socket;
  };

  return { connector, state };
}

describe('Nibe integration metadata, firewall ports and discovery', () => {
  it('declares exact firewall ports, rejects undeclared ports in config schema, and matches TEXT.md keys', () => {
    expect(nibe.id).toBe('nibe');
    expect(nibe.sharing).toBe('takeover');
    expect(nibe.network.udpListen).toEqual([{ port: 9999 }, { port: 10000 }]);
    expect(nibe.network.homePorts).toEqual([502, 9999, 10000]);
    expect(INTEGRATIONS.some((i) => i.id === 'nibe')).toBe(true);

    // Config schema rejects any custom port outside the firewall's declared ports.
    expect(() =>
      NibeConfig.parse({
        transport: 'nibegw',
        deviceKey: 'nibe:nibegw:192.0.2.20:9999',
        name: 'Heat pump',
        model: null,
        host: '192.0.2.20',
        listenPort: 12345,
        registers: [
          {
            id: 40004,
            title: 'BT1',
            info: '',
            unit: '°C',
            size: 's16',
            factor: 10,
            rawMin: null,
            rawMax: null,
            rawDefault: null,
            writable: false,
            registerType: 'input',
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      NibeConfig.parse({
        transport: 'modbus_tcp',
        deviceKey: 'nibe:modbus:198.51.100.12:502:1',
        name: 'Heat pump',
        model: null,
        host: '198.51.100.12',
        port: 1502,
        registers: [
          {
            id: 1,
            title: 'BT1',
            info: '',
            unit: '°C',
            size: 's16',
            factor: 10,
            rawMin: null,
            rawMax: null,
            rawDefault: null,
            writable: false,
            registerType: 'input',
          },
        ],
      }),
    ).toThrow();

    const textDoc = readFileSync(join(HERE, 'TEXT.md'), 'utf8');
    for (const key of nibe.textKeys) {
      expect(() => HouseTextKey.parse(key)).not.toThrow();
      expect(textDoc).toContain(`\`${key}\``);
    }
    expect(textDoc).not.toContain('10001');
  });

  it('discovers ESPHome NibeGW and Modbus-advertised Nibe pumps once per stable key', async () => {
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_esphomelib._tcp': [
          {
            name: 'nibegw-boiler',
            host: 'nibegw-boiler.local',
            addresses: ['192.0.2.20'],
            port: 6053,
            txt: {
              mac: 'AA:BB:CC:DD:EE:01',
              friendly_name: 'NibeGW Utility',
              project_name: 'esphome.nibegw',
            },
          },
          {
            name: 'nibegw-boiler',
            host: 'nibegw-boiler.local',
            addresses: ['192.0.2.20'],
            port: 6053,
            txt: { mac: 'aa:bb:cc:dd:ee:01', friendly_name: 'NibeGW Utility' },
          },
          {
            name: 'kitchen-temp',
            host: 'kitchen-temp.local',
            addresses: ['192.0.2.30'],
            port: 6053,
            txt: { mac: 'AA:BB:CC:DD:EE:99', friendly_name: 'Kitchen sensor' },
          },
        ],
        '_modbus._tcp': [
          {
            name: 'NIBE S1155',
            host: 'nibe-s1155.local',
            addresses: ['198.51.100.12'],
            port: 502,
            txt: { vendor: 'NIBE', model: 'S1155-12', serial: '06600123456' },
          },
        ],
      },
    });

    const found = await createNibeIntegration().discover?.(ctx);
    expect(found).toHaveLength(2);
    expect(found?.[0]).toMatchObject({
      integration: 'nibe',
      key: 'nibegw:aa:bb:cc:dd:ee:01',
      host: '192.0.2.20',
      port: 9999,
    });
    expect(found?.[1]).toMatchObject({
      integration: 'nibe',
      key: 'modbus:06600123456',
      host: '198.51.100.12',
      port: 502,
      model: 'S1155-12',
    });
  });
});

describe('Nibe setup flow (point-gateway step, active read proof, word-order, already_set_up)', () => {
  it('shows read-only box address via ctx.localAddress/route, proves active read replies, and sets low_first when 48852 = 1 or absent', async () => {
    // Route-lookup helper finds kernel local IPv4 for loopback without sending any packet.
    expect(await detectRouteIpv4('127.0.0.1')).toBe('127.0.0.1');

    const ctx = Object.assign(fakeContext(), { localAddress: '192.0.2.5' });
    const udp = createFakeUdpHarness({ wordSwapReply: 1, sendProductInfoOnRead: 'F1255-12' });
    const integration = createNibeIntegration({
      udpSocketFactory: udp.factory,
      probeTimeoutMs: 2_000,
    });

    const step1 = await integration.beginSetup(ctx, {
      found: {
        integration: 'nibe',
        key: 'nibegw:aa:bb:cc:dd:ee:01',
        name: 'Nibe F1255',
        model: 'NibeGW',
        host: '192.0.2.20',
        port: 9999,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step' || step1.step.kind !== 'form') return;
    expect(() => HouseSetupStep.parse(step1.step)).not.toThrow();
    expect(step1.step.fields.map((f) => f.key)).toEqual(['transport', 'host', 'name', 'unitId']);

    // Submitting NibeGW connection emits read-only point_gateway step before opening UDP.
    const pointStep = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20', name: 'Heat pump' },
    });
    expect(pointStep.kind).toBe('step');
    if (pointStep.kind !== 'step' || pointStep.step.kind !== 'form') return;
    expect(() => HouseSetupStep.parse(pointStep.step)).not.toThrow();
    expect(pointStep.step.stepKey).toBe('nibe.point_gateway');
    expect(pointStep.step.fields.find((f) => f.key === 'boxAddress')).toMatchObject({
      value: '192.0.2.5',
      readOnly: true,
    });
    expect(pointStep.step.fields.find((f) => f.key === 'listenPort')).toMatchObject({
      value: 9999,
      readOnly: true,
    });
    expect(udp.sockets).toHaveLength(0);

    // Probe actively sends 0x69 for 48852 and requires a 0x6A reply.
    const stepFile = await integration.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    expect(stepFile.kind).toBe('step');
    if (stepFile.kind !== 'step') return;
    expect(stepFile.step.kind).toBe('file');
    expect(udp.latest()?.sent.some((s) => s.data[1] === 0x69)).toBe(true);
    expect(udp.latest()?.closed).toBe(true);

    const stepChoose = await integration.continueSetup(ctx, stepFile.state, {
      kind: 'file',
      name: 'modbusmanager.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    expect(stepChoose.kind).toBe('step');
    if (stepChoose.kind !== 'step' || stepChoose.step.kind !== 'choose') return;

    const preselected = stepChoose.step.choices.filter((c) => c.chosen).map((c) => c.key);
    expect(preselected).toEqual(
      expect.arrayContaining([
        'reg:40004',
        'reg:40008',
        'reg:40012',
        'reg:40013',
        'reg:40033',
        'reg:43136',
        'reg:40940',
        'reg:40072',
        'reg:43084',
        'reg:41778',
        'reg:47011',
        'reg:48132',
      ]),
    );
    expect(preselected).not.toContain('reg:43005');

    const done = await integration.continueSetup(ctx, stepChoose.state, {
      kind: 'choose',
      keys: preselected,
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done' || done.config.transport !== 'nibegw') return;
    expect(done.uniqueKey).toBe('nibegw:aa:bb:cc:dd:ee:01');
    expect(done.config.model).toBe('F1255-12');
    // 48852 = 1 (factory value) -> 0x6A reads come low word first.
    expect(done.config.readWordOrder).toBe('low_first');
    expect(done.config.listenPort).toBe(9999);
    expect(done.config.readPort).toBe(9999);
    expect(done.config.writePort).toBe(10000);

    // Fallback: give 48852 the full 5 s timeout and retry 3 times before falling back to 40004.
    const udpFallback = createFakeUdpHarness({ wordSwapReply: null, fallbackReply: 85 });
    const fallbackInt = createNibeIntegration({
      udpSocketFactory: udpFallback.factory,
    });
    const fbStepFileP = fallbackInt.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    await flushMicrotasks();
    // 4,999 ms is NOT enough to time out the first 5 s attempt on 48852.
    ctx.advance(4_999);
    await flushMicrotasks();
    expect(udpFallback.latest()?.sent).toHaveLength(1);
    // Complete try 1 (5 s), try 2 (5 s), try 3 (5 s) on 48852 -> only then falls back to 40004.
    ctx.advance(1);
    await flushMicrotasks();
    expect(udpFallback.latest()?.sent).toHaveLength(2);
    ctx.advance(5_000);
    await flushMicrotasks();
    expect(udpFallback.latest()?.sent).toHaveLength(3);
    ctx.advance(5_000);
    const fbStepFile = await fbStepFileP;
    expect(fbStepFile.kind).toBe('step');
    if (fbStepFile.kind !== 'step') return;
    const sentRegs = (udpFallback.latest()?.sent ?? []).map(
      (s) => (s.data[3] ?? 0) | ((s.data[4] ?? 0) << 8),
    );
    expect(sentRegs).toEqual([48852, 48852, 48852, 40004]);

    const fbChoose = await fallbackInt.continueSetup(ctx, fbStepFile.state, {
      kind: 'file',
      name: 'f.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (fbChoose.kind !== 'step' || fbChoose.step.kind !== 'choose') return;
    const fbDone = await fallbackInt.continueSetup(ctx, fbChoose.state, {
      kind: 'choose',
      keys: ['reg:40004'],
    });
    expect(fbDone.kind).toBe('done');
    if (fbDone.kind !== 'done' || fbDone.config.transport !== 'nibegw') return;
    expect(fbDone.config.readWordOrder).toBe('low_first');

    // Retry success on attempt 2 of 48852 (including ESPHome v3.2.0+ trailing 0x06 ACK) succeeds without falling back to 40004.
    const udpRetryOk = createFakeUdpHarness({ wordSwapReply: null, fallbackReply: null });
    const retryInt = createNibeIntegration({ udpSocketFactory: udpRetryOk.factory });
    const retryFileP = retryInt.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    await flushMicrotasks();
    // Try 1 times out after 5 s; try 2 sends 48852 again and gets 0x6A (value 0) + trailing 0x06 ACK.
    ctx.advance(5_000);
    await flushMicrotasks();
    const reply0WithAck = Uint8Array.from([
      ...buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([48852 & 0xff, (48852 >>> 8) & 0xff, 0, 0, 0, 0]),
      ),
      0x06,
    ]);
    udpRetryOk.latest()?.emit(reply0WithAck, '192.0.2.20');
    const retryFile = await retryFileP;
    expect(retryFile.kind).toBe('step');
    const retrySentRegs = (udpRetryOk.latest()?.sent ?? []).map(
      (s) => (s.data[3] ?? 0) | ((s.data[4] ?? 0) << 8),
    );
    expect(retrySentRegs).toEqual([48852, 48852]);

    // When ctx.localAddress is null/missing, setup falls back to kernel UDP route lookup (127.0.0.1 -> 127.0.0.1).
    const ctxNoLocal = Object.assign(fakeContext(), { localAddress: null });
    const routeStep1 = await fallbackInt.beginSetup(ctxNoLocal, { found: null, host: '127.0.0.1' });
    if (routeStep1.kind !== 'step') throw new Error('routeStep1');
    const routePoint = await fallbackInt.continueSetup(ctxNoLocal, routeStep1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '127.0.0.1' },
    });
    expect(routePoint).toMatchObject({
      kind: 'step',
      step: {
        stepKey: 'nibe.point_gateway',
        fields: expect.arrayContaining([
          expect.objectContaining({ key: 'boxAddress', value: '127.0.0.1', readOnly: true }),
        ]),
      },
    });
  });

  it('refuses with target+source hint when NibeGW frames arrive but reads go unanswered, and returns already_set_up on a second F-series setup', async () => {
    const ctx = Object.assign(fakeContext(), { localAddress: '192.0.2.5' });

    // Case 1: 0x68 push frames arrive from gateway, but 0x69 reads (48852 and 40004) are never answered -> refused + point_gateway_unanswered.
    const udpOneWay = createFakeUdpHarness({ wordSwapReply: null, fallbackReply: null });
    const oneWayInt = createNibeIntegration({
      udpSocketFactory: udpOneWay.factory,
      probeTimeoutMs: 1_000,
    });
    const s1 = await oneWayInt.beginSetup(ctx, { found: null, host: '192.0.2.20' });
    if (s1.kind !== 'step') throw new Error('s1');
    const pt = await oneWayInt.continueSetup(ctx, s1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    if (pt.kind !== 'step') throw new Error('pt');
    const probeP = oneWayInt.continueSetup(ctx, pt.state, { kind: 'form', values: {} });
    await flushMicrotasks();
    // Gateway pushes 0x68, proving target works, yet ignores 0x69 reads (e.g. missing udp.source).
    udpOneWay
      .latest()
      ?.emit(
        buildIncomingNibeGwFrame(
          NIBE_MODBUS40_ADDR,
          NIBE_CMD_DATA,
          Uint8Array.from([0x44, 0x9c, 0x20, 0x00]),
        ),
        '192.0.2.20',
      );
    for (let i = 0; i < 6; i++) {
      ctx.advance(1_000);
      await flushMicrotasks();
    }
    const refusedUnanswered = await probeP;
    expect(refusedUnanswered).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      detail: null,
      step: { kind: 'form', stepKey: 'nibe.point_gateway_unanswered' },
    });

    // Case 2: Second F-series (NibeGW) setup while first is running returns already_set_up (not refused EADDRINUSE).
    const udpLive = createFakeUdpHarness({ wordSwapReply: 1 });
    const modbus = createFakeModbusHarness(() => ctx.now());
    const liveInt = createNibeIntegration({
      udpSocketFactory: udpLive.factory,
      tcpConnector: modbus.connector,
      probeTimeoutMs: 2_000,
    });
    const firstStep1 = await liveInt.beginSetup(ctx, { found: null, host: '192.0.2.20' });
    if (firstStep1.kind !== 'step') throw new Error('firstStep1');
    const firstPoint = await liveInt.continueSetup(ctx, firstStep1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    if (firstPoint.kind !== 'step') throw new Error('firstPoint');
    const firstFile = await liveInt.continueSetup(ctx, firstPoint.state, { kind: 'form', values: {} });
    if (firstFile.kind !== 'step') throw new Error('firstFile');
    const firstChoose = await liveInt.continueSetup(ctx, firstFile.state, {
      kind: 'file',
      name: 'f.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (firstChoose.kind !== 'step') throw new Error('firstChoose');
    const firstDone = await liveInt.continueSetup(ctx, firstChoose.state, {
      kind: 'choose',
      keys: ['reg:40004'],
    });
    if (firstDone.kind !== 'done') throw new Error('firstDone');

    const running = await liveInt.start(ctx, firstDone.config, recordEvents());

    // Attempting a second F-series setup returns already_set_up with detail: null.
    const secondStep1 = await liveInt.beginSetup(ctx, { found: null, host: '192.0.2.21' });
    if (secondStep1.kind !== 'step') throw new Error('secondStep1');
    const secondReject = await liveInt.continueSetup(ctx, secondStep1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.21' },
    });
    expect(secondReject).toMatchObject({ kind: 'error', errorCode: 'already_set_up', detail: null });

    // Meanwhile a Modbus TCP (S-series) setup still succeeds alongside the running NibeGW instance.
    const modbusNext = await liveInt.continueSetup(ctx, secondStep1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12' },
    });
    expect(modbusNext.kind).toBe('step');

    // Once the first NibeGW stops, a new NibeGW setup proceeds cleanly again.
    await running.stop();
    const afterStop = await liveInt.continueSetup(ctx, secondStep1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.21' },
    });
    expect(afterStop).toMatchObject({ kind: 'step', step: { stepKey: 'nibe.point_gateway' } });
  });

  it('completes Modbus TCP setup with low_first reads / high_first writes and keeps Whombat prose out of error details', async () => {
    const ctx = fakeContext();
    const modbus = createFakeModbusHarness(() => ctx.now());
    const eaddrinuse = Object.assign(new Error('bind EADDRINUSE 0.0.0.0:9999'), { code: 'EADDRINUSE' });
    const udpInUse = createFakeUdpHarness({ bindError: eaddrinuse });
    const integration = createNibeIntegration({
      tcpConnector: modbus.connector,
      udpSocketFactory: udpInUse.factory,
      localAddress: () => '192.0.2.5',
      probeTimeoutMs: 1_500,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '198.51.100.12' });
    if (step1.kind !== 'step') throw new Error('expected step1');

    // 1. Invalid host -> refused with detail: null (never Whombat prose)
    const badHost = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: 'bad host / path' },
    });
    expect(badHost).toMatchObject({ kind: 'error', errorCode: 'refused', detail: null });

    // 2. Invalid unitId -> refused with detail: null
    const badUnit = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', unitId: 999 },
    });
    expect(badUnit).toMatchObject({ kind: 'error', errorCode: 'refused', detail: null });

    // 3. NibeGW UDP EADDRINUSE -> already_set_up with detail: null; other OS bind error -> refused with OS detail
    const pointStep = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    if (pointStep.kind !== 'step') throw new Error('expected pointStep');
    const inUseFail = await integration.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    expect(inUseFail).toMatchObject({ kind: 'error', errorCode: 'already_set_up', detail: null });

    const udpPerm = createFakeUdpHarness({ bindError: new Error('EACCES') });
    const permInt = createNibeIntegration({
      udpSocketFactory: udpPerm.factory,
      localAddress: () => '192.0.2.5',
      probeTimeoutMs: 1_500,
    });
    const permFail = await permInt.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    expect(permFail).toMatchObject({ kind: 'error', errorCode: 'refused', detail: 'EACCES' });

    // 4. NibeGW completely silent gateway -> timed_out with detail: null, staying on point_gateway step
    const udpSilent = createFakeUdpHarness();
    const gwIntegration = createNibeIntegration({
      udpSocketFactory: udpSilent.factory,
      localAddress: () => '192.0.2.5',
      probeTimeoutMs: 1_500,
    });
    const gwTimeoutPromise = gwIntegration.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    await flushMicrotasks();
    for (let i = 0; i < 6; i++) {
      ctx.advance(1_500);
      await flushMicrotasks();
    }
    const gwTimeout = await gwTimeoutPromise;
    expect(gwTimeout).toMatchObject({
      kind: 'error',
      errorCode: 'timed_out',
      detail: null,
      step: { kind: 'form', stepKey: 'nibe.point_gateway' },
    });
    expect(udpSilent.latest()?.closed).toBe(true);

    // 5. Modbus TCP unreachable -> not_reached with OS error detail ('ECONNREFUSED')
    modbus.state.connectError = new ModbusError('unreachable', 'ECONNREFUSED');
    const unreach = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12' },
    });
    expect(unreach).toMatchObject({ kind: 'error', errorCode: 'not_reached', detail: 'ECONNREFUSED' });

    // 6. Modbus TCP timeout -> timed_out with detail: null
    modbus.state.connectError = new ModbusError('timeout', 'timed out');
    const modTimeoutPromise = integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12' },
    });
    ctx.advance(1_500);
    expect(await modTimeoutPromise).toMatchObject({ kind: 'error', errorCode: 'timed_out', detail: null });

    // 7. Reachable Modbus TCP -> bad CSV (detail: null) -> real tab-separated S-series export -> empty choose (detail: null) -> done
    modbus.state.connectError = null;
    const step2 = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', unitId: 1 },
    });
    if (step2.kind !== 'step') throw new Error('expected step2');

    const badFile = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 'broken.csv',
      contentBase64: Buffer.from('not a nibe export', 'utf8').toString('base64'),
    });
    expect(badFile).toMatchObject({ kind: 'error', errorCode: 'bad_file', detail: null });

    const step3 = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 's1155.csv',
      contentBase64: Buffer.from(S_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (step3.kind !== 'step' || step3.step.kind !== 'choose') throw new Error('expected step3');
    // Untitled id:44444 row must not appear in choices.
    expect(step3.step.choices.some((c) => c.key.includes('44444'))).toBe(false);

    const emptyChoice = await integration.continueSetup(ctx, step3.state, { kind: 'choose', keys: [] });
    expect(emptyChoice).toMatchObject({ kind: 'error', errorCode: 'refused', detail: null });

    const done = await integration.continueSetup(ctx, step3.state, {
      kind: 'choose',
      keys: step3.step.choices.map((c) => c.key),
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done' || done.config.transport !== 'modbus_tcp') return;
    expect(done.config.port).toBe(502);
    expect(done.config.readWordOrder).toBe('low_first');
    expect(done.config.writeWordOrder).toBe('high_first');
    expect(done.config.model).toBe('NIBE S1155-12');
  });
});

describe('NibeGW live instance (push, active poll, word order, keepalive, owner settings, health, stop)', () => {
  async function startFSeries(opts?: { wordSwapReply?: number; chooseKeys?: string[] }) {
    const ctx = fakeContext();
    const udp = createFakeUdpHarness({ wordSwapReply: opts?.wordSwapReply ?? 1 });
    const events = recordEvents();
    const integration = createNibeIntegration({
      udpSocketFactory: udp.factory,
      localAddress: () => '192.0.2.5',
      requestTimeoutMs: 2_000,
      requestGapMs: 200,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '192.0.2.20' });
    if (step1.kind !== 'step') throw new Error('expected step1');
    const pointStep = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    if (pointStep.kind !== 'step') throw new Error('expected pointStep');
    const stepFile = await integration.continueSetup(ctx, pointStep.state, { kind: 'form', values: {} });
    if (stepFile.kind !== 'step') throw new Error('expected stepFile');
    const stepChoose = await integration.continueSetup(ctx, stepFile.state, {
      kind: 'file',
      name: 'f1255.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (stepChoose.kind !== 'step' || stepChoose.step.kind !== 'choose')
      throw new Error('expected stepChoose');
    const done = await integration.continueSetup(ctx, stepChoose.state, {
      kind: 'choose',
      keys: opts?.chooseKeys ?? stepChoose.step.choices.map((c) => c.key),
    });
    if (done.kind !== 'done' || done.config.transport !== 'nibegw') throw new Error('expected done');

    const instance = await integration.start(ctx, done.config, events);
    return { ctx, udp, events, config: done.config, instance };
  }

  it('maps sensors with matter cap of 4, keeps Nibe names without nameKey, and classifies owner settings strictly', async () => {
    const { instance } = await startFSeries();
    const devices = instance.devices();
    expect(devices).toHaveLength(1);
    const dev = devices[0];
    if (!dev) throw new Error('expected device');
    expect(dev.manufacturer).toBe('NIBE');
    expect(dev.model).toBe('F1255-12');
    expect(dev.identifiers).toMatchObject({ protocol: 'nibegw', gatewayHost: '192.0.2.20' });

    // Every capability uses Nibe's own register title as `name`, carries its coil `registerAddress`, and never sets `meta.nameKey`.
    for (const cap of dev.capabilities) {
      expect(cap.meta.nameKey).toBeUndefined();
      expect(typeof cap.registerAddress).toBe('number');
    }
    expect(dev.capabilities.find((c) => c.key === 'reg:40004')?.registerAddress).toBe(40004);
    expect(dev.capabilities.find((c) => c.key === 'reg:47011')?.registerAddress).toBe(47011);

    const matterCaps = dev.capabilities.filter((c) => c.meta.matter === true);
    expect(matterCaps).toHaveLength(4);
    expect(matterCaps.every((c) => c.readOnly)).toBe(true);

    const writableCaps = dev.capabilities.filter((c) => !c.readOnly);
    expect(writableCaps.map((c) => c.key)).toEqual(
      expect.arrayContaining(['reg:43005', 'reg:47011', 'reg:48132']),
    );
    // Unbounded R/W row (49001) and unparseable `\d+=` mode row (47371) both stay read-only.
    expect(dev.capabilities.find((c) => c.key === 'reg:49001')?.readOnly).toBe(true);
    expect(dev.capabilities.find((c) => c.key === 'reg:47371')?.readOnly).toBe(true);

    for (const cap of writableCaps) {
      expect(cap.kind).toBe('button');
      expect(['number', 'select']).toContain(cap.meta.haDomain);
      const cls = classifyCapability({
        kind: cap.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: cap.meta.deviceClass ?? null,
        haDomain: cap.meta.haDomain ?? null,
        name: cap.name,
        readOnly: cap.readOnly,
      });
      expect(cls.seenWith).toBe('owner');
      expect(cls.actedWith).toBe('owner');
      expect(cls.doorKind).toBeNull();
    }

    await instance.stop();
  });

  it('decodes 0x6A high-word-first when 48852 = 0 while keeping 0x68 LOG.SET low-word-first and consuming N+1 once', async () => {
    const { ctx, udp, events, config, instance } = await startFSeries({ wordSwapReply: 0 });
    expect(config.readWordOrder).toBe('high_first');
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');

    // Push BT1 = 9.2 °C (0x005C triggers byte-stuffing), BT50 = -32768 sentinel, BF1 = 0xFFFF sentinel.
    const payload = new Uint8Array(12);
    const dv = new DataView(payload.buffer);
    dv.setUint16(0, 40004, true);
    dv.setInt16(2, 0x005c, true);
    dv.setUint16(4, 40033, true);
    dv.setInt16(6, -32_768, true);
    dv.setUint16(8, 40072, true);
    dv.setUint16(10, 0xffff, true);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, payload));

    expect(events.healths).toEqual([true]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')).toMatchObject({
      available: true,
      value: 9.2,
      temperature: 9.2,
    });
    expect(instance.stateOf(config.deviceKey, 'reg:40033')).toMatchObject({ available: false, value: null });
    expect(instance.stateOf(config.deviceKey, 'reg:40072')).toMatchObject({ available: false, value: null });

    // Poll unpushed registers until 41778 (u32 Current power) is requested; answer with high-word-first 0x6A for 67,000 W (0x0001_05B8).
    ctx.advance(config.pollIntervalMs);
    await flushMicrotasks();
    let answeredPower = false;
    for (let step = 0; step < 20 && !answeredPower; step++) {
      const last = sock.sent.at(-1);
      if (last) {
        const reqId = (last.data[3] ?? 0) | ((last.data[4] ?? 0) << 8);
        if (reqId === 41778) {
          // 48852 = 0 -> 0x6A arrives high word first: [0x01, 0x00] (high 0x0001) then [0xB8, 0x05] (low 0x05B8).
          sock.emit(
            buildIncomingNibeGwFrame(
              NIBE_MODBUS40_ADDR,
              NIBE_CMD_READ_RESP,
              Uint8Array.from([reqId & 0xff, (reqId >>> 8) & 0xff, 0x01, 0x00, 0xb8, 0x05]),
            ),
          );
          answeredPower = true;
        } else {
          sock.emit(
            buildIncomingNibeGwFrame(
              NIBE_MODBUS40_ADDR,
              NIBE_CMD_READ_RESP,
              Uint8Array.from([reqId & 0xff, (reqId >>> 8) & 0xff, 0x6d, 0x01, 0x00, 0x00]),
            ),
          );
        }
      }
      ctx.advance(200);
      await flushMicrotasks();
    }
    expect(answeredPower).toBe(true);
    expect(instance.stateOf(config.deviceKey, 'reg:41778')).toMatchObject({
      available: true,
      value: 67_000,
      powerW: 67_000,
    });

    // Now push a 32-bit LOG.SET (0x68) pair for 41778 + 41779 = 70,000 W (0x0001_1170) with 41779 listed BEFORE 41778.
    // Even though 48852 = 0 (readWordOrder: 'high_first'), LOG.SET is ALWAYS low word first AND consumes 41779 once!
    const statesBefore = events.states.length;
    const logSet32 = new Uint8Array(8);
    const dv32 = new DataView(logSet32.buffer);
    dv32.setUint16(0, 41779, true);
    dv32.setUint16(2, 0x0001, true);
    dv32.setUint16(4, 41778, true);
    dv32.setUint16(6, 0x1170, true);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, logSet32));

    expect(instance.stateOf(config.deviceKey, 'reg:41778')).toMatchObject({
      available: true,
      value: 70_000,
      powerW: 70_000,
    });
    // Slot 41779 must NOT have received a new state emission from the 32-bit LOG.SET pair.
    const emittedAfter = events.states.slice(statesBefore).map((s) => s.capabilityKey);
    expect(emittedAfter).toEqual(['reg:41778']);

    await instance.stop();
  });

  it('sends at least one 0x69 keepalive read per poll interval even when every register is pushed via 0x68', async () => {
    const { ctx, udp, config, instance } = await startFSeries({
      wordSwapReply: 1,
      chooseKeys: ['reg:40004', 'reg:40008'],
    });
    expect(config.readWordOrder).toBe('low_first');
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');

    // Push BOTH configured registers via 0x68 so unpushed list is empty.
    const pushAll = new Uint8Array(8);
    const dv = new DataView(pushAll.buffer);
    dv.setUint16(0, 40004, true);
    dv.setInt16(2, 85, true);
    dv.setUint16(4, 40008, true);
    dv.setInt16(6, 340, true);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, pushAll));

    const sentBefore = sock.sent.length;
    ctx.advance(config.pollIntervalMs);
    await flushMicrotasks();

    // Even with zero unpushed registers, at least one 0x69 read must be sent to keep an auto-filled target alive.
    expect(sock.sent.length).toBeGreaterThan(sentBefore);
    expect(sock.sent.at(-1)?.data[1]).toBe(0x69);

    await instance.stop();
  });

  it('executes owner setting writes within bounds and refuses out-of-range, read-only, rejected and timed-out writes', async () => {
    const { ctx, udp, config, instance } = await startFSeries();
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');
    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x20, 0x00])),
    );

    const sentBefore = sock.sent.length;
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:47011',
          kind: 'button',
          action: { kind: 'set_value', value: 11 },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(sock.sent.length).toBe(sentBefore);

    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:40004',
          kind: 'sensor',
          action: { kind: 'set_value', value: 10 },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:48132',
          kind: 'button',
          action: { kind: 'set_value', value: 'Turbo 99h' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

    const offsetP = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: -2 },
      }),
    );
    await flushMicrotasks();
    expect(sock.sent.at(-1)?.port).toBe(10000);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])));
    expect(await offsetP).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(instance.stateOf(config.deviceKey, 'reg:47011')?.value).toBe(-2);

    const luxP = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:48132',
        kind: 'button',
        action: { kind: 'set_value', value: '3 hours' },
      }),
    );
    await flushMicrotasks();
    expect(sock.sent.at(-1)?.data[5]).toBe(1);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])));
    expect(await luxP).toEqual({ outcome: 'done', errorCode: null, detail: null });

    const rejP = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 3 },
      }),
    );
    await flushMicrotasks();
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x00])));
    expect(await rejP).toEqual({ outcome: 'failed', errorCode: 'refused', detail: null });

    const toP = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 1 },
      }),
    );
    await flushMicrotasks();
    ctx.advance(2_000);
    expect(await toP).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    await instance.stop();
  });

  it('sends no write once its action’s deadline passed while it waited for its turn or a cooldown', async () => {
    const { ctx, udp, config, instance } = await startFSeries();
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');
    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x20, 0x00])),
    );
    const write = (value: number, extra: { notAfter?: number; signal?: AbortSignal } = {}) =>
      instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:47011',
          kind: 'button',
          action: { kind: 'set_value', value },
          ...extra,
        }),
      );
    const writes = () => sock.sent.filter((p) => p.port === 10000).length;
    const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };

    // The first write is never answered; the second waits behind it past its own deadline.
    const first = write(1);
    const queued = write(2, { notAfter: ctx.now() + 1_000 });
    await flushMicrotasks();
    expect(writes()).toBe(1);
    ctx.advance(2_000);
    expect(await first).toMatchObject({ outcome: 'not_confirmed' });
    expect(await queued).toEqual(notReached);
    // A cooldown follows the unanswered write; one that would end after the deadline means no write at all.
    expect(await write(3, { notAfter: ctx.now() + 500 })).toEqual(notReached);
    const gaveUp = new AbortController();
    gaveUp.abort();
    expect(await write(4, { signal: gaveUp.signal })).toEqual(notReached);
    expect(writes()).toBe(1);

    await instance.stop();
  });

  it('marks stale when NibeGW goes silent, recovers when frames return, and closes cleanly on abort', async () => {
    const { ctx, udp, events, config, instance } = await startFSeries();
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');
    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x64, 0x00])),
    );
    expect(events.healths).toEqual([true]);

    ctx.advance(config.staleAfterMs);
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')?.stale).toBe(true);
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:47011',
          kind: 'button',
          action: { kind: 'set_value', value: 0 },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });

    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x6e, 0x00])),
    );
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')?.stale).toBe(false);

    ctx.abort();
    await flushMicrotasks();
    expect(sock.closed).toBe(true);
  });
});

describe('Modbus TCP live instance (S-series word order, pacing, timeout tolerance, actions, reconnect)', () => {
  async function startSSeries() {
    const ctx = fakeContext();
    const modbus = createFakeModbusHarness(() => ctx.now());
    // Seed readings using S-series low-word-first order for 32-bit registers:
    // BT1 = 8.5 °C (85), BT2 = 34.0 °C (340), BT7 = 51.5 °C (515)
    modbus.state.inputs.set(1, 85);
    modbus.state.inputs.set(5, 340);
    modbus.state.inputs.set(8, 515);
    // Current power = 70,000 W = 0x0001_1170 -> low word 0x1170 at 2166, high word 0x0001 at 2167
    modbus.state.inputs.set(2166, 0x1170);
    modbus.state.inputs.set(2167, 0x0001);
    // Register 999 returns Modbus exception 2 (Illegal Data Address)
    modbus.state.exceptionRegs.set('input:999', 2);
    // Degree minutes (holding 11, s32, factor 10) = -12.5 DM -> raw -125 = 0xFFFF_FF83 -> low 0xFF83 at 11, high 0xFFFF at 12
    modbus.state.holdings.set(11, 0xff83);
    modbus.state.holdings.set(12, 0xffff);
    modbus.state.holdings.set(30, 0);
    modbus.state.holdings.set(225, 0);
    modbus.state.holdings.set(200, 200);
    // External power limit (u32) = 6,000 W -> low 6000 at 6007, high 0 at 6008
    modbus.state.holdings.set(6007, 6000);
    modbus.state.holdings.set(6008, 0);

    const events = recordEvents();
    const integration = createNibeIntegration({
      tcpConnector: modbus.connector,
      requestTimeoutMs: 2_000,
      reconnectBaseMs: 2_000,
      reconnectMaxMs: 16_000,
      maxConsecutiveFailures: 3,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '198.51.100.12' });
    if (step1.kind !== 'step') throw new Error('step1');
    const step2 = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', unitId: 1 },
    });
    if (step2.kind !== 'step') throw new Error('step2');
    const step3 = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 's1155.csv',
      contentBase64: Buffer.from(S_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (step3.kind !== 'step' || step3.step.kind !== 'choose') throw new Error('step3');
    const done = await integration.continueSetup(ctx, step3.state, {
      kind: 'choose',
      keys: step3.step.choices.map((c) => c.key),
    });
    if (done.kind !== 'done' || done.config.transport !== 'modbus_tcp') throw new Error('done');

    const instance = await integration.start(ctx, done.config, events);
    return { ctx, modbus, events, config: done.config, instance };
  }

  it('paces reads, decodes negative s32 and large u32 low-word-first, and survives a register exception', async () => {
    const { ctx, modbus, events, config, instance } = await startSSeries();
    await flushMicrotasks();
    expect(modbus.state.readLog).toHaveLength(1);

    for (let i = 0; i < 9; i++) {
      ctx.advance(250);
      await flushMicrotasks();
    }
    expect(modbus.state.readLog).toHaveLength(10);
    for (let i = 1; i < modbus.state.readLog.length; i++) {
      expect(
        (modbus.state.readLog[i]?.at ?? 0) - (modbus.state.readLog[i - 1]?.at ?? 0),
      ).toBeGreaterThanOrEqual(250);
    }

    expect(events.healths).toEqual([true]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')).toMatchObject({ available: true, value: 8.5 });
    // Large u32 (70,000 W) decoded low-word-first from [0x1170, 0x0001]
    expect(instance.stateOf(config.deviceKey, 'reg:input:2166')).toMatchObject({
      available: true,
      value: 70_000,
      powerW: 70_000,
    });
    // Negative s32 Degree minutes (-12.5 DM) decoded low-word-first from [0xFF83, 0xFFFF]
    expect(instance.stateOf(config.deviceKey, 'reg:holding:11')).toMatchObject({
      available: true,
      value: -12.5,
      unit: 'DM',
    });
    expect(instance.stateOf(config.deviceKey, 'reg:input:999')).toMatchObject({
      available: false,
      value: null,
    });
    expect(instance.stateOf(config.deviceKey, 'reg:holding:6007')).toMatchObject({
      available: true,
      value: 6000,
    });

    await instance.stop();
  });

  it('writes 16-bit (FC06) and 32-bit high-word-first (FC16, including negative s32) owner settings', async () => {
    const { ctx, modbus, config, instance } = await startSSeries();
    await flushMicrotasks();

    // Negative s32 FC16 write on Degree minutes: -20.0 DM -> raw -200 = 0xFFFF_FF38 -> high word first [0xFFFF, 0xFF38]
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:11',
          kind: 'button',
          action: { kind: 'set_value', value: -20.0 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 16, addr: 11, values: [0xffff, 0xff38] });
    expect(instance.stateOf(config.deviceKey, 'reg:holding:11')?.value).toBe(-20);

    // 16-bit FC06 write for heating offset (-3 -> 0xFFFD)
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:30',
          kind: 'button',
          action: { kind: 'set_value', value: -3 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 6, addr: 30, values: [0xfffd] });

    // Select write ('6h' -> raw 2)
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:225',
          kind: 'button',
          action: { kind: 'set_value', value: '6h' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Large u32 FC16 write high-word-first: 9000 W -> [0x0000, 0x2328]
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:6007',
          kind: 'button',
          action: { kind: 'set_value', value: 9000 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 16, addr: 6007, values: [0, 9000] });

    // Scaled factor=10 setting write (21.5 °C = raw 215) and out-of-range check (30.1 °C)
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:200',
          kind: 'button',
          action: { kind: 'set_value', value: 21.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:200',
          kind: 'button',
          action: { kind: 'set_value', value: 30.1 },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

    // Exception 3 -> out_of_range; exception 4 -> refused; drop mid-write -> not_confirmed (detail: null)
    modbus.state.exceptionRegs.set('write:30', 3);
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:30',
          kind: 'button',
          action: { kind: 'set_value', value: 2 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    modbus.state.exceptionRegs.set('write:30', 4);
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:30',
          kind: 'button',
          action: { kind: 'set_value', value: 2 },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
    modbus.state.exceptionRegs.delete('write:30');

    modbus.state.dropNextWrite = true;
    expect(
      await instance.act(
        actionRequest({
          deviceKey: config.deviceKey,
          capabilityKey: 'reg:holding:30',
          kind: 'button',
          action: { kind: 'set_value', value: 1 },
        }),
      ),
    ).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    ctx.abort();
    await flushMicrotasks();
    expect(modbus.state.sockets.every((s) => s.destroyed)).toBe(true);
  });

  it('does not drop the connection or flap health on a single timed-out read, and drops only after consecutive failures', async () => {
    const { ctx, modbus, events, config, instance } = await startSSeries();
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);
    const initialSocket = modbus.state.sockets.at(-1);

    // One timed-out read must NOT destroy the socket or emit health(false).
    modbus.state.timeoutNextReads = 1;
    ctx.advance(250);
    await flushMicrotasks();
    ctx.advance(2_000);
    await flushMicrotasks();
    expect(initialSocket?.destroyed).toBe(false);
    expect(events.healths).toEqual([true]);

    // Next register succeeds and resets the consecutive failure counter.
    ctx.advance(250);
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);

    // Three consecutive timeouts DO drop the socket and report health(false).
    modbus.state.timeoutNextReads = 3;
    for (let i = 0; i < 3; i++) {
      ctx.advance(250);
      await flushMicrotasks();
      ctx.advance(2_000);
      await flushMicrotasks();
    }
    expect(initialSocket?.destroyed).toBe(true);
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')?.stale).toBe(true);

    // After backoff (2s), pump answers again and health recovers.
    ctx.advance(2_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);

    await instance.stop();
  });

  it('reports health(false) on hard disconnect, reconnects with exponential backoff, and recovers', async () => {
    const { ctx, modbus, events, config, instance } = await startSSeries();
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);

    modbus.state.connectError = new ModbusError('unreachable', 'EHOSTUNREACH');
    modbus.state.sockets.at(-1)?.closeFromPeer();
    ctx.advance(250);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')?.stale).toBe(true);

    ctx.advance(2_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    modbus.state.connectError = null;
    ctx.advance(4_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')?.stale).toBe(false);

    await instance.stop();
    expect(modbus.state.sockets.every((s) => s.destroyed)).toBe(true);
  });

  it('sends no Modbus write once its action’s deadline passed while it waited for the connection', async () => {
    const { ctx, modbus, config, instance } = await startSSeries();
    await flushMicrotasks();
    modbus.state.pauseNextConnect = true;
    modbus.state.sockets.at(-1)?.closeFromPeer();
    ctx.advance(250);
    await flushMicrotasks();
    expect(modbus.state.pendingConnect).not.toBeNull();

    const writesBefore = modbus.state.writeLog.length;
    const late = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
        notAfter: ctx.now() + 1_000,
      }),
    );
    await flushMicrotasks();
    ctx.advance(1_000);
    modbus.state.pendingConnect?.resolve();
    expect(await late).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    await flushMicrotasks();
    expect(modbus.state.writeLog).toHaveLength(writesBefore);

    await instance.stop();
  });

  it('shares one in-flight Modbus TCP connect between act() and the poll loop and classifies S-series settings owner-only', async () => {
    const { ctx, modbus, config, instance } = await startSSeries();
    await flushMicrotasks();

    // Verify S-series capabilities keep Nibe register titles (no nameKey) and owner-only settings.
    const dev = instance.devices()[0];
    if (!dev) throw new Error('expected device');
    for (const cap of dev.capabilities) {
      expect(cap.meta.nameKey).toBeUndefined();
      if (!cap.readOnly) {
        expect(['number', 'select']).toContain(cap.meta.haDomain);
        const cls = classifyCapability({
          kind: cap.kind,
          engine: 'native',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          entityDeviceClass: cap.meta.deviceClass ?? null,
          haDomain: cap.meta.haDomain ?? null,
          name: cap.name,
          readOnly: cap.readOnly,
        });
        expect(cls.seenWith).toBe('owner');
        expect(cls.actedWith).toBe('owner');
      }
    }

    const connectsBefore = modbus.state.connectCount;
    modbus.state.pauseNextConnect = true;
    // Peer closes the socket while health stays true (single disconnect triggers immediate reconnect).
    modbus.state.sockets.at(-1)?.closeFromPeer();
    ctx.advance(250);
    await flushMicrotasks();

    // Poll loop now has one connect in flight.
    expect(modbus.state.connectCount).toBe(connectsBefore + 1);
    expect(modbus.state.pendingConnect).not.toBeNull();

    // Call act() while that connect is still in flight: it MUST share the same connect, not open a second one.
    const actP = instance.act(
      actionRequest({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
      }),
    );
    await flushMicrotasks();
    expect(modbus.state.connectCount).toBe(connectsBefore + 1);

    modbus.state.pendingConnect?.resolve();
    expect(await actP).toEqual({ outcome: 'done', errorCode: null, detail: null });

    await instance.stop();
  });

  it('rejects non-IPv4 relay targets in configureConfig and surfaces external_controller + not_confirmed on live NibeGW', async () => {
    const ctx = fakeContext();
    const udp = createFakeUdpHarness({ wordSwapReply: 1 });
    const integration = createNibeIntegration({
      udpSocketFactory: udp.factory,
      requestTimeoutMs: 1_000,
      requestGapMs: 50,
    });
    const baseConfig: NibeConfig = {
      transport: 'nibegw',
      deviceKey: 'nibegw:192.0.2.20',
      name: 'Nibe F1145',
      model: 'F1145',
      host: '192.0.2.20',
      listenPort: 9999,
      readPort: 9999,
      writePort: 10000,
      readWordOrder: 'low_first',
      pollIntervalMs: 30_000,
      staleAfterMs: 90_000,
      relay: { targetHost: '10.100.0.10', targetPort: 9999, readOnly: true },
      registers: [
        {
          id: 40004,
          title: 'BT1 Outdoor Temperature',
          info: '',
          unit: '°C',
          size: 's16',
          factor: 10,
          rawMin: null,
          rawMax: null,
          rawDefault: null,
          writable: false,
          registerType: 'input',
        },
        {
          id: 47011,
          title: 'Heat Offset S1',
          info: '',
          unit: null,
          size: 's8',
          factor: 1,
          rawMin: -10,
          rawMax: 10,
          rawDefault: 0,
          writable: true,
          registerType: 'holding',
        },
      ],
    };

    // Hostname rejected by configureConfig; valid IPv4 accepted.
    expect(() =>
      integration.configureConfig?.(baseConfig, {
        kind: 'nibe_relay',
        relay: { targetHost: 'homeassistant.local', targetPort: 9999, readOnly: true },
      }),
    ).toThrow(/IPv4/);
    expect(
      integration.configureConfig?.(baseConfig, {
        kind: 'nibe_relay',
        relay: { targetHost: '10.100.0.15', targetPort: 9999, readOnly: true },
      }),
    ).toMatchObject({ relay: { targetHost: '10.100.0.15', targetPort: 9999, readOnly: true } });

    // Start live NibeGW instance with relay on: unsolicited 0x6A sets external_controller and prevents false write confirm.
    const inst = await integration.start(ctx, baseConfig, recordEvents());
    expect(inst.statusMeta?.()).toEqual({ relayStatus: { state: 'active' } });
    // Bring health up with a normal data push.
    const listenSock = udp.sockets[0];
    if (!listenSock) throw new Error('expected listen socket');
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x20, 0x00])),
      '192.0.2.20',
    );
    // Before any unsolicited alert, a foreign 0x6C whose read-back still shows the old value returns not_confirmed.
    const foreignAct = inst.act(
      actionRequest({
        deviceKey: baseConfig.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
      }),
    );
    await flushMicrotasks();
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '192.0.2.20',
    );
    await flushMicrotasks();
    // Read-back returns old value 0 instead of 2 -> not_confirmed.
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0xa3, 0xb7, 0x00, 0x00, 0x00, 0x00]),
      ),
      '192.0.2.20',
    );
    expect(await foreignAct).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    // Advance past write cooldown, then unsolicited 0x6A from gateway -> external_controller status on instance.
    ctx.advance(2_000);
    listenSock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([0x44, 0x9c, 0x20, 0x00, 0x00, 0x00]),
      ),
      '192.0.2.20',
    );
    expect(inst.statusMeta?.()).toEqual({ relayStatus: { state: 'external_controller' } });

    // Act returns not_confirmed (never done) if a bare 0x6C arrives while another controller is active.
    const actP = inst.act(
      actionRequest({
        deviceKey: baseConfig.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
      }),
    );
    await flushMicrotasks();
    listenSock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])),
      '192.0.2.20',
    );
    expect(await actP).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    await inst.stop();
  });
});
