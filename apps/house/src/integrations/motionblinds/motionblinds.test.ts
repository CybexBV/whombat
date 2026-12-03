import { HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import { fakeContext, recordEvents } from '../testing.js';
import { MotionBlindsClient, MotionCancelledError } from './client.js';
import {
  FakeMotionGateway,
  FakeUdpTransport,
  flushMicrotasks,
  settleWithFakeClock,
} from './fake-transport.js';
import { createMotionBlindsIntegration, motionblinds } from './index.js';
import { CAP_BATTERY, CAP_COVER, CAP_COVER_BOTTOM, CAP_COVER_TOP, CAP_SIGNAL } from './mapping.js';
import {
  BLIND_TYPE,
  computeAccessToken,
  MOTION_DEVICE_TYPE,
  MOTION_OPERATION,
  MOTIONBLINDS_COMMAND_PORT,
  MOTIONBLINDS_MULTICAST_GROUP,
  MOTIONBLINDS_MULTICAST_PORT,
  VOLTAGE_MODE,
  WIRELESS_MODE,
} from './protocol.js';
import { type MotionBlindsConfig, MotionBlindsConfigSchema } from './setup.js';

const KEY_A = '12ab345c-d67e-8f';
const TOKEN_1 = '37412C478E0FBEAB';
const TOKEN_2 = '9A1B2C3D4E5F6071';

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label} to be defined`);
  return value;
}

function buildSampleGateway(host = '192.0.2.50', mac = '02005e000010'): FakeMotionGateway {
  return new FakeMotionGateway({
    host,
    mac,
    key: KEY_A,
    token: TOKEN_1,
    blinds: [
      {
        mac: `${mac}0001`,
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: {
          type: BLIND_TYPE.RollerBlind,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 30, // Whombat 70 open
          currentAngle: 0,
          voltageMode: VOLTAGE_MODE.DC,
          batteryLevel: 1205, // 75%
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -62,
        },
      },
      {
        mac: `${mac}0002`,
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: {
          type: BLIND_TYPE.VenetianBlind,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 100, // Whombat 0 closed
          currentAngle: 45, // Whombat 75% tilt (100 - 45*100/180)
          voltageMode: VOLTAGE_MODE.DC,
          batteryLevel: 840, // 100%
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -58,
        },
      },
      {
        mac: `${mac}0003`,
        deviceType: MOTION_DEVICE_TYPE.TdbuBlindRf,
        data: {
          type: BLIND_TYPE.TopDownBottomUp,
          operation_T: MOTION_OPERATION.Stop,
          operation_B: MOTION_OPERATION.Stop,
          currentPosition_T: 20, // Whombat 80
          currentPosition_B: 80, // Whombat 20
          voltageMode_T: VOLTAGE_MODE.DC,
          voltageMode_B: VOLTAGE_MODE.DC,
          batteryLevel_T: 1260,
          batteryLevel_B: 1150,
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -66,
        },
      },
      {
        mac: `${mac}0004`,
        deviceType: MOTION_DEVICE_TYPE.DoubleRollerRf,
        data: {
          type: BLIND_TYPE.DoubleRoller,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 10, // Whombat 90 open
          currentAngle: 45, // 90° max => Whombat 50% tilt
          voltageMode: VOLTAGE_MODE.DC,
          batteryLevel: 1260,
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -60,
        },
      },
      {
        mac: `${mac}0005`,
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: {
          type: BLIND_TYPE.Curtain,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 0, // Whombat 100 open
          currentAngle: 180,
          voltageMode: VOLTAGE_MODE.AC,
          batteryLevel: 0,
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -51,
        },
      },
      {
        mac: `${mac}0006`,
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: {
          type: BLIND_TYPE.RollerGate,
          operation: MOTION_OPERATION.Stop,
          currentPosition: 100, // Whombat 0 closed
          voltageMode: VOLTAGE_MODE.AC,
          batteryLevel: 23000, // 230V mains
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -55,
        },
      },
      {
        mac: `${mac}0007`,
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: {
          type: BLIND_TYPE.Switch,
          operation: MOTION_OPERATION.CloseDown,
          currentPosition: 100, // Whombat 0 closed shutter cover
          voltageMode: VOLTAGE_MODE.AC,
          batteryLevel: 0,
          wirelessMode: WIRELESS_MODE.BiDirectional,
          RSSI: -53,
        },
      },
    ],
  });
}

function makeConfig(overrides: Partial<MotionBlindsConfig> = {}): MotionBlindsConfig {
  return {
    host: '192.0.2.50',
    port: MOTIONBLINDS_COMMAND_PORT,
    mac: '02005e000010',
    deviceType: MOTION_DEVICE_TYPE.WifiBridgeLegacy,
    key: KEY_A,
    name: 'Motion Blinds (0010)',
    ...overrides,
  };
}

describe('motionblinds integration definition', () => {
  it('declares expected id, sharing, network needs, valid textKeys, and configSchema', () => {
    expect(motionblinds.id).toBe('motionblinds');
    expect(motionblinds.sharing).toBe('shared');
    expect(motionblinds.network).toEqual({
      udpListen: [{ port: MOTIONBLINDS_MULTICAST_PORT, multicast: MOTIONBLINDS_MULTICAST_GROUP }],
      homePorts: [MOTIONBLINDS_COMMAND_PORT],
    });
    expect(INTEGRATIONS.some((i) => i.id === 'motionblinds')).toBe(true);

    for (const key of motionblinds.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
    }

    expect(MotionBlindsConfigSchema.safeParse(makeConfig()).success).toBe(true);
    expect(MotionBlindsConfigSchema.safeParse(makeConfig({ key: 'short' })).success).toBe(false);
  });
});

describe('motionblinds discovery', () => {
  it('sends multicast GetDeviceList from declared port 32101, discovers Heartbeats too, and deduplicates by MAC', async () => {
    const transport = new FakeUdpTransport();
    const gw1 = buildSampleGateway('192.0.2.50', '02005e000010');
    const gw2 = new FakeMotionGateway({
      host: '198.51.100.20',
      mac: '02005e000020',
      deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
      key: KEY_A,
      token: TOKEN_2,
      includeSelfInList: false,
      blinds: [
        {
          mac: '02005e000020',
          deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
          data: { type: BLIND_TYPE.Curtain, currentPosition: 0, wirelessMode: 1 },
        },
      ],
    });
    // Gateway 3 drops GetDeviceList but announces itself via a multicast Heartbeat on 32101.
    const gw3 = new FakeMotionGateway({
      host: '192.0.2.88',
      mac: '02005e000030',
      deviceType: MOTION_DEVICE_TYPE.WifiBridge,
      key: KEY_A,
      token: TOKEN_2,
      blinds: [],
    });
    gw3.dropDeviceList = true;
    transport.addGateway(gw1);
    transport.addGateway(gw2);
    transport.addGateway(gw3);

    const integ = createMotionBlindsIntegration({
      transport,
      discoveryWaitMs: 1000,
      discoveryRepeatMs: 400,
    });
    const ctx = fakeContext();

    const promise = must(integ.discover)(ctx);
    await flushMicrotasks();
    // Push Heartbeats for gw1 (duplicate of GetDeviceListAck) and gw3 (Heartbeat-only discovery) on 32101.
    transport.pushMulticast(gw1.makeHeartbeat(), gw1.host);
    transport.pushMulticast(gw3.makeHeartbeat(), gw3.host);
    ctx.advance(1000);
    const found = await promise;

    expect(found).toEqual([
      {
        integration: 'motionblinds',
        key: '02005e000010',
        name: 'Motion Blinds (0010)',
        model: 'Wi-Fi Bridge',
        host: '192.0.2.50',
        port: 32100,
        alreadySetUp: false,
      },
      {
        integration: 'motionblinds',
        key: '02005e000020',
        name: 'Wi-Fi Curtain Motor (0020)',
        model: 'Wi-Fi Curtain Motor',
        host: '198.51.100.20',
        port: 32100,
        alreadySetUp: false,
      },
      {
        integration: 'motionblinds',
        key: '02005e000030',
        name: 'Motion Blinds (0030)',
        model: 'Wi-Fi Bridge',
        host: '192.0.2.88',
        port: 32100,
        alreadySetUp: false,
      },
    ]);

    // Discovery must open port 32101 (never an undeclared ephemeral port) so unicast replies pass the firewall.
    const discoveryProbes = transport.sent.filter((s) => s.address === MOTIONBLINDS_MULTICAST_GROUP);
    expect(discoveryProbes).toHaveLength(2);
    expect(discoveryProbes.every((p) => p.fromPort === MOTIONBLINDS_MULTICAST_PORT)).toBe(true);
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
  });

  it('closes the 32101 discovery socket immediately when ctx.signal aborts', async () => {
    const transport = new FakeUdpTransport();
    const integ = createMotionBlindsIntegration({
      transport,
      discoveryWaitMs: 5000,
      discoveryRepeatMs: 1000,
    });
    const ctx = fakeContext();
    const promise = must(integ.discover)(ctx);
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(1);
    ctx.abort();
    const found = await promise;
    expect(found).toEqual([]);
    expect(transport.openMulticastSockets.size).toBe(0);
  });
});

describe('motionblinds setup', () => {
  it('sets up from a discovered gateway using a secret key field and non-moving StatusQuery', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();

    const step1 = await integ.beginSetup(ctx, {
      found: {
        integration: 'motionblinds',
        key: '02005e000010',
        name: 'Motion Blinds (0010)',
        model: 'Wi-Fi Bridge',
        host: '192.0.2.50',
        port: 32100,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step).toEqual({
      kind: 'form',
      stepKey: 'motionblinds.enter_key',
      fields: [
        {
          key: 'key',
          kind: 'secret',
          labelKey: 'motionblinds.field.key',
          hintKey: 'motionblinds.field.key_hint',
          optional: false,
        },
      ],
    });

    const done = await integ.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { key: `  ${KEY_A}  ` },
    });
    expect(done).toEqual({
      kind: 'done',
      config: makeConfig(),
      title: 'Motion Blinds (0010)',
      uniqueKey: '02005e000010',
    });

    const writes = gw.received.filter((m) => m.msgType === 'WriteDevice');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.data).toEqual({ operation: MOTION_OPERATION.StatusQuery });
    expect(transport.openClientSockets.size).toBe(0);
  });

  it('sends standard operation: 5 (not operation_T) during setup when a Double Roller (10000002) is the first blind', async () => {
    const transport = new FakeUdpTransport();
    const gw = new FakeMotionGateway({
      host: '192.0.2.55',
      mac: '02005e000055',
      key: KEY_A,
      token: TOKEN_1,
      blinds: [
        {
          mac: '02005e0000550001',
          deviceType: MOTION_DEVICE_TYPE.DoubleRollerRf,
          data: {
            type: BLIND_TYPE.DoubleRoller,
            operation: MOTION_OPERATION.Stop,
            currentPosition: 0,
            currentAngle: 90,
            wirelessMode: WIRELESS_MODE.BiDirectional,
          },
        },
      ],
    });
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();
    const step = await integ.beginSetup(ctx, { found: null, host: '192.0.2.55' });
    expect(step.kind).toBe('step');
    if (step.kind !== 'step') return;

    const done = await integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: KEY_A } });
    expect(done.kind).toBe('done');
    const write = gw.received.find((m) => m.msgType === 'WriteDevice');
    expect(write?.data).toEqual({ operation: MOTION_OPERATION.StatusQuery });
  });

  it('sets up from a typed host (with port) and from a blank manual connect form', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway('198.51.100.12', '02005e0000aa');
    transport.addGateway(gw);
    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();

    const typed = await integ.beginSetup(ctx, { found: null, host: '198.51.100.12:32100' });
    expect(typed.kind).toBe('step');
    if (typed.kind === 'step') {
      const done = await integ.continueSetup(ctx, typed.state, { kind: 'form', values: { key: KEY_A } });
      expect(done.kind).toBe('done');
      if (done.kind === 'done') {
        expect(done.uniqueKey).toBe('02005e0000aa');
        expect((done.config as MotionBlindsConfig).host).toBe('198.51.100.12');
      }
    }

    const manual = await integ.beginSetup(ctx, { found: null, host: null });
    expect(manual.kind).toBe('step');
    if (manual.kind !== 'step') return;
    expect(manual.step.kind).toBe('form');
    if (manual.step.kind === 'form') {
      expect(manual.step.stepKey).toBe('motionblinds.connect');
      expect(manual.step.fields.map((f) => f.key)).toEqual(['host', 'key']);
    }
    const done2 = await integ.continueSetup(ctx, manual.state, {
      kind: 'form',
      values: { host: '198.51.100.12', key: KEY_A },
    });
    expect(done2.kind).toBe('done');
    expect(transport.openClientSockets.size).toBe(0);
  });

  it('returns every documented refusal code cleanly without leaking sockets', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    transport.addGateway(gw);
    const integ = createMotionBlindsIntegration({
      transport,
      setupTiming: { requestTimeoutMs: 500, readRetryDelayMs: 100 },
    });
    const ctx = fakeContext();

    const step = await integ.beginSetup(ctx, { found: null, host: '192.0.2.50' });
    expect(step.kind).toBe('step');
    if (step.kind !== 'step') return;

    const badLen = await integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: 'short' } });
    expect(badLen).toMatchObject({ kind: 'error', errorCode: 'wrong_code', detail: null });

    const wrongKey = await integ.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { key: '00000000-0000-00' },
    });
    expect(wrongKey).toMatchObject({
      kind: 'error',
      errorCode: 'wrong_code',
      detail: 'AccessToken error',
    });

    gw.refuseAllWritesWith = 'Bridge busy';
    const refused = await integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: KEY_A } });
    expect(refused).toMatchObject({ kind: 'error', errorCode: 'refused', detail: 'Bridge busy' });
    gw.refuseAllWritesWith = null;

    const manual = await integ.beginSetup(ctx, { found: null, host: null });
    expect(manual.kind).toBe('step');
    if (manual.kind === 'step') {
      const noHost = await integ.continueSetup(ctx, manual.state, {
        kind: 'form',
        values: { host: '   ', key: KEY_A },
      });
      expect(noHost).toMatchObject({ kind: 'error', errorCode: 'not_found' });
    }

    gw.sendError = new Error('send EHOSTUNREACH 192.0.2.50');
    const unreach = await integ.beginSetup(ctx, { found: null, host: '192.0.2.50' });
    expect(unreach).toMatchObject({
      kind: 'error',
      errorCode: 'not_reached',
      detail: 'send EHOSTUNREACH 192.0.2.50',
    });
    gw.sendError = null;

    gw.online = false;
    const timedOut = await settleWithFakeClock(
      (ms) => ctx.advance(ms),
      integ.beginSetup(ctx, { found: null, host: '192.0.2.50' }),
    );
    expect(timedOut).toMatchObject({ kind: 'error', errorCode: 'timed_out' });
    expect(transport.openClientSockets.size).toBe(0);
  });

  it('handles an empty bridge with zero paired motors during setup', async () => {
    const transport = new FakeUdpTransport();
    const emptyGw = new FakeMotionGateway({
      host: '192.0.2.60',
      mac: '02005e000060',
      key: KEY_A,
      token: TOKEN_1,
      blinds: [],
    });
    emptyGw.ignoreBridgeWrites = true;
    transport.addGateway(emptyGw);

    const integ = createMotionBlindsIntegration({
      transport,
      setupTiming: { requestTimeoutMs: 200, readRetryDelayMs: 50 },
    });
    const ctx = fakeContext();
    const step = await integ.beginSetup(ctx, { found: null, host: '192.0.2.60' });
    expect(step.kind).toBe('step');
    if (step.kind !== 'step') return;

    const done = await settleWithFakeClock(
      (ms) => ctx.advance(ms),
      integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: KEY_A } }),
    );
    expect(done.kind).toBe('done');

    emptyGw.ignoreBridgeWrites = false;
    const bad = await integ.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { key: '00000000-0000-00' },
    });
    expect(bad).toMatchObject({ kind: 'error', errorCode: 'wrong_code', detail: 'AccessToken error' });
    expect(transport.openClientSockets.size).toBe(0);
  });
});

describe('motionblinds running instance', () => {
  it('merges a large split GetDeviceList across multiple delayed ~1 KB packets without dropping blinds', async () => {
    const transport = new FakeUdpTransport();
    const ctx = fakeContext();
    const mac = '02005e000010';
    // 20 blinds + bridge entry split at 17 entries per packet (~1010 bytes packet 1, ~360 bytes packet 2 delayed 50 ms).
    const blinds = Array.from({ length: 20 }, (_, i) => ({
      mac: `${mac}${String(i + 1).padStart(4, '0')}`,
      deviceType: MOTION_DEVICE_TYPE.BlindRf,
      data: {
        type: BLIND_TYPE.RollerBlind,
        operation: MOTION_OPERATION.Stop,
        currentPosition: i * 5,
        wirelessMode: WIRELESS_MODE.BiDirectional,
        RSSI: -60,
      },
    }));
    const gw = new FakeMotionGateway({
      host: '192.0.2.50',
      mac,
      key: KEY_A,
      token: TOKEN_1,
      blinds,
      maxEntriesPerListPacket: 17,
    });
    transport.addGateway(gw);

    // Delay the second GetDeviceListAck chunk by 50 ms to verify the 200 ms gap window keeps collecting.
    transport.customResponder = (req, deliver) => {
      if (req.parsed?.msgType !== 'GetDeviceList') return undefined;
      const chunks = gw.handleRequest(req.parsed);
      expect(chunks).toHaveLength(2);
      const firstPayload = JSON.stringify(chunks[0]);
      const secondPayload = JSON.stringify(chunks[1]);
      expect(Buffer.byteLength(firstPayload, 'utf8')).toBeGreaterThanOrEqual(900);
      deliver({ payload: firstPayload, address: gw.host, port: gw.port });
      ctx.setTimeout(() => {
        deliver({ payload: secondPayload, address: gw.host, port: gw.port });
      }, 50);
      return [];
    };

    const integ = createMotionBlindsIntegration({
      transport,
      instance: { splitGapMs: 200 },
    });
    const events = recordEvents();

    const inst = await settleWithFakeClock((ms) => ctx.advance(ms), integ.start(ctx, makeConfig(), events));
    expect(inst.devices()).toHaveLength(20);
    expect(inst.stateOf(`${mac}0001`, CAP_COVER)?.position).toBe(100);
    expect(inst.stateOf(`${mac}0020`, CAP_COVER)?.position).toBe(5);

    await inst.stop();
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
  });

  it('syncs all blind types, keeps an unread roller gate at deviceClass null until read, and applies multicast push', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    // Make the roller gate fail ReadDevice on startup: it must stay deviceClass null (owner-only), never 'blind'.
    must(gw.blinds.get('02005e0000100006')).dropReads = true;
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 200,
        readRetryDelayMs: 50,
        postCommandReadDelayMs: 500,
        healthCheckIntervalMs: 5000,
        heartbeatTimeoutMs: 15000,
        slowPollIntervalMs: 60000,
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();

    const inst = await settleWithFakeClock((ms) => ctx.advance(ms), integ.start(ctx, makeConfig(), events));

    expect(events.healths).toEqual([true]);
    expect(transport.multicastOpens[0]?.opts?.gatewayHost).toBe('192.0.2.50');
    expect(inst.devices()).toHaveLength(7);

    expect(inst.stateOf('02005e0000100001', CAP_COVER)).toMatchObject({
      available: true,
      position: 70,
      coverState: 'open',
    });
    expect(inst.stateOf('02005e0000100001', CAP_BATTERY)?.value).toBe(75);
    expect(inst.stateOf('02005e0000100001', CAP_SIGNAL)?.value).toBe(-62);
    expect(inst.stateOf('02005e0000100002', CAP_COVER)).toMatchObject({
      position: 0,
      tilt: 75,
      coverState: 'closed',
    });
    expect(inst.stateOf('02005e0000100003', CAP_COVER_TOP)?.position).toBe(80);
    expect(inst.stateOf('02005e0000100003', CAP_COVER_BOTTOM)?.position).toBe(20);
    expect(inst.stateOf('02005e0000100004', CAP_COVER)).toMatchObject({
      position: 90,
      tilt: 50,
      coverState: 'open',
    });
    // Switch (43) maps as shutter cover to keep its kind when moving off HA bridge.
    const switchDev = must(inst.devices().find((d) => d.key === '02005e0000100007'));
    expect(switchDev.capabilities[0]?.kind).toBe('cover');
    expect(switchDev.capabilities[0]?.meta.deviceClass).toBe('shutter');

    // Unread roller gate stays at deviceClass null (never 'blind') until its first Report/ReadDevice arrives.
    const unreadGate = must(inst.devices().find((d) => d.key === '02005e0000100006'));
    expect(unreadGate.capabilities[0]?.meta.deviceClass).toBeNull();
    expect(inst.stateOf('02005e0000100006', CAP_COVER)?.available).toBe(false);

    // Malformed multicast packet and another gateway's packets are ignored cleanly.
    const stateCountBefore = events.states.length;
    transport.pushMulticast('{{broken json');
    transport.pushMulticast(
      JSON.stringify({
        msgType: 'Report',
        mac: '02005e9999990001',
        deviceType: '10000000',
        data: { currentPosition: 0 },
      }),
    );
    expect(events.states.length).toBe(stateCountBefore);

    // Multicast Report pushes live position, inverted tilt, and battery updates.
    transport.pushMulticast(
      gw.makeReport('02005e0000100002', { currentPosition: 25, currentAngle: 180, batteryLevel: 730 }),
    );
    expect(inst.stateOf('02005e0000100002', CAP_COVER)).toMatchObject({
      available: true,
      position: 75,
      tilt: 0,
      coverState: 'open',
    });
    expect(inst.stateOf('02005e0000100002', CAP_BATTERY)?.value).toBe(50);

    // Roller gate comes alive via multicast Report (and gains its real gate deviceClass, with no battery for 230V mains).
    must(gw.blinds.get('02005e0000100006')).dropReads = false;
    transport.pushMulticast(gw.makeReport('02005e0000100006', { currentPosition: 50 }));
    const gateDev = must(inst.devices().find((d) => d.key === '02005e0000100006'));
    expect(gateDev.capabilities.map((c) => c.key)).toEqual([CAP_COVER, CAP_SIGNAL]);
    expect(gateDev.capabilities[0]?.meta.deviceClass).toBe('gate');

    // Multicast Heartbeat updates token and triggers device refresh when numberOfDevices changes.
    gw.token = TOKEN_2;
    transport.pushMulticast(gw.makeHeartbeat({ token: TOKEN_2, numberOfDevices: 7 }));
    await flushMicrotasks();

    gw.blinds.set('02005e0000100008', {
      mac: '02005e0000100008',
      deviceType: MOTION_DEVICE_TYPE.BlindRf,
      data: { type: BLIND_TYPE.Awning, currentPosition: 0, wirelessMode: 1, RSSI: -59 },
    });
    transport.pushMulticast(gw.makeHeartbeat({ token: TOKEN_2, numberOfDevices: 8 }));
    await flushMicrotasks();
    expect(inst.devices()).toHaveLength(8);
    expect(inst.devices().find((d) => d.key === '02005e0000100008')?.capabilities[0]?.meta.deviceClass).toBe(
      'awning',
    );

    await inst.stop();
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
  });

  it('executes cover, tilt, double roller (90°), TDBU, and door actions, keeps travel state across cached reads until Report or timeout, and handles error codes', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 300,
        readRetryDelayMs: 50,
        postCommandReadDelayMs: 1000,
        travelTimeoutMs: 10_000,
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(ctx, makeConfig(), events);

    // 1. Roller blind set_cover position (Whombat 40 => gateway targetPosition 60):
    //    stays `closing` across the cached post-command ReadDevice until multicast Report arrives.
    const posRes = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', position: 40 },
    });
    expect(posRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.coverState).toBe('closing');
    ctx.advance(1000);
    await flushMicrotasks();
    // Cached ReadDevice still reports pre-command position 70, so coverState MUST remain `closing`.
    expect(inst.stateOf('02005e0000100001', CAP_COVER)).toMatchObject({
      position: 70,
      coverState: 'closing',
    });
    // Multicast Report once motor finishes moving settles position and coverState immediately.
    transport.pushMulticast(gw.finishMove('02005e0000100001'));
    expect(inst.stateOf('02005e0000100001', CAP_COVER)).toMatchObject({
      position: 40,
      coverState: 'open',
    });

    // 1b. If no Report arrives (lost multicast), travel timeout settles coverState cleanly.
    const moveNoReport = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', position: 80 },
    });
    expect(moveNoReport).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.coverState).toBe('opening');
    ctx.advance(10_000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.coverState).toBe('open');
    transport.pushMulticast(gw.finishMove('02005e0000100001'));

    // 1c. Stop clears active travel state immediately without waiting for timeout.
    await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', position: 10 },
    });
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.coverState).toBe('closing');
    await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'stop' },
    });
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.coverState).toBe('open');

    // 2. Venetian blind inverted tilt (Whombat 25% => gateway targetAngle 135° on 180° scale).
    const tiltRes = await inst.act({
      deviceKey: '02005e0000100002',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', tilt: 25 },
    });
    expect(tiltRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    transport.pushMulticast(gw.finishMove('02005e0000100002'));
    expect(inst.stateOf('02005e0000100002', CAP_COVER)?.tilt).toBe(25);
    const venetianWrite = gw.received.filter((m) => m.msgType === 'WriteDevice').at(-1);
    expect(venetianWrite?.data).toEqual({ targetAngle: 135 });

    // 3. TDBU top & bottom independent actions + crossing rail refusal (out_of_range, sends no UDP packet).
    const writesBeforeCross = gw.received.filter((m) => m.msgType === 'WriteDevice').length;
    expect(
      await inst.act({
        deviceKey: '02005e0000100003',
        capabilityKey: CAP_COVER_BOTTOM,
        kind: 'cover',
        action: { kind: 'set_cover', position: 95 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(
      await inst.act({
        deviceKey: '02005e0000100003',
        capabilityKey: CAP_COVER_TOP,
        kind: 'cover',
        action: { kind: 'set_cover', position: 10 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });
    expect(gw.received.filter((m) => m.msgType === 'WriteDevice').length).toBe(writesBeforeCross);

    const tdbuRes = await inst.act({
      deviceKey: '02005e0000100003',
      capabilityKey: CAP_COVER_BOTTOM,
      kind: 'cover',
      action: { kind: 'set_cover', position: 50 },
    });
    expect(tdbuRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    transport.pushMulticast(gw.finishMove('02005e0000100003'));
    expect(inst.stateOf('02005e0000100003', CAP_COVER_BOTTOM)?.position).toBe(50);
    expect(inst.stateOf('02005e0000100003', CAP_COVER_TOP)?.position).toBe(80);

    // 4. Double roller single-motor position + 90° tilt (Whombat 0% => 90°, not 180°).
    const drRes = await inst.act({
      deviceKey: '02005e0000100004',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', position: 60, tilt: 0 },
    });
    expect(drRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    const drWrite = gw.received.filter((m) => m.msgType === 'WriteDevice').at(-1);
    expect(drWrite?.data).toEqual({ targetPosition: 40, targetAngle: 90 });
    transport.pushMulticast(gw.finishMove('02005e0000100004'));
    expect(inst.stateOf('02005e0000100004', CAP_COVER)).toMatchObject({
      position: 60,
      tilt: 0,
      coverState: 'open',
    });

    // 5. Switch type 43 (shutter cover) open action.
    const swRes = await inst.act({
      deviceKey: '02005e0000100007',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(swRes).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // 6. Token rotation recovery for an ordinary blind: gateway rotates token; retries once and succeeds.
    gw.token = TOKEN_2;
    const writesBeforeRetry = gw.received.filter((m) => m.msgType === 'WriteDevice').length;
    const rotatedRes = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(rotatedRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(gw.received.filter((m) => m.msgType === 'WriteDevice').length - writesBeforeRetry).toBe(2);

    // 7. Door/Gate safety: RollerGate accepts door open, refuses lock, and NEVER auto-retries!
    const gateOpen = await inst.act({
      deviceKey: '02005e0000100006',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'door', command: 'open' },
    });
    expect(gateOpen).toEqual({ outcome: 'done', errorCode: null, detail: null });

    gw.token = 'A1B2C3D4E5F60718';
    const writesBeforeGate = gw.received.filter((m) => m.msgType === 'WriteDevice').length;
    const gateRefused = await inst.act({
      deviceKey: '02005e0000100006',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'door', command: 'close' },
    });
    expect(gateRefused).toEqual({
      outcome: 'failed',
      errorCode: 'refused',
      detail: 'AccessToken error',
    });
    expect(gw.received.filter((m) => m.msgType === 'WriteDevice').length - writesBeforeGate).toBe(1);

    // 8. Action error codes: no_entity, read_only, unsupported, out_of_range, refused, not_confirmed, not_reached.
    expect(
      await inst.act({
        deviceKey: '02005e000010ffff',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_BATTERY,
        kind: 'sensor',
        action: { kind: 'set_cover', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', tilt: 50 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', position: 150 },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'out_of_range', detail: null });

    must(gw.blinds.get('02005e0000100001')).refuseWritesWith = 'Motor jammed';
    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', command: 'stop' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'Motor jammed' });
    must(gw.blinds.get('02005e0000100001')).refuseWritesWith = undefined;

    gw.dropWrites = true;
    const writesBeforeDrop = gw.received.filter((m) => m.msgType === 'WriteDevice').length;
    const timeoutAct = inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'close' },
    });
    await flushMicrotasks();
    ctx.advance(350);
    expect(await timeoutAct).toEqual({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
      detail: null,
    });
    expect(gw.received.filter((m) => m.msgType === 'WriteDevice').length - writesBeforeDrop).toBe(1);
    gw.dropWrites = false;

    gw.sendError = new Error('send ENETUNREACH 192.0.2.50');
    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', command: 'stop' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: 'send ENETUNREACH 192.0.2.50' });
    gw.sendError = null;

    await inst.stop();
    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });
  });

  it('Stop cancels unsent moves for the same motor/rail, preempts hung reads immediately without waiting, preserves other blinds moves, and suppresses stale id-less replies', async () => {
    const transport = new FakeUdpTransport();
    const ctx = fakeContext();
    const sendOrder: string[] = [];
    let blind1ReadCalls = 0;

    transport.customResponder = (req) => {
      const msg = req.parsed;
      if (!msg) return undefined;
      const tag =
        msg.msgType === 'ReadDevice'
          ? `read:${String(msg.mac)}`
          : `write:${String(msg.mac)}:${JSON.stringify(msg.data)}`;
      sendOrder.push(tag);

      if (msg.msgType === 'ReadDevice' && msg.mac === '02005e0000100001') {
        blind1ReadCalls++;
        if (blind1ReadCalls === 1) {
          // First read hangs (simulates unresponsive blind that would otherwise stall for 2 × 2.5 s = 5 s).
          return [];
        }
        return [
          JSON.stringify({
            msgType: 'ReadDeviceAck',
            mac: msg.mac,
            deviceType: msg.deviceType,
            msgID: msg.msgID,
            data: { type: BLIND_TYPE.RollerBlind, currentPosition: 50 },
          }),
        ];
      }
      if (msg.msgType === 'ReadDevice') {
        return [
          JSON.stringify({
            msgType: 'ReadDeviceAck',
            mac: msg.mac,
            deviceType: msg.deviceType,
            msgID: msg.msgID,
            data: { type: BLIND_TYPE.RollerBlind, currentPosition: 50 },
          }),
        ];
      }
      if (msg.msgType === 'WriteDevice') {
        return [
          JSON.stringify({
            msgType: 'WriteDeviceAck',
            mac: msg.mac,
            deviceType: msg.deviceType,
            msgID: msg.msgID,
            data: { type: BLIND_TYPE.RollerBlind, currentPosition: 50 },
          }),
        ];
      }
      return undefined;
    };

    const client = new MotionBlindsClient(ctx, transport, {
      host: '192.0.2.50',
      requestTimeoutMs: 2500,
      idlessIgnoreWindowMs: 5000,
    });
    const accessToken = computeAccessToken(TOKEN_1, KEY_A);
    const t0 = ctx.now();

    // Queue a hung ReadDevice (with 2 attempts) and let it go in-flight on the wire, then queue another ReadDevice,
    // a move for blind 1, a move for blind 2, a TDBU top+bottom move pair, and then Stop for blind 1 and TDBU top.
    const r1 = client.readDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, { attempts: 2 });
    await flushMicrotasks(10);
    const r2 = client.readDevice('02005e0000100002', MOTION_DEVICE_TYPE.BlindRf, { attempts: 1 });
    const moveSame = client
      .writeDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, accessToken, { targetPosition: 40 })
      .catch((err) => err);
    const moveOther = client.writeDevice('02005e0000100002', MOTION_DEVICE_TYPE.BlindRf, accessToken, {
      targetPosition: 60,
    });
    const tdbuTopMove = client
      .writeDevice('02005e0000100003', MOTION_DEVICE_TYPE.TdbuBlindRf, accessToken, { targetPosition_T: 30 })
      .catch((err) => err);
    const tdbuBotMove = client.writeDevice('02005e0000100003', MOTION_DEVICE_TYPE.TdbuBlindRf, accessToken, {
      targetPosition_B: 70,
    });
    const stop1 = client.writeDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, accessToken, {
      operation: MOTION_OPERATION.Stop,
    });
    const stopTdbuTop = client.writeDevice('02005e0000100003', MOTION_DEVICE_TYPE.TdbuBlindRf, accessToken, {
      operation_T: MOTION_OPERATION.Stop,
    });

    // Zero clock advance needed: Stop preempted the hung read immediately (not waiting 2.5–5 s)!
    await flushMicrotasks();
    expect(ctx.now()).toBe(t0);
    expect(await moveSame).toBeInstanceOf(MotionCancelledError);
    expect(await tdbuTopMove).toBeInstanceOf(MotionCancelledError);
    await Promise.all([stop1, stopTdbuTop, moveOther, tdbuBotMove, r1, r2]);

    // Exact safety order:
    // 1. Initial hung read started, then immediately preempted by Stop (never waited for timeout).
    // 2. Both Stops ran first; cancelled moves for blind1 and TDBU top were NEVER sent on the wire.
    // 3. Moves for unrelated blind2 and unrelated TDBU bottom ran after Stops and ahead of reads.
    // 4. Queued r2 and preempted r1 completed last.
    expect(sendOrder).toEqual([
      'read:02005e0000100001',
      'write:02005e0000100001:{"operation":2}',
      'write:02005e0000100003:{"operation_T":2}',
      'write:02005e0000100002:{"targetPosition":60}',
      'write:02005e0000100003:{"targetPosition_B":70}',
      'read:02005e0000100002',
      'read:02005e0000100001',
    ]);

    // Also verify through instance.act() that an unsent move dropped by Stop answers `{ outcome: 'failed', errorCode: 'failed', detail: null }`.
    const instTransport = new FakeUdpTransport();
    const instGw = buildSampleGateway();
    instTransport.addGateway(instGw);
    const integ = createMotionBlindsIntegration({
      transport: instTransport,
      instance: { requestTimeoutMs: 2500, slowPollIntervalMs: 60_000 },
    });
    const instCtx = fakeContext();
    const inst = await integ.start(instCtx, makeConfig(), recordEvents());

    // Start a slow poll whose first ReadDevice hangs, then queue Move followed by Stop on blind 1.
    let dropSlowRead = true;
    instTransport.customResponder = (req) => {
      if (dropSlowRead && req.parsed?.msgType === 'ReadDevice') {
        dropSlowRead = false;
        return [];
      }
      return undefined;
    };
    instCtx.advance(60_000);
    await flushMicrotasks(20);
    const queuedMove = inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', position: 10 },
    });
    const urgentStop = inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'stop' },
    });
    expect(await queuedMove).toEqual({ outcome: 'failed', errorCode: 'failed', detail: null });
    expect(await urgentStop).toEqual({ outcome: 'done', errorCode: null, detail: null });
    await inst.stop();

    // Overlapping commands & replies without msgID:
    // 1. Normal id-less reply (no prior timeout) is accepted cleanly.
    // Advance past any id-less ignore window left by the preempted read on blind 1 above.
    ctx.advance(5100);
    const shortClient = new MotionBlindsClient(ctx, transport, {
      host: '192.0.2.50',
      requestTimeoutMs: 300,
      idlessIgnoreWindowMs: 5000,
    });
    await client.close();
    transport.customResponder = (req) => {
      const msg = req.parsed;
      if (msg?.msgType === 'WriteDevice') {
        return [
          JSON.stringify({
            msgType: 'WriteDeviceAck',
            mac: msg.mac,
            deviceType: msg.deviceType,
            data: { type: BLIND_TYPE.RollerBlind, currentPosition: 20 },
          }),
        ];
      }
      return undefined;
    };
    const idlessOk = await shortClient.writeDevice(
      '02005e0000100001',
      MOTION_DEVICE_TYPE.BlindRf,
      accessToken,
      {
        operation: MOTION_OPERATION.OpenUp,
      },
    );
    expect(idlessOk.data?.currentPosition).toBe(20);

    // 2. Command 1 times out => starts the 5 s id-less ignore window for this blind.
    const sentIds: string[] = [];
    transport.customResponder = (req) => {
      if (req.parsed?.msgType === 'WriteDevice' && typeof req.parsed.msgID === 'string') {
        sentIds.push(req.parsed.msgID);
      }
      return [];
    };
    const cmd1 = shortClient.writeDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, accessToken, {
      operation: MOTION_OPERATION.CloseDown,
    });
    const cmd1Result = cmd1.catch((err) => err);
    await flushMicrotasks();
    ctx.advance(350);
    expect((await cmd1Result).name).toBe('MotionTimeoutError');

    // 3. Command 2 is sent; both a late id-less reply AND a reply with Command 1's msgID must be ignored!
    const cmd2 = shortClient.writeDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, accessToken, {
      operation: MOTION_OPERATION.Stop,
    });
    let cmd2Resolved = false;
    void cmd2.then(() => {
      cmd2Resolved = true;
    });
    await flushMicrotasks();

    // Deliver late id-less reply from Command 1 -> must be ignored during ignore window!
    transport.pushClient(
      JSON.stringify({
        msgType: 'WriteDeviceAck',
        mac: '02005e0000100001',
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: { currentPosition: 100 },
      }),
    );
    // Deliver late reply carrying Command 1's mismatched msgID -> must also be ignored!
    transport.pushClient(
      JSON.stringify({
        msgType: 'WriteDeviceAck',
        mac: '02005e0000100001',
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        msgID: sentIds[0],
        data: { currentPosition: 100 },
      }),
    );
    await flushMicrotasks();
    expect(cmd2Resolved).toBe(false);

    // Now deliver Command 2's own matching msgID -> resolves immediately!
    transport.pushClient(
      JSON.stringify({
        msgType: 'WriteDeviceAck',
        mac: '02005e0000100001',
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        msgID: sentIds[1],
        data: { currentPosition: 50 },
      }),
    );
    const ack2 = await cmd2;
    expect(ack2.data?.currentPosition).toBe(50);

    // 4. After the 5 s ignore window passes, id-less replies are accepted again.
    ctx.advance(5100);
    transport.customResponder = (req) => {
      const msg = req.parsed;
      if (msg?.msgType === 'WriteDevice') {
        return [
          JSON.stringify({
            msgType: 'WriteDeviceAck',
            mac: msg.mac,
            deviceType: msg.deviceType,
            data: { currentPosition: 0 },
          }),
        ];
      }
      return undefined;
    };
    const ack3 = await shortClient.writeDevice('02005e0000100001', MOTION_DEVICE_TYPE.BlindRf, accessToken, {
      operation: MOTION_OPERATION.OpenUp,
    });
    expect(ack3.data?.currentPosition).toBe(0);

    await shortClient.close();
  });

  it('rejects spoofed Heartbeats/Reports, verifies DHCP IP changes with GetDeviceList, rate-limits switches, and preserves hostname configs', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway('192.0.2.50', '02005e000010');
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 250,
        readRetryDelayMs: 50,
        hostSwitchCooldownMs: 300_000, // 5 minutes
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(ctx, makeConfig({ host: '192.0.2.50' }), events);

    // 1. Spoofed Heartbeat from attacker IP with matching MAC & attacker-chosen token while 192.0.2.50 still answers:
    //    MUST NOT switch host, MUST NOT adopt spoofed token, MUST NOT emit events.config, MUST NOT send AccessToken to attacker!
    const attackerToken = 'ATTACKER_TOKEN01';
    transport.pushMulticast(gw.makeHeartbeat({ token: attackerToken }), '198.51.100.99');
    await flushMicrotasks();

    expect(events.configs).toEqual([]);
    const actAfterSpoof = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(actAfterSpoof).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(transport.sent.some((s) => s.address === '198.51.100.99')).toBe(false);
    const lastWriteAfterSpoof = transport.sent.filter((s) => s.parsed?.msgType === 'WriteDevice').at(-1);
    expect(lastWriteAfterSpoof?.address).toBe('192.0.2.50');
    expect(lastWriteAfterSpoof?.parsed?.AccessToken).toBe(computeAccessToken(TOKEN_1, KEY_A));

    // 2. Spoofed Report from a non-active IP is ignored completely.
    const posBeforeSpoofReport = inst.stateOf('02005e0000100001', CAP_COVER)?.position;
    transport.pushMulticast(
      JSON.stringify({
        msgType: 'Report',
        mac: '02005e0000100001',
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        data: { currentPosition: 99 },
      }),
      '198.51.100.99',
    );
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.position).toBe(posBeforeSpoofReport);

    // 3. Gateway leaves 192.0.2.50, but candidate 198.51.100.88 answers with a DIFFERENT MAC -> refused!
    gw.host = '192.0.2.99';
    const decoyGw = new FakeMotionGateway({
      host: '198.51.100.88',
      mac: '02005e00dead',
      key: KEY_A,
      token: 'DECOY_TOKEN_0001',
      blinds: [],
    });
    transport.addGateway(decoyGw);
    transport.pushMulticast(gw.makeHeartbeat({ token: 'DECOY_TOKEN_0001' }), '198.51.100.88');
    await flushMicrotasks();
    ctx.advance(300); // old 192.0.2.50 probe times out -> probes 198.51.100.88 -> MAC mismatch!
    await flushMicrotasks();
    expect(events.configs).toEqual([]);

    // 4. Real DHCP move to 192.0.2.99: old IP fails GetDeviceList AND 192.0.2.99 confirms same MAC with TOKEN_2.
    //    Even if the Heartbeat carried a stale/wrong token, token is taken from the verified GetDeviceListAck!
    gw.token = TOKEN_2;
    transport.pushMulticast(gw.makeHeartbeat({ token: 'STALE_HB_TOKEN01' }), '192.0.2.99');
    await flushMicrotasks();
    ctx.advance(300); // old 192.0.2.50 probe times out -> candidate 192.0.2.99 confirms!
    await flushMicrotasks();

    expect(events.configs).toEqual([makeConfig({ host: '192.0.2.99' })]);
    const actRes = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(actRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    const writeAfterSwitch = transport.sent.filter((s) => s.parsed?.msgType === 'WriteDevice').at(-1);
    expect(writeAfterSwitch?.address).toBe('192.0.2.99');
    expect(writeAfterSwitch?.parsed?.AccessToken).toBe(computeAccessToken(TOKEN_2, KEY_A));

    // 5. Rate-limit: a second DHCP move 60 s later (inside 5 min cooldown) is blocked; after 5 min it succeeds.
    gw.host = '192.0.2.100';
    ctx.advance(60_000);
    transport.pushMulticast(gw.makeHeartbeat(), '192.0.2.100');
    await flushMicrotasks();
    ctx.advance(300);
    await flushMicrotasks();
    expect(events.configs).toHaveLength(1);

    ctx.advance(250_000); // > 5 min since switch
    await flushMicrotasks();
    // Flush any in-flight health watchdog sync on the old dead IP, then deliver the new Heartbeat.
    for (let i = 0; i < 4; i++) {
      ctx.advance(300);
      await flushMicrotasks();
    }
    transport.pushMulticast(gw.makeHeartbeat(), '192.0.2.100');
    await flushMicrotasks();
    ctx.advance(300);
    await flushMicrotasks();
    expect(events.configs).toEqual([makeConfig({ host: '192.0.2.99' }), makeConfig({ host: '192.0.2.100' })]);

    await inst.stop();

    // 6. Configured hostname stays a hostname: never rewritten to an IP and never emits events.config.
    const hostTransport = new FakeUdpTransport();
    const hostGw = buildSampleGateway('192.0.2.50', '02005e000010');
    hostTransport.addGateway(hostGw);
    hostTransport.hostAliases.set('motion-bridge.example.com', '192.0.2.50');
    const hostEvents = recordEvents();
    const hostCtx = fakeContext();
    const hostInteg = createMotionBlindsIntegration({ transport: hostTransport });
    const hostInst = await hostInteg.start(
      hostCtx,
      makeConfig({ host: 'motion-bridge.example.com' }),
      hostEvents,
    );

    // Heartbeat from a different IP never rewrites a hostname config.
    hostTransport.pushMulticast(hostGw.makeHeartbeat({ token: attackerToken }), '198.51.100.99');
    await flushMicrotasks();
    expect(hostEvents.configs).toEqual([]);
    expect(hostTransport.sent.some((s) => s.address === '198.51.100.99')).toBe(false);

    // Heartbeat from the active resolved IP (192.0.2.50) IS trusted and updates token cleanly.
    hostGw.token = TOKEN_2;
    hostTransport.pushMulticast(hostGw.makeHeartbeat({ token: TOKEN_2 }), '192.0.2.50');
    await flushMicrotasks();
    const hostAct = await hostInst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(hostAct).toEqual({ outcome: 'done', errorCode: null, detail: null });
    const hostWrite = hostTransport.sent.filter((s) => s.parsed?.msgType === 'WriteDevice').at(-1);
    expect(hostWrite?.address).toBe('motion-bridge.example.com');
    expect(hostWrite?.parsed?.AccessToken).toBe(computeAccessToken(TOKEN_2, KEY_A));

    await hostInst.stop();
  });

  it('classifies 22000005 garage gates as garage doors and never auto-retries AccessToken error for 22000005 or unread blinds', async () => {
    const transport = new FakeUdpTransport();
    const garageGw = new FakeMotionGateway({
      host: '192.0.2.75',
      mac: '02005e000075',
      deviceType: MOTION_DEVICE_TYPE.WifiGarageGate,
      key: KEY_A,
      token: TOKEN_1,
      includeSelfInList: false,
      blinds: [
        {
          mac: '02005e000075',
          deviceType: MOTION_DEVICE_TYPE.WifiGarageGate,
          // Even if firmware reports type 1, 22000005 MUST stay deviceClass 'garage'.
          data: { type: BLIND_TYPE.RollerBlind, currentPosition: 100, wirelessMode: WIRELESS_MODE.WiFi },
        },
      ],
    });
    transport.addGateway(garageGw);

    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();
    const inst = await integ.start(
      ctx,
      makeConfig({
        host: '192.0.2.75',
        mac: '02005e000075',
        deviceType: MOTION_DEVICE_TYPE.WifiGarageGate,
      }),
      recordEvents(),
    );

    const garageDev = must(inst.devices()[0]);
    expect(garageDev.capabilities[0]?.meta.deviceClass).toBe('garage');
    expect(garageDev.capabilities[0]?.meta.nameKey).toBe('garage_door');

    // Rotate token so WriteDevice gets AccessToken error -> MUST NOT auto-retry (only 1 WriteDevice sent).
    garageGw.token = TOKEN_2;
    const writesBefore = garageGw.received.filter((m) => m.msgType === 'WriteDevice').length;
    const res = await inst.act({
      deviceKey: '02005e000075',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(res).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'AccessToken error' });
    expect(garageGw.received.filter((m) => m.msgType === 'WriteDevice').length - writesBefore).toBe(1);
    await inst.stop();

    // Unread blind (blindType === null) also NEVER auto-retries on AccessToken error.
    const bridgeTransport = new FakeUdpTransport();
    const bridgeGw = buildSampleGateway('192.0.2.76', '02005e000076');
    must(bridgeGw.blinds.get('02005e0000760001')).dropReads = true;
    bridgeTransport.addGateway(bridgeGw);
    const bCtx = fakeContext();
    const bInteg = createMotionBlindsIntegration({
      transport: bridgeTransport,
      instance: { requestTimeoutMs: 200, readRetryDelayMs: 50 },
    });
    const bInst = await settleWithFakeClock(
      (ms) => bCtx.advance(ms),
      bInteg.start(bCtx, makeConfig({ host: '192.0.2.76', mac: '02005e000076' }), recordEvents()),
    );
    expect(
      bInst.devices().find((d) => d.key === '02005e0000760001')?.capabilities[0]?.meta.deviceClass,
    ).toBeNull();

    bridgeGw.token = TOKEN_2;
    const unreadWritesBefore = bridgeGw.received.filter((m) => m.msgType === 'WriteDevice').length;
    const unreadRes = await bInst.act({
      deviceKey: '02005e0000760001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(unreadRes).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'AccessToken error' });
    expect(bridgeGw.received.filter((m) => m.msgType === 'WriteDevice').length - unreadWritesBefore).toBe(1);
    await bInst.stop();
  });

  it('forwards GetDeviceListAck, ReadDeviceAck, and WriteDeviceAck arriving on port 32101 while ignoring spoofed source IPs', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway('192.0.2.50', '02005e000010');
    gw.replyAcksOnMulticastPort = true;
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: { requestTimeoutMs: 300, readRetryDelayMs: 50 },
    });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(ctx, makeConfig(), events);

    expect(events.healths).toEqual([true]);
    expect(inst.devices()).toHaveLength(7);
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.position).toBe(70);

    // WriteDeviceAck arriving on port 32101 completes act() cleanly.
    const res = await inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // A forged WriteDeviceAck on port 32101 from another IP must be ignored (cannot fake completion).
    gw.dropWrites = true;
    const droppedAct = inst.act({
      deviceKey: '02005e0000100001',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'close' },
    });
    await flushMicrotasks();
    const lastSent = transport.sent.filter((s) => s.parsed?.msgType === 'WriteDevice').at(-1);
    transport.pushMulticast(
      JSON.stringify({
        msgType: 'WriteDeviceAck',
        mac: '02005e0000100001',
        deviceType: MOTION_DEVICE_TYPE.BlindRf,
        msgID: lastSent?.parsed?.msgID,
        data: { currentPosition: 100 },
      }),
      '198.51.100.99',
    );
    await flushMicrotasks();
    ctx.advance(350);
    expect(await droppedAct).toEqual({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
      detail: null,
    });

    await inst.stop();
  });

  it('cleans up the 32101 socket and never leaks timers when aborted during start() or before start()', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    gw.online = false; // keeps initial GetDeviceList waiting during start()
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 2000,
        healthCheckIntervalMs: 5000,
        slowPollIntervalMs: 10000,
      },
    });

    // 1. Abort mid-start() after multicast 32101 socket has already opened and GetDeviceList is pending.
    const ctx1 = fakeContext();
    const events1 = recordEvents();
    const startPromise = integ.start(ctx1, makeConfig(), events1);
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(1);
    expect(transport.openClientSockets.size).toBe(1);

    ctx1.abort();
    const inst1 = await startPromise;
    expect(transport.openMulticastSockets.size).toBe(0);
    expect(transport.openClientSockets.size).toBe(0);

    // Advancing the clock far past health/poll intervals must send zero packets (no leaked timers).
    const sentAfterAbort = transport.sent.length;
    ctx1.advance(1_800_000);
    await flushMicrotasks();
    expect(transport.sent.length).toBe(sentAfterAbort);
    await inst1.stop();

    // 2. Already-aborted signal before start() opens zero sockets.
    const ctx2 = fakeContext();
    ctx2.abort();
    const opensBefore = transport.multicastOpens.length;
    const inst2 = await integ.start(ctx2, makeConfig(), recordEvents());
    expect(transport.multicastOpens.length).toBe(opensBefore);
    expect(transport.openMulticastSockets.size).toBe(0);
    expect(transport.openClientSockets.size).toBe(0);
    await inst2.stop();
  });

  it('tracks health when gateway stops answering and recovers with backoff, slow poll, and multicast reconnect', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 200,
        readRetryDelayMs: 50,
        healthCheckIntervalMs: 5000,
        heartbeatTimeoutMs: 15000,
        slowPollIntervalMs: 60000,
        reconnectBaseMs: 2000,
        reconnectMaxMs: 8000,
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(ctx, makeConfig(), events);
    expect(events.healths).toEqual([true]);

    ctx.advance(10000);
    transport.pushMulticast(gw.makeHeartbeat());
    ctx.advance(10000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);

    gw.online = false;
    ctx.advance(15000);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();
    ctx.advance(50);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();

    expect(events.healths).toEqual([true, false]);
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.stale).toBe(true);
    expect(
      await inst.act({
        deviceKey: '02005e0000100001',
        capabilityKey: CAP_COVER,
        kind: 'cover',
        action: { kind: 'set_cover', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });

    ctx.advance(2000);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();
    ctx.advance(50);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    gw.online = true;
    must(gw.blinds.get('02005e0000100001')).data.currentPosition = 10; // Whombat 90
    ctx.advance(4000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);
    expect(inst.stateOf('02005e0000100001', CAP_COVER)).toMatchObject({
      stale: false,
      position: 90,
      coverState: 'open',
    });

    transport.emitMulticastError(new Error('network reset'));
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(0);
    ctx.advance(2000);
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(1);

    must(gw.blinds.get('02005e0000100001')).data.currentPosition = 85; // Whombat 15
    ctx.advance(60000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.position).toBe(15);

    const sentBeforeAbort = transport.sent.length;
    ctx.abort();
    await flushMicrotasks();
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
    ctx.advance(120000);
    await flushMicrotasks();
    expect(transport.sent.length).toBe(sentBeforeAbort);
  });

  it('starts cleanly when gateway is initially offline and recovers when a Heartbeat arrives', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    gw.online = false;
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 200,
        readRetryDelayMs: 50,
        reconnectBaseMs: 5000,
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();

    const inst = await settleWithFakeClock((ms) => ctx.advance(ms), integ.start(ctx, makeConfig(), events));
    expect(events.healths).toEqual([false]);
    expect(inst.devices()).toEqual([]);

    gw.online = true;
    transport.pushMulticast(gw.makeHeartbeat());
    await flushMicrotasks();

    expect(events.healths).toEqual([false, true]);
    expect(inst.devices()).toHaveLength(7);

    await inst.stop();
    await inst.stop();
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
  });

  it('supports standalone Wi-Fi motors and refreshes rotated tokens via GetDeviceList when WriteDeviceAck omits token', async () => {
    const transport = new FakeUdpTransport();
    let currentToken = TOKEN_1;
    let writeCalls = 0;

    transport.customResponder = (req) => {
      const msg = req.parsed;
      if (!msg) return undefined;
      if (msg.msgType === 'GetDeviceList') {
        return [
          JSON.stringify({
            msgType: 'GetDeviceListAck',
            mac: '02005e000030',
            deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
            token: currentToken,
            data: [],
          }),
        ];
      }
      if (msg.msgType === 'ReadDevice') {
        return [
          JSON.stringify({
            msgType: 'ReadDeviceAck',
            mac: '02005e000030',
            deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
            msgID: msg.msgID,
            data: { type: BLIND_TYPE.Curtain, currentPosition: 40, wirelessMode: 3, RSSI: -52 },
          }),
        ];
      }
      if (msg.msgType === 'WriteDevice') {
        writeCalls++;
        if (writeCalls === 1) {
          currentToken = TOKEN_2;
          return [
            JSON.stringify({
              msgType: 'WriteDeviceAck',
              mac: '02005e000030',
              deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
              msgID: msg.msgID,
              actionResult: 'AccessToken error',
            }),
          ];
        }
        return [
          JSON.stringify({
            msgType: 'WriteDeviceAck',
            mac: '02005e000030',
            deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
            msgID: msg.msgID,
            data: { type: BLIND_TYPE.Curtain, currentPosition: 0, wirelessMode: 3, RSSI: -52 },
          }),
        ];
      }
      return undefined;
    };

    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(
      ctx,
      makeConfig({
        host: '192.0.2.70',
        mac: '02005e000030',
        deviceType: MOTION_DEVICE_TYPE.WifiCurtain,
      }),
      events,
    );

    expect(inst.devices()).toHaveLength(1);
    expect(inst.devices()[0]?.capabilities[0]?.meta.deviceClass).toBe('curtain');
    expect(inst.stateOf('02005e000030', CAP_COVER)?.position).toBe(60);

    const res = await inst.act({
      deviceKey: '02005e000030',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'open' },
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(writeCalls).toBe(2);
    expect(inst.stateOf('02005e000030', CAP_COVER)).toMatchObject({ position: 100, coverState: 'open' });

    await inst.stop();
    expect(transport.openClientSockets.size).toBe(0);
    expect(transport.openMulticastSockets.size).toBe(0);
  });
});
