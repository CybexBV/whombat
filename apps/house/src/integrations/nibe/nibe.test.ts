import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyCapability, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import { fakeContext, recordEvents } from '../testing.js';
import { createNibeIntegration, nibe } from './index.js';
import { buildModbusTcpFrame, ModbusError, type TcpConnector, type TcpSocketLike } from './modbus.js';
import {
  buildIncomingNibeGwFrame,
  NIBE_CMD_DATA,
  NIBE_CMD_PRODUCT_INFO,
  NIBE_CMD_READ_RESP,
  NIBE_CMD_WRITE_RESP,
  NIBE_MODBUS40_ADDR,
  type UdpSocketLike,
} from './nibegw.js';
import { NibeConfig } from './schema.js';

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
  'Degree minutes;Degree minutes;43005;DM;s16;10;-30000;3000;0;R/W',
  'BF1 Heat medium flow;Heat medium flow;40072;l/m;u16;10;0;0;0;R',
  'Int. el.add. power;Electrical addition;43084;kW;s16;100;0;0;0;R',
  'Current power;Total power;41778;W;u32;1;0;0;0;R',
  'Heat Offset S1;Heating curve offset;47011;;s8;1;-10;10;0;R/W',
  'Temporary Lux;Hot water boost (0=Off, 1=3 hours, 2=6 hours, 3=12 hours, 4=One time increase);48132;;u8;1;0;4;0;R/W',
  'Unbounded setting;No min max;49001;;u16;1;0;0;0;R/W',
].join('\n');

const S_SERIES_EXPORT = [
  'NIBE S1155 Modbus register export',
  'Title;Register type;Register;Division factor;Unit;Size of variable;Min value;Max value;Default value;Info',
  'Outdoor temperature (BT1);MODBUS_INPUT_REGISTER;1;10;°C;s16;0;0;0;Outdoor sensor',
  'Supply line (BT2);MODBUS_INPUT_REGISTER;5;10;°C;s16;0;0;0;Supply line',
  'Hot water top (BT7);MODBUS_INPUT_REGISTER;8;10;°C;s16;0;0;0;Hot water',
  'Current power;MODBUS_INPUT_REGISTER;2166;1;W;u32;0;0;0;Power',
  'Missing optional sensor;MODBUS_INPUT_REGISTER;999;10;°C;s16;0;0;0;Unsupported by firmware',
  'Heating offset climate system 1;MODBUS_HOLDING_REGISTER;30;1;;s8;-10;10;0;Curve offset',
  'Temporary Lux;MODBUS_HOLDING_REGISTER;225;1;;u8;0;4;0;0=Off, 1=3h, 2=6h, 3=12h, 4=One time increase',
  'Room temp setpoint S1;MODBUS_HOLDING_REGISTER;200;10;°C;s16;50;300;200;Scaled setting',
  'External power limit;MODBUS_HOLDING_REGISTER;6007;1;W;u32;0;15000;0;Power cap',
].join('\n');

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function createFakeUdpHarness(opts?: { bindError?: Error }) {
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
  product: string | null;
  inputs: Map<number, number>;
  holdings: Map<number, number>;
  exceptionRegs: Map<string, number>;
  dropNextWrite: boolean;
  timeoutNextWrite: boolean;
  readLog: { table: string; addr: number; at: number }[];
  writeLog: { fc: number; addr: number; values: number[] }[];
  sockets: { destroy(): void; closeFromPeer(): void; destroyed: boolean }[];
}

function createFakeModbusHarness(now: () => number) {
  const state: FakeModbusServerState = {
    connectError: null,
    product: 'NIBE S1155-12',
    inputs: new Map(),
    holdings: new Map(),
    exceptionRegs: new Map(),
    dropNextWrite: false,
    timeoutNextWrite: false,
    readLog: [],
    writeLog: [],
    sockets: [],
  };

  const connector: TcpConnector = async ({ timeoutMs, ctx }) => {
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
          if (state.timeoutNextWrite) {
            state.timeoutNextWrite = false;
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

describe('Nibe integration metadata and discovery', () => {
  it('registers cleanly in INTEGRATIONS with takeover sharing and valid text keys documented in TEXT.md', () => {
    expect(nibe.id).toBe('nibe');
    expect(nibe.sharing).toBe('takeover');
    expect(nibe.network.udpListen).toEqual([{ port: 9999 }]);
    expect(nibe.network.homePorts).toEqual(expect.arrayContaining([502, 9999, 10000, 10001]));
    expect(INTEGRATIONS.some((i) => i.id === 'nibe')).toBe(true);

    const textDoc = readFileSync(join(HERE, 'TEXT.md'), 'utf8');
    for (const key of nibe.textKeys) {
      expect(() => HouseTextKey.parse(key)).not.toThrow();
      expect(textDoc).toContain(`\`${key}\``);
    }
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
          // Duplicate announcement on second interface
          {
            name: 'nibegw-boiler',
            host: 'nibegw-boiler.local',
            addresses: ['192.0.2.20'],
            port: 6053,
            txt: { mac: 'aa:bb:cc:dd:ee:01', friendly_name: 'NibeGW Utility' },
          },
          // Unrelated ESPHome node must be ignored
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

describe('Nibe setup flow and refusals', () => {
  it('completes setup from a discovered NibeGW gateway and preselects key sensors and settings', async () => {
    const ctx = fakeContext();
    const udp = createFakeUdpHarness();
    const integration = createNibeIntegration({ udpSocketFactory: udp.factory, probeTimeoutMs: 2_000 });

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
    if (step1.kind !== 'step') return;
    expect(() => HouseSetupStep.parse(step1.step)).not.toThrow();

    const step2Promise = integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: {
        transport: 'nibegw',
        host: '192.0.2.20',
        name: 'Heat pump',
        port: 9999,
        readPort: 9999,
        writePort: 10000,
      },
    });
    await flushMicrotasks();
    // Simulate a 0x6D product info frame arriving from NibeGW during the probe.
    udp
      .latest()
      ?.emit(
        buildIncomingNibeGwFrame(
          NIBE_MODBUS40_ADDR,
          NIBE_CMD_PRODUCT_INFO,
          Uint8Array.from([0x00, 0x25, 0x10, ...Buffer.from('F1255-12\0', 'ascii')]),
        ),
      );
    const step2 = await step2Promise;
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step') return;
    expect(step2.step.kind).toBe('file');
    expect(() => HouseSetupStep.parse(step2.step)).not.toThrow();
    expect(udp.latest()?.closed).toBe(true);

    const step3 = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 'modbusmanager.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    expect(step3.kind).toBe('step');
    if (step3.kind !== 'step' || step3.step.kind !== 'choose') return;
    expect(() => HouseSetupStep.parse(step3.step)).not.toThrow();

    const preselected = step3.step.choices.filter((c) => c.chosen).map((c) => c.key);
    expect(preselected).toEqual(
      expect.arrayContaining([
        'reg:40004',
        'reg:40008',
        'reg:40012',
        'reg:40013',
        'reg:40033',
        'reg:43136',
        'reg:43005',
        'reg:40072',
        'reg:43084',
        'reg:41778',
        'reg:47011',
        'reg:48132',
      ]),
    );

    const done = await integration.continueSetup(ctx, step3.state, {
      kind: 'choose',
      keys: preselected,
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.uniqueKey).toBe('nibegw:aa:bb:cc:dd:ee:01');
    expect(done.title).toBe('Heat pump');
    expect(() => NibeConfig.parse(done.config)).not.toThrow();
    expect(done.config.transport).toBe('nibegw');
    expect(done.config.model).toBe('F1255-12');
    expect(done.config.registers).toHaveLength(preselected.length);
  });

  it('completes setup from a typed Modbus TCP address and handles every setup refusal', async () => {
    const ctx = fakeContext();
    const modbus = createFakeModbusHarness(() => ctx.now());
    const udpErr = createFakeUdpHarness({ bindError: new Error('EADDRINUSE') });
    const integration = createNibeIntegration({
      tcpConnector: modbus.connector,
      udpSocketFactory: udpErr.factory,
      probeTimeoutMs: 1_500,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '198.51.100.12' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;

    // 1. Invalid host -> refused
    const badHost = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: 'bad host / path' },
    });
    expect(badHost).toMatchObject({ kind: 'error', errorCode: 'refused' });

    // 2. Invalid port -> refused
    const badPort = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', port: 99999 },
    });
    expect(badPort).toMatchObject({ kind: 'error', errorCode: 'refused' });

    // 3. NibeGW UDP bind error -> refused
    const bindFail = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    expect(bindFail).toMatchObject({ kind: 'error', errorCode: 'refused', detail: 'EADDRINUSE' });

    // 4. NibeGW silent gateway -> timed_out
    const udpSilent = createFakeUdpHarness();
    const gwIntegration = createNibeIntegration({
      udpSocketFactory: udpSilent.factory,
      probeTimeoutMs: 1_500,
    });
    const gwTimeoutPromise = gwIntegration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20' },
    });
    await flushMicrotasks();
    ctx.advance(1_500);
    expect(await gwTimeoutPromise).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(udpSilent.latest()?.closed).toBe(true);

    // 5. Modbus TCP unreachable -> not_reached
    modbus.state.connectError = new ModbusError('unreachable', 'ECONNREFUSED');
    const unreach = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12' },
    });
    expect(unreach).toMatchObject({ kind: 'error', errorCode: 'not_reached', detail: 'ECONNREFUSED' });

    // 6. Modbus TCP timeout -> timed_out
    modbus.state.connectError = new ModbusError('timeout', 'Connect timed out');
    const modTimeoutPromise = integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12' },
    });
    ctx.advance(1_500);
    expect(await modTimeoutPromise).toMatchObject({ kind: 'error', errorCode: 'timed_out' });

    // 7. Reachable Modbus TCP -> file step -> bad CSV -> valid CSV -> empty choose -> valid choose
    modbus.state.connectError = null;
    const step2 = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', port: 502, unitId: 1 },
    });
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step') return;

    const badFile = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 'broken.csv',
      contentBase64: Buffer.from('not a nibe export', 'utf8').toString('base64'),
    });
    expect(badFile).toMatchObject({ kind: 'error', errorCode: 'bad_file' });

    const step3 = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 's1155.csv',
      contentBase64: Buffer.from(S_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    expect(step3.kind).toBe('step');
    if (step3.kind !== 'step' || step3.step.kind !== 'choose') return;

    const emptyChoice = await integration.continueSetup(ctx, step3.state, { kind: 'choose', keys: [] });
    expect(emptyChoice).toMatchObject({ kind: 'error', errorCode: 'refused' });

    const done = await integration.continueSetup(ctx, step3.state, {
      kind: 'choose',
      keys: step3.step.choices.map((c) => c.key),
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.config.transport).toBe('modbus_tcp');
    expect(done.config.model).toBe('NIBE S1155-12');
    expect(done.uniqueKey).toBe('modbus:198.51.100.12:502:1');
  });
});

describe('NibeGW live instance (push, active poll, owner settings, health, stop)', () => {
  async function startFSeries() {
    const ctx = fakeContext();
    const udp = createFakeUdpHarness();
    const events = recordEvents();
    const integration = createNibeIntegration({
      udpSocketFactory: udp.factory,
      requestTimeoutMs: 2_000,
      requestGapMs: 200,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '192.0.2.20' });
    if (step1.kind !== 'step') throw new Error('expected step1');
    const step2P = integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'nibegw', host: '192.0.2.20', readPort: 9999, writePort: 10000 },
    });
    await flushMicrotasks();
    udp
      .latest()
      ?.emit(
        buildIncomingNibeGwFrame(
          NIBE_MODBUS40_ADDR,
          NIBE_CMD_DATA,
          Uint8Array.from([0x44, 0x9c, 0x20, 0x00]),
        ),
      );
    const step2 = await step2P;
    if (step2.kind !== 'step') throw new Error('expected step2');
    const step3 = await integration.continueSetup(ctx, step2.state, {
      kind: 'file',
      name: 'f1255.csv',
      contentBase64: Buffer.from(F_SERIES_EXPORT, 'utf8').toString('base64'),
    });
    if (step3.kind !== 'step' || step3.step.kind !== 'choose') throw new Error('expected step3');
    const done = await integration.continueSetup(ctx, step3.state, {
      kind: 'choose',
      keys: step3.step.choices.map((c) => c.key),
    });
    if (done.kind !== 'done' || done.config.transport !== 'nibegw') throw new Error('expected done');

    const instance = await integration.start(ctx, done.config, events);
    return { ctx, udp, events, config: done.config, instance };
  }

  it('maps sensors with matter cap of 4 and writable registers strictly as owner settings', async () => {
    const { instance } = await startFSeries();
    const devices = instance.devices();
    expect(devices).toHaveLength(1);
    const dev = devices[0];
    if (!dev) throw new Error('expected device');
    expect(dev.manufacturer).toBe('NIBE');
    expect(dev.model).toBe('F1255-12');

    const matterCaps = dev.capabilities.filter((c) => c.meta.matter === true);
    expect(matterCaps).toHaveLength(4);
    expect(matterCaps.every((c) => c.readOnly)).toBe(true);

    // Every writable capability must be classified as owner-only, never everyday or door.
    const writableCaps = dev.capabilities.filter((c) => !c.readOnly);
    expect(writableCaps.map((c) => c.key)).toEqual(
      expect.arrayContaining(['reg:43005', 'reg:47011', 'reg:48132']),
    );
    // Unbounded writable register 49001 must have been downgraded to read-only sensor.
    expect(dev.capabilities.find((c) => c.key === 'reg:49001')?.readOnly).toBe(true);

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
      expect(cls.needsClass).toBe(false);
    }

    await instance.stop();
  });

  it('updates state from 0x68 push frames (including 32-bit pairs and -32768 sentinel) and polls unpushed registers', async () => {
    const { ctx, udp, events, config, instance } = await startFSeries();
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');

    // Push BT1 (-5.2 °C = -52 = 0xFFCC), BT50 (-32768 = 0x8000 disconnected), and 32-bit Current power 41778 (67000 W = 0x0001_05B8).
    const payload = new Uint8Array(16);
    const dv = new DataView(payload.buffer);
    dv.setUint16(0, 40004, true);
    dv.setInt16(2, -52, true);
    dv.setUint16(4, 40033, true);
    dv.setInt16(6, -32_768, true);
    dv.setUint16(8, 41778, true);
    dv.setUint16(10, 0x05b8, true);
    dv.setUint16(12, 41779, true);
    dv.setUint16(14, 0x0001, true);

    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, payload));

    expect(events.healths).toEqual([true]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')).toMatchObject({
      available: true,
      stale: false,
      value: -5.2,
      temperature: -5.2,
      unit: '°C',
    });
    expect(instance.stateOf(config.deviceKey, 'reg:40033')).toMatchObject({
      available: false,
      value: null,
      temperature: null,
    });
    expect(instance.stateOf(config.deviceKey, 'reg:41778')).toMatchObject({
      available: true,
      value: 67_000,
      powerW: 67_000,
      direction: 'import',
      unit: 'W',
    });

    // Advance to active poll interval: unpushed register 40008 should be requested via 0x69.
    ctx.advance(config.pollIntervalMs);
    await flushMicrotasks();
    expect(sock.sent.length).toBeGreaterThanOrEqual(1);
    const firstReq = sock.sent[0];
    if (!firstReq) throw new Error('expected read request');
    expect(firstReq.port).toBe(9999);
    const requestedId = (firstReq.data[3] ?? 0) | ((firstReq.data[4] ?? 0) << 8);
    // Reply with 36.5 °C (raw 365 = 0x016D)
    sock.emit(
      buildIncomingNibeGwFrame(
        NIBE_MODBUS40_ADDR,
        NIBE_CMD_READ_RESP,
        Uint8Array.from([requestedId & 0xff, (requestedId >>> 8) & 0xff, 0x6d, 0x01, 0x00, 0x00]),
      ),
    );
    await flushMicrotasks();
    expect(instance.stateOf(config.deviceKey, `reg:${requestedId}`)?.value).toBe(36.5);

    await instance.stop();
  });

  it('executes owner setting writes within bounds and refuses out-of-range, read-only, rejected and timed-out writes', async () => {
    const { ctx, udp, config, instance } = await startFSeries();
    const sock = udp.latest();
    if (!sock) throw new Error('expected udp socket');
    // Mark pump online with an incoming frame.
    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x20, 0x00])),
    );

    // Out of range (below -10 and above +10): refused before sending anything!
    const sentBefore = sock.sent.length;
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 11 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: -11 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(sock.sent.length).toBe(sentBefore);

    // Read-only sensor -> read_only
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:40004',
        kind: 'sensor',
        action: { kind: 'set_value', value: 10 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    // Unknown select option -> unsupported; unknown capability -> no_entity
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:48132',
        kind: 'button',
        action: { kind: 'set_value', value: 'Turbo 99h' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:12345',
        kind: 'button',
        action: { kind: 'set_value', value: 1 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

    // Valid number setting write (-2 on Heat Offset S1) -> done
    const offsetP = instance.act({
      deviceKey: config.deviceKey,
      capabilityKey: 'reg:47011',
      kind: 'button',
      action: { kind: 'set_value', value: -2 },
    });
    await flushMicrotasks();
    expect(sock.sent.at(-1)?.port).toBe(10000);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])));
    expect(await offsetP).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(instance.stateOf(config.deviceKey, 'reg:47011')?.value).toBe(-2);

    // Valid select setting write ('3 hours' on Temporary Lux -> raw 1) -> done
    const luxP = instance.act({
      deviceKey: config.deviceKey,
      capabilityKey: 'reg:48132',
      kind: 'button',
      action: { kind: 'set_value', value: '3 hours' },
    });
    await flushMicrotasks();
    expect(sock.sent.at(-1)?.data[5]).toBe(1);
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x01])));
    expect(await luxP).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(instance.stateOf(config.deviceKey, 'reg:48132')?.value).toBe('3 hours');

    // Pump rejects write (0x6C 0x00) -> failed / refused
    const rejP = instance.act({
      deviceKey: config.deviceKey,
      capabilityKey: 'reg:47011',
      kind: 'button',
      action: { kind: 'set_value', value: 3 },
    });
    await flushMicrotasks();
    sock.emit(buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_WRITE_RESP, Uint8Array.from([0x00])));
    expect(await rejP).toMatchObject({ outcome: 'failed', errorCode: 'refused' });

    // Write times out -> not_confirmed (never resent)
    const toP = instance.act({
      deviceKey: config.deviceKey,
      capabilityKey: 'reg:47011',
      kind: 'button',
      action: { kind: 'set_value', value: 1 },
    });
    await flushMicrotasks();
    ctx.advance(2_000);
    expect(await toP).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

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

    // Silence for staleAfterMs -> health(false), state stale, actions refused with not_answering
    ctx.advance(config.staleAfterMs);
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')?.stale).toBe(true);
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:47011',
        kind: 'button',
        action: { kind: 'set_value', value: 0 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });

    // Gateway sends again -> health(true), stale clears
    sock.emit(
      buildIncomingNibeGwFrame(NIBE_MODBUS40_ADDR, NIBE_CMD_DATA, Uint8Array.from([0x44, 0x9c, 0x6e, 0x00])),
    );
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf(config.deviceKey, 'reg:40004')?.stale).toBe(false);

    // Abort stops timers and closes socket
    ctx.abort();
    await flushMicrotasks();
    expect(sock.closed).toBe(true);
  });
});

describe('Modbus TCP live instance (paced poll, single-register fault tolerance, actions, reconnect backoff)', () => {
  async function startSSeries() {
    const ctx = fakeContext();
    const modbus = createFakeModbusHarness(() => ctx.now());
    // Seed readings: BT1=8.5°C (85), BT2=34.0°C (340), BT7=51.5°C (515), Power=2400W (u32: high=0, low=2400)
    modbus.state.inputs.set(1, 85);
    modbus.state.inputs.set(5, 340);
    modbus.state.inputs.set(8, 515);
    modbus.state.inputs.set(2166, 0);
    modbus.state.inputs.set(2167, 2400);
    // Register 999 returns Modbus exception 2 (Illegal Data Address)
    modbus.state.exceptionRegs.set('input:999', 2);
    modbus.state.holdings.set(30, 0);
    modbus.state.holdings.set(225, 0);
    modbus.state.holdings.set(6007, 0);
    modbus.state.holdings.set(6008, 6000);

    const events = recordEvents();
    const integration = createNibeIntegration({
      tcpConnector: modbus.connector,
      requestTimeoutMs: 2_000,
      reconnectBaseMs: 2_000,
      reconnectMaxMs: 16_000,
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: '198.51.100.12' });
    if (step1.kind !== 'step') throw new Error('step1');
    const step2 = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { transport: 'modbus_tcp', host: '198.51.100.12', port: 502, unitId: 1 },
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
    if (done.kind !== 'done') throw new Error('done');

    const instance = await integration.start(ctx, done.config, events);
    return { ctx, modbus, events, config: done.config, instance };
  }

  it('paces Modbus TCP reads to a few registers per second and survives a bad register exception', async () => {
    const { ctx, modbus, events, config, instance } = await startSSeries();
    await flushMicrotasks();
    // Only the first register was read before registerDelayMs elapsed.
    expect(modbus.state.readLog).toHaveLength(1);

    // Step through the remaining 8 registers at registerDelayMs (250 ms = 4 req/s max).
    for (let i = 0; i < 8; i++) {
      ctx.advance(250);
      await flushMicrotasks();
    }
    expect(modbus.state.readLog).toHaveLength(9);
    // Verify consecutive reads were spaced by at least 250 ms.
    for (let i = 1; i < modbus.state.readLog.length; i++) {
      expect(
        (modbus.state.readLog[i]?.at ?? 0) - (modbus.state.readLog[i - 1]?.at ?? 0),
      ).toBeGreaterThanOrEqual(250);
    }

    expect(events.healths).toEqual([true]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')).toMatchObject({
      available: true,
      value: 8.5,
      temperature: 8.5,
    });
    expect(instance.stateOf(config.deviceKey, 'reg:input:2166')).toMatchObject({
      available: true,
      value: 2400,
      powerW: 2400,
    });
    // Register 999 threw exception 2: marked unavailable without stopping poll or dropping health.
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

  it('writes 16-bit (FC06) and 32-bit (FC16) owner settings and reports exception and drop error codes', async () => {
    const { ctx, modbus, config, instance } = await startSSeries();
    await flushMicrotasks();

    // 16-bit FC06 write for heating offset (-3 -> 0xFFFD)
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: -3 },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 6, addr: 30, values: [0xfffd] });

    // Select write ('6h' -> raw 2)
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:225',
        kind: 'button',
        action: { kind: 'set_value', value: '6h' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(instance.stateOf(config.deviceKey, 'reg:holding:225')?.value).toBe('6h');

    // 32-bit FC16 write (External power limit = 9000 W)
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:6007',
        kind: 'button',
        action: { kind: 'set_value', value: 9000 },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 16, addr: 6007, values: [0, 9000] });

    // Scaled factor=10 setting write (Room temp setpoint S1: 5.0–30.0 °C -> 21.5 °C = raw 215)
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:200',
        kind: 'button',
        action: { kind: 'set_value', value: 21.5 },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(modbus.state.writeLog.at(-1)).toEqual({ fc: 6, addr: 200, values: [215] });
    expect(instance.stateOf(config.deviceKey, 'reg:holding:200')?.value).toBe(21.5);
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:200',
        kind: 'button',
        action: { kind: 'set_value', value: 30.1 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

    // Out-of-range write (> 15000 W) rejected locally without touching the pump
    const writesBefore = modbus.state.writeLog.length;
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:6007',
        kind: 'button',
        action: { kind: 'set_value', value: 20_000 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(modbus.state.writeLog.length).toBe(writesBefore);

    // Pump exception 3 -> out_of_range; exception 4 -> refused
    modbus.state.exceptionRegs.set('write:30', 3);
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
    modbus.state.exceptionRegs.set('write:30', 4);
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: 2 },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
    modbus.state.exceptionRegs.delete('write:30');

    // Connection drop mid-write -> not_confirmed
    modbus.state.dropNextWrite = true;
    expect(
      await instance.act({
        deviceKey: config.deviceKey,
        capabilityKey: 'reg:holding:30',
        kind: 'button',
        action: { kind: 'set_value', value: 1 },
      }),
    ).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

    ctx.abort();
    await flushMicrotasks();
    expect(modbus.state.sockets.every((s) => s.destroyed)).toBe(true);
  });

  it('reports health(false) on outage, reconnects with exponential backoff, and recovers', async () => {
    const { ctx, modbus, events, config, instance } = await startSSeries();
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);

    // Simulate outage: peer closes socket and subsequent connects fail temporarily.
    modbus.state.connectError = new ModbusError('unreachable', 'EHOSTUNREACH');
    modbus.state.sockets.at(-1)?.closeFromPeer();
    ctx.advance(250);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')?.stale).toBe(true);

    // First backoff attempt at +2s still fails, next is +4s.
    ctx.advance(2_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    // Pump comes back before the +4s retry.
    modbus.state.connectError = null;
    ctx.advance(4_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf(config.deviceKey, 'reg:input:1')?.stale).toBe(false);

    await instance.stop();
    expect(modbus.state.sockets.every((s) => s.destroyed)).toBe(true);
  });
});
