import { describe, expect, it } from 'vitest';
import {
  EMPTY_HOUSE_PERMISSIONS,
  FULL_HOUSE_PERMISSIONS,
  type HouseCapability,
  HouseClimateLimits,
  type HouseDevice,
  HouseEverydayAction,
  type HouseSnapshot,
  HouseStatus,
  type HouseViewer,
  HouseWatchedRoomUpdate,
} from '../domain/house.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  type ClassifyCapabilityInput,
  classifyCapability,
  convertClimateLimits,
  convertTemp,
  effectiveClimateLimits,
  inferDeviceClass,
  isReadingThatMatters,
  matchesDoorWords,
  withinClimateLimits,
} from './classify.js';
import { doorActionsFor } from './doors.js';
import {
  decodeHouseRoomCursor,
  MAX_PRIMARY_CONTROLS,
  normalizeHousePermissions,
  projectDevice,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  projectWatchedRoom,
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

describe('classification + projection together on mixed devices (fixes 1–10, 29–30)', () => {
  function classifiedCap(
    input: ClassifyCapabilityInput & {
      id: string;
      deviceId: string;
      name: string;
      sourceId?: string;
      sourceTempUnit?: 'C' | 'F';
      meta?: Partial<HouseCapability['meta']>;
      state?: Partial<HouseCapability['state']>;
    },
  ): HouseCapability {
    const cls = classifyCapability(input);
    return {
      id: input.id,
      deviceId: input.deviceId,
      kind: input.kind,
      name: input.name,
      available: true,
      readOnly: cls.readOnly,
      seenWith: cls.seenWith,
      ...(cls.alsoSeenWith ? { alsoSeenWith: cls.alsoSeenWith } : {}),
      actedWith: cls.actedWith,
      ...(cls.modeActedWith ? { modeActedWith: cls.modeActedWith } : {}),
      meta: {
        deviceClass: input.entityDeviceClass ?? null,
        unit: null,
        min: null,
        max: null,
        step: null,
        haDomain: input.haDomain ?? null,
        doorKind: cls.doorKind,
        isContact: cls.isContact,
        needsClass: cls.needsClass,
        needsCode: input.needsCode,
        matter: true,
        ...input.meta,
      },
      source: {
        ...baseSource(input.id, input.entityId ?? null),
        engine: input.engine,
        sourceId: input.sourceId ?? 'hsr_ha1',
        ...(input.sourceTempUnit ? { temperatureUnit: input.sourceTempUnit } : {}),
      },
      state: {
        available: true,
        stale: false,
        lastChanged: NOW,
        ...input.state,
      },
    };
  }

  it('enforces Technical intersection, owner device classes on all capabilities including readings, and room-name door contacts', () => {
    const owner: HouseViewer = { role: 'owner' };
    const techOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, technical: true },
    };
    const doorsOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true },
    };
    const techAndDoors: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true, doors: true, technical: true },
    };
    const fullMember: HouseViewer = { role: 'member', permissions: { ...FULL_HOUSE_PERMISSIONS } };
    const seeOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };

    // 1. Mixed Technical device: sensor (technical), lock (technical+doors, owner act), camera (technical+cameras),
    //    valve (owner), pulse switch (technical+doors, owner act).
    const techDev: HouseDevice = {
      id: 'hdv_tech_mixed',
      placement: 'technical',
      roomId: null,
      name: 'Technical panel',
      deviceClass: 'owner',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_tech'),
      capabilities: [
        classifiedCap({
          id: 'hcp_t_temp',
          deviceId: 'hdv_tech_mixed',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Flow temp',
          meta: { unit: '°C' },
          state: { value: 34, unit: '°C' },
        }),
        classifiedCap({
          id: 'hcp_t_lock',
          deviceId: 'hdv_tech_mixed',
          kind: 'lock',
          haDomain: 'lock',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Cabinet lock',
          state: { lockState: 'locked' },
        }),
        classifiedCap({
          id: 'hcp_t_cam',
          deviceId: 'hdv_tech_mixed',
          kind: 'camera',
          haDomain: 'camera',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Plant room cam',
        }),
        classifiedCap({
          id: 'hcp_t_valve',
          deviceId: 'hdv_tech_mixed',
          kind: 'valve',
          haDomain: 'valve',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Main shutoff',
          state: { on: true },
        }),
        classifiedCap({
          id: 'hcp_t_gate',
          deviceId: 'hdv_tech_mixed',
          kind: 'switch',
          haDomain: 'switch',
          entityId: 'switch.poort_relais',
          engine: 'homeassistant',
          placement: 'technical',
          deviceClass: 'owner',
          ownerSetClass: false,
          name: 'Poort relais',
        }),
      ],
    };

    // 2. Room device explicitly marked "only me" (owner): even its temperature reading is owner-only.
    const ownerMarked: HouseDevice = {
      id: 'hdv_private',
      placement: 'room',
      roomId: 'hrm_garage',
      name: 'Private safe sensor',
      deviceClass: 'owner',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_priv'),
      capabilities: [
        classifiedCap({
          id: 'hcp_priv_temp',
          deviceId: 'hdv_private',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: true,
          name: 'Safe temp',
          meta: { unit: '°C' },
          state: { value: 19, unit: '°C' },
        }),
        classifiedCap({
          id: 'hcp_priv_light',
          deviceId: 'hdv_private',
          kind: 'light',
          haDomain: 'light',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'owner',
          ownerSetClass: true,
          name: 'Safe light',
          state: { on: true },
        }),
      ],
    };

    // 3. Room device explicitly marked "door": every capability including readings requires `doors`.
    const doorMarked: HouseDevice = {
      id: 'hdv_door_marked',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Side entrance',
      deviceClass: 'door',
      ownerSetClass: true,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_door_marked'),
      capabilities: [
        classifiedCap({
          id: 'hcp_dm_switch',
          deviceId: 'hdv_door_marked',
          kind: 'switch',
          haDomain: 'switch',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'door',
          ownerSetClass: true,
          name: 'Side relay',
        }),
        classifiedCap({
          id: 'hcp_dm_temp',
          deviceId: 'hdv_door_marked',
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'temperature',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'door',
          ownerSetClass: true,
          name: 'Side temp',
          meta: { unit: '°C' },
          state: { value: 16, unit: '°C' },
        }),
      ],
    };

    // 4. `opening` binary sensor in a room named Garage -> door contact (requires `doors`).
    const openingInGarage: HouseDevice = {
      id: 'hdv_garage_opening',
      placement: 'room',
      roomId: 'hrm_garage',
      name: 'Side sensor',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('dev_open'),
      capabilities: [
        classifiedCap({
          id: 'hcp_garage_open',
          deviceId: 'hdv_garage_opening',
          kind: 'binary',
          haDomain: 'binary_sensor',
          entityDeviceClass: 'opening',
          entityId: 'binary_sensor.contact_1',
          roomName: 'Garage',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Contact 1',
          state: { contactOpen: false, on: false },
        }),
      ],
    };

    const snap: HouseSnapshot = {
      houseId: 'hse_mix',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: { minTemp: 17, maxTemp: 23 },
      insideSensorIds: [],
      groups: [
        { id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null },
        { id: 'hgp_t', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      ],
      rooms: [
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 0, externalAreaId: null },
        { id: 'hrm_garage', groupId: 'hgp_1', name: 'Garage', icon: null, position: 1, externalAreaId: null },
      ],
      devices: [techDev, ownerMarked, doorMarked, openingInGarage],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [
        {
          sourceId: 'hsr_ha1',
          engine: 'homeassistant',
          connectionId: 'con_ha_secret',
          name: 'Home Assistant',
          since: NOW,
        },
        {
          sourceId: 'hsr_victron_only',
          engine: 'victron',
          connectionId: 'con_vic_secret',
          name: 'Victron GX',
          since: NOW,
        },
      ],
    };

    // Technical-only member sees ONLY flow temp on techDev (not lock, camera, valve, or pulse gate).
    const techForTechOnly = projectDevice(techDev, techOnly, { houseLimits: null });
    expect(techForTechOnly?.allCapabilities.map((c) => c.id)).toEqual(['hcp_t_temp']);

    // Doors-only member cannot see techDev at all (not found: no name, no class).
    expect(projectDeviceDetail(snap, 'hdv_tech_mixed', doorsOnly)).toBeNull();
    expect(projectOverview(snap, doorsOnly)?.doors?.some((d) => d.deviceId === 'hdv_tech_mixed')).toBe(false);

    // Member with both technical + doors sees temp, lock, pulse gate — but acting stays owner-only!
    const techForTechDoors = projectDevice(techDev, techAndDoors, { houseLimits: null });
    expect(techForTechDoors?.allCapabilities.map((c) => c.id)).toEqual([
      'hcp_t_temp',
      'hcp_t_lock',
      'hcp_t_gate',
    ]);
    expect(techForTechDoors?.allCapabilities.every((c) => !c.canAct)).toBe(true);

    // Full member sees camera too, still not valve, and cannot act on any Technical control.
    const techForFull = projectDevice(techDev, fullMember, { houseLimits: null });
    expect(techForFull?.allCapabilities.map((c) => c.id)).toEqual([
      'hcp_t_temp',
      'hcp_t_lock',
      'hcp_t_cam',
      'hcp_t_gate',
    ]);
    expect(techForFull?.allCapabilities.every((c) => !c.canAct)).toBe(true);

    // Owner sees all 5 and lock/pulse keep doorKind so they stay on house.door.
    const techForOwner = projectDevice(techDev, owner, { houseLimits: null });
    expect(techForOwner?.allCapabilities).toHaveLength(5);
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_lock')?.meta.doorKind).toBe('lock');
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_gate')?.meta.doorKind).toBe('pulse');
    expect(techForOwner?.allCapabilities.find((c) => c.id === 'hcp_t_lock')?.canAct).toBe(true);

    // Owner-marked device is "not found" even to a member with every permission (readings included).
    expect(projectDeviceDetail(snap, 'hdv_private', fullMember)).toBeNull();
    expect(projectRoom(snap, 'hrm_garage', fullMember)?.devices.some((d) => d.id === 'hdv_private')).toBe(
      false,
    );
    expect(projectDeviceDetail(snap, 'hdv_private', owner)?.allReadings).toHaveLength(2);

    // Door-marked device is "not found" without `doors` (even its temperature reading), visible with `doors`.
    expect(projectDeviceDetail(snap, 'hdv_door_marked', seeOnly)).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_door_marked', doorsOnly)?.allReadings.map((c) => c.id)).toEqual([
      'hcp_dm_switch',
      'hcp_dm_temp',
    ]);

    // Opening contact in Garage room requires `doors`.
    expect(projectDeviceDetail(snap, 'hdv_garage_opening', seeOnly)).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_garage_opening', doorsOnly)?.allReadings[0]?.meta.isContact).toBe(
      true,
    );

    // Sources not answering projection: seeOnly sees NO devices on either source -> empty list!
    expect(projectOverview(snap, seeOnly)?.sourcesNotAnswering).toEqual([]);
    // doorsOnly sees HA devices -> hears about HA only, with connectionId stripped (null)!
    expect(projectOverview(snap, doorsOnly)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: null,
        name: 'Home Assistant',
        since: NOW,
      },
    ]);
    // Owner hears of EVERY source not answering (including hsr_victron_only which has 0 devices yet), with connectionId.
    expect(projectOverview(snap, owner)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: 'con_ha_secret',
        name: 'Home Assistant',
        since: NOW,
      },
      {
        sourceId: 'hsr_victron_only',
        engine: 'victron',
        connectionId: 'con_vic_secret',
        name: 'Victron GX',
        since: NOW,
      },
    ]);
    // Room sheets report only outages of sources present in that room (not unrelated sources like Victron GX).
    expect(projectRoom(snap, 'hrm_hal', owner)?.sourcesNotAnswering).toEqual([
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: 'con_ha_secret',
        name: 'Home Assistant',
        since: NOW,
      },
    ]);
  });

  it('enforces read-only Victron in rooms, owner-only HA domains (including unmapped), and refuses target change for see-only members (fix 5, 30)', () => {
    const owner: HouseViewer = { role: 'owner' };
    const fullMember: HouseViewer = { role: 'member', permissions: { ...FULL_HOUSE_PERMISSIONS } };
    const noor: HouseViewer = { role: 'member', permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true } };

    // Victron control placed in a room acts for nobody (not even owner!).
    const victronRoomSwitch = classifiedCap({
      id: 'hcp_vic_sw',
      deviceId: 'hdv_vic',
      kind: 'switch',
      engine: 'victron',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      name: 'Inverter switch',
    });
    expect(victronRoomSwitch.readOnly).toBe(true);
    expect(victronRoomSwitch.actedWith).toBe('none');
    expect(viewerCanActCapability(owner, victronRoomSwitch, { kind: 'turn_on' })).toBe(false);
    expect(viewerCanActCapability(fullMember, victronRoomSwitch, { kind: 'turn_on' })).toBe(false);

    // HA script, number, select, input_button, and unmapped domains stay owner-only.
    for (const domain of [
      'script',
      'number',
      'select',
      'input_button',
      'automation',
      'remote',
      'update',
      'lawn_mower',
      'vacuum',
      'water_heater',
      'humidifier',
    ]) {
      const cls = classifyCapability({
        kind: domain === 'script' ? 'scene' : 'switch',
        haDomain: domain,
        engine: 'homeassistant',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: true,
        name: `Test ${domain}`,
      });
      expect(cls.seenWith, `domain ${domain} seenWith`).toBe('owner');
      expect(cls.actedWith, `domain ${domain} actedWith`).toBe('owner');
    }

    // Member with only `see` is refused a climate target change even within limits.
    const therm = classifiedCap({
      id: 'hcp_therm',
      deviceId: 'hdv_therm',
      kind: 'climate',
      haDomain: 'climate',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Thermostat',
      meta: { min: 10, max: 28, unit: '°C' },
    });
    const limits = effectiveClimateLimits(null, { minTemp: 17, maxTemp: 23 }, 10, 28);
    expect(viewerCanActCapability(noor, therm, { kind: 'set_temperature', temperature: 20 }, limits)).toBe(
      false,
    );
  });

  it('keeps config/diagnostic/hidden controls out of rooms and pages huge rooms under 64 KiB (fix 6)', () => {
    const owner: HouseViewer = { role: 'owner' };
    // Build a room with 60 devices, each with 6 primary switches + 15 config/diagnostic switches & sensors.
    const devices: HouseDevice[] = Array.from({ length: 60 }, (_, d) => {
      const devId = `hdv_r_d${d}`;
      const caps: HouseCapability[] = [];
      for (let c = 0; c < 6; c++) {
        caps.push(
          classifiedCap({
            id: `hcp_${d}_c${c}`,
            deviceId: devId,
            kind: 'switch',
            haDomain: 'switch',
            entityDeviceClass: 'outlet',
            engine: 'homeassistant',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            name: `Outlet ${c}`,
            meta: { matter: true },
          }),
        );
      }
      for (let cfg = 0; cfg < 15; cfg++) {
        caps.push(
          classifiedCap({
            id: `hcp_${d}_cfg${cfg}`,
            deviceId: devId,
            kind: 'button',
            haDomain: 'number',
            engine: 'homeassistant',
            placement: 'room',
            deviceClass: 'everyday',
            ownerSetClass: false,
            name: `Config register ${cfg}`,
            meta: {
              matter: isReadingThatMatters({
                kind: 'button',
                entityCategory: cfg % 2 === 0 ? 'config' : 'diagnostic',
              }),
            },
          }),
        );
      }
      return {
        id: devId,
        placement: 'room',
        roomId: 'hrm_big',
        name: `Switch bank ${d}`,
        deviceClass: 'everyday',
        ownerSetClass: false,
        hidden: false,
        available: true,
        stale: false,
        ambiguous: false,
        missingSince: null,
        gone: false,
        climateLimits: null,
        source: baseSource(`dev_${d}`),
        capabilities: caps,
      };
    });

    const snap: HouseSnapshot = {
      houseId: 'hse_big_room',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_big', groupId: 'hgp_1', name: 'Big Room', icon: null, position: 0, externalAreaId: null },
      ],
      devices,
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const page1 = projectRoom(snap, 'hrm_big', owner);
    expect(page1).not.toBeNull();
    // Every device shows at most MAX_PRIMARY_CONTROLS (4), keeping config/diagnostic settings in extraReadingCount!
    for (const dev of page1?.devices ?? []) {
      expect(dev.capabilities.length).toBeLessThanOrEqual(MAX_PRIMARY_CONTROLS);
      expect(dev.capabilities.every((c) => c.meta.matter !== false)).toBe(true);
      expect(dev.extraReadingCount).toBe(17); // 2 overflow primary controls + 15 config/diagnostic
    }
    expect(page1?.totalDevices).toBe(60);
    expect(page1?.nextCursor).toBeTruthy();
    const page1Bytes = utf8ByteLength(JSON.stringify(page1));
    expect(page1Bytes).toBeLessThan(64 * 1024);

    // More detail (`house.device`) still exposes all 21 capabilities (controls + config/diagnostic).
    const detail = projectDeviceDetail(snap, 'hdv_r_d0', owner);
    expect(detail?.totalReadings).toBe(21);
  });

  it('handles Fahrenheit schemas, unit-safe climate limits, cross-unit conversion, room/technical status lines, and door device tiles (fixes 8–10)', () => {
    // Fahrenheit schemas validate cleanly.
    expect(HouseClimateLimits.parse({ minTemp: 64, maxTemp: 75 })).toEqual({ minTemp: 64, maxTemp: 75 });
    expect(HouseEverydayAction.parse({ kind: 'set_temperature', temperature: 72 })).toEqual({
      kind: 'set_temperature',
      temperature: 72,
    });

    // effectiveClimateLimits converts Celsius device bounds (10..28°C -> 50..82.4°F) before merging with 64..74°F.
    const mergedF = effectiveClimateLimits(null, { minTemp: 64, maxTemp: 74 }, 10, 28, {
      houseUnit: 'F',
      capabilityUnit: 'C',
    });
    expect(mergedF).toEqual({ minTemp: 64, maxTemp: 74 });
    expect(convertTemp(20, 'C', 'F')).toBe(68);
    expect(convertTemp(68, 'F', 'C')).toBe(20);

    const owner: HouseViewer = { role: 'owner' };
    const snap: HouseSnapshot = {
      houseId: 'hse_f',
      name: 'Lake House',
      revision: 1,
      temperatureUnit: 'F',
      timeZone: 'UTC',
      climateLimits: { minTemp: 64, maxTemp: 74 },
      insideSensorIds: ['hcp_c_temp'],
      groups: [
        { id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null },
        { id: 'hgp_t', name: 'Technical', kind: 'technical', position: 1, externalFloorId: null },
      ],
      rooms: [
        { id: 'hrm_ev', groupId: 'hgp_1', name: 'Laadpaal', icon: null, position: 0, externalAreaId: null },
        { id: 'hrm_irr', groupId: 'hgp_1', name: 'Irrigatie', icon: null, position: 1, externalAreaId: null },
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 2, externalAreaId: null },
      ],
      devices: [
        // Celsius source sensor inside a Fahrenheit house -> converted to 68°F!
        {
          id: 'hdv_ev',
          placement: 'room',
          roomId: 'hrm_ev',
          name: 'Charger',
          deviceClass: 'everyday',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('ev'), temperatureUnit: 'C' },
          capabilities: [
            classifiedCap({
              id: 'hcp_ev_state',
              deviceId: 'hdv_ev',
              kind: 'sensor',
              haDomain: 'sensor',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Status',
              state: { value: 'Charging' },
            }),
            classifiedCap({
              id: 'hcp_ev_power',
              deviceId: 'hdv_ev',
              kind: 'energy',
              haDomain: 'sensor',
              entityDeviceClass: 'power',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Power',
              meta: { unit: 'W' },
              state: { value: 7400, powerW: 7400, unit: 'W' },
            }),
            classifiedCap({
              id: 'hcp_c_temp',
              deviceId: 'hdv_ev',
              kind: 'sensor',
              haDomain: 'sensor',
              entityDeviceClass: 'temperature',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'everyday',
              ownerSetClass: false,
              name: 'Sensor C',
              sourceTempUnit: 'C',
              meta: { unit: '°C' },
              state: { value: 20, unit: '°C' },
            }),
          ],
        },
        // Watering room with no lights -> "Off since 06:35"
        {
          id: 'hdv_irr',
          placement: 'room',
          roomId: 'hrm_irr',
          name: 'Watering',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('irr'),
          capabilities: [
            classifiedCap({
              id: 'hcp_irr_valve',
              deviceId: 'hdv_irr',
              kind: 'valve',
              haDomain: 'valve',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Main valve',
              state: { on: false, lastChanged: '2026-12-03T06:35:00.000Z' },
            }),
          ],
        },
        // Door device pinned as a `device` tile in For you -> carries doorKind + doorActions!
        {
          id: 'hdv_lock_hal',
          placement: 'room',
          roomId: 'hrm_hal',
          name: 'Voordeur',
          deviceClass: 'door',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('lock'),
          capabilities: [
            classifiedCap({
              id: 'hcp_lock_hal',
              deviceId: 'hdv_lock_hal',
              kind: 'lock',
              haDomain: 'lock',
              engine: 'homeassistant',
              placement: 'room',
              deviceClass: 'door',
              ownerSetClass: false,
              name: 'Voordeur',
              state: { lockState: 'locked' },
            }),
          ],
        },
        // Technical devices -> short statuses ("Heat pump on", "Floor heating 93.2°")
        {
          id: 'hdv_hp',
          placement: 'technical',
          roomId: null,
          name: 'Heat pump',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: baseSource('hp'),
          capabilities: [
            classifiedCap({
              id: 'hcp_hp_run',
              deviceId: 'hdv_hp',
              kind: 'binary',
              haDomain: 'binary_sensor',
              entityDeviceClass: 'running',
              engine: 'homeassistant',
              placement: 'technical',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Compressor',
              state: { on: true },
            }),
          ],
        },
        {
          id: 'hdv_floor',
          placement: 'technical',
          roomId: null,
          name: 'Floor heating',
          deviceClass: 'owner',
          ownerSetClass: false,
          hidden: false,
          available: true,
          stale: false,
          ambiguous: false,
          missingSince: null,
          gone: false,
          climateLimits: null,
          source: { ...baseSource('floor'), temperatureUnit: 'F' },
          capabilities: [
            classifiedCap({
              id: 'hcp_floor_temp',
              deviceId: 'hdv_floor',
              kind: 'sensor',
              haDomain: 'sensor',
              entityDeviceClass: 'temperature',
              engine: 'homeassistant',
              placement: 'technical',
              deviceClass: 'owner',
              ownerSetClass: false,
              name: 'Supply',
              sourceTempUnit: 'F',
              meta: { unit: '°F' },
              state: { value: 94, unit: '°F' },
            }),
          ],
        },
      ],
      scenes: [],
      outsideWeather: { temp: 10, unit: 'C', condition: 'Clear', source: 'whombat' },
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const overview = projectOverview(snap, owner, [
      { kind: 'room', roomId: 'hrm_ev' },
      { kind: 'device', deviceId: 'hdv_lock_hal' },
      { kind: 'technical' },
    ]);
    expect(overview?.temperatureUnit).toBe('F');
    expect(overview?.summary.insideTemp).toEqual({ value: 68, unit: 'F', stale: false });
    expect(overview?.summary.outsideWeather?.temp).toBe(50);
    expect(overview?.summary.outsideWeather?.unit).toBe('F');

    const evRoom = overview?.groups[0]?.rooms.find((r) => r.id === 'hrm_ev');
    expect(evRoom?.status).toEqual({ kind: 'text', text: 'Charging', powerW: 7400, since: NOW });
    expect(evRoom?.temperature).toBe(68);
    expect(evRoom?.tempUnit).toBe('F');

    const irrRoom = overview?.groups[0]?.rooms.find((r) => r.id === 'hrm_irr');
    expect(irrRoom?.status).toEqual({ kind: 'off', since: '2026-12-03T06:35:00.000Z' });

    // Technical section + tile carry structured statuses (device name + HouseStatus, no English prose).
    expect(overview?.technical?.map((t) => ({ name: t.name, status: t.status }))).toEqual([
      { name: 'Heat pump', status: { kind: 'on' } },
      { name: 'Floor heating', status: { kind: 'temperature', value: 94, unit: 'F' } },
    ]);
    const techTile = overview?.forYou.find((t) => t.kind === 'technical');
    expect(techTile?.kind === 'technical' && techTile.statuses).toEqual([
      { deviceId: 'hdv_hp', name: 'Heat pump', status: { kind: 'on' } },
      { deviceId: 'hdv_floor', name: 'Floor heating', status: { kind: 'temperature', value: 94, unit: 'F' } },
    ]);

    // Device tile for a door capability carries doorKind, doorActions, and structured status (no English text).
    const doorDeviceTile = overview?.forYou.find((t) => t.kind === 'device');
    expect(doorDeviceTile).toMatchObject({
      kind: 'device',
      deviceId: 'hdv_lock_hal',
      doorKind: 'lock',
      status: { kind: 'lock', state: 'locked' },
      doorActions: [
        { kind: 'lock', asksFirst: false },
        { kind: 'unlock', asksFirst: true },
      ],
    });
    expect(HouseStatus.safeParse(evRoom?.status).success).toBe(true);
    expect(HouseWatchedRoomUpdate.safeParse({ room: evRoom, devices: [] }).success).toBe(true);
  });

  it('sorts room devices stably and keyset-pages without skipping or repeating when lights switch on between pages', () => {
    const owner: HouseViewer = { role: 'owner' };
    // Deliberately supply devices out of order, with explicit owner positions and names.
    const makeLightDevice = (i: number, pos: number, name: string): HouseDevice => ({
      id: `hdv_l${String(i).padStart(2, '0')}`,
      placement: 'room',
      roomId: 'hrm_salon',
      position: pos,
      name,
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource(`l${i}`),
      capabilities: [
        classifiedCap({
          id: `hcp_l${String(i).padStart(2, '0')}`,
          deviceId: `hdv_l${String(i).padStart(2, '0')}`,
          kind: 'light',
          haDomain: 'light',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name,
          state: { on: false },
        }),
      ],
    });

    const devices: HouseDevice[] = [
      makeLightDevice(9, 1, 'Zeta lamp'),
      makeLightDevice(2, 0, 'Beta lamp'),
      makeLightDevice(5, 0, 'Epsilon lamp'),
      makeLightDevice(1, 0, 'Alpha lamp'),
      makeLightDevice(4, 0, 'Delta lamp'),
      makeLightDevice(3, 0, 'Gamma lamp'),
      makeLightDevice(8, 1, 'Theta lamp'),
      makeLightDevice(6, 0, 'Eta lamp'),
      makeLightDevice(7, 1, 'Iota lamp'),
      makeLightDevice(10, 2, 'Omega lamp'),
    ];

    const snap: HouseSnapshot = {
      houseId: 'hse_order',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_salon', groupId: 'hgp_1', name: 'Salon', icon: null, position: 0, externalAreaId: null },
      ],
      devices,
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    const full = projectWatchedRoom(snap, 'hrm_salon', owner);
    expect(full?.devices.map((d) => d.name)).toEqual([
      'Alpha lamp',
      'Beta lamp',
      'Delta lamp',
      'Epsilon lamp',
      'Eta lamp',
      'Gamma lamp',
      'Iota lamp',
      'Theta lamp',
      'Zeta lamp',
      'Omega lamp',
    ]);

    // Read page 1 with a tight byte cap so only a few off lights fit.
    const page1 = projectRoom(snap, 'hrm_salon', owner, { maxBytes: 4096, limit: 4 });
    expect(page1?.devices).toHaveLength(4);
    expect(page1?.nextCursor).toBeTruthy();
    const decoded = decodeHouseRoomCursor(page1?.nextCursor ?? '');
    expect(decoded).toEqual({ position: 0, name: 'Epsilon lamp', id: 'hdv_l05' });

    // Switch lights ON between page 1 and page 2 (adding brightness, RGB, color temp, and cause -> much larger bytes)
    // AND reverse snapshot.devices input order to prove live state / scan order never disturbs paging!
    for (const dev of snap.devices) {
      const cap = dev.capabilities[0];
      if (!cap) continue;
      cap.state = {
        available: true,
        stale: false,
        lastChanged: NOW,
        on: true,
        brightness: 85,
        colorTempK: 2700,
        rgb: [255, 220, 180],
        cause: {
          kind: 'automation',
          since: NOW,
          olderThanDay: false,
          byName: null,
          automationName: 'Evening lights on at sunset in the salon',
          actionId: null,
        },
      };
    }
    snap.devices.reverse();

    // Walk remaining pages using keyset cursors; every device appears exactly once in stable order.
    const walkedIds = [...(page1?.devices.map((d) => d.id) ?? [])];
    let cursor = page1?.nextCursor ?? null;
    while (cursor) {
      const next = projectRoom(snap, 'hrm_salon', owner, { cursor, maxBytes: 4096, limit: 4 });
      expect(next).not.toBeNull();
      for (const d of next?.devices ?? []) walkedIds.push(d.id);
      cursor = next?.nextCursor ?? null;
    }

    expect(walkedIds).toEqual(full?.devices.map((d) => d.id));
    expect(new Set(walkedIds).size).toBe(10);
  });

  it('hides an inferred door device (lock + battery sensor) from see-only members and strips inferred door class on mixed devices', () => {
    const owner: HouseViewer = { role: 'owner' };
    const seeOnly: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true },
    };
    const doorsMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, doors: true },
    };

    const lockCap = classifiedCap({
      id: 'hcp_lock_main',
      deviceId: 'hdv_lock_batt',
      kind: 'lock',
      haDomain: 'lock',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Front door lock',
      state: { lockState: 'locked' },
    });
    const battCap = classifiedCap({
      id: 'hcp_lock_batt',
      deviceId: 'hdv_lock_batt',
      kind: 'sensor',
      haDomain: 'sensor',
      entityDeviceClass: 'battery',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Front door battery',
      meta: { unit: '%' },
      state: { value: 82, unit: '%' },
    });
    // Inferred door class (`ownerSetClass: false`) from lock + battery sensor.
    const lockWithBattery: HouseDevice = {
      id: 'hdv_lock_batt',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Front door lock',
      deviceClass: inferDeviceClass([
        classifyCapability({
          kind: 'lock',
          haDomain: 'lock',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Front door lock',
        }),
        classifyCapability({
          kind: 'sensor',
          haDomain: 'sensor',
          entityDeviceClass: 'battery',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Front door battery',
        }),
      ]),
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('lock_batt'),
      capabilities: [lockCap, battCap],
    };
    expect(lockWithBattery.deviceClass).toBe('door');

    // Mixed device: everyday outlet + door contact (`ownerSetClass: false`, inferred `'door'`).
    const outletCap = classifiedCap({
      id: 'hcp_mix_outlet',
      deviceId: 'hdv_mix_outlet',
      kind: 'switch',
      haDomain: 'switch',
      entityDeviceClass: 'outlet',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Hall lamp',
      state: { on: true },
    });
    const contactCap = classifiedCap({
      id: 'hcp_mix_contact',
      deviceId: 'hdv_mix_outlet',
      kind: 'binary',
      haDomain: 'binary_sensor',
      entityDeviceClass: 'door',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      name: 'Side door contact',
      state: { contactOpen: false, on: false },
    });
    const mixedDevice: HouseDevice = {
      id: 'hdv_mix_outlet',
      placement: 'room',
      roomId: 'hrm_hal',
      name: 'Hall relay',
      deviceClass: inferDeviceClass([
        classifyCapability({
          kind: 'switch',
          haDomain: 'switch',
          entityDeviceClass: 'outlet',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Hall lamp',
        }),
        classifyCapability({
          kind: 'binary',
          haDomain: 'binary_sensor',
          entityDeviceClass: 'door',
          engine: 'homeassistant',
          placement: 'room',
          deviceClass: 'everyday',
          ownerSetClass: false,
          name: 'Side door contact',
        }),
      ]),
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: null,
      source: baseSource('mix_outlet'),
      capabilities: [outletCap, contactCap],
    };
    expect(mixedDevice.deviceClass).toBe('door');

    const snap: HouseSnapshot = {
      houseId: 'hse_doors_hide',
      name: 'Thuis',
      revision: 1,
      temperatureUnit: 'C',
      climateLimits: null,
      insideSensorIds: [],
      groups: [{ id: 'hgp_1', name: 'Rooms', kind: 'rooms', position: 0, externalFloorId: null }],
      rooms: [
        { id: 'hrm_hal', groupId: 'hgp_1', name: 'Hal', icon: null, position: 0, externalAreaId: null },
      ],
      devices: [lockWithBattery, mixedDevice],
      scenes: [],
      outsideWeather: null,
      gridPower: null,
      needsLookCount: 0,
      sourcesNotAnswering: [],
    };

    // Lock + battery sensor is completely "not found" to a see-only member (no name, no class, no battery leak).
    expect(projectDevice(lockWithBattery, seeOnly, { houseLimits: null })).toBeNull();
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', seeOnly)).toBeNull();
    const roomForSeeOnly = projectRoom(snap, 'hrm_hal', seeOnly);
    expect(roomForSeeOnly?.devices.map((d) => d.id)).toEqual(['hdv_mix_outlet']);
    expect(roomForSeeOnly?.room.deviceCount).toBe(1);

    // Mixed device shows ONLY the outlet to see-only, with NO deviceClass: 'door' and NO doorKind!
    const projectedMix = roomForSeeOnly?.devices[0];
    expect(projectedMix?.deviceClass).toBeUndefined();
    expect(projectedMix?.capabilities.map((c) => c.id)).toEqual(['hcp_mix_outlet']);
    expect(projectedMix?.capabilities[0]?.meta.doorKind).toBeNull();

    // Doors member and owner see both lock and battery sensor, plus the door contact.
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', doorsMember)?.allReadings.map((c) => c.id)).toEqual([
      'hcp_lock_main',
      'hcp_lock_batt',
    ]);
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', doorsMember)?.device.deviceClass).toBe('door');
    expect(projectDeviceDetail(snap, 'hdv_lock_batt', owner)?.allReadings).toHaveLength(2);
  });

  it('never widens effectiveClimateLimits when merged min exceeds max and blocks member control', () => {
    const owner: HouseViewer = { role: 'owner' };
    const useMember: HouseViewer = {
      role: 'member',
      permissions: { ...EMPTY_HOUSE_PERMISSIONS, see: true, use: true },
    };

    // Disjoint range: house limit 64..72 vs device max 35 -> merged min 64 > max 35 -> 'none'!
    const disjoint = effectiveClimateLimits(null, { minTemp: 64, maxTemp: 72 }, 7, 35);
    expect(disjoint).toBe('none');
    expect(withinClimateLimits(35, disjoint)).toBe(false);
    expect(withinClimateLimits(20, disjoint)).toBe(false);
    expect(withinClimateLimits(68, disjoint)).toBe(false);
    expect(convertClimateLimits(disjoint, 'F', 'C')).toBe('none');

    // Converting 64..72°F to °C yields ~17.8..22.2°C.
    const converted = convertClimateLimits({ minTemp: 64, maxTemp: 72 }, 'F', 'C');
    expect(converted).toEqual({ minTemp: 17.8, maxTemp: 22.2 });
    expect(withinClimateLimits(20, converted)).toBe(true);
    expect(withinClimateLimits(30, converted)).toBe(false);

    const therm = classifiedCap({
      id: 'hcp_therm_disjoint',
      deviceId: 'hdv_therm_d',
      kind: 'climate',
      haDomain: 'climate',
      engine: 'homeassistant',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      name: 'Radiator',
      meta: { min: 7, max: 35, unit: '°C' },
      state: { temperature: 20, targetTemp: 20, hvacMode: 'heat' },
    });

    // Member cannot act at all when merged range is empty; owner can still act within device's own 7..35°C.
    expect(
      viewerCanActCapability(useMember, therm, { kind: 'set_temperature', temperature: 35 }, disjoint),
    ).toBe(false);
    expect(viewerCanActCapability(useMember, therm, undefined, disjoint)).toBe(false);
    expect(viewerCanActCapability(owner, therm, { kind: 'set_temperature', temperature: 22 }, disjoint)).toBe(
      true,
    );

    const thermDev: HouseDevice = {
      id: 'hdv_therm_d',
      placement: 'room',
      roomId: 'hrm_r',
      name: 'Radiator',
      deviceClass: 'everyday',
      ownerSetClass: false,
      hidden: false,
      available: true,
      stale: false,
      ambiguous: false,
      missingSince: null,
      gone: false,
      climateLimits: { minTemp: 40, maxTemp: 45 },
      source: baseSource('td'),
      capabilities: [therm],
    };
    const projectedForMember = projectDevice(thermDev, useMember, { houseLimits: null, houseTempUnit: 'C' });
    expect(projectedForMember?.device.capabilities[0]?.canAct).toBe(false);
    const projectedForOwner = projectDevice(thermDev, owner, { houseLimits: null, houseTempUnit: 'C' });
    expect(projectedForOwner?.device.capabilities[0]?.canAct).toBe(true);
  });
});
