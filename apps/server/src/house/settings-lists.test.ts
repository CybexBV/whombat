/**
 * House settings' device lists: which device shows under Doors and gates, whether the owner's mark decides that, and
 * which list a device is in, from stored rows alone (no database).
 */
import type { HouseCapabilityKind, HouseCapabilityMeta, HouseDeviceClass } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { houseCapabilities, houseDevices } from '../db/schema/index';
import {
  alarmDoorItem,
  compareInDevicesList,
  deviceDoorFacts,
  deviceNeedsClass,
  inDevicesList,
} from './settings-lists';

type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;

const AT = new Date('2026-12-04T10:00:00Z');

function device(over: Partial<DeviceRow> = {}): DeviceRow {
  return {
    id: 'hdv_test',
    houseId: 'hse_test',
    sourceId: 'hsr_test',
    engine: 'homeassistant',
    placement: 'room',
    roomId: 'hrm_test',
    position: 0,
    name: 'Device',
    nameKey: null,
    nameNumber: null,
    ownerSetName: false,
    deviceClass: 'owner',
    ownerSetClass: false,
    hidden: false,
    climateLimits: null,
    externalId: 'ext',
    deviceExternalId: null,
    entityId: null,
    haIdentifiers: [],
    haConnections: [],
    haSerialNumber: null,
    originHaSourceId: null,
    originHaDeviceId: null,
    originHaExternalId: null,
    originHaEntityIds: [],
    unregistered: false,
    ambiguous: false,
    missingSince: null,
    goneAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...over,
  };
}

function capability(
  kind: HouseCapabilityKind,
  name: string,
  entityId: string,
  meta: Partial<HouseCapabilityMeta> = {},
): CapabilityRow {
  return {
    id: `hcp_${entityId.replace(/\W/g, '_')}`,
    houseId: 'hse_test',
    deviceId: 'hdv_test',
    sourceId: 'hsr_test',
    kind,
    name,
    externalId: entityId,
    deviceExternalId: null,
    entityId,
    originHaEntityId: null,
    unregistered: false,
    ambiguous: false,
    readOnly: false,
    meta: { haDomain: entityId.split('.')[0], ...meta } as HouseCapabilityMeta,
    coldWatch: null,
    pairedContactId: null,
    position: 0,
    missingSince: null,
    createdAt: AT,
    updatedAt: AT,
  };
}

const marked = (deviceClass: HouseDeviceClass) => ({ deviceClass, ownerSetClass: true });

describe('deviceDoorFacts', () => {
  it('keeps a lock a door whatever it is marked, so the owner has no choice there', () => {
    const lock = [capability('lock', 'Voordeur', 'lock.voordeur')];
    expect(deviceDoorFacts(device(), lock, 'Hal', false)).toEqual({ door: true, doorChoice: false });
    expect(deviceDoorFacts(device(marked('everyday')), lock, 'Hal', false)).toEqual({
      door: true,
      doorChoice: false,
    });
  });

  it('lets the owner take a switch named like a door out of Doors and gates by marking it everyday', () => {
    const relay = [capability('switch', 'Poort', 'switch.poort')];
    expect(deviceDoorFacts(device(), relay, 'Buiten', false)).toEqual({ door: true, doorChoice: true });
    expect(deviceDoorFacts(device(marked('everyday')), relay, 'Buiten', false)).toEqual({
      door: false,
      doorChoice: true,
    });
    // “Only you” hides it from members but leaves it a door, and the owner's mark stays theirs: no switch.
    expect(deviceDoorFacts(device(marked('owner')), relay, 'Buiten', false)).toEqual({
      door: true,
      doorChoice: false,
    });
  });

  it('never lets the owner take out a door known by what it is', () => {
    const garage = [capability('cover', 'Garage', 'cover.garage', { deviceClass: 'garage' })];
    expect(deviceDoorFacts(device(), garage, 'Garage', false)).toEqual({ door: true, doorChoice: false });
    expect(deviceDoorFacts(device(marked('door')), garage, 'Garage', false)).toEqual({
      door: true,
      doorChoice: false,
    });
    const gate = [capability('switch', 'Relay 1', 'switch.relay1', { doorKind: 'pulse' })];
    expect(deviceDoorFacts(device({ engine: 'native' }), gate, 'Buiten', false)).toEqual({
      door: true,
      doorChoice: false,
    });
    // One taken out before can still be put back: that only narrows who may open it.
    expect(deviceDoorFacts(device(marked('everyday')), garage, 'Garage', false)).toEqual({
      door: false,
      doorChoice: true,
    });
  });

  it('makes a plain switch a door once the owner marks it one', () => {
    const coffee = [capability('switch', 'Koffiemachine', 'switch.koffie')];
    expect(deviceDoorFacts(device(marked('everyday')), coffee, 'Keuken', false)).toEqual({
      door: false,
      doorChoice: true,
    });
    expect(deviceDoorFacts(device(marked('door')), coffee, 'Keuken', false)).toEqual({
      door: true,
      doorChoice: true,
    });
  });

  it('never offers a switch the owner keeps to themselves, nor one still waiting for their word', () => {
    const coffee = [capability('switch', 'Koffiemachine', 'switch.koffie')];
    // Marked a door, people with door access could use what only the owner can now.
    expect(deviceDoorFacts(device(marked('owner')), coffee, 'Keuken', false)).toEqual({
      door: false,
      doorChoice: false,
    });
    // Needs a word: it has its own place in House settings.
    expect(deviceDoorFacts(device(), coffee, 'Keuken', false)).toEqual({ door: false, doorChoice: false });
  });

  it('gives a light or a reading nothing to mark', () => {
    const lamp = [capability('light', 'Lamp', 'light.lamp'), capability('sensor', 'Temp', 'sensor.temp')];
    expect(deviceDoorFacts(device(marked('door')), lamp, 'Keuken', false)).toEqual({
      door: false,
      doorChoice: false,
    });
  });

  it('agrees with deviceNeedsClass about a switch nobody marked yet', () => {
    const coffee = [capability('switch', 'Koffiemachine', 'switch.koffie')];
    expect(deviceNeedsClass(device(), coffee, 'Keuken', false)).toBe(true);
    expect(deviceNeedsClass(device(marked('everyday')), coffee, 'Keuken', false)).toBe(false);
  });
});

describe('inDevicesList', () => {
  const base = {
    placement: 'room' as const,
    ambiguous: false,
    needsClass: false,
    gone: false,
    hidden: false,
    door: false,
    doorChoice: false,
  };

  it('lists what shows under Doors and gates, and what the owner may mark as one', () => {
    expect(inDevicesList({ ...base, door: true }, 'doors')).toBe(true);
    expect(inDevicesList({ ...base, door: true, placement: 'technical' }, 'doors')).toBe(true);
    expect(inDevicesList({ ...base, door: true, placement: 'unplaced' }, 'doors')).toBe(false);
    expect(inDevicesList({ ...base, door: true, hidden: true }, 'doors')).toBe(false);
    expect(inDevicesList({ ...base, door: true, gone: true }, 'doors')).toBe(false);
    expect(inDevicesList({ ...base, doorChoice: true }, 'door_choices')).toBe(true);
    expect(inDevicesList({ ...base, door: true, doorChoice: true }, 'door_choices')).toBe(false);
    expect(inDevicesList({ ...base, doorChoice: true, placement: 'unplaced' }, 'door_choices')).toBe(false);
    expect(inDevicesList(base, 'door_choices')).toBe(false);
  });

  it('lists what is in Technical, and every other shown device but doors and gates as a choice for it', () => {
    expect(inDevicesList({ ...base, placement: 'technical' }, 'technical')).toBe(true);
    expect(inDevicesList({ ...base, placement: 'technical', hidden: true }, 'technical')).toBe(false);
    expect(inDevicesList(base, 'technical')).toBe(false);
    expect(inDevicesList(base, 'technical_choices')).toBe(true);
    expect(inDevicesList({ ...base, placement: 'unplaced' }, 'technical_choices')).toBe(true);
    expect(inDevicesList({ ...base, placement: 'technical' }, 'technical_choices')).toBe(false);
    expect(inDevicesList({ ...base, gone: true }, 'technical_choices')).toBe(false);
    expect(inDevicesList({ ...base, door: true }, 'technical_choices')).toBe(false);
  });

  it('leaves a switched-off source’s devices out of the lists of what House shows', () => {
    for (const filter of ['doors', 'door_choices', 'technical', 'technical_choices'] as const) {
      const item = {
        ...base,
        door: filter === 'doors',
        doorChoice: filter === 'door_choices',
        placement: filter === 'technical' ? ('technical' as const) : ('room' as const),
      };
      expect(inDevicesList(item, filter, true)).toBe(true);
      expect(inDevicesList(item, filter, false)).toBe(false);
    }
    expect(inDevicesList({ ...base, placement: 'unplaced' }, 'to_place', false)).toBe(true);
    expect(inDevicesList(base, 'all', false)).toBe(true);
  });

  it('keeps the older lists as they were', () => {
    expect(inDevicesList({ ...base, placement: 'unplaced' }, 'to_place')).toBe(true);
    expect(inDevicesList({ ...base, ambiguous: true }, 'to_place')).toBe(true);
    expect(inDevicesList({ ...base, needsClass: true }, 'to_mark')).toBe(true);
    expect(inDevicesList({ ...base, gone: true }, 'gone')).toBe(true);
    expect(inDevicesList({ ...base, gone: true, hidden: true }, 'all')).toBe(true);
  });
});

describe('compareInDevicesList', () => {
  const entry = (id: string, name: string, position: number) => ({ item: { id, name }, position });

  it('orders Technical as House does (position, then name) and every other list by name', () => {
    const list = [entry('a', 'Warmtepomp', 2), entry('b', 'Victron GX', 1), entry('c', 'Accu', 1)];
    expect([...list].sort((x, y) => compareInDevicesList('technical', x, y)).map((e) => e.item.id)).toEqual([
      'c',
      'b',
      'a',
    ]);
    expect([...list].sort((x, y) => compareInDevicesList('doors', x, y)).map((e) => e.item.id)).toEqual([
      'c',
      'b',
      'a',
    ]);
    const named = [entry('a', 'Warmtepomp', 0), entry('b', 'Accu', 5)];
    expect([...named].sort((x, y) => compareInDevicesList('technical', x, y)).map((e) => e.item.id)).toEqual([
      'a',
      'b',
    ]);
    expect([...named].sort((x, y) => compareInDevicesList('doors', x, y)).map((e) => e.item.id)).toEqual([
      'b',
      'a',
    ]);
  });
});

describe('alarmDoorItem', () => {
  const alarm = { deviceId: 'hdv_alarm', sourceId: 'hsr_alarm', config: { name: 'Alarm', enabled: true } };

  it('lists Whombat’s own alarm under Doors and gates while it is on, always shown', () => {
    expect(alarmDoorItem(alarm)).toMatchObject({
      id: 'hdv_alarm',
      name: 'Alarm',
      primaryKinds: ['alarm'],
      door: true,
      doorChoice: false,
    });
    expect(inDevicesList(alarmDoorItem(alarm) ?? base(), 'doors')).toBe(true);
    expect(alarmDoorItem({ ...alarm, config: { ...alarm.config, enabled: false } })).toBeNull();
  });

  function base() {
    return { placement: 'room' as const, ambiguous: false, needsClass: false, gone: false, hidden: false };
  }
});
