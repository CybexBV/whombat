import { HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import { fakeContext, recordEvents } from '../testing.js';
import {
  FakeMotionGateway,
  FakeUdpTransport,
  flushMicrotasks,
  settleWithFakeClock,
} from './fake-transport.js';
import { createMotionBlindsIntegration, motionblinds } from './index.js';
import {
  CAP_BATTERY,
  CAP_COVER,
  CAP_COVER_BOTTOM,
  CAP_COVER_TOP,
  CAP_SIGNAL,
  CAP_SWITCH,
} from './mapping.js';
import {
  BLIND_TYPE,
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
          currentAngle: 90, // Whombat 50% tilt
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
          operation_T: MOTION_OPERATION.Stop,
          operation_B: MOTION_OPERATION.Stop,
          currentPosition_T: 0, // Whombat 100
          currentPosition_B: 100, // Whombat 0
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
          batteryLevel: 0,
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
  it('sends multicast GetDeviceList, deduplicates gateways by MAC, ignores junk, and closes sockets', async () => {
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
    transport.addGateway(gw1);
    transport.addGateway(gw2);

    const integ = createMotionBlindsIntegration({
      transport,
      discoveryWaitMs: 1000,
      discoveryRepeatMs: 400,
    });
    const ctx = fakeContext();

    const promise = must(integ.discover)(ctx);
    await flushMicrotasks();
    // Advance past repeat probe and final wait; gw1 & gw2 answer both probes and must be deduplicated.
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
    ]);
    expect(transport.sent.filter((s) => s.address === MOTIONBLINDS_MULTICAST_GROUP)).toHaveLength(2);
    expect(transport.openClientSockets.size).toBe(0);
  });

  it('closes discovery socket immediately when ctx.signal aborts', async () => {
    const transport = new FakeUdpTransport();
    const integ = createMotionBlindsIntegration({
      transport,
      discoveryWaitMs: 5000,
      discoveryRepeatMs: 1000,
    });
    const ctx = fakeContext();
    const promise = must(integ.discover)(ctx);
    await flushMicrotasks();
    expect(transport.openClientSockets.size).toBe(1);
    ctx.abort();
    const found = await promise;
    expect(found).toEqual([]);
    expect(transport.openClientSockets.size).toBe(0);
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

    // Verify setup only sent StatusQuery (operation: 5) and never moved any blind.
    const writes = gw.received.filter((m) => m.msgType === 'WriteDevice');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.data).toEqual({ operation: MOTION_OPERATION.StatusQuery });
    expect(transport.openClientSockets.size).toBe(0);
  });

  it('sets up from a typed host (with port) and from a blank manual connect form', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway('198.51.100.12', '02005e0000aa');
    transport.addGateway(gw);
    const integ = createMotionBlindsIntegration({ transport });
    const ctx = fakeContext();

    // Typed address directly in beginSetup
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

    // Blank manual setup asks for host + key together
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

    // 1. Key wrong length => wrong_code immediately
    const badLen = await integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: 'short' } });
    expect(badLen).toMatchObject({ kind: 'error', errorCode: 'wrong_code', detail: null });

    // 2. 16-char key refused by gateway => wrong_code with gateway's own detail
    const wrongKey = await integ.continueSetup(ctx, step.state, {
      kind: 'form',
      values: { key: '00000000-0000-00' },
    });
    expect(wrongKey).toMatchObject({
      kind: 'error',
      errorCode: 'wrong_code',
      detail: 'AccessToken error',
    });

    // 3. Gateway refuses with another actionResult => refused with detail
    gw.refuseAllWritesWith = 'Bridge busy';
    const refused = await integ.continueSetup(ctx, step.state, { kind: 'form', values: { key: KEY_A } });
    expect(refused).toMatchObject({ kind: 'error', errorCode: 'refused', detail: 'Bridge busy' });
    gw.refuseAllWritesWith = null;

    // 4. Blank host on manual form => not_found
    const manual = await integ.beginSetup(ctx, { found: null, host: null });
    expect(manual.kind).toBe('step');
    if (manual.kind === 'step') {
      const noHost = await integ.continueSetup(ctx, manual.state, {
        kind: 'form',
        values: { host: '   ', key: KEY_A },
      });
      expect(noHost).toMatchObject({ kind: 'error', errorCode: 'not_found' });
    }

    // 5. Socket send error => not_reached with OS message as detail
    gw.sendError = new Error('send EHOSTUNREACH 192.0.2.50');
    const unreach = await integ.beginSetup(ctx, { found: null, host: '192.0.2.50' });
    expect(unreach).toMatchObject({
      kind: 'error',
      errorCode: 'not_reached',
      detail: 'send EHOSTUNREACH 192.0.2.50',
    });
    gw.sendError = null;

    // 6. Timeout when gateway drops packets => timed_out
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
    emptyGw.ignoreBridgeWrites = true; // bridge ignores WriteDevice aimed at bridge MAC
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

    // If an empty bridge DOES answer AccessToken error on bridge writes, reject with wrong_code.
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
  it('syncs all blind types, survives one unresponsive blind, and applies multicast Report & Heartbeat push', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    // Make curtain fail ReadDevice on startup: the other 6 devices must still load cleanly.
    must(gw.blinds.get('02005e0000100005')).dropReads = true;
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
      tilt: 50,
      coverState: 'closed',
    });
    expect(inst.stateOf('02005e0000100003', CAP_COVER_TOP)?.position).toBe(80);
    expect(inst.stateOf('02005e0000100003', CAP_COVER_BOTTOM)?.position).toBe(20);
    expect(inst.stateOf('02005e0000100004', CAP_COVER_TOP)?.position).toBe(100);
    expect(inst.stateOf('02005e0000100004', CAP_COVER_BOTTOM)?.position).toBe(0);
    expect(inst.stateOf('02005e0000100005', CAP_COVER)?.available).toBe(false);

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

    // Multicast Report pushes live position, tilt, and battery updates.
    transport.pushMulticast(
      gw.makeReport('02005e0000100002', { currentPosition: 25, currentAngle: 180, batteryLevel: 730 }),
    );
    expect(inst.stateOf('02005e0000100002', CAP_COVER)).toMatchObject({
      available: true,
      position: 75,
      tilt: 100,
      coverState: 'open',
    });
    expect(inst.stateOf('02005e0000100002', CAP_BATTERY)?.value).toBe(50);

    // Curtain comes alive via multicast Report (and gains its real curtain deviceClass).
    must(gw.blinds.get('02005e0000100005')).dropReads = false;
    transport.pushMulticast(gw.makeReport('02005e0000100005', { currentPosition: 50 }));
    expect(inst.stateOf('02005e0000100005', CAP_COVER)).toMatchObject({
      available: true,
      position: 50,
      coverState: 'open',
    });
    const curtainDev = must(inst.devices().find((d) => d.key === '02005e0000100005'));
    expect(curtainDev.capabilities[0]?.meta.deviceClass).toBe('curtain');

    // Multicast Heartbeat updates token and triggers device refresh when numberOfDevices changes.
    gw.token = TOKEN_2;
    transport.pushMulticast(gw.makeHeartbeat({ token: TOKEN_2, numberOfDevices: 7 }));
    await flushMicrotasks();

    // Add an 8th blind and announce numberOfDevices: 8 in the next Heartbeat.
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

  it('executes cover, tilt, dual-motor, switch, and door actions, confirms with ReadDevice, and handles every error code', async () => {
    const transport = new FakeUdpTransport();
    const gw = buildSampleGateway();
    transport.addGateway(gw);

    const integ = createMotionBlindsIntegration({
      transport,
      instance: {
        requestTimeoutMs: 300,
        readRetryDelayMs: 50,
        postCommandReadDelayMs: 1000,
      },
    });
    const ctx = fakeContext();
    const events = recordEvents();
    const inst = await integ.start(ctx, makeConfig(), events);

    // 1. Roller blind set_cover position (Whombat 40 => gateway targetPosition 60), optimistic closing -> ReadDevice settles.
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
    expect(inst.stateOf('02005e0000100001', CAP_COVER)).toMatchObject({
      position: 40,
      coverState: 'open',
    });

    // 2. Venetian blind tilt (Whombat 25% => gateway targetAngle 45°).
    const tiltRes = await inst.act({
      deviceKey: '02005e0000100002',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'set_cover', tilt: 25 },
    });
    expect(tiltRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    ctx.advance(1000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100002', CAP_COVER)?.tilt).toBe(25);

    // 3. TDBU top & bottom independent actions.
    const tdbuRes = await inst.act({
      deviceKey: '02005e0000100003',
      capabilityKey: CAP_COVER_BOTTOM,
      kind: 'cover',
      action: { kind: 'set_cover', position: 50 },
    });
    expect(tdbuRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    ctx.advance(1000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100003', CAP_COVER_BOTTOM)?.position).toBe(50);
    expect(inst.stateOf('02005e0000100003', CAP_COVER_TOP)?.position).toBe(80);

    // 4. Double roller open/stop.
    const drClose = await inst.act({
      deviceKey: '02005e0000100004',
      capabilityKey: CAP_COVER_TOP,
      kind: 'cover',
      action: { kind: 'set_cover', command: 'close' },
    });
    expect(drClose).toEqual({ outcome: 'done', errorCode: null, detail: null });
    ctx.advance(1000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100004', CAP_COVER_TOP)).toMatchObject({
      position: 0,
      coverState: 'closed',
    });

    // 5. Switch toggle (off -> on).
    expect(inst.stateOf('02005e0000100007', CAP_SWITCH)?.on).toBe(false);
    const swRes = await inst.act({
      deviceKey: '02005e0000100007',
      capabilityKey: CAP_SWITCH,
      kind: 'switch',
      action: { kind: 'toggle' },
    });
    expect(swRes).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('02005e0000100007', CAP_SWITCH)?.on).toBe(true);

    // 6. Token rotation recovery for an ordinary blind: gateway rotates token silently; first write gets
    //    AccessToken error with new token, client retries once and succeeds.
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

    // 7. Door/Gate safety: RollerGate accepts door open/close/stop, refuses lock, and NEVER auto-retries!
    const gateOpen = await inst.act({
      deviceKey: '02005e0000100006',
      capabilityKey: CAP_COVER,
      kind: 'cover',
      action: { kind: 'door', command: 'open' },
    });
    expect(gateOpen).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Rotate token again and issue a door command on RollerGate: must NOT retry automatically!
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

    // Refused by gateway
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

    // Timeout on WriteDevice => not_confirmed and sent ONLY once (never resent)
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

    // Socket send error => not_reached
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

    // Heartbeats keep the gateway answering.
    ctx.advance(10000);
    transport.pushMulticast(gw.makeHeartbeat());
    ctx.advance(10000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true]);

    // Gateway stops answering completely: after heartbeatTimeoutMs the probe fails -> health(false) and stale: true.
    gw.online = false;
    ctx.advance(15000); // triggers health check probe
    await flushMicrotasks();
    ctx.advance(200); // attempt 1 timeout
    await flushMicrotasks();
    ctx.advance(50); // retry delay
    await flushMicrotasks();
    ctx.advance(200); // attempt 2 timeout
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

    // First reconnect attempt (2s) still fails while offline, backing off to 4s.
    ctx.advance(2000);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();
    ctx.advance(50);
    await flushMicrotasks();
    ctx.advance(200);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    // Gateway comes back before the 4s retry with an updated blind position -> health(true) and fresh state!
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

    // Multicast socket error reopens multicast listener after backoff without dropping unicast health.
    transport.emitMulticastError(new Error('network reset'));
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(0);
    ctx.advance(2000);
    await flushMicrotasks();
    expect(transport.openMulticastSockets.size).toBe(1);

    // Slow safety-net poll catches a missed Report change.
    must(gw.blinds.get('02005e0000100001')).data.currentPosition = 85; // Whombat 15
    ctx.advance(60000);
    await flushMicrotasks();
    expect(inst.stateOf('02005e0000100001', CAP_COVER)?.position).toBe(15);

    // Aborting ctx.signal shuts down every socket and timer cleanly (no further traffic on clock advance).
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

    // Gateway boots and sends a Heartbeat -> health(true) and full sync runs automatically!
    gw.online = true;
    transport.pushMulticast(gw.makeHeartbeat());
    await flushMicrotasks();

    expect(events.healths).toEqual([false, true]);
    expect(inst.devices()).toHaveLength(7);

    await inst.stop();
    await inst.stop(); // idempotent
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
            data: [], // standalone Wi-Fi motor returning empty data list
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
            data: { type: BLIND_TYPE.Curtain, currentPosition: 40, wirelessMode: 1, RSSI: -52 },
          }),
        ];
      }
      if (msg.msgType === 'WriteDevice') {
        writeCalls++;
        if (writeCalls === 1) {
          // Simulate older firmware that refuses with AccessToken error without echoing the new token.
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
            data: { type: BLIND_TYPE.Curtain, currentPosition: 0, wirelessMode: 1, RSSI: -52 },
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
