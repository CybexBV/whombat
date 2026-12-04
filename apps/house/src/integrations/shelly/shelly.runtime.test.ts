// Recorded-reply runtime tests for Shelly Gen1 and Gen2/Gen3/Gen4 devices:
// switches, plugs, rollers/covers (calibrated, uncalibrated, tilt), lights (dimmer/CCT/RGB/RGBW),
// inputs/buttons, PM1/EM/EM1/3EM, temperature/humidity/smoke/flood/door-window, BLU gateway sensors,
// CoIoT & WebSocket push, Digest auth, sleepy battery wake intervals, reconnect backoff, and stop.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { type CoIotSubscriberEntry, matchCoIotSubscribers } from './coiot.js';
import { startShellyInstance } from './index.js';
import {
  type CoIotPacket,
  type OutboundWsRegistration,
  type ShellyCoIotHub,
  type ShellyConfig,
  type ShellyOutboundWsHub,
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
    outboundWsToken: null,
    outboundWsUrl: null,
    ...overrides,
  };
}

class FakeOutboundWsHub implements ShellyOutboundWsHub {
  entries: { port: number; entry: OutboundWsRegistration }[] = [];
  registerCount = 0;
  failNextRegistrations = 0;
  register(port: number, entry: OutboundWsRegistration): () => void {
    this.registerCount += 1;
    if (this.failNextRegistrations > 0) {
      this.failNextRegistrations -= 1;
      entry.onListenError?.(new Error('listen EADDRINUSE: address already in use'));
      return () => {};
    }
    const rec = { port, entry };
    this.entries.push(rec);
    entry.onListening?.();
    return () => {
      const idx = this.entries.indexOf(rec);
      if (idx >= 0) this.entries.splice(idx, 1);
    };
  }
  push(token: string, frame: Record<string, unknown>): void {
    const match = this.entries.find((e) => e.entry.token === token);
    if (!match) throw new Error(`No outbound WS listener registered for token ${token}`);
    match.entry.onFrame(frame);
  }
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
  subscribers = new Set<CoIotSubscriberEntry>();
  subscribe(
    mac: string,
    onPacket: (packet: CoIotPacket) => void,
    opts?: { getHost?: () => string },
  ): () => void {
    const entry: CoIotSubscriberEntry = { mac: mac.toUpperCase(), getHost: opts?.getHost, onPacket };
    this.subscribers.add(entry);
    return () => {
      this.subscribers.delete(entry);
    };
  }
  emit(packet: CoIotPacket): void {
    for (const sub of matchCoIotSubscribers(this.subscribers, packet)) {
      sub.onPacket(packet);
    }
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
    expect(dev.capabilities.find((c) => c.key === 'meter:0:energy')?.meta.nameKey).toBe('energy');
    expect(inst.stateOf(dev.key, 'meter:0:energy')?.energyKwh).toBe(2);

    const res = await inst.act(
      actionRequest({
        deviceKey: dev.key,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    );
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
    expect(hub.subscribers.size).toBe(0);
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
    const doorRes = await inst.act(
      actionRequest({
        deviceKey: dev.key,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    );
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
        await instCal.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cover:0',
            kind: 'cover',
            action: { kind: 'set_cover', position: 25 },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(instCal.stateOf(cfg.mac, 'cover:0')?.coverState).toBe('closing');

    expect(
      (
        await instCal.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cover:0',
            kind: 'cover',
            action: { kind: 'set_cover', tilt: 50 },
          }),
        )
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
    const posRes = await instUncal.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'cover:0',
        kind: 'cover',
        action: { kind: 'set_cover', position: 50 },
      }),
    );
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
      {
        match: 'GET http://192.0.2.53/color/0?turn=on&brightness=55',
        body: { ison: true, mode: 'white', temp: 4500, brightness: 55 },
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
        await bulbInst.act(
          actionRequest({
            deviceKey: bulbCfg.mac,
            capabilityKey: 'light:0',
            kind: 'light',
            action: { kind: 'set_color', rgb: [10, 20, 30] },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(
      (
        await bulbInst.act(
          actionRequest({
            deviceKey: bulbCfg.mac,
            capabilityKey: 'light:0',
            kind: 'light',
            action: { kind: 'set_color_temp', colorTempK: 4500 },
          }),
        )
      ).outcome,
    ).toBe('done');
    // After switching into white mode, set_brightness must send `brightness`, not `gain`.
    expect(
      (
        await bulbInst.act(
          actionRequest({
            deviceKey: bulbCfg.mac,
            capabilityKey: 'light:0',
            kind: 'light',
            action: { kind: 'set_brightness', brightness: 55 },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(bulbInst.stateOf(bulbCfg.mac, 'light:0')?.brightness).toBe(55);
    expect(
      (
        await bulbInst.act(
          actionRequest({
            deviceKey: bulbCfg.mac,
            capabilityKey: 'light:0',
            kind: 'light',
            action: { kind: 'set_color_temp', colorTempK: 9000 },
          }),
        )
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
    expect(caps.find((c) => c.key === 'emeter:total:power')?.meta).toMatchObject({
      matter: true,
      nameKey: 'power',
    });
    expect(caps.find((c) => c.key === 'emeter:0:power')?.meta).toMatchObject({
      phase: 'L1',
      nameKey: 'power',
    });
    expect(caps.find((c) => c.key === 'emeter:1:power')?.meta).toMatchObject({
      phase: 'L2',
      nameKey: 'power',
    });
    expect(caps.find((c) => c.key === 'emeter:2:power')?.meta).toMatchObject({
      phase: 'L3',
      nameKey: 'power',
    });
    expect(caps.find((c) => c.key === 'emeter:0:energy')?.meta).toMatchObject({
      phase: 'L1',
      nameKey: 'energy_in',
    });
    expect(caps.find((c) => c.key === 'emeter:0:ret_energy')?.meta).toMatchObject({
      phase: 'L1',
      nameKey: 'energy_out',
    });
    expect(caps.find((c) => c.key === 'emeter:0:voltage')?.meta).toMatchObject({
      phase: 'L1',
      nameKey: 'voltage',
    });
    expect(caps.find((c) => c.key === 'emeter:0:current')?.meta).toMatchObject({
      phase: 'L1',
      nameKey: 'current',
    });
    expect(emInst.stateOf(emCfg.mac, 'emeter:total:power')?.powerW).toBe(600);
    expect(emInst.stateOf(emCfg.mac, 'emeter:0:energy')?.energyKwh).toBe(12.5);
    expect(emInst.stateOf(emCfg.mac, 'emeter:2:power')?.direction).toBe('export');
    // Read-only energy meter rejects actions.
    expect(
      (
        await emInst.act(
          actionRequest({
            deviceKey: emCfg.mac,
            capabilityKey: 'emeter:0:power',
            kind: 'energy',
            action: { kind: 'turn_off' },
          }),
        )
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

    // Advance 90 minutes (1.5x wake period) and 120 minutes (2.0x): HTTP polls fail while asleep, yet sensor stays available within 2.2x margin.
    ctx.advance(90 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    ctx.advance(30 * 60_000); // 120 min < 132 min (2.2x 60m)
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    // Advance another 20 minutes (140 min total > 132 min = 2.2x wake interval): now marked unavailable + health false.
    ctx.advance(20 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(false);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.stale).toBe(true);

    // Device wakes up and broadcasts a CoIoT packet with a 6-hex short id (`longid: 0`, last 6 of MAC) -> recovers cleanly!
    hub.emit({
      deviceType: 'SHHT-1',
      mac: cfg.mac.slice(-6),
      protocolVersion: 1,
      validity: 3600,
      serial: 5,
      values: [
        [0, 3101, 20.1],
        [0, 3103, 51],
        [0, 3111, 90],
      ],
      remoteAddress: '192.0.2.55',
    });
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({
      available: true,
      stale: false,
      temperature: 20.1,
    });
    expect(inst.stateOf(cfg.mac, 'battery:0')).toMatchObject({ available: true, stale: false, value: 90 });

    // Unchanged CoIoT serial heartbeat refreshes lastReportAt so the sensor stays available past 2.2x.
    ctx.advance(80 * 60_000);
    await flushAsync();
    hub.emit({
      deviceType: 'SHHT-1',
      mac: cfg.mac,
      protocolVersion: 2,
      validity: 3600,
      serial: 5,
      values: [[0, 3101, 20.1]],
    });
    ctx.advance(80 * 60_000); // 160m since first packet, 80m since heartbeat -> still alive!
    await flushAsync();
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    await inst.stop();
  });

  it('maps Shelly 1PM internal tmp to device:temperature (matter:false) and add-on probes to ext_temperature:N with unique keys', async () => {
    const hub = new FakeCoIotHub();
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.59/settings',
        body: { name: 'Boiler 1PM', relays: [{ btn_type: 'momentary' }] },
      },
      {
        match: 'GET http://192.0.2.59/status',
        body: {
          relays: [{ ison: true }],
          meters: [{ power: 150, total: 60_000, is_valid: true }],
          inputs: [{ input: 0, event: '', event_cnt: 1 }],
          tmp: { tC: 48.5, is_valid: true },
          ext_temperature: { '0': { hwID: '28aa', tC: 21.4 }, '1': { hwID: '28bb', tC: 19.2 } },
          ext_humidity: { '0': { hwID: 'dht0', hum: 48 } },
        },
        once: true,
      },
      {
        match: 'GET http://192.0.2.59/status',
        body: {
          relays: [{ ison: true }],
          meters: [{ power: 150, total: 60_000, is_valid: true }],
          inputs: [{ input: 0, event: 'L', event_cnt: 2 }],
          tmp: { tC: 49.0, is_valid: true },
          ext_temperature: { '0': { hwID: '28aa', tC: 21.6 }, '1': { hwID: '28bb', tC: 19.2 } },
          ext_humidity: { '0': { hwID: 'dht0', hum: 49 } },
        },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.59', generation: 1, model: 'SHSW-PM', app: null });
    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: hub, gen1PollIntervalMs: 5_000 });

    const caps = must(inst.devices()[0], '1pm').capabilities;
    const keys = caps.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('temperature:0');

    const internal = caps.find((c) => c.key === 'device:temperature');
    expect(internal?.meta).toMatchObject({
      matter: false,
      nameKey: 'device_temperature',
      deviceClass: 'temperature',
    });
    expect(inst.stateOf(cfg.mac, 'device:temperature')?.temperature).toBe(48.5);
    expect(caps.find((c) => c.key === 'meter:0:energy')?.meta.nameKey).toBe('energy');
    expect(caps.find((c) => c.key === 'input:0')?.meta.nameKey).toBe('button');

    const ext0 = caps.find((c) => c.key === 'ext_temperature:0');
    const ext1 = caps.find((c) => c.key === 'ext_temperature:1');
    expect(ext0?.meta).toMatchObject({ matter: true, nameKey: 'external_temperature', nameNumber: 1 });
    expect(ext1?.meta).toMatchObject({ matter: true, nameKey: 'external_temperature', nameNumber: 2 });
    expect(inst.stateOf(cfg.mac, 'ext_temperature:0')?.temperature).toBe(21.4);

    // On mains 1PM with add-on: CoIoT 3101/3201 update ext_temperature:0..1, 3103 updates ext_humidity:0,
    // 3104 updates device:temperature, and missing capabilities (ext_temperature:2, humidity:0, temperature:0) are never created.
    hub.emit({
      deviceType: 'SHSW-PM',
      mac: cfg.mac,
      protocolVersion: 2,
      validity: 600,
      serial: 7,
      values: [
        [0, 3101, 22.5],
        [0, 3201, 18.9],
        [0, 3301, 17.0],
        [0, 3103, 55],
        [0, 3104, 51.2],
      ],
    });
    expect(inst.stateOf(cfg.mac, 'ext_temperature:0')?.temperature).toBe(22.5);
    expect(inst.stateOf(cfg.mac, 'ext_temperature:1')?.temperature).toBe(18.9);
    expect(inst.stateOf(cfg.mac, 'ext_temperature:2')).toBeNull();
    expect(inst.stateOf(cfg.mac, 'ext_humidity:0')?.value).toBe(55);
    expect(inst.stateOf(cfg.mac, 'humidity:0')).toBeNull();
    expect(inst.stateOf(cfg.mac, 'device:temperature')?.temperature).toBe(51.2);
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toBeNull();

    // Polled button press uses `inputs[0].event` ('L' -> 'long_push'), not hardcoded 'single_push'.
    ctx.advance(5_000);
    await flushAsync();
    expect(events.pressed).toHaveLength(1);
    expect(events.pressed[0]).toMatchObject({ capabilityKey: 'input:0', kind: 'long_push' });

    await inst.stop();

    // On Shelly 1 (no device:temperature, no ext_humidity) with one DS1820 probe: 3101 updates ext_temperature:0,
    // while 3104 and 3103 do not invent missing capabilities.
    const hub1 = new FakeCoIotHub();
    const ctx1 = fakeContext([
      {
        match: 'GET http://192.0.2.80/settings',
        body: { name: 'Tank Shelly 1', relays: [{ btn_type: 'toggle' }] },
      },
      {
        match: 'GET http://192.0.2.80/status',
        body: {
          relays: [{ ison: false }],
          inputs: [{ input: 0, event: '', event_cnt: 0 }],
          ext_temperature: { '0': { hwID: '28cc', tC: 35.0 } },
        },
      },
    ]);
    const cfg1 = baseConfig({
      host: '192.0.2.80',
      mac: '112233445566',
      generation: 1,
      model: 'SHSW-1',
      app: null,
    });
    const inst1 = await startShellyInstance(ctx1, cfg1, recordEvents(), { coiotHub: hub1 });
    hub1.emit({
      deviceType: 'SHSW-1',
      mac: cfg1.mac,
      protocolVersion: 2,
      validity: 600,
      serial: 2,
      values: [
        [0, 3101, 36.4],
        [0, 3103, 60],
        [0, 3104, 42.0],
      ],
    });
    expect(inst1.stateOf(cfg1.mac, 'ext_temperature:0')?.temperature).toBe(36.4);
    expect(inst1.stateOf(cfg1.mac, 'device:temperature')).toBeNull();
    expect(inst1.stateOf(cfg1.mac, 'ext_humidity:0')).toBeNull();
    expect(inst1.stateOf(cfg1.mac, 'humidity:0')).toBeNull();
    await inst1.stop();
  });

  it('refreshes Gen1 /settings on cfg_changed_cnt or CoIoT 9103 and never emits press events for non-button inputs', async () => {
    const hub = new FakeCoIotHub();
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.81/settings',
        body: { name: 'Porch Relay', relays: [{ name: 'Old Name', btn_type: 'toggle' }] },
        once: true,
      },
      {
        match: 'GET http://192.0.2.81/status',
        body: {
          cfg_changed_cnt: 1,
          relays: [{ ison: false }],
          inputs: [{ input: 0, event: '', event_cnt: 1 }],
        },
        once: true,
      },
      // Second poll: cfg_changed_cnt unchanged (1), toggle switch event_cnt increased -> must NOT re-read /settings or emit press.
      {
        match: 'GET http://192.0.2.81/status',
        body: {
          cfg_changed_cnt: 1,
          relays: [{ ison: true }],
          inputs: [{ input: 1, event: 'S', event_cnt: 2 }],
        },
        once: true,
      },
      // Third poll: cfg_changed_cnt bumped to 2 -> must refresh /settings and emit renamed capability.
      {
        match: 'GET http://192.0.2.81/status',
        body: {
          cfg_changed_cnt: 2,
          relays: [{ ison: true }],
          inputs: [{ input: 1, event: 'S', event_cnt: 2 }],
        },
        once: true,
      },
      {
        match: 'GET http://192.0.2.81/settings',
        body: { name: 'Porch Relay', relays: [{ name: 'Porch Light', btn_type: 'toggle' }] },
        once: true,
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.81', generation: 1, model: 'SHSW-1', app: null });
    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: hub, gen1PollIntervalMs: 5_000 });

    expect(inst.devices()[0]?.capabilities.find((c) => c.key === 'switch:0')?.name).toBe('Old Name');
    expect(inst.devices()[0]?.capabilities.find((c) => c.key === 'input:0')?.kind).toBe('binary');

    // Poll 2: unchanged cfg_changed_cnt -> no extra /settings call; binary input event_cnt++ -> no press event!
    ctx.advance(5_000);
    await flushAsync();
    expect(ctx.calls.filter((c) => c.url.endsWith('/settings'))).toHaveLength(1);
    expect(events.pressed).toHaveLength(0);
    expect(inst.stateOf(cfg.mac, 'input:0')?.lastPressedAt).toBeUndefined();

    // CoIoT 2103 on a binary (non-button) input must also NOT emit a press event!
    hub.emit({
      deviceType: 'SHSW-1',
      mac: cfg.mac,
      protocolVersion: 2,
      validity: 600,
      serial: 10,
      values: [
        [0, 2102, 'S'],
        [0, 2103, 3],
      ],
    });
    expect(events.pressed).toHaveLength(0);
    expect(inst.stateOf(cfg.mac, 'input:0')?.lastPressedAt).toBeUndefined();

    // Poll 3: cfg_changed_cnt bumped to 2 -> re-reads /settings and emits updated relay name!
    const listsBefore = events.deviceLists.length;
    ctx.advance(5_000);
    await flushAsync();
    expect(ctx.calls.filter((c) => c.url.endsWith('/settings'))).toHaveLength(2);
    expect(events.deviceLists.length).toBeGreaterThan(listsBefore);
    expect(inst.devices()[0]?.capabilities.find((c) => c.key === 'switch:0')?.name).toBe('Porch Light');

    // CoIoT 9103 change (2 -> 3) triggers an immediate /settings refresh!
    ctx.replies.push(
      {
        match: 'GET http://192.0.2.81/settings',
        body: { name: 'Porch Relay', relays: [{ name: 'Front Porch', btn_type: 'toggle' }] },
      },
      {
        match: 'GET http://192.0.2.81/status',
        body: {
          cfg_changed_cnt: 3,
          relays: [{ ison: true }],
          inputs: [{ input: 1, event: 'S', event_cnt: 3 }],
        },
      },
    );
    hub.emit({
      deviceType: 'SHSW-1',
      mac: cfg.mac,
      protocolVersion: 2,
      validity: 600,
      serial: 11,
      values: [[0, 9103, 3]],
    });
    await flushAsync();
    expect(ctx.calls.filter((c) => c.url.endsWith('/settings'))).toHaveLength(3);
    expect(inst.devices()[0]?.capabilities.find((c) => c.key === 'switch:0')?.name).toBe('Front Porch');

    await inst.stop();
  });

  it('survives a throwing mapper/handler on Gen1 poll and keeps running on subsequent polls', async () => {
    const warnings: string[] = [];
    const ctx = fakeContext([
      { match: 'GET http://192.0.2.70/settings', body: { name: 'Resilient Relay' } },
      { match: 'GET http://192.0.2.70/status', body: { relays: [{ ison: false }] }, once: true },
    ]);
    ctx.log.warn = (msg) => warnings.push(msg);

    const events = recordEvents();
    let throwOnce = true;
    const origState = events.state;
    events.state = (d, c, s) => {
      if (throwOnce && s.on === true) {
        throwOnce = false;
        throw new Error('simulated mapper/subscriber failure');
      }
      origState(d, c, s);
    };

    const cfg = baseConfig({ host: '192.0.2.70', generation: 1, model: 'SHSW-1', app: null });
    const inst = await startShellyInstance(ctx, cfg, events, { coiotHub: null, gen1PollIntervalMs: 5_000 });

    ctx.replies.push({
      match: 'GET http://192.0.2.70/status',
      body: { relays: [{ ison: true }] },
      once: true,
    });
    ctx.advance(5_000);
    await flushAsync();
    expect(warnings.some((w) => w.includes('Shelly Gen1 poll failed'))).toBe(true);

    // Next poll succeeds cleanly and updates state.
    ctx.replies.push({ match: 'GET http://192.0.2.70/status', body: { relays: [{ ison: false }] } });
    ctx.advance(5_000);
    await flushAsync();
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(false);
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
    expect(whiteInst.devices()[0]?.capabilities[0]?.meta).toMatchObject({ nameKey: 'light', nameNumber: 1 });
    expect(whiteInst.devices()[0]?.capabilities[1]?.meta).toMatchObject({ nameKey: 'light', nameNumber: 2 });
    expect(
      (
        await whiteInst.act(
          actionRequest({
            deviceKey: whiteCfg.mac,
            capabilityKey: 'light:1',
            kind: 'light',
            action: { kind: 'set_brightness', brightness: 70 },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(
      (
        await whiteInst.act(
          actionRequest({
            deviceKey: whiteCfg.mac,
            capabilityKey: 'light:1',
            kind: 'light',
            action: { kind: 'set_color', rgb: [255, 0, 0] },
          }),
        )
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
    const sensorCaps = must(sensorInst.devices()[0], 'sensor device').capabilities;
    expect(sensorCaps.find((c) => c.key === 'door:0')?.meta).toMatchObject({
      deviceClass: 'door',
      isContact: true,
      nameKey: 'contact',
    });
    expect(sensorCaps.find((c) => c.key === 'flood:0')?.meta).toMatchObject({
      deviceClass: 'moisture',
      nameKey: 'water_leak',
    });
    expect(sensorCaps.find((c) => c.key === 'smoke:0')?.meta).toMatchObject({
      deviceClass: 'smoke',
      nameKey: 'smoke',
    });
    expect(sensorCaps.find((c) => c.key === 'illuminance:0')?.meta).toMatchObject({
      deviceClass: 'illuminance',
      nameKey: 'illuminance',
    });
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
          'switch:0': {
            id: 0,
            output: false,
            apower: 0,
            voltage: 231.2,
            aenergy: { total: 4500 },
            temperature: { tC: 44.2 },
          },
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
    expect(dev.capabilities.find((c) => c.key === 'switch:0:energy')?.meta.nameKey).toBe('energy');
    expect(dev.capabilities.find((c) => c.key === 'switch:0:temperature')?.meta).toMatchObject({
      matter: false,
      nameKey: 'device_temperature',
    });
    expect(inst.stateOf(cfg.mac, 'switch:0:energy')?.energyKwh).toBe(4.5);

    // WebSocket connects, receives firmware 2.0+ 401 auth challenge (NO `nc`), authenticates with 8-hex "00000001", then receives NotifyStatus push.
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    expect(ws.sent).toHaveLength(1);
    const firstFrame = JSON.parse(must(ws.sent[0], 'firstFrame'));
    expect(firstFrame.src).toMatch(/^whombat-house-ddeeff-[0-9a-f]{8}$/);
    expect(firstFrame.method).toBe('Shelly.GetStatus');

    ws.emitMessage({
      id: firstFrame.id,
      error: {
        code: 401,
        message: JSON.stringify({
          auth_type: 'digest',
          nonce: 1700000100,
          realm: 'shellyplugsg3-aabbccddeeff',
          algorithm: 'SHA-256',
        }),
      },
    });
    expect(ws.sent).toHaveLength(2);
    const authedFrame = JSON.parse(must(ws.sent[1], 'authedFrame'));
    const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
    const expectedHa1 = sha256('admin:shellyplugsg3-aabbccddeeff:top-secret');
    const expectedHa2 = sha256('dummy_method:dummy_uri');
    const expectedResponse = sha256(
      `${expectedHa1}:1700000100:00000001:${authedFrame.auth.cnonce}:auth:${expectedHa2}`,
    );
    expect(authedFrame.auth).toMatchObject({
      username: 'admin',
      realm: 'shellyplugsg3-aabbccddeeff',
      nc: '00000001',
      algorithm: 'SHA-256',
      response: expectedResponse,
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
    const res = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: { kind: 'turn_off' },
      }),
    );
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(false);

    await inst.stop();
    expect(ws.closed).toBe(true);
  });

  it('backs off to 5-minute probes on 401 auth_revoked without WS reconnects or mDNS searches, and recovers when auth works again', async () => {
    const sockets: FakeWebSocket[] = [];
    let mdnsCalls = 0;
    const challengeHeader =
      'Digest qop="auth", realm="shellyplus1-aabbccddeeff", nonce="httpnonce1", algorithm=SHA-256';
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        once: true,
      },
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Locked Relay' } }, 'switch:0': { id: 0 } },
        once: true,
      },
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: false } },
        once: true,
      },
      // After password changes on device, HTTP GetConfig keeps answering 401.
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
      },
    ]);
    ctx.mdns = async () => {
      mdnsCalls += 1;
      return [];
    };
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.72',
      generation: 2,
      model: 'SNSW-001X16EU',
      authEnabled: true,
      username: 'admin',
      password: 'old-password',
    });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      reconnectBaseMs: 2_000,
      gen2FallbackPollMs: 30_000,
      authRetryMs: 5 * 60_000,
    });

    const ws0 = must(sockets[0], 'ws0');
    ws0.emitOpen();
    const req1 = JSON.parse(must(ws0.sent[0], 'req1'));
    const ws401 = {
      id: req1.id,
      error: {
        code: 401,
        message: JSON.stringify({
          auth_type: 'digest',
          nonce: 1700000500,
          realm: 'shellyplus1-aabbccddeeff',
          algorithm: 'SHA-256',
        }),
      },
    };
    // First 401 triggers one Digest retry (must not mark healthy or keep alive).
    ws0.emitMessage(ws401);
    expect(ws0.sent).toHaveLength(2);
    expect(ws0.closed).toBe(false);

    // Retry fails with a second 401 -> socket closes, HTTP GetConfig sees 401 (skips GetStatus!),
    // reports health(false, 'auth_revoked'), schedules NO WebSocket reconnect, and performs NO mDNS search!
    const callsBeforeFallback = ctx.calls.length;
    const req2 = JSON.parse(must(ws0.sent[1], 'req2'));
    ws0.emitMessage({ ...ws401, id: req2.id });
    await flushAsync();
    expect(ws0.closed).toBe(true);
    expect(events.healths).toEqual([false]);
    expect(events.healthReasons).toEqual(['auth_revoked']);
    const fallbackCalls = ctx.calls.slice(callsBeforeFallback);
    expect(fallbackCalls.every((c) => c.url.endsWith('/rpc/Shelly.GetConfig'))).toBe(true);
    expect(fallbackCalls.some((c) => c.url.endsWith('/rpc/Shelly.GetStatus'))).toBe(false);

    // Advance 4m30s (nine 30s ticks): ZERO HTTP attempts, ZERO WS reconnects, ZERO mDNS probes!
    const callsAfterRevoke = ctx.calls.length;
    ctx.advance(4.5 * 60_000);
    await flushAsync();
    expect(ctx.calls.length).toBe(callsAfterRevoke);
    expect(sockets).toHaveLength(1);
    expect(mdnsCalls).toBe(0);

    // Advance another 30s (5 min total): exactly ONE GetConfig auth probe (1 challenge + 1 digest attempt), still no WS/mDNS!
    ctx.advance(30_000);
    await flushAsync();
    const probeCalls = ctx.calls.slice(callsAfterRevoke);
    expect(probeCalls).toHaveLength(2);
    expect(probeCalls.every((c) => c.url.endsWith('/rpc/Shelly.GetConfig'))).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(mdnsCalls).toBe(0);
    expect(events.healths).toEqual([false]);

    // When auth works again at the next 5-minute check, health recovers to true and WebSocket reconnects!
    ctx.replies.length = 0;
    ctx.replies.push(
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Locked Relay' } }, 'switch:0': { id: 0 } },
      },
      {
        match: 'GET http://192.0.2.72/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: true } },
      },
    );
    ctx.advance(5 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false, true]);
    expect(events.healthReasons).toEqual(['auth_revoked', undefined]);
    expect(sockets).toHaveLength(2);
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(true);

    await inst.stop();
  });

  it('never counts relay config_changed as a press, updates renamed relay capability, and ignores non-button input events', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.73/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Utility 2PM' } },
          'switch:0': { id: 0, name: null },
          'switch:1': { id: 1, name: null },
          'input:0': { id: 0, type: 'switch' },
          'input:1': { id: 1, type: 'button' },
        },
        once: true,
      },
      {
        match: 'GET http://192.0.2.73/rpc/Shelly.GetStatus',
        body: {
          'switch:0': { id: 0, output: false },
          'switch:1': { id: 1, output: true },
          'input:0': { id: 0, state: false },
          'input:1': { id: 1, state: null },
        },
      },
      // After user renames switch:0 on the Shelly to "Garden Pump":
      {
        match: 'GET http://192.0.2.73/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Utility 2PM' } },
          'switch:0': { id: 0, name: 'Garden Pump' },
          'switch:1': { id: 1, name: null },
          'input:0': { id: 0, type: 'switch' },
          'input:1': { id: 1, type: 'button' },
        },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.73', generation: 2, model: 'SNSW-002P16EU', app: 'Plus2PM' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });

    // Unnamed multi-relay channels get structured `relay` + `nameNumber` 1/2.
    const initialCaps = must(inst.devices()[0], '2pm').capabilities;
    expect(initialCaps.find((c) => c.key === 'switch:0')?.meta).toMatchObject({
      nameKey: 'relay',
      nameNumber: 1,
    });
    expect(initialCaps.find((c) => c.key === 'switch:1')?.meta).toMatchObject({
      nameKey: 'relay',
      nameNumber: 2,
    });
    expect(initialCaps.find((c) => c.key === 'input:1')?.meta).toMatchObject({
      nameKey: 'button',
      nameNumber: 2,
    });

    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    const devEmitsBefore = events.deviceLists.length;

    // Renaming switch:0 fires `config_changed` on component `switch:0` -> must NEVER count as a press!
    ws.emitMessage({
      method: 'NotifyEvent',
      params: {
        ts: 1768478500,
        events: [
          { component: 'switch:0', id: 0, event: 'config_changed', ts: 1768478500 },
          // Non-button binary switch input event must also not emit a press!
          { component: 'input:0', id: 0, event: 'btn_down', ts: 1768478501 },
        ],
      },
    });
    await flushAsync();
    expect(events.pressed).toHaveLength(0);
    expect(inst.stateOf(cfg.mac, 'switch:0')?.lastPressedAt).toBeUndefined();
    expect(inst.stateOf(cfg.mac, 'input:0')?.lastPressedAt).toBeUndefined();
    // Config refresh updated switch:0's name and removed `nameKey` because it now has a custom name.
    expect(events.deviceLists.length).toBeGreaterThan(devEmitsBefore);
    const renamed = inst.devices()[0]?.capabilities.find((c) => c.key === 'switch:0');
    expect(renamed?.name).toBe('Garden Pump');
    expect(renamed?.meta.nameKey).toBeUndefined();

    // Real button capability still emits press events normally.
    ws.emitMessage({
      method: 'NotifyEvent',
      params: {
        ts: 1768478505,
        events: [{ component: 'input:1', id: 1, event: 'double_push', ts: 1768478505 }],
      },
    });
    expect(events.pressed).toHaveLength(1);
    expect(events.pressed[0]).toMatchObject({ capabilityKey: 'input:1', kind: 'double_push' });

    await inst.stop();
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
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cover:0',
            kind: 'cover',
            action: { kind: 'set_cover', position: 75, tilt: 60 },
          }),
        )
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
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cover:1',
            kind: 'cover',
            action: { kind: 'set_cover', position: 40 },
          }),
        )
      ).errorCode,
    ).toBe('unsupported');

    // RGBW set_color and CCT set_color_temp
    expect(
      (
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'rgbw:0',
            kind: 'light',
            action: { kind: 'set_color', rgb: [12, 34, 56] },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(
      (
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cct:0',
            kind: 'light',
            action: { kind: 'set_color_temp', colorTempK: 5000 },
          }),
        )
      ).outcome,
    ).toBe('done');
    expect(
      (
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'cct:0',
            kind: 'light',
            action: { kind: 'set_color_temp', colorTempK: 1500 },
          }),
        )
      ).errorCode,
    ).toBe('out_of_range');

    // Button press over NotifyEvent
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    // Non-capability system event `sys` (`config_changed`) must NOT emit a button press and must re-read config.
    const callsBeforeSys = ctx.calls.length;
    ws.emitMessage({
      method: 'NotifyEvent',
      params: {
        ts: 1768478399,
        events: [{ component: 'sys', event: 'config_changed', ts: 1768478399 }],
      },
    });
    await flushAsync();
    expect(events.pressed).toHaveLength(0);
    expect(ctx.calls.slice(callsBeforeSys).some((c) => c.url.endsWith('/rpc/Shelly.GetConfig'))).toBe(true);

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

  it('receives sleeping Plus H&T updates over outbound WebSocket, expires after wakeup_period, and recovers on push', async () => {
    const outboundHub = new FakeOutboundWsHub();
    const token = '0123456789abcdef0123456789abcdef';
    const storedUrl = `ws://10.100.0.10:45100/shelly/${token}`;
    const ctx = Object.assign(
      fakeContext([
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
      ]),
      { listenerPorts: [45100] as readonly number[], localAddress: '10.100.0.10' },
    );
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.63',
      deviceId: 'shellyplusht-aabbccddeeff',
      generation: 2,
      model: 'SNSN-0013A',
      app: 'PlusHT',
      sleepy: true,
      wakeIntervalSec: 7200,
      outboundWsToken: token,
      outboundWsUrl: storedUrl,
    });
    const inst = await startShellyInstance(ctx, cfg, events, {
      outboundWsHub: outboundHub,
      sleepCheckIntervalMs: 1_800_000,
    });

    expect(outboundHub.entries).toHaveLength(1);
    expect(
      inst.devices()[0]?.capabilities.find((c) => c.key === 'devicepower:0:external')?.meta.nameKey,
    ).toBe('external_power');
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({ available: true, temperature: 21.3 });
    expect(inst.stateOf(cfg.mac, 'humidity:0')).toMatchObject({ available: true, value: 46.5 });
    expect(inst.stateOf(cfg.mac, 'devicepower:0:battery')).toMatchObject({ available: true, value: 94 });

    // After 180 minutes (1.5x of 120m wake period, inside 2.2x = 264m margin), still available.
    ctx.advance(180 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(true);

    // After 270 minutes (> 264m = 2.2x wake period), becomes unavailable.
    ctx.advance(90 * 60_000);
    await flushAsync();
    expect(events.healths).toEqual([false]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.available).toBe(false);

    // Sensor wakes up and pushes NotifyFullStatus to the outbound WebSocket listener -> recovers cleanly!
    outboundHub.push(token, {
      src: 'shellyplusht-aabbccddeeff',
      method: 'NotifyFullStatus',
      params: {
        ts: 1768490000,
        sys: { wakeup_period: 7200 },
        'temperature:0': { id: 0, tC: 20.8 },
        'humidity:0': { id: 0, rh: 49.0 },
        'devicepower:0': { id: 0, battery: { V: 5.8, percent: 93 }, external: { present: false } },
      },
    });
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'temperature:0')).toMatchObject({
      available: true,
      stale: false,
      temperature: 20.8,
    });

    await inst.stop();
    expect(outboundHub.entries).toHaveLength(0);
  });

  it('logs clearly (without token) and reports health false on start when stored outboundWsUrl differs from current box address or port', async () => {
    const outboundHub = new FakeOutboundWsHub();
    const token = 'fedcba9876543210fedcba9876543210';
    const warnings: { msg: string; meta: Record<string, unknown> | undefined }[] = [];
    const ctx = Object.assign(fakeContext([]), {
      listenerPorts: [45199] as readonly number[],
      localAddress: '10.100.0.99',
    });
    ctx.log.warn = (msg, meta) => warnings.push({ msg, meta });

    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.74',
      deviceId: 'shellyhtg3-aabbccddeeff',
      generation: 3,
      model: 'S3SN-0U12A',
      app: 'HTG3',
      sleepy: true,
      wakeIntervalSec: 7200,
      outboundWsToken: token,
      outboundWsUrl: `ws://10.100.0.10:45100/shelly/${token}`,
    });

    const inst = await startShellyInstance(ctx, cfg, events, { outboundWsHub: outboundHub });
    expect(events.healths).toEqual([false]);
    expect(warnings.some((w) => w.msg.includes('outbound WebSocket URL does not match'))).toBe(true);
    // Secret token must be masked in warning logs.
    expect(JSON.stringify(warnings)).not.toContain(token);
    await inst.stop();
  });

  it('retries outbound WebSocket registration with exponential backoff (5s -> 10s) after late listen errors and recovers health', async () => {
    const outboundHub = new FakeOutboundWsHub();
    outboundHub.failNextRegistrations = 2;
    const token = '1234567890abcdef1234567890abcdef';
    const ctx = Object.assign(fakeContext([]), {
      listenerPorts: [45100] as readonly number[],
      localAddress: '10.100.0.10',
    });
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.75',
      deviceId: 'shellyhtg3-aabbccddeeff',
      generation: 3,
      model: 'S3SN-0U12A',
      app: 'HTG3',
      sleepy: true,
      wakeIntervalSec: 7200,
      outboundWsToken: token,
      outboundWsUrl: `ws://10.100.0.10:45100/shelly/${token}`,
    });

    const inst = await startShellyInstance(ctx, cfg, events, {
      outboundWsHub: outboundHub,
      listenRetryBaseMs: 5_000,
      listenRetryMaxMs: 300_000,
    });
    // Attempt 1 failed -> health false.
    expect(outboundHub.registerCount).toBe(1);
    expect(events.healths).toEqual([false]);

    // Backoff 5s -> attempt 2 fires at +5s and fails too.
    ctx.advance(4_999);
    expect(outboundHub.registerCount).toBe(1);
    ctx.advance(1);
    expect(outboundHub.registerCount).toBe(2);
    expect(events.healths).toEqual([false]);

    // Backoff doubles to 10s -> attempt 3 fires at +10s, binds cleanly, recovers health, and receives pushes!
    ctx.advance(9_999);
    expect(outboundHub.registerCount).toBe(2);
    ctx.advance(1);
    expect(outboundHub.registerCount).toBe(3);
    expect(outboundHub.entries).toHaveLength(1);
    expect(events.healths).toEqual([false, true]);

    outboundHub.push(token, {
      src: 'shellyhtg3-aabbccddeeff',
      method: 'NotifyFullStatus',
      params: { 'temperature:0': { id: 0, tC: 22.1 } },
    });
    expect(inst.stateOf(cfg.mac, 'temperature:0')?.temperature).toBe(22.1);

    await inst.stop();
    expect(outboundHub.entries).toHaveLength(0);
  });

  it('treats Shelly i4 Gen3 (S3SN-0024X) as mains-powered with live WebSocket button events', async () => {
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.66/rpc/Shelly.GetConfig',
        body: {
          sys: { device: { name: 'Hall i4' } },
          'input:0': { id: 0, name: 'Top Button', type: 'button' },
        },
      },
      {
        match: 'GET http://192.0.2.66/rpc/Shelly.GetStatus',
        body: { 'input:0': { id: 0, state: null } },
      },
    ]);
    const events = recordEvents();
    const cfg = baseConfig({
      host: '192.0.2.66',
      generation: 3,
      model: 'S3SN-0024X',
      app: 'I4G3',
      sleepy: false,
    });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });
    expect(sockets).toHaveLength(1);
    must(sockets[0], 'i4 ws').emitOpen();
    must(sockets[0], 'i4 ws').emitMessage({
      method: 'NotifyEvent',
      params: {
        ts: 1768478400,
        events: [{ component: 'input:0', id: 0, event: 'single_push', ts: 1768478400 }],
      },
    });
    expect(events.pressed).toHaveLength(1);
    expect(events.pressed[0]).toMatchObject({ capabilityKey: 'input:0', kind: 'single_push' });
    await inst.stop();
  });

  it('closes a silent WebSocket after keepalive timeout, falls back to HTTP, and relocates by MAC via mDNS', async () => {
    const sockets: { url: string; ws: FakeWebSocket }[] = [];
    const ctx = fakeContext(
      [
        {
          match: 'GET http://192.0.2.67/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Office Relay' } }, 'switch:0': { id: 0 } },
          once: true,
        },
        {
          match: 'GET http://192.0.2.67/rpc/Shelly.GetStatus',
          body: { 'switch:0': { id: 0, output: false } },
          once: true,
        },
        // Device relocated to 192.0.2.167!
        {
          match: 'GET http://192.0.2.167/shelly',
          body: {
            id: 'shellyplus1-aabbccddeeff',
            mac: 'AABBCCDDEEFF',
            model: 'SNSW-001X16EU',
            gen: 2,
            app: 'Plus1',
            auth_en: false,
          },
        },
        {
          match: 'GET http://192.0.2.167/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Office Relay' } }, 'switch:0': { id: 0 } },
        },
        {
          match: 'GET http://192.0.2.167/rpc/Shelly.GetStatus',
          body: { 'switch:0': { id: 0, output: true } },
        },
      ],
      undefined,
      {
        mdns: {
          '_shelly._tcp': [
            {
              name: 'shellyplus1-aabbccddeeff',
              host: 'shellyplus1-aabbccddeeff.local',
              addresses: ['192.0.2.167'],
              port: 80,
              txt: { gen: '2' },
            },
          ],
        },
      },
    );
    const events = recordEvents();
    const cfg = baseConfig({ host: '192.0.2.67', generation: 2, model: 'SNSW-001X16EU', app: 'Plus1' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: (url) => {
        const ws = new FakeWebSocket();
        sockets.push({ url, ws });
        return ws;
      },
      wsKeepaliveMs: 30_000,
      wsKeepaliveTimeoutMs: 10_000,
      gen2FallbackPollMs: 30_000,
      reconnectBaseMs: 2_000,
      rediscoverThrottleMs: 10_000,
    });

    // Open initial WS and acknowledge initial status.
    const first = must(sockets[0], 'ws0');
    expect(first.url).toBe('ws://192.0.2.67/rpc');
    first.ws.emitOpen();
    const initReq = JSON.parse(must(first.ws.sent[0], 'initReq'));
    first.ws.emitMessage({ id: initReq.id, result: { 'switch:0': { id: 0, output: false } } });

    // Advance 30s -> keepalive sent; advance 10s with NO reply -> dead WS closed, health(false), HTTP fallback -> fails & relocates via mDNS!
    ctx.advance(30_000);
    expect(first.ws.sent).toHaveLength(2);
    ctx.advance(10_000);
    await flushAsync();
    expect(first.ws.closed).toBe(true);
    expect(events.healths[0]).toBe(false);

    // Relocated to 192.0.2.167 -> HTTP refresh succeeds & new WS opens at the new IP!
    expect(events.healths).toEqual([false, true]);
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(true);
    expect(sockets.some((s) => s.url === 'ws://192.0.2.167/rpc')).toBe(true);

    await inst.stop();
  });

  it('serializes authenticated Gen2+ HTTP calls with rising nc, retries 429 on reads, and never retries 429 on commands', async () => {
    const authHeaders: string[] = [];
    const challengeHeader =
      'Digest qop="auth", realm="shellyplus1-aabbccddeeff", nonce="nonce1", algorithm=SHA-256';
    const ctx = fakeContext([
      // First read gets 401 challenge, then succeeds with nc=00000001.
      {
        match: 'GET http://192.0.2.68/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        once: true,
      },
      {
        match: 'GET http://192.0.2.68/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Gate Relay' } }, 'switch:0': { id: 0 } },
        once: true,
      },
      // Second read hits 429 (stale nonce) -> retries once and succeeds!
      {
        match: 'GET http://192.0.2.68/rpc/Shelly.GetStatus',
        status: 429,
        headers: {
          'WWW-Authenticate':
            'Digest qop="auth", realm="shellyplus1-aabbccddeeff", nonce="nonce2", algorithm=SHA-256',
        },
        body: 'Too Many Requests',
        once: true,
      },
      {
        match: 'GET http://192.0.2.68/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: false } },
      },
      // Command hits 429 -> MUST NOT retry!
      {
        match: 'POST http://192.0.2.68/rpc/Switch.Set',
        status: 429,
        body: 'Too Many Requests',
        once: true,
      },
    ]);
    const origFetch = ctx.fetch;
    ctx.fetch = async (url, init) => {
      const hdrs = init?.headers as Record<string, string> | undefined;
      if (hdrs?.Authorization) authHeaders.push(hdrs.Authorization);
      return origFetch(url, init);
    };

    const cfg = baseConfig({
      host: '192.0.2.68',
      generation: 2,
      model: 'SNSW-001X16EU',
      authEnabled: true,
      username: 'admin',
      password: 'secret',
    });
    const inst = await startShellyInstance(ctx, cfg, recordEvents(), {
      createWebSocket: () => new FakeWebSocket(),
    });

    // Startup read succeeded despite the 429 on Shelly.GetStatus!
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(false);
    // nc started at 00000001 on nonce1, incremented to 00000002 on nonce1 before 429 reset to 00000001 on nonce2.
    expect(authHeaders[0]).toContain('nc=00000001');
    expect(authHeaders[1]).toContain('nc=00000002');
    expect(authHeaders[2]).toContain('nonce="nonce2"');
    expect(authHeaders[2]).toContain('nc=00000001');

    // Command receiving 429 must NOT retry and returns refused.
    const callsBeforeCmd = ctx.calls.length;
    const cmdRes = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    );
    expect(cmdRes).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'Too Many Requests' });
    expect(ctx.calls.length - callsBeforeCmd).toBe(1);

    await inst.stop();
  });

  it('survives a throwing Gen2+ WebSocket handler without stopping future updates', async () => {
    const warnings: string[] = [];
    const sockets: FakeWebSocket[] = [];
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.71/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Resilient Gen2' } }, 'switch:0': { id: 0 } },
      },
      {
        match: 'GET http://192.0.2.71/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: false } },
      },
    ]);
    ctx.log.warn = (msg) => warnings.push(msg);

    const events = recordEvents();
    let throwOnce = true;
    const origState = events.state;
    events.state = (d, c, s) => {
      if (throwOnce && s.on === true) {
        throwOnce = false;
        throw new Error('simulated Gen2 handler error');
      }
      origState(d, c, s);
    };

    const cfg = baseConfig({ host: '192.0.2.71', generation: 2, model: 'SNSW-001X16EU' });
    const inst = await startShellyInstance(ctx, cfg, events, {
      createWebSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
    });
    const ws = must(sockets[0], 'ws');
    ws.emitOpen();
    ws.emitMessage({ method: 'NotifyStatus', params: { 'switch:0': { id: 0, output: true } } });
    expect(warnings.some((w) => w.includes('Shelly Gen2+ WebSocket message handler failed'))).toBe(true);

    // Subsequent NotifyStatus still processes normally.
    ws.emitMessage({ method: 'NotifyStatus', params: { 'switch:0': { id: 0, output: false } } });
    expect(inst.stateOf(cfg.mac, 'switch:0')?.on).toBe(false);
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
              config: { id: 210, addr: 'AA:BB:CC:11:22:33', obj_id: 45, idx: 0, name: null },
              status: {
                id: 210,
                value: false,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
            {
              key: 'bthomesensor:211',
              config: { id: 211, addr: 'AA:BB:CC:11:22:33', obj_id: 63, idx: 0, name: null },
              status: {
                id: 211,
                value: 15,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
            // Idle BLU Button1 (button + battery only) must never expire while unpressed.
            {
              key: 'bthomedevice:202',
              config: { id: 202, addr: 'AA:BB:CC:44:55:66', name: 'Bedside Button' },
              status: {
                id: 202,
                battery: 95,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
            {
              key: 'bthomesensor:212',
              config: { id: 212, addr: 'AA:BB:CC:44:55:66', obj_id: 58, idx: 0, name: null },
              status: {
                id: 212,
                value: null,
                last_updated_ts: Math.floor(Date.UTC(2026, 0, 15, 12, 0, 0) / 1000),
              },
            },
          ],
          total: 5,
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
      wsKeepaliveMs: 72 * 3_600_000, // keep gateway WS idle-open while testing 2.2x 24h BLU wake expiry
    });

    expect(inst.stateOf(cfg.mac, 'pm1:0:power')?.powerW).toBe(820);
    expect(inst.stateOf(cfg.mac, 'pm1:0:energy')?.energyKwh).toBe(3.2);
    expect(inst.stateOf(cfg.mac, 'em1:0:power')?.powerW).toBe(1450);
    expect(inst.stateOf(cfg.mac, 'em1:0:energy')?.energyKwh).toBe(95);
    const bluDev = inst.devices().find((d) => d.key === 'blu:AABBCC112233');
    expect(bluDev?.capabilities.find((c) => c.key === 'bthomesensor:210')?.meta).toMatchObject({
      deviceClass: 'window',
      isContact: true,
      nameKey: 'contact',
    });
    expect(bluDev?.capabilities.find((c) => c.key === 'bthomesensor:211')?.meta).toMatchObject({
      nameKey: 'tilt',
      unit: '°',
    });
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(true);
    expect(inst.stateOf('blu:AABBCC445566', 'bthomesensor:212')?.available).toBe(true);

    // Keep gateway WS open; after 36h (1.5x 24h) BLU sensor stays available within 2.2x margin.
    const ws0 = must(sockets[0], 'ws0');
    ws0.emitOpen();
    ctx.advance(36 * 3_600_000);
    await flushAsync();
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(true);

    // After 54 hours (> 52.8h = 2.2x 24h) with no BLU beacon: window sensor expires, while idle BLU Button1 stays available!
    ctx.advance(18 * 3_600_000);
    await flushAsync();
    expect(events.healths).toEqual([]);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(false);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.stale).toBe(true);
    expect(inst.stateOf('blu:AABBCC445566', 'bthomesensor:212')).toMatchObject({
      available: true,
      stale: false,
    });

    // An unrelated gateway NotifyStatus keeps the expired window sensor unavailable and the idle BLU button available.
    ws0.emitMessage({
      method: 'NotifyStatus',
      params: { 'pm1:0': { id: 0, apower: 900 } },
    });
    expect(inst.stateOf(cfg.mac, 'pm1:0:power')?.powerW).toBe(900);
    expect(inst.stateOf('blu:AABBCC112233', 'bthomesensor:210')?.available).toBe(false);
    expect(inst.stateOf('blu:AABBCC445566', 'bthomesensor:212')).toMatchObject({
      available: true,
      stale: false,
    });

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
    const refused = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    );
    expect(refused).toEqual({
      outcome: 'failed',
      errorCode: 'refused',
      detail: 'Overtemperature protection active',
    });

    // Unknown entity returns no_entity.
    expect(
      (
        await inst.act(
          actionRequest({
            deviceKey: cfg.mac,
            capabilityKey: 'switch:9',
            kind: 'switch',
            action: { kind: 'turn_on' },
          }),
        )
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

describe('Shelly action deadlines', () => {
  const door = { kind: 'door', command: 'open' } as const;

  it('sends nothing to a Gen1 relay once the action is late or given up', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.81/settings',
        body: { name: 'Gate', mode: 'relay', relays: [{ name: 'Gate' }] },
      },
      { match: 'GET http://192.0.2.81/status', body: { relays: [{ ison: false }] } },
      { match: 'GET http://192.0.2.81/relay/0?turn=on', body: { ison: true } },
    ]);
    const cfg = baseConfig({ host: '192.0.2.81', generation: 1, model: 'SHSW-1', app: null });
    const inst = await startShellyInstance(ctx, cfg, recordEvents(), { coiotHub: null });
    const before = ctx.calls.length;

    const late = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: door,
        notAfter: ctx.now(),
      }),
    );
    const given = new AbortController();
    given.abort();
    const aborted = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: door,
        signal: given.signal,
      }),
    );

    expect(late).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(aborted).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(ctx.calls.length).toBe(before);
    await inst.stop();
  });

  it('drops a Gen2 command that was given up while it waited behind another call', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.82/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Gate' } }, 'switch:0': { id: 0 }, 'switch:1': { id: 1 } },
      },
      {
        match: 'GET http://192.0.2.82/rpc/Shelly.GetStatus',
        body: { 'switch:0': { id: 0, output: false }, 'switch:1': { id: 1, output: false } },
      },
      { match: 'POST http://192.0.2.82/rpc/Switch.Set', body: { was_on: false } },
    ]);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const origFetch = ctx.fetch;
    let holdNext = false;
    ctx.fetch = async (url, init) => {
      if (holdNext) {
        holdNext = false;
        await held;
      }
      return origFetch(url, init);
    };
    const cfg = baseConfig({ host: '192.0.2.82', generation: 2, model: 'SNSW-002P16EU' });
    const inst = await startShellyInstance(ctx, cfg, recordEvents(), {
      createWebSocket: () => new FakeWebSocket(),
    });

    holdNext = true;
    const first = inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:1',
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    );
    const given = new AbortController();
    const second = inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: door,
        signal: given.signal,
      }),
    );
    given.abort();
    release();

    expect((await first).outcome).toBe('done');
    expect(await second).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(ctx.calls.filter((c) => c.url.endsWith('/rpc/Switch.Set')).map((c) => c.body)).toEqual([
      JSON.stringify({ id: 1, on: true }),
    ]);
    await inst.stop();
  });

  it('does not answer a Gen2 Digest challenge once the action’s deadline passed', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.83/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Gate' } }, 'switch:0': { id: 0 } },
      },
      { match: 'GET http://192.0.2.83/rpc/Shelly.GetStatus', body: { 'switch:0': { id: 0, output: false } } },
      {
        match: 'POST http://192.0.2.83/rpc/Switch.Set',
        status: 401,
        headers: {
          'WWW-Authenticate': 'Digest qop="auth", realm="shelly", nonce="fresh", algorithm=SHA-256',
        },
      },
    ]);
    const origFetch = ctx.fetch;
    ctx.fetch = async (url, init) => {
      const res = await origFetch(url, init);
      // The device answers the command slowly: its deadline passes before the challenge comes back.
      if (String(url).endsWith('/rpc/Switch.Set')) ctx.advance(1_000);
      return res;
    };
    const cfg = baseConfig({
      host: '192.0.2.83',
      generation: 2,
      model: 'SNSW-001X16EU',
      authEnabled: true,
      username: 'admin',
      password: 'secret',
    });
    const inst = await startShellyInstance(ctx, cfg, recordEvents(), {
      createWebSocket: () => new FakeWebSocket(),
    });

    const res = await inst.act(
      actionRequest({
        deviceKey: cfg.mac,
        capabilityKey: 'switch:0',
        kind: 'switch',
        action: door,
        notAfter: ctx.now() + 500,
      }),
    );

    expect(res).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(ctx.calls.filter((c) => c.url.endsWith('/rpc/Switch.Set'))).toHaveLength(1);
    await inst.stop();
  });
});
