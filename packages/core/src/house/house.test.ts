import { describe, expect, it } from 'vitest';
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  type HouseCapability,
  type HouseDevice,
  type HouseSnapshot,
  type HouseViewer,
} from '../domain/house.js';
import {
  classifyCapability,
  effectiveClimateLimits,
  isReadingThatMatters,
  matchesDoorWords,
  withinClimateLimits,
} from './classify.js';
import { doorActionsFor } from './doors.js';
import {
  normalizeHousePermissions,
  projectDevice,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  viewerCanActCapability,
} from './project.js';

const NOW = '2026-12-03T18:00:00.000Z';

const baseSource = (externalId: string, entityId: string | null = null) => ({
  engine: 'homeassistant' as const,
  sourceId: 'hsr_ha1',
  externalId,
  deviceExternalId: 'ha_dev_1',
  entityId,
  unregistered: false,
  ambiguous: false,
});

function makeCapability(
  overrides: Partial<HouseCapability> & Pick<HouseCapability, 'id' | 'deviceId' | 'kind' | 'name'>,
): HouseCapability {
  return {
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
    },
    source: baseSource(overrides.id),
    state: {
      available: true,
      stale: false,
      lastChanged: NOW,
    },
    ...overrides,
  };
}

describe('classification rules', () => {
  it('applies door classes and door words before everyday defaults', () => {
    // Plain relay switch named Poort openen is a door until the owner says otherwise.
    expect(matchesDoorWords('switch.poort_openen')).toBe(true);
    const poort = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: 'outlet',
      entityId: 'switch.poort_openen',
      name: 'Poort openen',
      roomName: 'Oprit',
    });
    expect(poort).toMatchObject({
      seenWith: 'doors',
      actedWith: 'doors',
      doorKind: 'pulse',
      needsClass: false,
    });

    // A switch inside a room called Garage also starts as a door.
    const garageRelay = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: null,
      entityId: 'switch.relay_1',
      name: 'Relay 1',
      roomName: 'Garage',
    });
    expect(garageRelay).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'pulse' });

    // A light in the Garage is still an everyday light, not a door.
    const garageLight = classifyCapability({
      kind: 'light',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityId: 'light.garage_plafond',
      name: 'Plafond',
      roomName: 'Garage',
    });
    expect(garageLight).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null });

    // Once the owner explicitly overrides a door-word switch to everyday, their choice holds.
    const overridden = classifyCapability({
      kind: 'switch',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      entityId: 'switch.garage_lamp_stekker',
      name: 'Garage werkbank',
      roomName: 'Garage',
    });
    expect(overridden).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null });
  });

  it('classifies everyday covers, door covers, outlets, unclassified switches, settings, and HA scenes', () => {
    expect(
      classifyCapability({
        kind: 'cover',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'blind',
        name: 'Keuken rolgordijn',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', doorKind: null, needsClass: false });

    expect(
      classifyCapability({
        kind: 'cover',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'garage',
        name: 'Sectionaal',
      }),
    ).toMatchObject({ seenWith: 'doors', actedWith: 'doors', doorKind: 'cover', needsClass: false });

    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: 'outlet',
        name: 'Koffiezetapparaat',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', needsClass: false });

    expect(
      classifyCapability({
        kind: 'switch',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        entityDeviceClass: null,
        name: 'Vijverpomp',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner', needsClass: true });

    expect(
      classifyCapability({
        kind: 'scene',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        haDomain: 'script',
        name: 'Alles uit',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner', needsClass: false });

    expect(
      classifyCapability({
        kind: 'valve',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'owner',
        ownerSetClass: false,
        name: 'Tuinkraan',
      }),
    ).toMatchObject({ seenWith: 'owner', actedWith: 'owner' });

    // Victron in Technical is visible to `technical`, never acted on through House.
    expect(
      classifyCapability({
        kind: 'energy',
        engine: 'victron',
        placement: 'technical',
        deviceClass: 'owner',
        ownerSetClass: false,
        name: 'Grid',
      }),
    ).toMatchObject({ seenWith: 'technical', actedWith: 'none', readOnly: true });

    // Climate target is `use`, mode is `owner`.
    expect(
      classifyCapability({
        kind: 'climate',
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        name: 'Woonkamer thermostaat',
      }),
    ).toMatchObject({ seenWith: 'see', actedWith: 'use', modeActedWith: 'owner' });

    // Clock and doorbell are not door words.
    expect(matchesDoorWords('switch.clock_radio', 'switch.doorbell_chime')).toBe(false);
  });

  it('selects readings that matter vs More detail', () => {
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature' })).toBe(true);
    expect(
      isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature', entityCategory: 'diagnostic' }),
    ).toBe(false);
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: 'temperature', hiddenBy: 'user' })).toBe(
      false,
    );
    expect(isReadingThatMatters({ kind: 'sensor', deviceClass: null })).toBe(false);
  });
});

describe('door actions per kind', () => {
  it('gives lock, cover, pulse and code-protected doors their exact actions', () => {
    expect(doorActionsFor({ doorKind: 'lock' })).toEqual([
      { kind: 'lock', asksFirst: false },
      { kind: 'unlock', asksFirst: true },
    ]);
    expect(doorActionsFor({ doorKind: 'lock', needsCode: true })).toEqual([]);
    expect(doorActionsFor({ doorKind: 'cover', supportsStop: true })).toEqual([
      { kind: 'open', asksFirst: true },
      { kind: 'close', asksFirst: false },
      { kind: 'stop', asksFirst: false },
    ]);
    expect(doorActionsFor({ doorKind: 'cover', supportsStop: false })).toEqual([
      { kind: 'open', asksFirst: true },
      { kind: 'close', asksFirst: false },
    ]);
    expect(doorActionsFor({ doorKind: 'pulse' })).toEqual([{ kind: 'open', asksFirst: true }]);
    expect(doorActionsFor({ doorKind: 'alarm', needsCode: true })).toEqual([]);
    expect(doorActionsFor({ doorKind: 'alarm', needsCode: false })).toEqual([
      { kind: 'arm_home', asksFirst: false },
      { kind: 'arm_away', asksFirst: false },
      { kind: 'disarm', asksFirst: true },
    ]);
  });
});

describe('projection and viewer permissions', () => {
  const outletCap = makeCapability({
    id: 'hcp_outlet',
    deviceId: 'hdv_mixed',
    kind: 'switch',
    name: 'Hal stopcontact',
    seenWith: 'see',
    actedWith: 'use',
    meta: { deviceClass: 'outlet', unit: null, min: null, max: null, step: null },
    state: { available: true, stale: false, lastChanged: NOW, on: true },
  });

  const doorContactCap = makeCapability({
    id: 'hcp_contact',
    deviceId: 'hdv_mixed',
    kind: 'binary',
    name: 'Voordeur contact',
    readOnly: true,
    seenWith: 'doors',
    actedWith: 'none',
    meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
    state: { available: true, stale: false, lastChanged: NOW, contactOpen: true, on: true },
  });

  const mixedDevice: HouseDevice = {
    id: 'hdv_mixed',
    placement: 'room',
    roomId: 'hrm_hal',
    name: 'Hal sensor & stekker',
    deviceClass: 'everyday',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_mixed'),
    capabilities: [outletCap, doorContactCap],
  };

  const pulseGateCap = makeCapability({
    id: 'hcp_poort',
    deviceId: 'hdv_poort',
    kind: 'switch',
    name: 'Poort',
    seenWith: 'doors',
    actedWith: 'doors',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      doorKind: 'pulse',
      pairedContactId: 'hcp_contact',
    },
    // Switch itself reports on=false, which must be ignored in favour of paired contact!
    state: { available: true, stale: false, lastChanged: NOW, on: false },
  });

  const climateCap = makeCapability({
    id: 'hcp_climate',
    deviceId: 'hdv_climate',
    kind: 'climate',
    name: 'Woonkamer thermostaat',
    seenWith: 'see',
    actedWith: 'use',
    modeActedWith: 'owner',
    meta: {
      deviceClass: null,
      unit: '°C',
      min: 10,
      max: 28,
      step: 0.5,
      hvacModes: ['heat', 'off'],
    },
    state: {
      available: true,
      stale: false,
      lastChanged: NOW,
      temperature: 20.4,
      targetTemp: 21,
      hvacMode: 'heat',
    },
  });

  const lightCap = makeCapability({
    id: 'hcp_light',
    deviceId: 'hdv_light',
    kind: 'light',
    name: 'Eettafel',
    seenWith: 'see',
    actedWith: 'use',
    state: { available: true, stale: false, lastChanged: NOW, on: true, brightness: 80 },
  });

  const ownerOnlyLight: HouseDevice = {
    id: 'hdv_owner_light',
    placement: 'room',
    roomId: 'hrm_keuken',
    name: 'Technische lamp',
    deviceClass: 'owner',
    ownerSetClass: true,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_owner_light'),
    capabilities: [
      makeCapability({
        id: 'hcp_owner_light',
        deviceId: 'hdv_owner_light',
        kind: 'light',
        name: 'Technische lamp',
        seenWith: 'owner',
        actedWith: 'owner',
        state: { available: true, stale: false, lastChanged: NOW, on: true },
      }),
    ],
  };

  const techDevice: HouseDevice = {
    id: 'hdv_heatpump',
    placement: 'technical',
    roomId: null,
    name: 'Warmtepomp',
    deviceClass: 'owner',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: baseSource('ent_hp'),
    capabilities: [
      makeCapability({
        id: 'hcp_hp_flow',
        deviceId: 'hdv_heatpump',
        kind: 'sensor',
        name: 'Aanvoer',
        readOnly: true,
        seenWith: 'technical',
        actedWith: 'none',
        meta: { deviceClass: 'temperature', unit: '°C', min: null, max: null, step: null, matter: true },
        state: { available: true, stale: false, lastChanged: NOW, value: 34.2, unit: '°C' },
      }),
    ],
  };

  const snapshot: HouseSnapshot = {
    houseId: 'hse_1',
    name: 'Thuis',
    revision: 3,
    climateLimits: { minTemp: 17, maxTemp: 23 },
    insideSensorIds: ['hcp_climate'],
    groups: [
      { id: 'hgp_down', name: 'Beneden', kind: 'rooms', position: 0, externalFloorId: 'fl_0' },
      { id: 'hgp_tech', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      { id: 'hgp_unplaced', name: 'Unplaced', kind: 'unplaced', position: 2, externalFloorId: null },
    ],
    rooms: [
      { id: 'hrm_hal', groupId: 'hgp_down', name: 'Hal', icon: null, position: 0, externalAreaId: 'ar_hal' },
      {
        id: 'hrm_keuken',
        groupId: 'hgp_down',
        name: 'Keuken',
        icon: null,
        position: 1,
        externalAreaId: 'ar_keuken',
      },
      {
        id: 'hrm_woonkamer',
        groupId: 'hgp_down',
        name: 'Woonkamer',
        icon: null,
        position: 2,
        externalAreaId: 'ar_woon',
      },
    ],
    devices: [
      mixedDevice,
      {
        id: 'hdv_poort',
        placement: 'room',
        roomId: 'hrm_hal',
        name: 'Poort',
        deviceClass: 'door',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_poort'),
        capabilities: [pulseGateCap],
      },
      {
        id: 'hdv_climate',
        placement: 'room',
        roomId: 'hrm_woonkamer',
        name: 'Woonkamer thermostaat',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_climate'),
        capabilities: [climateCap],
      },
      {
        id: 'hdv_light',
        placement: 'room',
        roomId: 'hrm_keuken',
        name: 'Eettafel',
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource('ent_light'),
        capabilities: [lightCap],
      },
      ownerOnlyLight,
      techDevice,
    ],
    scenes: [],
    outsideWeather: { temp: 11, unit: 'C', condition: 'Cloudy', source: 'whombat' },
    gridPower: { watts: 420, direction: 'import', stale: false },
    needsLookCount: 1,
    sourcesNotAnswering: [],
  };

  it('projects a mixed device per capability (outlet visible to `see`, door contact only to `doors`)', () => {
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const anna: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
    };
    const noor: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };

    const forMara = projectDevice(mixedDevice, mara, { houseLimits: null });
    expect(forMara?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet']);
    expect(forMara?.device.capabilities[0]?.canAct).toBe(true);

    const forNoor = projectDevice(mixedDevice, noor, { houseLimits: null });
    expect(forNoor?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet']);
    expect(forNoor?.device.capabilities[0]?.canAct).toBe(false);

    const forAnna = projectDevice(mixedDevice, anna, { houseLimits: null });
    expect(forAnna?.device.capabilities.map((c) => c.id)).toEqual(['hcp_outlet', 'hcp_contact']);
  });

  it('computes counts, tiles and sections strictly after projection', () => {
    const owner: HouseViewer = { role: 'owner' };
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const noSee: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: false, doors: true },
    };

    expect(normalizeHousePermissions(noSee.permissions)).toEqual(EMPTY_HOUSE_PERMISSIONS);
    expect(projectOverview(snapshot, noSee)).toBeNull();

    const forYouRefs = [
      { kind: 'room' as const, roomId: 'hrm_keuken' },
      { kind: 'door' as const, deviceId: 'hdv_poort', capabilityId: 'hcp_poort' },
      { kind: 'technical' as const },
    ];

    const ownerView = projectOverview(snapshot, owner, forYouRefs);
    expect(ownerView?.summary.lightsOn).toBe(2);
    expect(ownerView?.summary.lightsTotal).toBe(2);
    expect(ownerView?.summary.gridPower).toEqual({ watts: 420, direction: 'import', stale: false });
    expect(ownerView?.summary.needsLookCount).toBe(1);
    expect(ownerView?.doors).toHaveLength(1);
    // Pulse gate state comes from its paired door contact (open=true), not switch on=false.
    expect(ownerView?.doors?.[0]?.open).toBe(true);
    expect(ownerView?.doors?.[0]?.actions).toEqual([{ kind: 'open', asksFirst: true }]);
    expect(ownerView?.technical).toHaveLength(1);
    expect(ownerView?.forYou.map((t) => t.kind)).toEqual(['room', 'door', 'technical']);

    const maraView = projectOverview(snapshot, mara, forYouRefs);
    // Owner-only light is excluded BEFORE counting Keuken lights!
    expect(maraView?.summary.lightsOn).toBe(1);
    expect(maraView?.summary.lightsTotal).toBe(1);
    expect(maraView?.summary.gridPower).toBeNull();
    expect(maraView?.summary.needsLookCount).toBeNull();
    expect(maraView?.doors).toBeNull();
    expect(maraView?.technical).toBeNull();
    // Door and technical tiles are dropped for Mara.
    expect(maraView?.forYou.map((t) => t.kind)).toEqual(['room']);
    expect(projectDeviceDetail(snapshot, 'hdv_heatpump', mara)).toBeNull();
    expect(projectRoom(snapshot, 'hrm_keuken', mara)?.devices.map((d) => d.id)).toEqual(['hdv_light']);
  });

  it('enforces climate limits for `use` and keeps climate mode owner-only', () => {
    const owner: HouseViewer = { role: 'owner' };
    const mara: HouseViewer = {
      role: 'member',
      permissions: { ...FULL_HOUSE_PERMISSIONS, see: true, use: true },
    };
    const limits = effectiveClimateLimits(null, { minTemp: 17, maxTemp: 23 }, 10, 28);
    expect(limits).toEqual({ minTemp: 17, maxTemp: 23 });
    expect(withinClimateLimits(21, limits)).toBe(true);
    expect(withinClimateLimits(25, limits)).toBe(false);

    expect(
      viewerCanActCapability(mara, climateCap, { kind: 'set_temperature', temperature: 21 }, limits),
    ).toBe(true);
    expect(
      viewerCanActCapability(mara, climateCap, { kind: 'set_temperature', temperature: 25 }, limits),
    ).toBe(false);
    expect(viewerCanActCapability(mara, climateCap, { kind: 'set_climate_mode', mode: 'off' }, limits)).toBe(
      false,
    );
    expect(viewerCanActCapability(owner, climateCap, { kind: 'set_climate_mode', mode: 'off' }, limits)).toBe(
      true,
    );
    expect(
      viewerCanActCapability(owner, climateCap, { kind: 'set_temperature', temperature: 25 }, limits),
    ).toBe(true);
  });
});
