import { mixRgbWhite } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { mapEsphomeDevices, mapEsphomeState, planEsphomeAction } from './esphome/mapping.js';
import { ColorMode, EntityCategory, type LightEntity, MSG } from './esphome/messages.js';
import { ProtoReader } from './esphome/protobuf.js';
import { type HueCapabilityBinding, planHueAction } from './hue/mapper.js';
import { decodeDpt, encodeDpt } from './knx/dpt.js';
import { groupEtsProject, type KnxCapabilityConfig } from './knx/mapping.js';
import { ApciType } from './knx/protocol.js';
import { applyTelegramToCapability, planKnxAction } from './knx/state.js';
import { planMatterAction } from './matter/actions.js';
import type { MappedCapabilityBinding } from './matter/model.js';
import { buildGen1ActionUrl } from './shelly/gen1.js';
import { mapGen1Device } from './shelly/gen1-map.js';
import { buildGen2ActionRpc } from './shelly/gen2.js';
import { mapGen2Devices } from './shelly/gen2-map.js';
import type { ShellyConfig } from './shelly/types.js';
import { actionRequest, fakeContext } from './testing.js';
import type { CapabilityBinding } from './zigbee/exposes.js';
import { buildZigbeeActionPayload } from './zigbee/state-actions.js';
import { executeZwaveAction, type ValueUpdateNotice, type ZwaveActionNode } from './zwave/actions.js';
import type { ZwaveValueKeyParts } from './zwave/keys.js';
import { mapZwaveNode, ZWAVE_CC, ZWAVE_COLOR_COMPONENT } from './zwave/mapper.js';

const NOW_ISO = '2026-04-01T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function shellyConfig(overrides: Partial<ShellyConfig> = {}): ShellyConfig {
  return {
    host: '10.100.1.20',
    port: 80,
    mac: 'AABBCCDDEEFF',
    deviceId: 'shelly-example-rgbw',
    generation: 2,
    model: 'SNDC-0D4P10WW',
    app: 'PlusRGBWPM',
    name: 'Example strip',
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

function decodeEsphomeLightCommand(buf: Uint8Array): {
  rgb?: [number, number, number];
  colorBrightness?: number;
  white?: number;
  coldWhite?: number;
  warmWhite?: number;
  colorMode?: number;
} {
  const r = new ProtoReader(buf);
  let hasRgb = false;
  let red = 0;
  let green = 0;
  let blue = 0;
  let hasColorBrightness = false;
  let colorBrightness = 0;
  let hasWhite = false;
  let white = 0;
  let hasColorMode = false;
  let colorMode = 0;
  let hasColdWhite = false;
  let coldWhite = 0;
  let hasWarmWhite = false;
  let warmWhite = 0;
  for (let tag = r.readTag(); tag; tag = r.readTag()) {
    switch (tag.field) {
      case 6:
        hasRgb = r.readBool();
        break;
      case 7:
        red = r.readFloat();
        break;
      case 8:
        green = r.readFloat();
        break;
      case 9:
        blue = r.readFloat();
        break;
      case 10:
        hasWhite = r.readBool();
        break;
      case 11:
        white = r.readFloat();
        break;
      case 20:
        hasColorBrightness = r.readBool();
        break;
      case 21:
        colorBrightness = r.readFloat();
        break;
      case 22:
        hasColorMode = r.readBool();
        break;
      case 23:
        colorMode = r.readUint32();
        break;
      case 24:
        hasColdWhite = r.readBool();
        break;
      case 25:
        coldWhite = r.readFloat();
        break;
      case 26:
        hasWarmWhite = r.readBool();
        break;
      case 27:
        warmWhite = r.readFloat();
        break;
      default:
        r.skip(tag.wireType);
        break;
    }
  }
  return {
    ...(hasRgb ? { rgb: [red, green, blue] as [number, number, number] } : {}),
    ...(hasColorBrightness ? { colorBrightness } : {}),
    ...(hasWhite ? { white } : {}),
    ...(hasColdWhite ? { coldWhite } : {}),
    ...(hasWarmWhite ? { warmWhite } : {}),
    ...(hasColorMode ? { colorMode } : {}),
  };
}

describe('light white channel across integrations', () => {
  it('KNX sends native DPT 251.600 RGBW and mixes into DPT 232.600 when only RGB exists', () => {
    const encoded = encodeDpt('251.600', [120, 40, 10, 200]);
    expect(Array.from(encoded.payload)).toEqual([120, 40, 10, 200, 0, 0x0f]);
    expect(decodeDpt('251.600', 0, encoded.payload)).toEqual({ r: 120, g: 40, b: 10, w: 200 });

    const rgbwCap: KnxCapabilityConfig = {
      key: 'light:rgbw',
      kind: 'light',
      name: 'Example KNX strip',
      readOnly: false,
      deviceClass: null,
      unit: null,
      matter: true,
      addresses: {
        switchGa: { ga: '1/1/1', dpt: '1.001' },
        rgbwGa: { ga: '1/1/10', dpt: '251.600' },
        rgbwStatusGa: { ga: '1/1/11', dpt: '251.600' },
      },
    };
    const plan = planKnxAction(rgbwCap, null, {
      kind: 'set_color',
      rgb: [255, 80, 0],
      white: 180,
    });
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.writes).toHaveLength(1);
      expect(plan.writes[0]?.ga).toBe('1/1/10');
      expect(Array.from(plan.writes[0]?.payload ?? [])).toEqual([255, 80, 0, 180, 0, 0x0f]);
    }

    // An RGB-only command on a DPT 251.600 light leaves the white bit unset in the validity mask (0x0e).
    const rgbOnlyOnRgbw = planKnxAction(rgbwCap, null, {
      kind: 'set_color',
      rgb: [255, 80, 0],
    });
    expect(rgbOnlyOnRgbw.ok).toBe(true);
    if (rgbOnlyOnRgbw.ok) {
      expect(Array.from(rgbOnlyOnRgbw.writes[0]?.payload ?? [])).toEqual([255, 80, 0, 0, 0, 0x0e]);
    }
    const turnOnRgbOnlyOnRgbw = planKnxAction(rgbwCap, null, {
      kind: 'turn_on',
      rgb: [10, 20, 30],
    });
    expect(turnOnRgbOnlyOnRgbw.ok).toBe(true);
    if (turnOnRgbOnlyOnRgbw.ok) {
      expect(Array.from(turnOnRgbOnlyOnRgbw.writes[0]?.payload ?? [])).toEqual([10, 20, 30, 0, 0, 0x0e]);
    }

    // A group with only a 232.600 colour address (no switch/brightness/dimming) is not made into a light.
    const only232 = groupEtsProject({
      format: 'xml',
      name: 'Example',
      groupAddresses: [
        {
          id: 'ga-1',
          address: '1/2/1',
          name: 'Indicator RGB',
          description: '',
          dpt: '232.600',
          groupPath: ['Hall'],
        },
      ],
      functions: [],
    });
    expect(only232).toEqual([]);

    const applied = applyTelegramToCapability(
      rgbwCap,
      null,
      {
        messageCode: 0x29,
        confirmError: false,
        isGroupAddress: true,
        apci: ApciType.GROUP_VALUE_WRITE,
        sourceAddress: '1.1.5',
        destinationAddress: '1/1/11',
        shortData: 0,
        payload: new Uint8Array([10, 20, 30, 150, 0, 0x0f]),
      },
      NOW_ISO,
    );
    expect(applied?.state.rgb).toEqual([10, 20, 30]);
    expect(applied?.state.white).toBe(150);

    // RGB-only KNX light mixes white into DPT 232.600.
    const rgbOnlyCap: KnxCapabilityConfig = {
      ...rgbwCap,
      key: 'light:rgb',
      addresses: { rgbGa: { ga: '1/1/20', dpt: '232.600' } },
    };
    const mixedPlan = planKnxAction(rgbOnlyCap, null, {
      kind: 'turn_on',
      rgb: [100, 0, 0],
      white: 80,
    });
    expect(mixedPlan.ok).toBe(true);
    if (mixedPlan.ok) {
      expect(Array.from(mixedPlan.writes[0]?.payload ?? [])).toEqual(mixRgbWhite([100, 0, 0], 80));
    }
  });

  it('Shelly Gen2 sends native white on RGBW and mixes on RGB', () => {
    const mapped = mapGen2Devices(
      shellyConfig(),
      {
        'rgbw:0': { id: 0, name: 'Strip' },
        'rgb:1': { id: 1, name: 'Accent' },
      },
      {
        'rgbw:0': { id: 0, output: true, brightness: 80, rgb: [200, 40, 10], white: 140 },
        'rgb:1': { id: 1, output: true, brightness: 70, rgb: [200, 40, 10] },
      },
      [],
      NOW_MS,
    );
    const primary = mapped.devices[0];
    const rgbwCap = primary?.capabilities.find((c) => c.key === 'rgbw:0');
    const rgbCap = primary?.capabilities.find((c) => c.key === 'rgb:1');
    expect(rgbwCap?.meta.supportsWhite).toBe(true);
    expect(rgbCap?.meta.supportsWhite).toBeUndefined();
    expect(mapped.states.get(primary?.key ?? '')?.get('rgbw:0')?.white).toBe(140);

    const rgbwSpec = mapped.channels.get('rgbw:0');
    const rgbSpec = mapped.channels.get('rgb:1');
    expect(rgbwSpec).toBeDefined();
    expect(rgbSpec).toBeDefined();

    if (rgbwSpec) {
      const rpc = buildGen2ActionRpc(
        rgbwSpec,
        actionRequest({
          deviceKey: primary?.key ?? 'dev',
          capabilityKey: 'rgbw:0',
          kind: 'light',
          action: { kind: 'turn_on', rgb: [200, 40, 10], white: 140 },
        }),
      );
      expect(rpc).toEqual({
        ok: true,
        method: 'RGBW.Set',
        params: { id: 0, on: true, rgb: [200, 40, 10], white: 140 },
      });
    }

    if (rgbSpec) {
      const rpc = buildGen2ActionRpc(
        rgbSpec,
        actionRequest({
          deviceKey: primary?.key ?? 'dev',
          capabilityKey: 'rgb:1',
          kind: 'light',
          action: { kind: 'set_color', rgb: [100, 20, 0], white: 60 },
        }),
      );
      expect(rpc).toEqual({
        ok: true,
        method: 'RGB.Set',
        params: { id: 1, on: true, rgb: mixRgbWhite([100, 20, 0], 60) },
      });
    }
  });

  it('Shelly Gen1 maps white channel and sends white query parameter on SHRGBW2', () => {
    const mapped = mapGen1Device(
      shellyConfig({ generation: 1, model: 'SHRGBW2', app: null }),
      { mode: 'color', lights: [{ name: 'Under-cabinet strip' }] },
      { lights: [{ ison: true, mode: 'color', red: 180, green: 60, blue: 10, white: 210, gain: 90 }] },
      NOW_MS,
    );
    const cap = mapped.device.capabilities.find((c) => c.kind === 'light');
    expect(cap?.meta.supportsWhite).toBe(true);
    expect(mapped.states.get(cap?.key ?? '')?.white).toBe(210);

    const channel = mapped.channels.get(cap?.key ?? '');
    expect(channel?.supportsWhite).toBe(true);
    if (channel) {
      const res = buildGen1ActionUrl(
        'http://10.100.1.20',
        channel,
        actionRequest({
          deviceKey: mapped.device.key,
          capabilityKey: cap?.key ?? 'light:0',
          kind: 'light',
          action: { kind: 'turn_on', rgb: [180, 60, 10], white: 210 },
        }),
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        const params = new URL(res.url).searchParams;
        expect(params.get('red')).toBe('180');
        expect(params.get('green')).toBe('60');
        expect(params.get('blue')).toBe('10');
        expect(params.get('white')).toBe('210');
      }
    }

    // Shelly Color Bulb SHCB-1 is RGB-only: no supportsWhite, and white mixes into RGB.
    const shcb = mapGen1Device(
      shellyConfig({ generation: 1, model: 'SHCB-1', app: null }),
      { mode: 'color', lights: [{ name: 'Example bulb' }] },
      { lights: [{ ison: true, mode: 'color', red: 100, green: 20, blue: 0, gain: 80 }] },
      NOW_MS,
    );
    const shcbCap = shcb.device.capabilities.find((c) => c.kind === 'light');
    expect(shcbCap?.meta.supportsWhite).toBeUndefined();
    const shcbCh = shcb.channels.get(shcbCap?.key ?? '');
    expect(shcbCh?.supportsWhite).toBe(false);
    if (shcbCh) {
      const mixedRes = buildGen1ActionUrl(
        'http://10.100.1.21',
        shcbCh,
        actionRequest({
          deviceKey: shcb.device.key,
          capabilityKey: shcbCap?.key ?? 'light:0',
          kind: 'light',
          action: { kind: 'turn_on', rgb: [100, 0, 0], white: 80 },
        }),
      );
      expect(mixedRes.ok).toBe(true);
      if (mixedRes.ok) {
        const params = new URL(mixedRes.url).searchParams;
        const expected = mixRgbWhite([100, 0, 0], 80);
        expect(params.get('red')).toBe(String(expected[0]));
        expect(params.get('green')).toBe(String(expected[1]));
        expect(params.get('blue')).toBe(String(expected[2]));
        expect(params.get('white')).toBeNull();
      }
    }
  });

  it('ESPHome sends native white on RgbWhite, cold/warm white on RgbColdWarmWhite, and mixes on Rgb', () => {
    const baseEntity: Omit<LightEntity, 'key' | 'objectId' | 'name' | 'supportedColorModes'> = {
      type: 'light',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      legacySupportsBrightness: false,
      legacySupportsRgb: false,
      legacySupportsWhiteValue: false,
      legacySupportsColorTemperature: false,
      minMireds: 153,
      maxMireds: 500,
      effects: [],
    };
    const rgbwEntity: LightEntity = {
      ...baseEntity,
      key: 1,
      objectId: 'rgbw_strip',
      name: 'RGBW strip',
      supportedColorModes: [ColorMode.RgbWhite],
    };
    const rgbcwEntity: LightEntity = {
      ...baseEntity,
      key: 2,
      objectId: 'rgbcw_strip',
      name: 'RGBCW strip',
      supportedColorModes: [ColorMode.RgbColdWarmWhite],
    };
    const rgbEntity: LightEntity = {
      ...baseEntity,
      key: 3,
      objectId: 'rgb_strip',
      name: 'RGB strip',
      supportedColorModes: [ColorMode.Rgb],
    };
    const rgbCtEntity: LightEntity = {
      ...baseEntity,
      key: 4,
      objectId: 'rgbct_bulb',
      name: 'RGBCT bulb',
      supportedColorModes: [ColorMode.RgbColorTemperature],
    };

    const devices = mapEsphomeDevices(
      {
        usesPassword: false,
        name: 'example-node',
        macAddress: '02:00:00:aa:bb:cc',
        esphomeVersion: '2026.2.0',
        compilationTime: 'Feb 01 2026',
        model: 'esp32',
        hasDeepSleep: false,
        projectName: '',
        projectVersion: '',
        manufacturer: 'Espressif',
        friendlyName: 'Example node',
        suggestedArea: '',
        devices: [],
        areas: [],
        area: null,
        apiEncryptionProvisionable: false,
      },
      [rgbwEntity, rgbcwEntity, rgbEntity, rgbCtEntity],
      'Example node',
    );
    const caps = devices[0]?.capabilities ?? [];
    expect(caps.find((c) => c.name === 'RGBW strip')?.meta.supportsWhite).toBe(true);
    expect(caps.find((c) => c.name === 'RGBCW strip')?.meta.supportsWhite).toBe(true);
    expect(caps.find((c) => c.name === 'RGB strip')?.meta.supportsWhite).toBeUndefined();
    expect(caps.find((c) => c.name === 'RGBCT bulb')?.meta.supportsWhite).toBeUndefined();

    const mappedState = mapEsphomeState(
      rgbwEntity,
      {
        type: 'light',
        key: 1,
        deviceId: 0,
        state: true,
        brightness: 1,
        colorMode: ColorMode.RgbWhite,
        colorBrightness: 1,
        red: 1,
        green: 0,
        blue: 0,
        white: 200 / 255,
        colorTemperature: 0,
        coldWhite: 0,
        warmWhite: 0,
        effect: '',
      },
      NOW_ISO,
    );
    expect(mappedState?.white).toBe(200);

    // White-only [0, 0, 0] + white 255 sets colorBrightness = 0 so RGB stays off.
    const rgbwWhiteOnly = planEsphomeAction(rgbwEntity, null, {
      kind: 'set_color',
      rgb: [0, 0, 0],
      white: 255,
    });
    expect(rgbwWhiteOnly.ok).toBe(true);
    if (rgbwWhiteOnly.ok) {
      expect(rgbwWhiteOnly.messageId).toBe(MSG.LightCommandRequest);
      const decoded = decodeEsphomeLightCommand(rgbwWhiteOnly.payload);
      expect(decoded.colorMode).toBe(ColorMode.RgbWhite);
      expect(decoded.rgb).toEqual([0, 0, 0]);
      expect(decoded.colorBrightness).toBe(0);
      expect(decoded.white).toBeCloseTo(1, 3);
    }

    // Dim colour normalizes RGB to its maximum and puts max(rgb)/255 in colorBrightness.
    const rgbwDim = planEsphomeAction(rgbwEntity, null, {
      kind: 'set_color',
      rgb: [51, 25, 0],
      white: 128,
    });
    expect(rgbwDim.ok).toBe(true);
    if (rgbwDim.ok) {
      const decoded = decodeEsphomeLightCommand(rgbwDim.payload);
      expect(decoded.colorMode).toBe(ColorMode.RgbWhite);
      expect(decoded.colorBrightness).toBeCloseTo(51 / 255, 3);
      expect(decoded.rgb?.[0]).toBeCloseTo(1, 3);
      expect(decoded.rgb?.[1]).toBeCloseTo(25 / 51, 3);
      expect(decoded.rgb?.[2]).toBeCloseTo(0, 3);
      expect(decoded.white).toBeCloseTo(128 / 255, 3);
    }

    // Same HA normalization on RgbColdWarmWhite (both white-only and dim colour).
    const rgbcwWhiteOnly = planEsphomeAction(rgbcwEntity, null, {
      kind: 'turn_on',
      rgb: [0, 0, 0],
      white: 255,
    });
    expect(rgbcwWhiteOnly.ok).toBe(true);
    if (rgbcwWhiteOnly.ok) {
      const decoded = decodeEsphomeLightCommand(rgbcwWhiteOnly.payload);
      expect(decoded.colorMode).toBe(ColorMode.RgbColdWarmWhite);
      expect(decoded.rgb).toEqual([0, 0, 0]);
      expect(decoded.colorBrightness).toBe(0);
      expect(decoded.coldWhite).toBeCloseTo(1, 3);
      expect(decoded.warmWhite).toBeCloseTo(1, 3);
    }

    const rgbcwDim = planEsphomeAction(rgbcwEntity, null, {
      kind: 'turn_on',
      rgb: [0, 64, 32],
      white: 102,
    });
    expect(rgbcwDim.ok).toBe(true);
    if (rgbcwDim.ok) {
      const decoded = decodeEsphomeLightCommand(rgbcwDim.payload);
      expect(decoded.colorMode).toBe(ColorMode.RgbColdWarmWhite);
      expect(decoded.colorBrightness).toBeCloseTo(64 / 255, 3);
      expect(decoded.rgb?.[0]).toBeCloseTo(0, 3);
      expect(decoded.rgb?.[1]).toBeCloseTo(1, 3);
      expect(decoded.rgb?.[2]).toBeCloseTo(0.5, 3);
      expect(decoded.coldWhite).toBeCloseTo(102 / 255, 3);
      expect(decoded.warmWhite).toBeCloseTo(102 / 255, 3);
    }

    // Rgb and RgbColorTemperature (47) mix white into RGB.
    for (const nonWhite of [rgbEntity, rgbCtEntity]) {
      const rgbPlan = planEsphomeAction(nonWhite, null, {
        kind: 'set_color',
        rgb: [100, 0, 0],
        white: 80,
      });
      expect(rgbPlan.ok).toBe(true);
      if (rgbPlan.ok) {
        const decoded = decodeEsphomeLightCommand(rgbPlan.payload);
        const expected = mixRgbWhite([100, 0, 0], 80);
        expect(decoded.white).toBeUndefined();
        expect(decoded.rgb?.[0]).toBeCloseTo(expected[0] / 255, 2);
        expect(decoded.rgb?.[1]).toBeCloseTo(expected[1] / 255, 2);
        expect(decoded.rgb?.[2]).toBeCloseTo(expected[2] / 255, 2);
      }
    }
  });

  it('Z-Wave sets WarmWhite natively on RGBW nodes and mixes on RGB-only nodes', async () => {
    const ctx = fakeContext();
    const mappedRgbw = mapZwaveNode({
      id: 14,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'supportedColorComponents',
          value: [
            ZWAVE_COLOR_COMPONENT.WarmWhite,
            ZWAVE_COLOR_COMPONENT.Red,
            ZWAVE_COLOR_COMPONENT.Green,
            ZWAVE_COLOR_COMPONENT.Blue,
          ],
        },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'currentColor',
          value: {
            [ZWAVE_COLOR_COMPONENT.Red]: 10,
            [ZWAVE_COLOR_COMPONENT.Green]: 20,
            [ZWAVE_COLOR_COMPONENT.Blue]: 30,
            [ZWAVE_COLOR_COMPONENT.WarmWhite]: 50,
          },
        },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'targetColor',
          value: {},
        },
      ],
    });
    const rgbwCap = mappedRgbw.device.capabilities.find((c) => c.kind === 'light');
    expect(rgbwCap?.meta.supportsWhite).toBe(true);
    const rgbwBinding = mappedRgbw.bindings.get(rgbwCap?.key ?? '');
    expect(rgbwBinding).toBeDefined();

    const sent: { vid: ZwaveValueKeyParts; value: unknown }[] = [];
    const listeners = new Set<(n: ValueUpdateNotice) => void>();
    const node: ZwaveActionNode = {
      id: 14,
      status: 'alive',
      ping: async () => true,
      getValue: () => undefined,
      async setValue(vid, value) {
        sent.push({ vid, value });
        queueMicrotask(() => {
          for (const fn of listeners) {
            fn({
              commandClass: ZWAVE_CC.ColorSwitch,
              endpoint: 0,
              property: 'currentColor',
              newValue: value,
            });
          }
        });
        return { status: 255 };
      },
      setBinarySwitchOnce: async () => undefined,
      setMultilevelSwitchOnce: async () => undefined,
      setWindowCoveringOnce: async () => undefined,
      setDoorLock: async () => undefined,
      setBarrierOperator: async () => undefined,
      stopMultilevelSwitch: async () => undefined,
      stopWindowCovering: async () => undefined,
      onValueUpdated(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };

    if (rgbwBinding && rgbwCap) {
      const result = await executeZwaveAction({
        ctx,
        node,
        binding: rgbwBinding,
        currentState: mappedRgbw.states.get(rgbwCap.key) ?? null,
        req: actionRequest({
          deviceKey: mappedRgbw.device.key,
          capabilityKey: rgbwCap.key,
          kind: 'light',
          action: { kind: 'set_color', rgb: [200, 50, 10], white: 180 },
        }),
      });
      expect(result.outcome).toBe('done');
      expect(sent[0]?.value).toEqual({
        [ZWAVE_COLOR_COMPONENT.Red]: 200,
        [ZWAVE_COLOR_COMPONENT.Green]: 50,
        [ZWAVE_COLOR_COMPONENT.Blue]: 10,
        [ZWAVE_COLOR_COMPONENT.WarmWhite]: 180,
      });

      // Turning off a single-white RGBW light zeroes the white channel too, so it switches fully off.
      sent.length = 0;
      const offRes = await executeZwaveAction({
        ctx,
        node,
        binding: rgbwBinding,
        currentState: mappedRgbw.states.get(rgbwCap.key) ?? null,
        req: actionRequest({
          deviceKey: mappedRgbw.device.key,
          capabilityKey: rgbwCap.key,
          kind: 'light',
          action: { kind: 'turn_off' },
        }),
      });
      expect(offRes.outcome).toBe('done');
      expect(sent[0]?.value).toEqual({
        [ZWAVE_COLOR_COMPONENT.Red]: 0,
        [ZWAVE_COLOR_COMPONENT.Green]: 0,
        [ZWAVE_COLOR_COMPONENT.Blue]: 0,
        [ZWAVE_COLOR_COMPONENT.WarmWhite]: 0,
      });
    }

    // RGB-only Z-Wave light mixes white into RGB.
    const mappedRgb = mapZwaveNode({
      id: 15,
      status: 'alive',
      values: [
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'supportedColorComponents',
          value: [ZWAVE_COLOR_COMPONENT.Red, ZWAVE_COLOR_COMPONENT.Green, ZWAVE_COLOR_COMPONENT.Blue],
        },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'currentColor',
          value: {
            [ZWAVE_COLOR_COMPONENT.Red]: 10,
            [ZWAVE_COLOR_COMPONENT.Green]: 20,
            [ZWAVE_COLOR_COMPONENT.Blue]: 30,
          },
        },
        {
          commandClass: ZWAVE_CC.ColorSwitch,
          endpoint: 0,
          property: 'targetColor',
          value: {},
        },
      ],
    });
    const rgbCap = mappedRgb.device.capabilities.find((c) => c.kind === 'light');
    expect(rgbCap?.meta.supportsWhite).toBeUndefined();
    const rgbBinding = mappedRgb.bindings.get(rgbCap?.key ?? '');
    sent.length = 0;
    if (rgbBinding && rgbCap) {
      const result = await executeZwaveAction({
        ctx,
        node,
        binding: rgbBinding,
        currentState: mappedRgb.states.get(rgbCap.key) ?? null,
        req: actionRequest({
          deviceKey: mappedRgb.device.key,
          capabilityKey: rgbCap.key,
          kind: 'light',
          action: { kind: 'set_color', rgb: [100, 0, 0], white: 80 },
        }),
      });
      expect(result.outcome).toBe('done');
      const mixed = mixRgbWhite([100, 0, 0], 80);
      expect(sent[0]?.value).toEqual({
        [ZWAVE_COLOR_COMPONENT.Red]: mixed[0],
        [ZWAVE_COLOR_COMPONENT.Green]: mixed[1],
        [ZWAVE_COLOR_COMPONENT.Blue]: mixed[2],
      });
    }
  });

  it('Hue, Zigbee, and Matter mix white into RGB consistently', () => {
    const rgb: [number, number, number] = [200, 40, 0];
    const white = 120;
    const mixed = mixRgbWhite(rgb, white);

    // Hue CLIP v2
    const hueBinding: HueCapabilityBinding = {
      deviceKey: 'hue:light:1',
      capabilityKey: 'light:1',
      resourceType: 'light',
      resourceId: 'light-1',
      minMirek: 153,
      maxMirek: 500,
      gamut: null,
      capability: {
        key: 'light:1',
        kind: 'light',
        name: 'Example Hue',
        readOnly: false,
        meta: { deviceClass: null, supportsBrightness: true, supportsColor: true, matter: true },
      },
    };
    const hueWithWhite = planHueAction(
      actionRequest({
        deviceKey: 'hue:light:1',
        capabilityKey: 'light:1',
        kind: 'light',
        action: { kind: 'set_color', rgb, white },
      }),
      hueBinding,
      { available: true, stale: false, lastChanged: NOW_ISO, on: true },
      true,
    );
    const huePreMixed = planHueAction(
      actionRequest({
        deviceKey: 'hue:light:1',
        capabilityKey: 'light:1',
        kind: 'light',
        action: { kind: 'set_color', rgb: mixed },
      }),
      hueBinding,
      { available: true, stale: false, lastChanged: NOW_ISO, on: true },
      true,
    );
    expect(hueWithWhite).toEqual(huePreMixed);

    // Zigbee
    const zigbeeBinding: CapabilityBinding = {
      exposeType: 'light',
      properties: ['state', 'color'],
      featureProps: { state: 'state', color: 'color' },
      capability: {
        key: 'light:1',
        kind: 'light',
        name: 'Example Zigbee',
        readOnly: false,
        meta: { deviceClass: null, supportsBrightness: true, supportsColor: true, matter: true },
      },
    };
    const zigbeeRes = buildZigbeeActionPayload(
      zigbeeBinding,
      { kind: 'set_color', rgb, white },
      { state: 'ON' },
    );
    expect(zigbeeRes).toEqual({
      ok: true,
      message: { color: { r: mixed[0], g: mixed[1], b: mixed[2] } },
      isDoorCommand: false,
    });

    // Matter
    const matterBinding: MappedCapabilityBinding = {
      deviceKey: 'matter:1',
      kind: 'light',
      capability: {
        key: 'ep1:light',
        kind: 'light',
        name: 'Example Matter',
        readOnly: false,
        meta: { deviceClass: null, supportsBrightness: true, supportsColor: true, matter: true },
      },
      endpointNumber: 1,
      driver: {
        type: 'light',
        hasOnOff: true,
        hasLevel: true,
        hasColor: true,
        hasColorTemp: false,
        hasXy: true,
        hasHueSat: false,
        minMireds: 153,
        maxMireds: 500,
      },
    };
    const matterWithWhite = planMatterAction(
      actionRequest({
        deviceKey: 'matter:1',
        capabilityKey: 'ep1:light',
        kind: 'light',
        action: { kind: 'set_color', rgb, white },
      }),
      matterBinding,
      undefined,
    );
    const matterPreMixed = planMatterAction(
      actionRequest({
        deviceKey: 'matter:1',
        capabilityKey: 'ep1:light',
        kind: 'light',
        action: { kind: 'set_color', rgb: mixed },
      }),
      matterBinding,
      undefined,
    );
    expect(matterWithWhite).toEqual(matterPreMixed);
  });
});
