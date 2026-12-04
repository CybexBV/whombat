import { describe, expect, it } from 'vitest';
import {
  EMPTY_HOUSE_PERMISSIONS,
  type HouseCapability,
  type HouseCapabilityKind,
  type HouseDevice,
  type HouseViewer,
} from '../domain/house.js';
import { classifyCapability, type HouseClassInput, houseClassOf, houseDeviceClassOf } from './classify.js';
import { projectDevice } from './project.js';

const NOW = '2026-12-04T20:00:00.000Z';

/** A capability nobody marked, on a device whose class the owner hasn't chosen. */
const unmarked = (over: Partial<HouseClassInput> & { kind: HouseCapabilityKind }): HouseClassInput => ({
  deviceClass: 'everyday',
  ownerSetClass: false,
  ...over,
});

describe('a switch, button or cover starts everyday', () => {
  it('makes a switch, button or cover nobody marked everyday', () => {
    for (const kind of ['switch', 'button', 'cover'] as const) {
      expect(
        houseClassOf(unmarked({ kind, haDomain: kind, names: ['Pond pump', `${kind}.pond_pump`] })),
      ).toBe('everyday');
      expect(
        classifyCapability({
          kind,
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: false,
          haDomain: kind,
          name: 'Pond pump',
          entityId: `${kind}.pond_pump`,
        }),
      ).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null });
    }
  });

  it('still makes a door of door classes and door words, Dutch forms included', () => {
    for (const name of [
      'Garage door',
      'Front gate',
      'Poort',
      'Voordeur',
      'Garagepoort',
      'Tuinhek',
      'Deuropener',
    ]) {
      expect(houseClassOf(unmarked({ kind: 'switch', names: [name] })), name).toBe('door');
    }
    // A relay on a device named for a gate: the device's name is in the entity id.
    expect(
      houseClassOf(unmarked({ kind: 'switch', names: ['Relay 0', 'switch.example_gate_relay_0'] })),
    ).toBe('door');
    expect(houseClassOf(unmarked({ kind: 'cover', entityDeviceClass: 'garage', names: ['Big one'] }))).toBe(
      'door',
    );
    expect(houseClassOf(unmarked({ kind: 'switch', doorKind: 'pulse', names: ['Relay'] }))).toBe('door');
    expect(houseClassOf(unmarked({ kind: 'lock' }))).toBe('door');
    expect(houseClassOf(unmarked({ kind: 'binary', entityDeviceClass: 'door' }))).toBe('door');
    // A doorbell, an outdoor light and a gateway aren't doors.
    for (const name of ['Deurbel', 'Outdoor socket', 'Zigbee gateway']) {
      expect(houseClassOf(unmarked({ kind: 'switch', names: [name] })), name).toBe('everyday');
    }
  });

  it('keeps settings, valves, sirens and Home Assistant scenes and scripts the owner’s', () => {
    expect(
      houseClassOf(unmarked({ kind: 'switch', entityCategory: 'config', names: ['Garage cam privacy'] })),
    ).toBe('owner');
    expect(houseClassOf(unmarked({ kind: 'button', entityCategory: 'diagnostic', names: ['Restart'] }))).toBe(
      'owner',
    );
    expect(houseClassOf(unmarked({ kind: 'valve', haDomain: 'valve' }))).toBe('owner');
    expect(houseClassOf(unmarked({ kind: 'switch', haDomain: 'siren' }))).toBe('owner');
    expect(houseClassOf(unmarked({ kind: 'switch', entityDeviceClass: 'siren' }))).toBe('owner');
    expect(houseClassOf(unmarked({ kind: 'scene', haDomain: 'scene' }))).toBe('owner');
    expect(houseClassOf(unmarked({ kind: 'scene', haDomain: 'script' }))).toBe('owner');
    // Marking the device everyday never loosens one of its settings.
    expect(
      houseClassOf({
        kind: 'switch',
        deviceClass: 'everyday',
        ownerSetClass: true,
        entityCategory: 'config',
      }),
    ).toBe('owner');
    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'siren',
        name: 'Siren',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner' });
  });

  it('lets the owner’s choice win', () => {
    const marked = (deviceClass: 'everyday' | 'door' | 'owner', over: Partial<HouseClassInput> = {}) =>
      houseClassOf({ kind: 'switch', deviceClass, ownerSetClass: true, names: ['Pond pump'], ...over });
    expect(marked('owner')).toBe('owner');
    expect(marked('door')).toBe('door');
    expect(marked('everyday', { names: ['Poort'] })).toBe('everyday');
    // A lock stays a door whatever the mark.
    expect(houseClassOf({ kind: 'lock', deviceClass: 'everyday', ownerSetClass: true })).toBe('door');
    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: true,
        name: 'Pond pump',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner' });
  });

  it('gives a device its capabilities’ class unless the owner chose one, whatever an older house stored', () => {
    const storedOwner = { deviceClass: 'owner' as const, ownerSetClass: false };
    expect(houseDeviceClassOf(storedOwner, [{ kind: 'switch', names: ['Pond pump'] }])).toBe('everyday');
    expect(
      houseDeviceClassOf(storedOwner, [
        { kind: 'switch', names: ['Socket'] },
        { kind: 'binary', entityDeviceClass: 'door' },
      ]),
    ).toBe('door');
    expect(houseDeviceClassOf(storedOwner, [{ kind: 'switch', entityCategory: 'config' }])).toBe('owner');
    expect(houseDeviceClassOf({ deviceClass: 'owner', ownerSetClass: true }, [{ kind: 'switch' }])).toBe(
      'owner',
    );
    expect(houseDeviceClassOf({ deviceClass: 'everyday', ownerSetClass: true }, [{ kind: 'lock' }])).toBe(
      'door',
    );
  });
});

describe('what a member sees of an unmarked switch', () => {
  /** A one-switch device as a house set up before this change stored it: the class `owner`, never chosen. */
  function switchDevice(id: string, name: string, entityId: string): HouseDevice {
    const cls = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'owner',
      ownerSetClass: false,
      haDomain: 'switch',
      name,
      entityId,
    });
    const capability: HouseCapability = {
      id: `hcp_${id}`,
      deviceId: `hdv_${id}`,
      kind: 'switch',
      name,
      available: true,
      readOnly: cls.readOnly,
      seenWith: cls.seenWith,
      actedWith: cls.actedWith,
      meta: {
        deviceClass: null,
        unit: null,
        min: null,
        max: null,
        step: null,
        haDomain: 'switch',
        doorKind: cls.doorKind,
        isContact: cls.isContact,
        matter: true,
      },
      source: {
        engine: 'homeassistant',
        sourceId: 'hsr_ha1',
        externalId: entityId,
        deviceExternalId: `ha_${id}`,
        entityId,
        unregistered: false,
        ambiguous: false,
      },
      state: { available: true, stale: false, lastChanged: NOW, on: false },
    };
    return {
      id: `hdv_${id}`,
      placement: 'room',
      roomId: 'hrm_garden',
      name,
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: {
        engine: 'homeassistant',
        sourceId: 'hsr_ha1',
        externalId: `ha_${id}`,
        deviceExternalId: `ha_${id}`,
        entityId,
        unregistered: false,
        ambiguous: false,
      },
      capabilities: [capability],
    };
  }

  it('sees and uses an unmarked switch, but not a gate', () => {
    const member: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const pump = projectDevice(switchDevice('pump', 'Pond pump', 'switch.pond_pump'), member, {
      houseLimits: null,
    });
    expect(pump?.device.deviceClass).toBe('everyday');
    expect(pump?.device.capabilities.map((c) => [c.id, c.canAct])).toEqual([['hcp_pump', true]]);

    expect(
      projectDevice(switchDevice('gate', 'Poort', 'switch.poort'), member, { houseLimits: null }),
    ).toBeNull();

    const owner = projectDevice(
      switchDevice('gate', 'Poort', 'switch.poort'),
      { role: 'owner' },
      { houseLimits: null },
    );
    expect(owner?.device.deviceClass).toBe('door');
  });
});
