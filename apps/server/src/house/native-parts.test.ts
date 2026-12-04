/** A native device moved as several House devices stays split when the native integration reports it whole again. */
import { encodeNativeCapabilityId, type HouseCapabilityKind } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { DiscoveredCapability, DiscoveredDevice, EngineDiscovery } from './engine';
import { splitNativeParts } from './native-parts';

const KEY = 'fn:thermostat';
const capId = (key: string) => encodeNativeCapabilityId(KEY, key);

const cap = (key: string, kind: HouseCapabilityKind): DiscoveredCapability => ({
  externalId: capId(key),
  deviceExternalId: KEY,
  entityId: null,
  unregistered: false,
  ambiguous: false,
  kind,
  name: key,
  readOnly: false,
  meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
  position: 0,
});

const device = (externalId: string, capabilities: DiscoveredCapability[]): DiscoveredDevice => ({
  externalId,
  deviceExternalId: externalId,
  entityId: null,
  unregistered: false,
  ambiguous: false,
  name: 'Example thermostat',
  externalAreaId: null,
  defaultPlacement: 'room',
  capabilities,
});

const discovery = (devices: DiscoveredDevice[]): EngineDiscovery => ({
  complete: true,
  groups: [],
  rooms: [],
  devices,
  people: [],
  temperatureUnit: 'C',
});

describe('splitNativeParts', () => {
  const whole = discovery([
    device(KEY, [
      cap('climate:3/1/2', 'climate'),
      cap('sensor:3/1/9', 'sensor'),
      cap('binary:3/1/5', 'binary'),
    ]),
    device('ga:1/2/3', [cap('light:1/2/3', 'light')]),
  ]);
  const rows = [
    { id: 'hdv_main', externalId: KEY, deviceExternalId: KEY, goneAt: null },
    { id: 'hdv_humidity', externalId: capId('sensor:3/1/9'), deviceExternalId: KEY, goneAt: null },
  ];
  const caps = [
    { deviceId: 'hdv_main', externalId: capId('climate:3/1/2') },
    { deviceId: 'hdv_humidity', externalId: capId('sensor:3/1/9') },
  ];

  it('gives each part what it holds and leaves the rest, new capabilities too, on the main device', () => {
    const out = splitNativeParts(whole, rows, caps);
    expect(out.devices.map((d) => [d.externalId, d.capabilities.map((c) => c.name)])).toEqual([
      [KEY, ['climate:3/1/2', 'binary:3/1/5']],
      [capId('sensor:3/1/9'), ['sensor:3/1/9']],
      ['ga:1/2/3', ['light:1/2/3']],
    ]);
    expect(out.devices[1]?.deviceExternalId).toBe(KEY);
  });

  it('changes nothing without parts, and lists no part whose capability is gone', () => {
    expect(splitNativeParts(whole, [rows[0] as (typeof rows)[number]], caps)).toBe(whole);
    const gone = discovery([device(KEY, [cap('climate:3/1/2', 'climate')])]);
    expect(splitNativeParts(gone, rows, caps).devices.map((d) => d.externalId)).toEqual([KEY]);
  });
});
