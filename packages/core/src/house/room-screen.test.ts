import { describe, expect, it } from 'vitest';
import {
  HOUSE_SCENE_ACTIONS_MAX,
  type HouseCapability,
  type HouseDevice,
  type HouseScene,
  type HouseSnapshot,
} from '../domain/house.js';
import { HOUSE_ROOM_SCREEN_DOORS_MAX, HouseRoomScreenState } from '../domain/house-room-screens.js';
import {
  isRoomScreenActableCapability,
  isRoomScreenActionAllowed,
  isRoomScreenDoorDevice,
  isRoomScreenVisibleCapability,
  isSafeRoomScreenScene,
  isSafeWholeHouseScene,
  projectRoomScreenDoors,
  projectRoomScreenLiveSection,
  projectRoomScreenPickedScenes,
  projectRoomScreenRoom,
  projectRoomScreenState,
  roomScreenDoorActionAllowed,
} from './room-screen.js';

const NOW = '2026-12-03T18:00:00.000Z';

function makeSource(sourceId: string, externalId: string) {
  return {
    engine: 'homeassistant' as const,
    sourceId,
    externalId,
    deviceExternalId: `dev_${externalId}`,
    entityId: externalId,
    unregistered: false,
    ambiguous: false,
  };
}

function makeCap(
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
    source: makeSource('hsr_ha1', overrides.id),
    state: {
      available: true,
      stale: false,
      lastChanged: NOW,
    },
    ...overrides,
  };
}

function makeDevice(overrides: Partial<HouseDevice> & Pick<HouseDevice, 'id' | 'name'>): HouseDevice {
  return {
    placement: 'room',
    roomId: 'hrm_kitchen',
    position: 0,
    deviceClass: 'everyday',
    ownerSetClass: false,
    hidden: false,
    available: true,
    stale: false,
    ambiguous: false,
    missingSince: null,
    gone: false,
    climateLimits: null,
    source: makeSource('hsr_ha1', overrides.id),
    capabilities: [],
    ...overrides,
  };
}

function buildSnapshot(scenes: HouseScene[] = []): HouseSnapshot {
  const kitchenLight = makeDevice({
    id: 'hdv_klight',
    name: 'Kitchen ceiling',
    position: 1,
    capabilities: [
      makeCap({
        id: 'hcp_klight',
        deviceId: 'hdv_klight',
        kind: 'light',
        name: 'Ceiling',
        meta: {
          deviceClass: null,
          unit: null,
          min: null,
          max: null,
          step: null,
          supportsBrightness: true,
        },
        state: {
          available: true,
          stale: false,
          lastChanged: NOW,
          on: true,
          brightness: 75,
          cause: {
            kind: 'whombat',
            since: NOW,
            olderThanDay: false,
            byName: 'Alice Example',
            automationName: null,
            actionId: 'hac_1234',
          },
        },
      }),
    ],
  });

  const kitchenBlind = makeDevice({
    id: 'hdv_kblind',
    name: 'Kitchen roller shade',
    position: 2,
    capabilities: [
      makeCap({
        id: 'hcp_kblind',
        deviceId: 'hdv_kblind',
        kind: 'cover',
        name: 'Roller shade',
        meta: {
          deviceClass: 'blind',
          unit: null,
          min: null,
          max: null,
          step: null,
          supportsPosition: true,
        },
        state: {
          available: true,
          stale: false,
          lastChanged: NOW,
          coverState: 'open',
          position: 60,
        },
      }),
    ],
  });

  // Excluded devices in the same room: lock, garage door cover, unclassified cover, switch, thermostat, alarm, hidden light.
  const kitchenLock = makeDevice({
    id: 'hdv_klock',
    name: 'Back door lock',
    deviceClass: 'door',
    capabilities: [
      makeCap({
        id: 'hcp_klock',
        deviceId: 'hdv_klock',
        kind: 'lock',
        name: 'Back door lock',
        seenWith: 'doors',
        actedWith: 'doors',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, doorKind: 'lock' },
        state: { available: true, stale: false, lastChanged: NOW, lockState: 'locked' },
      }),
    ],
  });

  const garageDoorCover = makeDevice({
    id: 'hdv_gdoor',
    name: 'Garage door',
    deviceClass: 'door',
    capabilities: [
      makeCap({
        id: 'hcp_gdoor',
        deviceId: 'hdv_gdoor',
        kind: 'cover',
        name: 'Garage door',
        seenWith: 'doors',
        actedWith: 'doors',
        meta: { deviceClass: 'garage', unit: null, min: null, max: null, step: null, doorKind: 'cover' },
        state: { available: true, stale: false, lastChanged: NOW, coverState: 'closed' },
      }),
    ],
  });

  // A cover nobody marked is everyday, but this one the owner keeps to themselves.
  const ownersCover = makeDevice({
    id: 'hdv_ocover',
    name: 'Owner’s cover',
    deviceClass: 'owner',
    ownerSetClass: true,
    capabilities: [
      makeCap({
        id: 'hcp_ocover',
        deviceId: 'hdv_ocover',
        kind: 'cover',
        name: 'Owner’s cover',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
        state: { available: true, stale: false, lastChanged: NOW, coverState: 'closed' },
      }),
    ],
  });

  const kitchenSwitch = makeDevice({
    id: 'hdv_kswitch',
    name: 'Coffee plug',
    capabilities: [
      makeCap({
        id: 'hcp_kswitch',
        deviceId: 'hdv_kswitch',
        kind: 'switch',
        name: 'Coffee plug',
        state: { available: true, stale: false, lastChanged: NOW, on: true },
      }),
    ],
  });

  const kitchenThermostat = makeDevice({
    id: 'hdv_ktherm',
    name: 'Kitchen thermostat',
    capabilities: [
      makeCap({
        id: 'hcp_ktherm',
        deviceId: 'hdv_ktherm',
        kind: 'climate',
        name: 'Kitchen thermostat',
        state: { available: true, stale: false, lastChanged: NOW, temperature: 21.5, targetTemp: 21 },
      }),
      makeCap({
        id: 'hcp_khum',
        deviceId: 'hdv_ktherm',
        kind: 'sensor',
        name: 'Humidity',
        readOnly: true,
        actedWith: 'none',
        meta: { deviceClass: 'humidity', unit: '%', min: null, max: null, step: null },
        state: { available: true, stale: false, lastChanged: NOW, value: 48 },
      }),
    ],
  });

  const hiddenLight = makeDevice({
    id: 'hdv_hidden',
    name: 'Hidden LED',
    hidden: true,
    capabilities: [
      makeCap({
        id: 'hcp_hidden',
        deviceId: 'hdv_hidden',
        kind: 'light',
        name: 'Hidden LED',
        state: { available: true, stale: false, lastChanged: NOW, on: true },
      }),
    ],
  });

  const hallwayLight = makeDevice({
    id: 'hdv_hlight',
    name: 'Hallway lamp',
    roomId: 'hrm_hall',
    source: makeSource('hsr_ha2', 'hdv_hlight'),
    capabilities: [
      makeCap({
        id: 'hcp_hlight',
        deviceId: 'hdv_hlight',
        kind: 'light',
        name: 'Hallway lamp',
        source: makeSource('hsr_ha2', 'hcp_hlight'),
        state: { available: true, stale: false, lastChanged: NOW, on: true },
      }),
    ],
  });

  return {
    houseId: 'hse_main',
    name: 'Maple House',
    revision: 4,
    liveVersion: 12,
    serverStartId: 'srv_test1',
    temperatureUnit: 'C',
    timeZone: 'Europe/Amsterdam',
    climateLimits: null,
    insideSensorIds: [],
    groups: [{ id: 'hgp_down', name: 'Downstairs', kind: 'rooms', position: 0, externalFloorId: null }],
    rooms: [
      {
        id: 'hrm_kitchen',
        groupId: 'hgp_down',
        name: 'Kitchen',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
      { id: 'hrm_hall', groupId: 'hgp_down', name: 'Hallway', icon: null, position: 1, externalAreaId: null },
    ],
    devices: [
      kitchenLight,
      kitchenBlind,
      kitchenLock,
      garageDoorCover,
      ownersCover,
      kitchenSwitch,
      kitchenThermostat,
      hiddenLight,
      hallwayLight,
    ],
    scenes,
    outsideWeather: { temp: 14, unit: 'C', condition: 'cloudy', source: 'whombat' },
    gridPower: { watts: 920, direction: 'import', stale: false },
    needsLookCount: 2,
    sourcesNotAnswering: [
      {
        sourceId: 'hsr_ha1',
        engine: 'homeassistant',
        connectionId: 'con_ha1',
        name: 'Home Assistant',
        since: NOW,
      },
      {
        sourceId: 'hsr_ha2',
        engine: 'homeassistant',
        connectionId: 'con_ha2',
        name: 'Hallway bridge',
        since: NOW,
      },
    ],
  };
}

describe('room screen safety and projection', () => {
  it('shows only lights and everyday non-door blinds in the assigned room and scrubs causes', () => {
    const snapshot = buildSnapshot();
    const state = projectRoomScreenState(snapshot, {
      screenId: 'hrs_kitchen1',
      screenName: 'Kitchen tablet',
      burrowId: 'bur_home',
      roomId: 'hrm_kitchen',
      now: NOW,
      camera: null,
    });

    expect(HouseRoomScreenState.parse(state)).toEqual(state);
    expect(state.devices.map((d) => d.id)).toEqual(['hdv_klight', 'hdv_kblind']);
    expect(state.devices[0]?.capabilities[0]?.state.cause).toBeUndefined();
    expect(state.room).toMatchObject({
      id: 'hrm_kitchen',
      name: 'Kitchen',
      lightsOn: 1,
      lightsTotal: 1,
      temperature: 21.5,
      tempUnit: 'C',
      humidity: 48,
      deviceCount: 2,
    });
    expect(state.weather).toEqual({ temp: 14, unit: 'C', condition: 'cloudy', source: 'whombat' });
    // Only the source backing Kitchen devices appears; Hallway bridge outage stays hidden.
    expect(state.sourcesNotAnswering.map((s) => s.sourceId)).toEqual(['hsr_ha1']);
  });

  it('allows owner-classified everyday covers and blocks door/unclassified covers and non-light controls', () => {
    const ownerCover = makeDevice({
      id: 'hdv_ocover',
      name: 'Pergola awning',
      ownerSetClass: true,
      deviceClass: 'everyday',
    });
    const cap = makeCap({ id: 'hcp_ocover', deviceId: 'hdv_ocover', kind: 'cover', name: 'Awning' });
    expect(isRoomScreenVisibleCapability(ownerCover, cap)).toBe(true);
    expect(isRoomScreenActableCapability(ownerCover, cap)).toBe(true);
    expect(isRoomScreenActionAllowed(cap, { kind: 'set_cover', command: 'open' })).toBe(true);
    expect(isRoomScreenActionAllowed(cap, { kind: 'toggle' })).toBe(false);

    const lightCap = makeCap({ id: 'hcp_l', deviceId: 'hdv_ocover', kind: 'light', name: 'Light' });
    expect(isRoomScreenActionAllowed(lightCap, { kind: 'toggle' })).toBe(true);
    expect(isRoomScreenActionAllowed(lightCap, { kind: 'set_brightness', brightness: 50 })).toBe(true);
    expect(isRoomScreenActionAllowed(lightCap, { kind: 'set_cover', command: 'open' })).toBe(false);
    expect(isRoomScreenActionAllowed(lightCap, { kind: 'set_temperature', temperature: 20 })).toBe(false);

    const readOnlyLight = makeCap({
      id: 'hcp_rol',
      deviceId: 'hdv_ocover',
      kind: 'light',
      name: 'Status LED',
      readOnly: true,
    });
    expect(isRoomScreenVisibleCapability(ownerCover, readOnlyLight)).toBe(true);
    expect(isRoomScreenActableCapability(ownerCover, readOnlyLight)).toBe(false);
  });

  it('allows only scenes whose every inspectable action is a safe room-screen action in the same room', () => {
    const safeScene: HouseScene = {
      id: 'hsc_evening',
      name: 'Kitchen evening',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
      actions: [
        { deviceId: 'hdv_klight', capabilityId: 'hcp_klight', action: { kind: 'turn_on', brightness: 35 } },
        {
          deviceId: 'hdv_kblind',
          capabilityId: 'hcp_kblind',
          action: { kind: 'set_cover', command: 'close' },
        },
      ],
    };
    const opaqueScene: HouseScene = {
      id: 'hsc_opaque',
      name: 'HA scene',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
    };
    const garageDoorScene: HouseScene = {
      id: 'hsc_door',
      name: 'Garage open',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
      actions: [
        { deviceId: 'hdv_klight', capabilityId: 'hcp_klight', action: { kind: 'turn_off' } },
        {
          deviceId: 'hdv_kgarage',
          capabilityId: 'hcp_kgarage',
          action: { kind: 'set_cover', command: 'open' },
        },
      ],
    };
    const crossRoomScene: HouseScene = {
      id: 'hsc_cross',
      name: 'All lights off',
      roomId: null,
      seenWith: 'use',
      actedWith: 'use',
      actions: [
        { deviceId: 'hdv_klight', capabilityId: 'hcp_klight', action: { kind: 'turn_off' } },
        { deviceId: 'hdv_hlight', capabilityId: 'hcp_hlight', action: { kind: 'turn_off' } },
      ],
    };
    const switchScene: HouseScene = {
      id: 'hsc_switch',
      name: 'Morning coffee',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
      actions: [{ deviceId: 'hdv_kswitch', capabilityId: 'hcp_kswitch', action: { kind: 'turn_on' } }],
    };
    const thermostatScene: HouseScene = {
      id: 'hsc_therm',
      name: 'Warm kitchen',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
      actions: [
        {
          deviceId: 'hdv_ktherm',
          capabilityId: 'hcp_ktherm',
          action: { kind: 'set_temperature', temperature: 22 },
        },
      ],
    };
    const oversizedScene: HouseScene = {
      id: 'hsc_huge',
      name: 'Too many steps',
      roomId: 'hrm_kitchen',
      seenWith: 'use',
      actedWith: 'use',
      actions: Array.from({ length: HOUSE_SCENE_ACTIONS_MAX + 1 }, () => ({
        deviceId: 'hdv_klight',
        capabilityId: 'hcp_klight',
        action: { kind: 'turn_off' as const },
      })),
    };

    const snapshot = buildSnapshot([
      safeScene,
      opaqueScene,
      garageDoorScene,
      crossRoomScene,
      switchScene,
      thermostatScene,
      oversizedScene,
    ]);
    expect(isSafeRoomScreenScene(safeScene, snapshot, 'hrm_kitchen')).toBe(true);
    expect(isSafeRoomScreenScene(safeScene, snapshot, 'hrm_hall')).toBe(false);
    expect(isSafeRoomScreenScene(opaqueScene, snapshot, 'hrm_kitchen')).toBe(false);
    expect(isSafeRoomScreenScene(garageDoorScene, snapshot, 'hrm_kitchen')).toBe(false);
    expect(isSafeRoomScreenScene(crossRoomScene, snapshot, 'hrm_kitchen')).toBe(false);
    expect(isSafeRoomScreenScene(switchScene, snapshot, 'hrm_kitchen')).toBe(false);
    expect(isSafeRoomScreenScene(thermostatScene, snapshot, 'hrm_kitchen')).toBe(false);
    expect(isSafeRoomScreenScene(oversizedScene, snapshot, 'hrm_kitchen')).toBe(false);

    const projected = projectRoomScreenRoom(snapshot, 'hrm_kitchen');
    expect(projected.scenes).toEqual([
      { id: 'hsc_evening', name: 'Kitchen evening', roomId: 'hrm_kitchen', actionCount: 2 },
    ]);
  });

  it('produces an unassigned empty projection when the room is null or deleted', () => {
    const snapshot = buildSnapshot();
    const state = projectRoomScreenState(snapshot, {
      screenId: 'hrs_orphan1',
      screenName: 'Unassigned tablet',
      burrowId: 'bur_home',
      roomId: 'hrm_deleted',
      now: NOW,
      camera: null,
    });
    expect(state.room).toBeNull();
    expect(state.screen.roomId).toBeNull();
    expect(state.devices).toEqual([]);
    expect(state.scenes).toEqual([]);
    expect(state.sourcesNotAnswering).toEqual([]);
  });

  it('projects room-scoped live frames with doors, technical, gridPower, and needsLookCount omitted', () => {
    const snapshot = buildSnapshot();
    const live = projectRoomScreenLiveSection(snapshot, 'hrm_kitchen');
    expect(live.doors).toBeNull();
    expect(live.technical).toBeNull();
    expect(live.summary).toEqual({
      lightsOn: 1,
      lightsTotal: 1,
      insideTemp: null,
      outsideWeather: snapshot.outsideWeather,
      gridPower: null,
      needsLookCount: null,
    });
    expect(live.rooms.map((r) => r.id)).toEqual(['hrm_kitchen']);
    expect(live.watchedRoom?.devices.map((d) => d.id)).toEqual(['hdv_klight', 'hdv_kblind']);
    expect(live.sourcesNotAnswering.map((s) => s.sourceId)).toEqual(['hsr_ha1']);
  });
});

describe('wall screen picks', () => {
  const allLightsOff: HouseScene = {
    id: 'hsc_all_off',
    name: 'All lights off',
    roomId: null,
    seenWith: 'use',
    actedWith: 'use',
    actions: [
      { deviceId: 'hdv_klight', capabilityId: 'hcp_klight', action: { kind: 'turn_off' } },
      { deviceId: 'hdv_hlight', capabilityId: 'hcp_hlight', action: { kind: 'turn_off' } },
    ],
  };
  const kitchenEvening: HouseScene = {
    id: 'hsc_evening',
    name: 'Kitchen evening',
    roomId: 'hrm_kitchen',
    seenWith: 'use',
    actedWith: 'use',
    actions: [{ deviceId: 'hdv_klight', capabilityId: 'hcp_klight', action: { kind: 'turn_off' } }],
  };
  const withSwitch: HouseScene = {
    ...allLightsOff,
    id: 'hsc_coffee',
    name: 'Coffee',
    actions: [{ deviceId: 'hdv_kswitch', capabilityId: 'hcp_kswitch', action: { kind: 'turn_on' } }],
  };
  const withGarage: HouseScene = {
    ...allLightsOff,
    id: 'hsc_garage',
    name: 'Leave',
    actions: [
      { deviceId: 'hdv_gdoor', capabilityId: 'hcp_gdoor', action: { kind: 'set_cover', command: 'open' } },
    ],
  };

  it('shows picked doors and gates from any room with door commands only, never one that needs a code', () => {
    const snapshot = buildSnapshot();
    const codeLock = makeDevice({
      id: 'hdv_codelock',
      name: 'Shed lock',
      roomId: 'hrm_hall',
      deviceClass: 'door',
      capabilities: [
        makeCap({
          id: 'hcp_codelock',
          deviceId: 'hdv_codelock',
          kind: 'lock',
          name: 'Shed lock',
          seenWith: 'doors',
          actedWith: 'doors',
          meta: {
            deviceClass: null,
            unit: null,
            min: null,
            max: null,
            step: null,
            doorKind: 'lock',
            needsCode: true,
          },
          state: { available: true, stale: false, lastChanged: NOW, lockState: 'locked' },
        }),
      ],
    });
    const world = { ...snapshot, devices: [...snapshot.devices, codeLock] };
    const doors = projectRoomScreenDoors(world, ['hdv_gdoor', 'hdv_klock', 'hdv_codelock', 'hdv_klight']);
    expect(doors.map((d) => d.deviceId)).toEqual(['hdv_gdoor', 'hdv_klock', 'hdv_codelock']);
    expect(doors[1]?.actions.map((a) => a.kind)).toContain('unlock');
    expect(
      doors.flatMap((d) => d.actions.map((a) => a.kind)).every((k) => !k.startsWith('arm') && k !== 'disarm'),
    ).toBe(true);
    expect(doors[2]?.actions).toEqual([]);
    expect(doors[2]?.canAct).toBe(false);
    expect(isRoomScreenDoorDevice(world, 'hdv_klock')).toBe(true);
    expect(isRoomScreenDoorDevice(world, 'hdv_klight')).toBe(false);
  });

  it('carries no more door controls than a screen’s state may hold', () => {
    const snapshot = buildSnapshot();
    const devices = snapshot.devices.map((d) => {
      const lock = d.id === 'hdv_klock' ? d.capabilities[0] : undefined;
      if (!lock) return d;
      // One device with thirty locks.
      return { ...d, capabilities: Array.from({ length: 30 }, (_, i) => ({ ...lock, id: `hcp_lock${i}` })) };
    });
    const doors = projectRoomScreenDoors({ ...snapshot, devices }, ['hdv_klock', 'hdv_gdoor']);
    expect(doors).toHaveLength(HOUSE_ROOM_SCREEN_DOORS_MAX * 2);
    expect(doors.every((d) => d.deviceId === 'hdv_klock')).toBe(true);
  });

  it('never offers a door in Technical, an unplaced one or one the owner keeps to themselves', () => {
    const snapshot = buildSnapshot();
    const moved = snapshot.devices.map((d) =>
      d.id === 'hdv_klock'
        ? { ...d, placement: 'technical' as const }
        : d.id === 'hdv_gdoor'
          ? { ...d, placement: 'unplaced' as const, roomId: null }
          : d,
    );
    const world = { ...snapshot, devices: moved };
    expect(projectRoomScreenDoors(world, ['hdv_klock', 'hdv_gdoor', 'hdv_ocover'])).toEqual([]);
  });

  it('lets a screen send only door commands to a door it was given', () => {
    const picked = ['hdv_gdoor'];
    expect(
      roomScreenDoorActionAllowed(picked, 'hdv_gdoor', 'cover', { kind: 'door', command: 'open' }, false),
    ).toBe(true);
    expect(
      roomScreenDoorActionAllowed(picked, 'hdv_klock', 'lock', { kind: 'door', command: 'unlock' }, false),
    ).toBe(false);
    expect(
      roomScreenDoorActionAllowed(picked, 'hdv_gdoor', 'cover', { kind: 'door', command: 'open' }, true),
    ).toBe(false);
    expect(
      roomScreenDoorActionAllowed(picked, 'hdv_gdoor', 'alarm', { kind: 'door', command: 'open' }, false),
    ).toBe(false);
    expect(roomScreenDoorActionAllowed(picked, 'hdv_gdoor', 'cover', { kind: 'turn_on' }, false)).toBe(false);
  });

  it('allows whole-house scenes of lights and everyday blinds in any room, never a switch or a door', () => {
    const snapshot = buildSnapshot();
    expect(isSafeWholeHouseScene(allLightsOff, snapshot)).toBe(true);
    expect(isSafeWholeHouseScene(withSwitch, snapshot)).toBe(false);
    expect(isSafeWholeHouseScene(withGarage, snapshot)).toBe(false);
    expect(isSafeWholeHouseScene({ ...allLightsOff, id: 'hsc_opaque', actions: undefined }, snapshot)).toBe(
      false,
    );
    const world = { ...snapshot, scenes: [allLightsOff, withSwitch, kitchenEvening] };
    expect(
      projectRoomScreenPickedScenes(world, ['hsc_coffee', 'hsc_all_off']).map((sc) => [
        sc.id,
        sc.actionCount,
      ]),
    ).toEqual([['hsc_all_off', 2]]);
  });

  it('puts the picks in the screen state, a picked room scene once, and the picked doors in live frames', () => {
    const snapshot = buildSnapshot([allLightsOff, kitchenEvening]);
    const calendar = {
      name: 'Family',
      events: [
        { start: '2026-12-03T19:00:00.000Z', end: '2026-12-03T20:00:00.000Z', allDay: false, title: 'Piano' },
      ],
      problem: null,
    };
    const state = projectRoomScreenState(snapshot, {
      screenId: 'hrs_wall1',
      screenName: 'Kitchen wall',
      burrowId: 'bur_home',
      roomId: 'hrm_kitchen',
      now: NOW,
      camera: null,
      doorDeviceIds: ['hdv_gdoor'],
      sceneIds: ['hsc_all_off', 'hsc_evening'],
      calendar,
    });
    expect(HouseRoomScreenState.parse(state)).toBeTruthy();
    expect(state.doors.map((d) => d.deviceId)).toEqual(['hdv_gdoor']);
    expect(state.pickedScenes.map((sc) => sc.id)).toEqual(['hsc_all_off', 'hsc_evening']);
    expect(state.scenes.map((sc) => sc.id)).not.toContain('hsc_evening');
    expect(state.calendar).toEqual(calendar);
    // A picked door shows among the doors, never among the room's lights and blinds.
    expect(state.devices.map((d) => d.id)).not.toContain('hdv_gdoor');

    const live = projectRoomScreenLiveSection(snapshot, 'hrm_kitchen', [], ['hdv_gdoor']);
    expect(live.doors?.map((d) => d.deviceId)).toEqual(['hdv_gdoor']);
    expect(projectRoomScreenLiveSection(snapshot, 'hrm_kitchen').doors).toBeNull();
  });
});
