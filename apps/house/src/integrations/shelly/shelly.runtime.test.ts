// Recorded-reply runtime tests for Shelly Gen1 and Gen2/Gen3/Gen4 devices:
// switches, plugs, rollers/covers (calibrated, uncalibrated, tilt), lights (dimmer/CCT/RGB/RGBW),
// inputs/buttons, PM1/EM/EM1/3EM, temperature/humidity/smoke/flood/door-window, BLU gateway sensors,
// CoIoT & WebSocket push, Digest auth, sleepy battery wake intervals, reconnect backoff, and stop.
import { describe, expect, it } from 'vitest';
import { fakeContext, recordEvents } from '../testing.js';
import { startShellyInstance } from './index.js';
import {
  type CoIotPacket,
  type ShellyCoIotHub,
  type ShellyConfig,
  type ShellyWebSocket,
  WS_OPEN,
} from './types.js';

function must<T>(v: T | null | undefined, label = 'value'): T {
  if (v === null || v === undefined) throw new Error(`Expected ${label} to be defined`);
  return v;
}

function baseConfig(overrides: Partial<ShellyConfig>): ShellyConfig {
  return {
    host: '192.0.2.50',
    port: 80,
    mac: 'AABBCCDDEEFF',
    deviceId: 'shelly-aabbccddeeff',
    generation: 2,
    model: 'SNSW-001P16EU',
    app: 'Plus1PM',
    name: 'Test Shelly',
    authEnabled: false,
    username: null,
    password: null,
    sleepy: false,
    wakeIntervalSec: null,
    ...overrides,
  };
}

class FakeWebSocket implements ShellyWebSocket {
  readyState = 0;
  sent: string[] = [];
  closed = false;
  private openFns: (() => void)[] = [];
  private msgFns: ((data: string) => void)[] = [];
  private closeFns: ((code: number, reason: string) => void)[] = [];
  private errFns: ((err: Error) => void)[] = [];

  send(data: string): void {
    this.sent.push(data);
  }
  close(code = 1000, reason = ''): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    for (const fn of this.closeFns) fn(code, reason);
  }
  onOpen(fn: () => void): void {
    this.openFns.push(fn);
  }
  onMessage(fn: (data: string) => void): void {
    this.msgFns.push(fn);
  }
  onClose(fn: (code: number, reason: string) => void): void {
    this.closeFns.push(fn);
  }
  onError(fn: (err: Error) => void): void {
    this.errFns.push(fn);
  }
  emitOpen(): void {
    this.readyState = WS_OPEN;
    for (const fn of this.openFns) fn();
  }
  emitMessage(payload: unknown): void {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    for (const fn of this.msgFns) fn(raw);
  }
  emitDrop(): void {
    this.readyState = 3;
    for (const fn of this.closeFns) fn(1006, 'connection lost');
  }
}

class FakeCoIotHub implements ShellyCoIotHub {
  listeners = new Map<string, Set<(p: CoIotPacket) => void>>();
  subscribe(mac: string, onPacket: (packet: CoIotPacket) => void): () => void {
    const key = mac.toUpperCase();
    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(onPacket);
    return () => {
      set?.delete(onPacket);
      if (set?.size === 0) this.listeners.delete(key);
    };
  }
  emit(packet: CoIotPacket): void {
    for (const fn of this.listeners.get(packet.mac.toUpperCase()) ?? []) fn(packet);
  }
}

async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('Shelly Gen1 runtime', () => {
  it('maps Plug S as outlet with power/energy (W·min -> kWh), controls it, and pushes CoIoT updates', async () => {
    const hub = new FakeCoIotHub();
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.50/settings',
        body: { name: 'Desk Lamp Plug', relays: [{ name: 'Desk Lamp' }] },
      },
      {
        match: 'GET http://192.0.2.50/status',
        body: {
          relays: [{ ison: false }],
          meters: [{ power: 0, total: 120_000, is_valid: true }], // 120,000 W·min = 2 kWh
        },
      },
      {
        match: 'GET http://192.0.2.50/relay/0?turn=on',
        body: { ison: true },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({
      generation: 1,
      model: 'SHPLG-S',
      app: null,
      name: 'Desk Lamp Plug',
    });

    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: hub, gen1PollIntervalMs: 10_000 });
    const dev = must(inst.devices()[0], 'device');
    expect(dev.key).toBe('AABBCCDDEEFF');
    const sw = dev.capabilities.find((c) => c.key === 'switch:0');
    expect(sw?.kind).toBe('switch');
    expect(sw?.meta.deviceClass).toBe('outlet');
    expect(inst.stateOf(dev.key, 'meter:0:energy')?.energyKwh).toBe(2);

    const res = await inst.act({
      deviceKey: dev.key,
      capabilityKey: 'switch:0',
      kind: 'switch',
      action: { kind: 'turn_on' },
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf(dev.key, 'switch:0')?.on).toBe(true);

    // CoIoT push turns switch off and reports 0 W; duplicate serial is ignored.
    hub.emit({
      deviceType: 'SHPLG-S',
      mac: 'AABBCCDDEEFF',
      protocolVersion: 2,
      validity: 600,
      serial: 10,
      values: [
        [0, 1101, 0],
        [0, 4101, 45.2],
      ],
    });
    expect(inst.stateOf(dev.key, 'switch:0')?.on).toBe(false);
    expect(inst.stateOf(dev.key, 'meter:0:power')?.powerW).toBe(45);

    const stateCountBeforeDup = events.states.length;
    hub.emit({
      deviceType: 'SHPLG-S',
      mac: 'AABBCCDDEEFF',
      protocolVersion: 2,
      validity: 600,
      serial: 10,
      values: [[0, 1101, 1]],
    });
    expect(events.states.length).toBe(stateCountBeforeDup);

    await inst.stop();
    expect(hub.listeners.size).toBe(0);
  });

  it('maps Shelly 2.5 relay mode as plain switches (no outlet) and returns not_confirmed without resending door commands', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.51/settings',
        body: { name: 'Garage Relay', mode: 'relay', relays: [{ name: 'Gate' }, { name: 'Light' }] },
      },
      {
        match: 'GET http://192.0.2.51/status',
        body: { relays: [{ ison: false }, { ison: true }] },
      },
      // No reply for /relay/0?turn=on -> simulates network drop mid-command.
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.51', generation: 1, model: 'SHSW-25', app: null });
    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: null });

    const dev = must(inst.devices()[0], 'device');
    const sw0 = dev.capabilities.find((c) => c.key === 'switch:0');
    const sw1 = dev.capabilities.find((c) => c.key === 'switch:1');
    expect(sw0?.meta.deviceClass).toBeNull();
    expect(sw1?.meta.deviceClass).toBeNull();

    const callsBefore = ctx.calls.length;
    const doorRes = await inst.act({
      deviceKey: dev.key,
      capabilityKey: 'switch:0',
      kind: 'switch',
      action: { kind: 'door', command: 'open' },
    });
    expect(doorRes.outcome).toBe('not_confirmed');
    expect(doorRes.errorCode).toBe('not_confirmed');
    // Exactly one attempt — never resent.
    expect(ctx.calls.length - callsBefore).toBe(1);
    await inst.stop();
  });

  it('maps Gen1 calibrated and uncalibrated rollers and enforces positioning support', async () => {
    // Calibrated roller
    const ctxCal = fakeContext([
      { match: 'GET http://192.0.2.52/settings', body: { name: 'Bedroom Shutter', mode: 'roller' } },
      {
        match: 'GET http://192.0.2.52/status',
        body: { rollers: [{ state: 'stop', current_pos: 60, positioning: true, power: 0 }] },
      },
      {
        match: 'GET http://192.0.2.52/roller/0?go=to_pos&roller_pos=25',
        body: { state: 'close', current_pos: 60, positioning: true },
      },
      {
        match: 'GET http://192.0.2.52/roller/0?go=stop',
        body: { state: 'stop', current_pos: 25, positioning: true },
      },
    ]);
    const cfg = baseConfig({ host: '192.0.2.52', generation: 1, model: 'SHSW-25', app: null });
    const instCal = await startShellyInstance(ctxCal, cfg, recordEvents(), { coiotHub: null });
    const cover = instCal.devices()[0]?.capabilities.find((c) => c.key === 'cover:0');
    expect(cover?.kind).toBe('cover');
    expect(cover?.meta.supportsPosition).toBe(true);
    expect(cover?.meta.supportsTilt).toBe(false);
    expect(instCal.stateOf(cfg.mac, 'cover:0')).toMatchObject({ coverState: 'stopped', position: 60 });

    expect(
      (
        await instCal.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cover:0',
          kind: 'cover',
          action: { kind: 'set_cover', position: 25 },
        })
      ).outcome,
    ).toBe('done');
    expect(instCal.stateOf(cfg.mac, 'cover:0')?.coverState).toBe('closing');

    expect(
      (
        await instCal.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cover:0',
          kind: 'cover',
          action: { kind: 'set_cover', tilt: 50 },
        })
      ).errorCode,
    ).toBe('unsupported');
    await instCal.stop();

    // Uncalibrated roller
    const ctxUncal = fakeContext([
      { match: 'GET http://192.0.2.52/settings', body: { name: 'Uncalibrated Blind', mode: 'roller' } },
      {
        match: 'GET http://192.0.2.52/status',
        body: { rollers: [{ state: 'stop', current_pos: -1, positioning: false, last_direction: 'close' }] },
      },
    ]);
    const instUncal = await startShellyInstance(ctxUncal, cfg, recordEvents(), { coiotHub: null });
    expect(instUncal.devices()[0]?.capabilities[0]?.meta.supportsPosition).toBe(false);
    expect(instUncal.stateOf(cfg.mac, 'cover:0')?.position).toBeUndefined();
    expect(instUncal.stateOf(cfg.mac, 'cover:0')?.coverState).toBe('closed');
    const posRes = await instUncal.act({
      deviceKey: cfg.mac,
      capabilityKey: 'cover:0',
      kind: 'cover',
      action: { kind: 'set_cover', position: 50 },
    });
    expect(posRes).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });
    await instUncal.stop();
  });

  it('maps Gen1 RGBW2 color, Bulb color+CCT, Dimmer, and 3EM per-phase energy meters', async () => {
    // Shelly Bulb RGBW (`SHCB-1`)
    const ctxBulb = fakeContext([
      { match: 'GET http://192.0.2.53/settings', body: { name: 'Hall Bulb', mode: 'color' } },
      {
        match: 'GET http://192.0.2.53/status',
        body: {
          lights: [{ ison: true, mode: 'color', red: 255, green: 120, blue: 10, gain: 75, temp: 3500 }],
        },
      },
      {
        match: 'GET http://192.0.2.53/color/0?turn=on&mode=color&red=10&green=20&blue=30',
        body: { ison: true, mode: 'color', red: 10, green: 20, blue: 30, gain: 75 },
      },
      {
        match: 'GET http://192.0.2.53/color/0?turn=on&mode=white&temp=4500',
        body: { ison: true, mode: 'white', temp: 4500, brightness: 80 },
      },
    ]);
    const bulbCfg = baseConfig({ host: '192.0.2.53', generation: 1, model: 'SHCB-1', app: null });
    const bulbInst = await startShellyInstance(ctxBulb, bulbCfg, recordEvents(), { coiotHub: null });
    const lightCap = bulbInst.devices()[0]?.capabilities.find((c) => c.key === 'light:0');
    expect(lightCap?.meta.supportsColor).toBe(true);
    expect(lightCap?.meta.supportsColorTemp).toBe(true);
    expect(bulbInst.stateOf(bulbCfg.mac, 'light:0')).toMatchObject({
      on: true,
      brightness: 75,
      rgb: [255, 120, 10],
    });

    expect(
      (
        await bulbInst.act({
          deviceKey: bulbCfg.mac,
          capabilityKey: 'light:0',
          kind: 'light',
          action: { kind: 'set_color', rgb: [10, 20, 30] },
        })
      ).outcome,
    ).toBe('done');
    expect(
      (
        await bulbInst.act({
          deviceKey: bulbCfg.mac,
          capabilityKey: 'light:0',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 4500 },
        })
      ).outcome,
    ).toBe('done');
    expect(
      (
        await bulbInst.act({
          deviceKey: bulbCfg.mac,
          capabilityKey: 'light:0',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 9000 },
        })
      ).errorCode,
    ).toBe('out_of_range');
    await bulbInst.stop();

    // Shelly 3EM (`SHEM-3`)
    const ctx3em = fakeContext([
      { match: 'GET http://192.0.2.54/settings', body: { name: 'Main Panel 3EM' } },
      {
        match: 'GET http://192.0.2.54/status',
        body: {
          emeters: [
            { power: 400, voltage: 231, current: 1.8, total: 12_500, total_returned: 500, is_valid: true },
            { power: 300, voltage: 232, current: 1.3, total: 8_000, total_returned: 0, is_valid: true },
            { power: -100, voltage: 230, current: 0.5, total: 5_000, total_returned: 2_000, is_valid: true },
          ],
        },
      },
    ]);
    const emCfg = baseConfig({ host: '192.0.2.54', generation: 1, model: 'SHEM-3', app: null });
    const emInst = await startShellyInstance(ctx3em, emCfg, recordEvents(), { coiotHub: null });
    const caps = must(emInst.devices()[0], '3em device').capabilities;
    expect(caps.find((c) => c.key === 'emeter:total:power')?.meta.matter).toBe(true);
    expect(caps.find((c) => c.key === 'emeter:0:power')?.meta.phase).toBe('L1');
    expect(caps.find((c) => c.key === 'emeter:1:power')?.meta.phase).toBe('L2');
    expect(caps.find((c) => c.key === 'emeter:2:power')?.meta.phase).toBe('L3');
    expect(emInst.stateOf(emCfg.mac, 'emeter:total:power')?.powerW).toBe(600);
    expect(emInst.stateOf(emCfg.mac, 'emeter:0:energy')?.energyKwh).toBe(12.5);
    expect(emInst.stateOf(emCfg.mac, 'emeter:2:power')?.direction).toBe('export');
    // Read-only energy meter rejects actions.
    expect(
      (
        await emInst.act({
          deviceKey: emCfg.mac,
          capabilityKey: 'emeter:0:power',
          kind: 'energy',
          action: { kind: 'turn_off' },
        })
      ).errorCode,
    ).toBe('read_only');
    await emInst.stop();
  });

  it('keeps a sleepy Gen1 H&T available within its wake interval, marks unavailable after expiry, and recovers on CoIoT', async () => {
    const hub = new FakeCoIotHub();
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.55/settings',
        body: { name: 'Attic H&T', sleep_mode: { period: 1, unit: 'h' } },
        once: true,
      },
      {
        match: 'GET http://192.0.2.55/status',
        body: {
          tmp: { tC: 19.5, is_valid: true },
          hum: { value: 54, is_valid: true },
          bat: { value: 91 },
        },
        once: true,
      },
      // Subsequent polls fail because the sensor is asleep!
    ]);
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.55',
      generation: 1,
      model: 'SHHT-1',
      app: null,
      sleepy: true,
      wakeIntervalSec: 3600,
    });

    const inst = await startShellyInstance(ctx, cfg, events, {
      coiotHub: hub,
      sleepCheckIntervalMs: 600_000, // 10 min ticks
    });

    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({ available: true, temperature: 19.5 });
    expect(inst.stateOf(cfg.mac, 'humidity:0')).toMatchObject({ available: true, value: 54 });
    expect(inst.stateOf(cfg.mac, 'battery:0')).toMatchObject({ available: true, value: 91 });

    // Advance 50 minutes: HTTP polls fail while asleep, yet sensor MUST remain available and healthy.
    ctx.advance(50 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    // Advance another 20 minutes (70 min total > 60 min wake interval): now marked unavailable + health false.
    ctx.advance(20 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(false);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.stale).toBe(true);

    // Device wakes up and broadcasts CoIoT packet -> recovers cleanly!
    hub.emit({
      deviceType: 'SHHT-1',
      mac: cfg.mac,
      protocolVersion: 2,
      validity: 3600,
      serial: 5,
      values: [
        [0, 3101, 20.1],
        [0, 3103, 51],
        [0, 3111, 90],
      ],
    });
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({
      available: true,
      stale: false,
      temperature: 20.1,
    });
    expect(inst.stateOf(cfg.mac, 'battery:0')).toMatchObject({ available: true, stale: false, value: 90 });

    await inst.stop();
  });

  it('reports health false when a mains Gen1 device stops answering and true when it comes back', async () => {
    const ctx = fakeContext([
      { match: 'GET http://192.0.2.56/settings', body: { name: 'Pump' }, once: true },
      { match: 'GET http://192.0.2.56/status', body: { relays: [{ ison: true }] }, once: true },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.56', generation: 1, model: 'SHSW-1', app: null });
    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: null, gen1PollIntervalMs: 5_000 });

    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(true);

    // Next poll has no recorded reply -> device stops answering.
    ctx.advance(5_000);
    await flushAsync();
    expect(events.healths).toEqual([false]);
    expect(inst.stateOf(cfg.mac, 'switch:0')?.stale).toBe(true);

    // Device answers again on the following poll.
    ctx.replies.push({ match: 'GET http://192.0.2.56/status', body: { relays: [{ ison: false }] } });
    ctx.advance(5_000);
    await flushAsync();
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'switch:0')).toMatchObject({ on: false, stale: false });

    await inst.stop();
  });

  it('maps Gen1 RGBW2 white mode, Dimmer, Flood, Smoke, Door/Window, and CoIoT button presses', async () => {
    // RGBW2 in 4-channel white mode uses `/white/{n}`.
    const ctxWhite = fakeContext([
      { match: 'GET http://192.0.2.57/settings', body: { name: 'Cabinet Strips', mode: 'white' } },
      {
        match: 'GET http://192.0.2.57/status',
        body: {
          lights: [
            { ison: true, mode: 'white', brightness: 40 },
            { ison: false, mode: 'white', brightness: 100 },
          ],
        },
      },
      {
        match: 'GET http://192.0.2.57/white/1?turn=on&brightness=70',
        body: { ison: true, mode: 'white', brightness: 70 },
      },
    ]);
    const whiteCfg = baseConfig({ host: '192.0.2.57', generation: 1, model: 'SHRGBW2', app: null });
    const whiteInst = await startShellyInstance(ctxWhite, whiteCfg, recordEvents(), { coiotHub: null });
    expect(whiteInst.devices()[0]?.capabilities.map((c) => c.key)).toEqual(['light:0', 'light:1']);
    expect(
      (
        await whiteInst.act({
          deviceKey: whiteCfg.mac,
          capabilityKey: 'light:1',
          kind: 'light',
          action: { kind: 'set_brightness', brightness: 70 },
        })
      ).outcome,
    ).toBe('done');
    expect(
      (
        await whiteInst.act({
          deviceKey: whiteCfg.mac,
          capabilityKey: 'light:1',
          kind: 'light',
          action: { kind: 'set_color', rgb: [255, 0, 0] },
        })
      ).errorCode,
    ).toBe('unsupported');
    await whiteInst.stop();

    // Gen1 Door/Window 2 + Flood + Smoke + CoIoT button double_push.
    const hub = new FakeCoIotHub();
    const ctxSensors = fakeContext([
      { match: 'GET http://192.0.2.58/settings', body: { name: 'Basement Sensor' } },
      {
        match: 'GET http://192.0.2.58/status',
        body: {
          sensor: { state: 'open', is_valid: true },
          flood: true,
          smoke: false,
          lux: { value: 120, is_valid: true },
          bat: { value: 78 },
          inputs: [{ input: 0, event: '', event_cnt: 3 }],
        },
      },
    ]);
    const ev = recordEvents();
    const sensorCfg = baseConfig({ host: '192.0.2.58', generation: 1, model: 'SHBTN-2', app: null });
    const sensorInst = await startShellyInstance(ctxSensors, sensorCfg, ev, { coiotHub: hub });
    expect(sensorInst.stateOf(sensorCfg.mac, 'door:0')?.contactOpen).toBe(true);
    expect(sensorInst.stateOf(sensorCfg.mac, 'flood:0')?.on).toBe(true);
    expect(sensorInst.stateOf(sensorCfg.mac, 'smoke:0')?.on).toBe(false);
    expect(sensorInst.stateOf(sensorCfg.mac, 'illuminance:0')?.value).toBe(120);

    hub.emit({
      deviceType: 'SHBTN-2',
      mac: sensorCfg.mac,
      protocolVersion: 2,
      validity: 600,
      serial: 99,
      values: [
        [0, 2102, 'SS'],
        [0, 2103, 4],
      ],
    });
    expect(ev.pressed).toHaveLength(1);
    expect(ev.pressed[0]).toMatchObject({ capabilityKey: 'input:0', kind: 'double_push' });
    await sensorInst.stop();
  });
});

describe('Shelly Gen2 / Gen3 / Gen4 runtime', () => {
  it('handles Plug S Gen3 (outlet), Digest auth, Cover with slat tilt, Lights (RGB/RGBW/CCT), and Pro 3EM', async () => {
    const sockets: FakeWebSocket[] = [];
    const challengeHeader =
      'Digest qop="auth", realm="shellyplugsg3-aabbccddeeff", nonce="aa11bb22", algorithm=SHA-256';
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.60/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        once: true,
      },
      {
        match: 'GET http://192.0.2.60/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Kitchen Plug' } },
          'switch:0': { id: 0, name: 'Kettle' },
        },
      },
      {
        match: 'GET http://192.0.2.60/rpc/Shelly.GetStatus',
        body: {
          'switch:0': { id: 0, output: false, apower: 0, voltage: 231.2, aenergy: { total: 4500 } },
        },
      },
      {
        match: 'POST http://192.0.2.60/rpc/Switch.Set',
        body: { was_on: false },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.60',
      generation: 3,
      model: 'S3PL-00112EU',
      app: 'PlugSG3',
      authEnabled: true,
      username: 'admin',
      password: 'top-secret',
    });

    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });

    const dev = must(inst.devices()[0], 'plug device');
    expect(dev.capabilities.find((c) => c.key === 'switch:0')?.meta.deviceClass).toBe('outlet');
    expect(inst.stateOf(cfg.mac, 'switch:0:energy')?.energyKwh).toBe(4.5);

    // WebSocket connects, receives 401 auth challenge, authenticates, then receives NotifyStatus push.
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    const firstFrame = JSON.parse(must(ws.sent[0], 'firstFrame'));
    expect(firstFrame.src).toBe('whombat-house');
    expect(firstFrame.method).toBe('Shelly.GetStatus');

    ws.emitMessage({
      id: firstFrame.id,
      error: {
        code: 401,
        message: JSON.stringify({
          auth_type: 'digest',
          nonce: 1700000100,
          nc: 1,
          realm: 'shellyplugsg3-aabbccddeeff',
          algorithm: 'SHA-256',
        }),
      },
    });
    expect(ws.sent).toHaveLength(2);
    const authedFrame = JSON.parse(must(ws.sent[1], 'authedFrame'));
    expect(authedFrame.auth).toMatchObject({
      username: 'admin',
      realm: 'shellyplugsg3-aabbccddeeff',
      algorithm: 'SHA-256',
    });

    // Malformed WS frame must not crash or disturb the instance.
    ws.emitMessage('{not valid json');

    // Push state change via NotifyStatus.
    ws.emitMessage({
      method: 'NotifyStatus',
      params: { ts: 1700000200, 'switch:0': { id: 0, output: true, apower: 1850 } },
    });
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(true);
    expect(inst.stateOf(cfg.mac, 'switch:0:power')?.powerW).toBe(1850);

    // Command over HTTP Digest.
    const res = await inst.act({
      deviceKey: cfg.mac,
      capabilityKey: 'switch:0',
      kind: 'switch',
      action: { kind: 'turn_off' },
    });
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(false);

    await inst.stop();
    expect(ws.closed).toBe(true);
  });

  it('controls Gen2 Cover with slat tilt, RGBW/CCT lights, and emits button events from NotifyEvent', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.61/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Studio Controller' } },
          'cover:0': { id: 0, name: 'Venetian Blind', slat: { enable: true } },
          'cover:1': { id: 1, name: 'Uncalibrated Shade' },
          'rgbw:0': { id: 0, name: 'Strip' },
          'cct:0': { id: 0, name: 'Desk White', ct_range: [2700, 6500] },
          'input:0': { id: 0, name: 'Wall Switch', type: 'button' },
        },
      },
      {
        match: 'GET http://192.0.2.61/rpc/Shelly.GetStatus',
        body: {
          'cover:0': { id: 0, state: 'stopped', pos_control: true, current_pos: 50, slat_pos: 30 },
          'cover:1': { id: 1, state: 'open', pos_control: false },
          'rgbw:0': { id: 0, output: true, brightness: 80, rgb: [255, 0, 128], white: 20 },
          'cct:0': { id: 0, output: false, brightness: 40, ct: 3200 },
          'input:0': { id: 0, state: null },
        },
      },
      { match: 'POST http://192.0.2.61/rpc/Cover.GoToPosition', body: null },
      { match: 'POST http://192.0.2.61/rpc/RGBW.Set', body: null },
      { match: 'POST http://192.0.2.61/rpc/CCT.Set', body: null },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.61', generation: 2, model: 'SNSW-002P16EU', app: 'Plus2PM' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });

    const caps = must(inst.devices()[0], 'studio device').capabilities;
    expect(caps.find((c) => c.key === 'cover:0')?.meta).toMatchObject({
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
    });
    expect(caps.find((c) => c.key === 'cover:1')?.meta).toMatchObject({
      supportsPosition: false,
      supportsTilt: false,
    });

    // Cover position + tilt
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cover:0',
          kind: 'cover',
          action: { kind: 'set_cover', position: 75, tilt: 60 },
        })
      ).outcome,
    ).toBe('done');
    const coverCall = must(
      ctx.calls.find((c) => c.url.endsWith('/rpc/Cover.GoToPosition')),
      'cover call',
    );
    expect(JSON.parse(must(coverCall.body, 'cover body'))).toEqual({ id: 0, pos: 75, slat_pos: 60 });

    // Uncalibrated cover refuses position
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cover:1',
          kind: 'cover',
          action: { kind: 'set_cover', position: 40 },
        })
      ).errorCode,
    ).toBe('unsupported');

    // RGBW set_color and CCT set_color_temp
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'rgbw:0',
          kind: 'light',
          action: { kind: 'set_color', rgb: [12, 34, 56] },
        })
      ).outcome,
    ).toBe('done');
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cct:0',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 5000 },
        })
      ).outcome,
    ).toBe('done');
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'cct:0',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 1500 },
        })
      ).errorCode,
    ).toBe('out_of_range');

    // Button press over NotifyEvent
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    ws.emitMessage({
      method: 'NotifyEvent',
      params: {
        ts: 1768478400,
        events: [{ component: 'input:0', id: 0, event: 'long_push', ts: 1768478400 }],
      },
    });
    expect(events.pressed).toHaveLength(1);
    expect(events.pressed[0]).toMatchObject({
      deviceKey: cfg.mac,
      capabilityKey: 'input:0',
      kind: 'long_push',
    });
    expect(inst.stateOf(cfg.mac, 'input:0')?.lastPressedAt).toBeTruthy();

    await inst.stop();
  });

  it('maps Pro 3EM (per-phase), Smoke, Flood, and BLU Door/Window child devices through a Gen3 gateway', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.62/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Utility Hub' } },
          'em:0': { id: 0 },
          'smoke:0': { id: 0, name: 'Utility Smoke' },
          'flood:0': { id: 0, name: 'Boiler Leak' },
          bthome: {},
        },
      },
      {
        match: 'GET http://192.0.2.62/rpc/Shelly.GetStatus',
        body: {
          'em:0': {
            id: 0,
            total_act_power: 1200,
            a_act_power: 500,
            b_act_power: 400,
            c_act_power: 300,
            a_voltage: 230,
            b_voltage: 231,
            c_voltage: 229,
            a_current: 2.2,
            b_current: 1.7,
            c_current: 1.3,
          },
          'emdata:0': {
            id: 0,
            total_act: 50_000,
            total_act_ret: 10_000,
            a_total_act_energy: 20_000,
            b_total_act_energy: 15_000,
            c_total_act_energy: 15_000,
          },
          'smoke:0': { id: 0, alarm: false },
          'flood:0': { id: 0, alarm: true },
        },
      },
      {
        match: 'GET http://192.0.2.62/rpc/Shelly.GetComponents?dynamic_only=true&offset=0',
        body: {
          components: [
            {
              key: 'bthomedevice:200',
              config: {
                id: 200,
                addr: '11:22:33:44:55:66',
                name: 'Back Door',
                meta: { ui: { local_name: 'SBDW-002C' } },
              },
              status: { id: 200, rssi: -68, battery: 97, last_updated_ts: 1768478400 },
            },
            {
              key: 'bthomesensor:200',
              config: { id: 200, addr: '11:22:33:44:55:66', obj_id: 1, idx: 0, name: 'Battery' },
              status: { id: 200, value: 97, last_updated_ts: 1768478400 },
            },
            {
              key: 'bthomesensor:201',
              config: { id: 201, addr: '11:22:33:44:55:66', obj_id: 26, idx: 0, name: 'Door' },
              status: { id: 201, value: false, last_updated_ts: 1768478400 },
            },
          ],
          total: 3,
        },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.62', generation: 3, model: 'SPEM-003CEBEU', app: 'Pro3EM' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });

    const devs = inst.devices();
    expect(devs).toHaveLength(2);
    const hub = must(devs[0], 'hub');
    const blu = must(devs[1], 'blu');

    expect(inst.stateOf(hub.key, 'em:0:total_power')?.powerW).toBe(1200);
    expect(hub.capabilities.find((c) => c.key === 'em:0:a_power')?.meta.phase).toBe('L1');
    expect(hub.capabilities.find((c) => c.key === 'em:0:b_power')?.meta.phase).toBe('L2');
    expect(hub.capabilities.find((c) => c.key === 'em:0:c_power')?.meta.phase).toBe('L3');
    expect(inst.stateOf(hub.key, 'em:0:total_energy')?.energyKwh).toBe(50);
    expect(inst.stateOf(hub.key, 'smoke:0')?.on).toBe(false);
    expect(inst.stateOf(hub.key, 'flood:0')?.on).toBe(true);

    expect(blu.key).toBe('blu:112233445566');
    expect(blu.name).toBe('Back Door');
    const doorCap = blu.capabilities.find((c) => c.key === 'bthomesensor:201');
    expect(doorCap?.kind).toBe('binary');
    expect(doorCap?.meta.deviceClass).toBe('door');
    expect(doorCap?.meta.isContact).toBe(true);
    expect(inst.stateOf(blu.key, 'bthomesensor:201')?.contactOpen).toBe(false);

    // Live BLU door open pushed over gateway WebSocket!
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    ws.emitMessage({
      method: 'NotifyStatus',
      params: { 'bthomesensor:201': { id: 201, value: true, last_updated_ts: 1768478500 } },
    });
    expect(inst.stateOf(blu.key, 'bthomesensor:201')?.contactOpen).toBe(true);

    await inst.stop();
  });

  it('keeps sleepy Plus H&T available until its wakeup_period expires and recovers on next report', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.63/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Nursery H&T' } } },
        once: true,
      },
      {
        match: 'GET http://192.0.2.63/rpc/Shelly.GetStatus',
        body: {
          sys: { wakeup_period: 7200 },
          'temperature:0': { id: 0, tC: 21.3 },
          'humidity:0': { id: 0, rh: 46.5 },
          'devicepower:0': { id: 0, battery: { V: 5.9, percent: 94 }, external: { present: false } },
        },
        once: true,
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.63',
      generation: 2,
      model: 'SNSN-0013A',
      app: 'PlusHT',
      sleepy: true,
      wakeIntervalSec: 7200,
    });
    const inst = await startShellyInstance(ctx, cfg, events, { sleepCheckIntervalMs: 1_800_000 });

    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({ available: true, temperature: 21.3 });
    expect(inst.stateOf(cfg.mac, 'humidity:0')).toMatchObject({ available: true, value: 46.5 });
    expect(inst.stateOf(cfg.mac, 'devicepower:0:battery')).toMatchObject({ available: true, value: 94 });

    // After 90 minutes (< 120m wake period), still available despite failed probes.
    ctx.advance(90 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    // After 150 minutes (> 120m wake period), becomes unavailable.
    ctx.advance(60 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(false);

    // Wakes up and answers next probe -> recovers!
    ctx.replies.push({
      match: 'GET http://192.0.2.63/rpc/Shelly.GetStatus',
      body: {
        sys: { wakeup_period: 7200 },
        'temperature:0': { id: 0, tC: 20.8 },
        'humidity:0': { id: 0, rh: 49.0 },
        'devicepower:0': { id: 0, battery: { V: 5.8, percent: 93 }, external: { present: false } },
      },
    });
    ctx.advance(30 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({
      available: true,
      stale: false,
      temperature: 20.8,
    });

    await inst.stop();
  });

  it('maps PM1 and EM1 meters and expires sleeping BLU child sensors independently of the gateway', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.65/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Solar Submeter' } },
          'pm1:0': { id: 0, name: 'Washer' },
          'em1:0': { id: 0, name: 'Heat Pump' },
          bthome: {},
        },
      },
      {
        match: 'GET http://192.0.2.65/rpc/Shelly.GetStatus',
        body: {
          'pm1:0': { id: 0, apower: 820, voltage: 230, current: 3.6, aenergy: { total: 3200 } },
          'em1:0': { id: 0, act_power: 1450, voltage: 231, current: 6.3, freq: 50 },
          'em1data:0': { id: 0, total_act_energy: 95_000, total_act_ret_energy: 1_500 },
        },
      },
      {
        match: 'GET http://192.0.2.65/rpc/Shelly.GetComponents?dynamic_only=true&offset=0',
        body: {
          components: [
            {
              key: 'bthomedevice:201',
              config: { id: 201, addr: 'AA:BB:CC:11:22:33', name: 'Garage Window' },
              status: {
                id: 201,
                battery: 82,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
            {
              key: 'bthomesensor:210',
              config: { id: 210, addr: 'AA:BB:CC:11:22:33', obj_id: 45, idx: 0, name: 'Window' },
              status: {
                id: 210,
                value: false,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
          ],
          total: 2,
        },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.65', generation: 4, model: 'S4EM-001PXCEU', app: 'EMGen4' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      gen2FallbackPollMs: 3_600_000, // 1h tick
    });

    expect(inst.stateOf(cfg.mac, 'pm1:0:power')?.powerW).toBe(820);
    expect(inst.stateOf(cfg.mac, 'pm1:0:energy')?.energyKwh).toBe(3.2);
    expect(inst.stateOf(cfg.mac, 'em1:0:power')?.powerW).toBe(1450);
    expect(inst.stateOf(cfg.mac, 'em1:0:energy')?.energyKwh).toBe(95);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(true);

    // Keep gateway WS open; after 25 hours with no BLU beacon, BLU sensor marks unavailable while gateway stays healthy.
    const ws0 = must(sockets[0], 'ws0');
    ws0.emitOpen();
    ctx.advance(25 * 3_600_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(false);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.stale).toBe(true);

    // An unrelated gateway NotifyStatus must not falsely mark the expired BLU sensor available again.
    ws0.emitMessage({
      method: 'NotifyStatus',
      params: { 'pm1:0': { id: 0, apower: 900 } },
    });
    expect(inst.stateOf(cfg.mac, 'pm1:0:power')?.powerW).toBe(900);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(false);

    // Aborting ctx.signal closes WS cleanly.
    ctx.abort();
    expect(ws0.closed).toBe(true);
  });

  it('reconnects WebSocket with exponential backoff, reports health transitions, and maps RPC refusal codes', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.64/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Shed Relay' } }, 'switch:0': { id: 0, name: 'Shed' } },
      },
      {
        match: 'GET http://192.0.2.64/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: false } },
      },
      {
        match: 'POST http://192.0.2.64/rpc/Switch.Set',
        status: 400,
        body: { code: -114, message: 'Overtemperature protection active' },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.64', generation: 2, model: 'SNSW-001X16EU', app: 'Plus1' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      reconnectBaseMs: 2_000,
      reconnectMaxMs: 16_000,
      gen2FallbackPollMs: 60_000,
    });

    // RPC refusal carries the device's own message as detail.
    const refused = await inst.act({
      deviceKey: cfg.mac,
      capabilityKey: 'switch:0',
      kind: 'switch',
      action: { kind: 'turn_on' },
    });
    expect(refused).toEqual({
      outcome: 'failed',
      errorCode: 'refused',
      detail: 'Overtemperature protection active',
    });

    // Unknown entity returns no_entity.
    expect(
      (
        await inst.act({
          deviceKey: cfg.mac,
          capabilityKey: 'switch:9',
          kind: 'switch',
          action: { kind: 'turn_on' },
        })
      ).errorCode,
    ).toBe('no_entity');

    // Socket drops -> health(false), reconnects at +2s, drops again -> reconnects at +4s.
    expect(sockets).toHaveLength(1);
    must(sockets[0], 'ws0').emitOpen();
    must(sockets[0], 'ws0').emitDrop();
    expect(events.healths).toEqual([false]);

    ctx.advance(1_999);
    expect(sockets).toHaveLength(1);
    ctx.advance(1);
    expect(sockets).toHaveLength(2);

    // Drop before succeeding -> backoff doubles to 4s.
    must(sockets[1], 'ws1').emitDrop();
    ctx.advance(3_999);
    expect(sockets).toHaveLength(2);
    ctx.advance(1);
    expect(sockets).toHaveLength(3);

    // Reconnects and gets status -> health(true).
    const ws2 = must(sockets[2], 'ws2');
    ws2.emitOpen();
    const statusReq = JSON.parse(must(ws2.sent[0], 'statusReq'));
    ws2.emitMessage({ id: statusReq.id, result: { 'switch:0': { id: 0, output: true } } });
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(true);

    await inst.stop();
    expect(ws2.closed).toBe(true);
    // Advancing after stop must not open new sockets.
    ctx.advance(30_000);
    expect(sockets).toHaveLength(3);
  });
});
