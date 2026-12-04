import { describe, expect, it } from 'vitest';
import { api } from '../contracts/index.js';
import type {
  HouseCapability,
  HouseDevice,
  HouseRoom,
  HouseScene,
  HouseSnapshot,
  HouseViewer,
} from '../domain/house.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  allOffSceneId,
  buildRoomAllOffScene,
  evaluateSceneActionForViewer,
  HOUSE_ALL_OFF_MAX_ACTIONS,
  HOUSE_ROOM_MAX_BYTES,
  HouseSceneDefinition,
  hasDuplicateSceneActions,
  houseSceneDefinitionToActions,
  houseSceneToDefinition,
  isBuiltInAllOffSceneId,
  isCapabilityAllowedInScene,
  projectOverview,
  projectRoom,
  projectSceneById,
  projectScenes,
  projectStoredScene,
  roomIdForAllOffSceneId,
  sceneActionFitsCapability,
} from './index.js';

const OWNER: HouseViewer = { role: 'owner' };

function must<T>(value: T | null | undefined, label: string): T {
  if (value == null) throw new Error(`Expected ${label}`);
  return value;
}
const MEMBER_USE: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: true, doors: false, cameras: false, alerts: false, technical: false },
};
const MEMBER_SEE_ONLY: HouseViewer = {
  role: 'member',
  permissions: { see: true, use: false, doors: false, cameras: false, alerts: false, technical: false },
};
const MEMBER_NO_HOUSE: HouseViewer = {
  role: 'member',
  permissions: { see: false, use: false, doors: false, cameras: false, alerts: false, technical: false },
};

function makeCap(
  overrides: Partial<HouseCapability> & Pick<HouseCapability, 'id' | 'deviceId' | 'kind' | 'name'>,
): HouseCapability {
  return {
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    source: {
      engine: 'homeassistant',
      sourceId: 'hsr_ha',
      externalId: `ext_${overrides.id}`,
      deviceExternalId: null,
      entityId: `${overrides.kind}.${overrides.id}`,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    state: { available: true, stale: false, lastChanged: '2026-12-03T10:00:00Z' },
    ...overrides,
  };
}

function makeDevice(
  overrides: Partial<HouseDevice> & Pick<HouseDevice, 'id' | 'name' | 'capabilities'>,
): HouseDevice {
  return {
    placement: 'room',
    roomId: 'hrm_living',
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
    source: {
      engine: 'homeassistant',
      sourceId: 'hsr_ha',
      externalId: `dev_${overrides.id}`,
      deviceExternalId: null,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<HouseSnapshot> = {}): HouseSnapshot {
  const livingRoom: HouseRoom = {
    id: 'hrm_living',
    groupId: 'hgp_ground',
    name: 'Living room',
    icon: null,
    position: 0,
    externalAreaId: null,
  };
  const studyRoom: HouseRoom = {
    id: 'hrm_study',
    groupId: 'hgp_ground',
    name: 'Study',
    icon: null,
    position: 1,
    externalAreaId: null,
  };

  const ceilingLight = makeDevice({
    id: 'hdv_light_1',
    name: 'Ceiling light',
    roomId: 'hrm_living',
    capabilities: [
      makeCap({
        id: 'hcp_light_1',
        deviceId: 'hdv_light_1',
        kind: 'light',
        name: 'Ceiling light',
        meta: {
          deviceClass: null,
          unit: null,
          min: null,
          max: null,
          step: null,
          supportsBrightness: true,
          supportsColorTemp: true,
          haDomain: 'light',
        },
        state: {
          available: true,
          stale: false,
          lastChanged: '2026-12-03T10:00:00Z',
          on: true,
          brightness: 80,
        },
      }),
    ],
  });

  const ownerLamp = makeDevice({
    id: 'hdv_owner_lamp',
    name: 'Server rack lamp',
    roomId: 'hrm_living',
    deviceClass: 'owner',
    ownerSetClass: true,
    capabilities: [
      makeCap({
        id: 'hcp_owner_lamp',
        deviceId: 'hdv_owner_lamp',
        kind: 'light',
        name: 'Server rack lamp',
        seenWith: 'owner',
        actedWith: 'owner',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, haDomain: 'light' },
        state: { available: true, stale: false, lastChanged: '2026-12-03T10:00:00Z', on: true },
      }),
    ],
  });

  const fan = makeDevice({
    id: 'hdv_fan_1',
    name: 'Ceiling fan',
    roomId: 'hrm_living',
    capabilities: [
      makeCap({
        id: 'hcp_fan_1',
        deviceId: 'hdv_fan_1',
        kind: 'fan',
        name: 'Ceiling fan',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, haDomain: 'fan' },
        state: { available: true, stale: false, lastChanged: '2026-12-03T10:00:00Z', on: true },
      }),
    ],
  });

  const tv = makeDevice({
    id: 'hdv_tv_1',
    name: 'Living TV',
    roomId: 'hrm_living',
    capabilities: [
      makeCap({
        id: 'hcp_tv_1',
        deviceId: 'hdv_tv_1',
        kind: 'media',
        name: 'Living TV',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, haDomain: 'media_player' },
        state: { available: true, stale: false, lastChanged: '2026-12-03T10:00:00Z', on: true },
      }),
    ],
  });

  const blind = makeDevice({
    id: 'hdv_blind_1',
    name: 'Window blind',
    roomId: 'hrm_living',
    ownerSetClass: true,
    capabilities: [
      makeCap({
        id: 'hcp_blind_1',
        deviceId: 'hdv_blind_1',
        kind: 'cover',
        name: 'Window blind',
        actedWith: 'use',
        meta: {
          deviceClass: 'blind',
          unit: null,
          min: null,
          max: null,
          step: null,
          supportsPosition: true,
          haDomain: 'cover',
        },
      }),
    ],
  });

  const everydaySwitch = makeDevice({
    id: 'hdv_switch_1',
    name: 'Coffee maker',
    roomId: 'hrm_living',
    ownerSetClass: true,
    capabilities: [
      makeCap({
        id: 'hcp_switch_1',
        deviceId: 'hdv_switch_1',
        kind: 'switch',
        name: 'Coffee maker',
        actedWith: 'use',
        meta: { deviceClass: 'outlet', unit: null, min: null, max: null, step: null, haDomain: 'switch' },
      }),
    ],
  });

  const thermostat = makeDevice({
    id: 'hdv_climate_1',
    name: 'Thermostat',
    roomId: 'hrm_living',
    capabilities: [
      makeCap({
        id: 'hcp_climate_1',
        deviceId: 'hdv_climate_1',
        kind: 'climate',
        name: 'Thermostat',
        actedWith: 'use',
        modeActedWith: 'owner',
        meta: { deviceClass: null, unit: 'C', min: 7, max: 30, step: 0.5, haDomain: 'climate' },
      }),
    ],
  });

  const frontDoor = makeDevice({
    id: 'hdv_door_1',
    name: 'Front door',
    roomId: 'hrm_living',
    deviceClass: 'door',
    ownerSetClass: true,
    capabilities: [
      makeCap({
        id: 'hcp_door_1',
        deviceId: 'hdv_door_1',
        kind: 'lock',
        name: 'Front door',
        seenWith: 'doors',
        actedWith: 'doors',
        meta: {
          deviceClass: null,
          unit: null,
          min: null,
          max: null,
          step: null,
          doorKind: 'lock',
          haDomain: 'lock',
        },
      }),
    ],
  });

  const haScene = makeDevice({
    id: 'hdv_ha_scene',
    name: 'HA Movie',
    roomId: 'hrm_living',
    deviceClass: 'owner',
    capabilities: [
      makeCap({
        id: 'hcp_ha_scene',
        deviceId: 'hdv_ha_scene',
        kind: 'scene',
        name: 'HA Movie',
        seenWith: 'owner',
        actedWith: 'owner',
        meta: { deviceClass: null, unit: null, min: null, max: null, step: null, haDomain: 'scene' },
      }),
    ],
  });

  return {
    houseId: 'hse_1',
    serverStartId: 'srv_1',
    name: 'Home',
    revision: 3,
    liveVersion: 100,
    temperatureUnit: 'C',
    timeZone: 'Europe/Amsterdam',
    climateLimits: { minTemp: 18, maxTemp: 22, unit: 'C' },
    insideSensorIds: [],
    groups: [{ id: 'hgp_ground', name: 'Ground floor', kind: 'rooms', position: 0, externalFloorId: null }],
    rooms: [livingRoom, studyRoom],
    devices: [ceilingLight, ownerLamp, fan, tv, blind, everydaySwitch, thermostat, frontDoor, haScene],
    scenes: [],
    outsideWeather: null,
    gridPower: null,
    needsLookCount: 0,
    sourcesNotAnswering: [],
    ...overrides,
  };
}

describe('Whombat House scenes (pure core)', () => {
  it('generates deterministic built-in All off ids and resolves their rooms', () => {
    const id = allOffSceneId('hrm_living');
    expect(id).toBe('hsc_alloff_living');
    expect(isBuiltInAllOffSceneId(id)).toBe(true);
    expect(isBuiltInAllOffSceneId('hsc_custom1')).toBe(false);
    expect(roomIdForAllOffSceneId(id, [{ id: 'hrm_living' }, { id: 'hrm_study' }])).toBe('hrm_living');
    expect(roomIdForAllOffSceneId(id, [{ id: 'hrm_study' }])).toBeNull();

    const longRoomId = `hrm_${'a'.repeat(60)}`;
    const longSceneId = allOffSceneId(longRoomId);
    expect(isBuiltInAllOffSceneId(longSceneId)).toBe(true);
    expect(longSceneId.length).toBeLessThanOrEqual(68);
    expect(roomIdForAllOffSceneId(longSceneId, [{ id: longRoomId }])).toBe(longRoomId);
  });

  it('allows only safe everyday capabilities and actions in scenes, rejecting doors, unclassified controls, and HA scenes', () => {
    const snap = makeSnapshot();
    const byId = new Map(snap.devices.flatMap((d) => d.capabilities.map((c) => [c.id, c])));

    const capOf = (id: string) => must(byId.get(id), id);
    expect(isCapabilityAllowedInScene(capOf('hcp_light_1'))).toBe(true);
    expect(isCapabilityAllowedInScene(capOf('hcp_fan_1'))).toBe(true);
    expect(isCapabilityAllowedInScene(capOf('hcp_tv_1'))).toBe(true);
    expect(isCapabilityAllowedInScene(capOf('hcp_blind_1'))).toBe(true);
    expect(isCapabilityAllowedInScene(capOf('hcp_switch_1'))).toBe(true);
    expect(isCapabilityAllowedInScene(capOf('hcp_climate_1'))).toBe(true);

    // Doors, HA scenes, read-only, and switches the owner keeps are refused.
    expect(isCapabilityAllowedInScene(capOf('hcp_door_1'))).toBe(false);
    expect(isCapabilityAllowedInScene(capOf('hcp_ha_scene'))).toBe(false);
    expect(isCapabilityAllowedInScene({ ...capOf('hcp_switch_1'), actedWith: 'owner' })).toBe(false);
    expect(isCapabilityAllowedInScene({ ...capOf('hcp_light_1'), readOnly: true })).toBe(false);

    expect(sceneActionFitsCapability('light', { kind: 'turn_on', brightness: 40, colorTempK: 2700 })).toBe(
      true,
    );
    expect(sceneActionFitsCapability('switch', { kind: 'turn_on', brightness: 50 })).toBe(false);
    expect(sceneActionFitsCapability('cover', { kind: 'set_cover', position: 25 })).toBe(true);
    expect(
      sceneActionFitsCapability('climate', { kind: 'set_temperature', temperature: 21, unit: 'C' }),
    ).toBe(true);
    expect(sceneActionFitsCapability('climate', { kind: 'turn_off' })).toBe(false);
    expect(
      hasDuplicateSceneActions([
        { deviceId: 'hdv_light_1', capabilityId: 'hcp_light_1' },
        { deviceId: 'hdv_light_1', capabilityId: 'hcp_light_1' },
      ]),
    ).toBe(true);
  });

  it('builds a room All off scene with lights, fans, and media while excluding owner-only lights for members', () => {
    const snap = makeSnapshot();
    const living = must(snap.rooms[0], 'living room');
    const study = must(snap.rooms[1], 'study room');

    const ownerAllOff = buildRoomAllOffScene(snap, living, OWNER);
    expect(ownerAllOff).not.toBeNull();
    expect(ownerAllOff?.builtIn).toBe('all_off');
    expect(ownerAllOff?.actions.map((a) => a.capabilityId)).toEqual([
      'hcp_fan_1',
      'hcp_light_1',
      'hcp_tv_1',
      'hcp_owner_lamp',
    ]);

    const memberAllOff = buildRoomAllOffScene(snap, living, MEMBER_USE);
    expect(memberAllOff).not.toBeNull();
    expect(memberAllOff?.actions.map((a) => a.capabilityId)).toEqual([
      'hcp_fan_1',
      'hcp_light_1',
      'hcp_tv_1',
    ]);

    // See-only member and no-house member get no All off scene; empty room gets none.
    expect(buildRoomAllOffScene(snap, living, MEMBER_SEE_ONLY)).toBeNull();
    expect(buildRoomAllOffScene(snap, living, MEMBER_NO_HOUSE)).toBeNull();
    expect(buildRoomAllOffScene(snap, study, OWNER)).toBeNull();
  });

  it('shows a stored scene to a member only when they may see and run every action in it', () => {
    const evening: HouseScene = {
      id: 'hsc_evening',
      name: 'Evening',
      roomId: 'hrm_living',
      icon: 'moon',
      position: 0,
      actions: [
        {
          deviceId: 'hdv_light_1',
          capabilityId: 'hcp_light_1',
          action: { kind: 'turn_on', brightness: 35, colorTempK: 2700 },
        },
        { deviceId: 'hdv_blind_1', capabilityId: 'hcp_blind_1', action: { kind: 'set_cover', position: 0 } },
        { deviceId: 'hdv_switch_1', capabilityId: 'hcp_switch_1', action: { kind: 'turn_off' } },
        {
          deviceId: 'hdv_climate_1',
          capabilityId: 'hcp_climate_1',
          action: { kind: 'set_temperature', temperature: 21, unit: 'C' },
        },
      ],
      seenWith: 'use',
      actedWith: 'use',
    };

    const warmOwnerScene: HouseScene = {
      id: 'hsc_sauna',
      name: 'Warm boost',
      roomId: 'hrm_living',
      icon: null,
      position: 1,
      actions: [
        {
          deviceId: 'hdv_climate_1',
          capabilityId: 'hcp_climate_1',
          action: { kind: 'set_temperature', temperature: 25, unit: 'C' },
        },
      ],
      seenWith: 'use',
      actedWith: 'use',
    };

    const withOwnerLight: HouseScene = {
      id: 'hsc_mixed',
      name: 'Everything on',
      roomId: null,
      icon: null,
      position: 2,
      actions: [
        { deviceId: 'hdv_light_1', capabilityId: 'hcp_light_1', action: { kind: 'turn_on' } },
        { deviceId: 'hdv_owner_lamp', capabilityId: 'hcp_owner_lamp', action: { kind: 'turn_on' } },
      ],
      seenWith: 'use',
      actedWith: 'use',
    };

    const snap = makeSnapshot({ scenes: [evening, warmOwnerScene, withOwnerLight] });

    // Owner sees all 3 stored scenes plus Living room All off.
    const ownerList = projectScenes(snap, OWNER);
    expect(ownerList?.scenes.map((s) => s.id)).toEqual([
      'hsc_evening',
      'hsc_sauna',
      'hsc_mixed',
      'hsc_alloff_living',
    ]);

    // Member with `use` sees ONLY Evening and All off (Warm boost exceeds 22°C limit; Everything on includes owner lamp).
    const memberList = projectScenes(snap, MEMBER_USE);
    expect(memberList?.scenes.map((s) => s.id)).toEqual(['hsc_evening', 'hsc_alloff_living']);

    // See-only member sees NO scenes at all.
    expect(projectScenes(snap, MEMBER_SEE_ONLY)?.scenes).toEqual([]);

    // Stored Celsius target (21°C = 69.8°F) stays valid for a member even if the house display unit switches to Fahrenheit.
    const fSnap = makeSnapshot({
      temperatureUnit: 'F',
      climateLimits: { minTemp: 65, maxTemp: 72, unit: 'F' },
      scenes: [evening],
    });
    expect(projectStoredScene(fSnap, evening, MEMBER_USE)?.canAct).toBe(true);

    // Tightening member limit to 20°C dynamically hides Evening from the member without editing the scene.
    const tightSnap = makeSnapshot({
      climateLimits: { minTemp: 18, maxTemp: 20, unit: 'C' },
      scenes: [evening],
    });
    expect(projectStoredScene(tightSnap, evening, MEMBER_USE)).toBeNull();
    expect(projectStoredScene(tightSnap, evening, OWNER)?.canAct).toBe(true);
  });

  it('projects scenes into For you tiles and room detail when includeScenes is enabled', () => {
    const evening: HouseScene = {
      id: 'hsc_evening',
      name: 'Evening',
      roomId: 'hrm_living',
      icon: 'moon',
      position: 0,
      actions: [{ deviceId: 'hdv_light_1', capabilityId: 'hcp_light_1', action: { kind: 'turn_on' } }],
      seenWith: 'use',
      actedWith: 'use',
    };
    const snap = makeSnapshot({ scenes: [evening] });

    const overview = projectOverview(snap, MEMBER_USE, [
      { kind: 'scene', sceneId: 'hsc_evening' },
      { kind: 'scene', sceneId: 'hsc_alloff_living' },
    ]);
    expect(overview?.forYou).toEqual([
      expect.objectContaining({ kind: 'scene', sceneId: 'hsc_evening', name: 'Evening', canAct: true }),
      expect.objectContaining({
        kind: 'scene',
        sceneId: 'hsc_alloff_living',
        name: 'All off',
        builtIn: 'all_off',
      }),
    ]);

    // See-only member's For you drops scene tiles automatically.
    const seeOnlyOverview = projectOverview(snap, MEMBER_SEE_ONLY, [
      { kind: 'scene', sceneId: 'hsc_evening' },
      { kind: 'scene', sceneId: 'hsc_alloff_living' },
    ]);
    expect(seeOnlyOverview?.forYou).toEqual([]);

    // Room detail omits `scenes` when includeScenes is false (older minor 42–45) and includes them when true.
    const oldRoom = projectRoom(snap, 'hrm_living', OWNER, { includeScenes: false });
    expect(oldRoom?.scenes).toBeUndefined();
    const newRoom = projectRoom(snap, 'hrm_living', OWNER, { includeScenes: true });
    expect(newRoom?.scenes?.map((s) => s.id)).toEqual(['hsc_alloff_living', 'hsc_evening']);

    // `projectSceneById` resolves both stored scenes and built-in All off.
    expect(projectSceneById(snap, 'hsc_evening', OWNER)?.name).toBe('Evening');
    expect(projectSceneById(snap, 'hsc_alloff_living', MEMBER_USE)?.builtIn).toBe('all_off');
  });

  it('evaluates reclassified switch or hidden device as disallowed', () => {
    const snap = makeSnapshot();
    const sw = must(
      snap.devices.find((d) => d.id === 'hdv_switch_1'),
      'switch device',
    );
    const cap = must(sw.capabilities[0], 'switch capability');
    const res = evaluateSceneActionForViewer({
      device: { ...sw, hidden: true },
      capability: cap,
      action: { kind: 'turn_off' },
      viewer: OWNER,
      houseLimits: snap.climateLimits,
      houseTempUnit: 'C',
    });
    expect(res.allowed).toBe(false);
    expect(res.reason).toBe('hidden');
  });

  it('treats light/fan/media/climate controls on an owner-marked door device (actedWith === doors) as doors', () => {
    const snap = makeSnapshot();
    const doorLampCap = makeCap({
      id: 'hcp_door_lamp',
      deviceId: 'hdv_door_lamp',
      kind: 'light',
      name: 'Porch door lamp',
      seenWith: 'doors',
      actedWith: 'doors',
    });
    const doorLampDev = makeDevice({
      id: 'hdv_door_lamp',
      name: 'Porch door',
      deviceClass: 'door',
      ownerSetClass: true,
      capabilities: [doorLampCap],
    });
    const withDoorLamp = makeSnapshot({ devices: [...snap.devices, doorLampDev] });

    expect(isCapabilityAllowedInScene(doorLampCap)).toBe(false);
    const evalRes = evaluateSceneActionForViewer({
      device: doorLampDev,
      capability: doorLampCap,
      action: { kind: 'turn_off' },
      viewer: OWNER,
      houseLimits: snap.climateLimits,
      houseTempUnit: 'C',
    });
    expect(evalRes.allowed).toBe(false);
    expect(evalRes.reason).toBe('door');

    // Excluded from built-in All off even for the owner.
    const living = must(withDoorLamp.rooms[0], 'living room');
    const allOff = buildRoomAllOffScene(withDoorLamp, living, OWNER);
    expect(allOff?.actions.some((a) => a.capabilityId === 'hcp_door_lamp')).toBe(false);
  });

  it('keeps room replies with many scenes under 48 KiB using short summaries on the first page only and caps All off at 200', () => {
    const base = makeSnapshot();
    const living = must(base.rooms[0], 'living room');
    const manyDevices: HouseDevice[] = Array.from({ length: 215 }, (_, i) => {
      const devId = `hdv_bulk_${i}`;
      const capId = `hcp_bulk_${i}`;
      return makeDevice({
        id: devId,
        name: `Living lamp ${String(i).padStart(3, '0')}`,
        position: i,
        capabilities: [
          makeCap({
            id: capId,
            deviceId: devId,
            kind: 'light',
            name: `Living lamp ${String(i).padStart(3, '0')}`,
          }),
        ],
      });
    });

    const manyScenes: HouseScene[] = Array.from({ length: 60 }, (_, i) => ({
      id: `hsc_bulk_${i}`,
      name: `Room atmosphere preset number ${String(i).padStart(2, '0')}`,
      roomId: living.id,
      icon: 'sparkles',
      position: i,
      actions: Array.from({ length: 12 }, (_, j) => ({
        deviceId: `hdv_bulk_${j}`,
        capabilityId: `hcp_bulk_${j}`,
        action: { kind: 'turn_on' as const, brightness: 50 },
      })),
      seenWith: 'use',
      actedWith: 'use',
    }));

    const bigSnap = makeSnapshot({ devices: manyDevices, scenes: manyScenes });

    // All off caps cleanly at HOUSE_ALL_OFF_MAX_ACTIONS (200).
    const allOff = buildRoomAllOffScene(bigSnap, living, OWNER);
    expect(allOff?.actionCount).toBe(HOUSE_ALL_OFF_MAX_ACTIONS);
    expect(allOff?.actions).toHaveLength(HOUSE_ALL_OFF_MAX_ACTIONS);

    // First room page stays <= 48 KiB, includes compact scene summaries (no `actions`), and includes devices.
    const page1 = projectRoom(bigSnap, living.id, OWNER, { includeScenes: true });
    expect(page1).not.toBeNull();
    const bytes1 = utf8ByteLength(JSON.stringify(page1));
    expect(bytes1).toBeLessThanOrEqual(HOUSE_ROOM_MAX_BYTES);
    expect(page1?.devices.length).toBeGreaterThanOrEqual(1);
    expect(page1?.scenes?.length).toBeGreaterThan(0);
    for (const s of page1?.scenes ?? []) {
      expect('actions' in s).toBe(false);
    }

    // Cursor page 2 omits `scenes` (first page only) and stays <= 48 KiB.
    expect(page1?.nextCursor).toBeTruthy();
    const page2 = projectRoom(bigSnap, living.id, OWNER, {
      includeScenes: true,
      cursor: page1?.nextCursor ?? undefined,
    });
    expect(page2).not.toBeNull();
    expect(page2?.scenes).toBeUndefined();
    expect(utf8ByteLength(JSON.stringify(page2))).toBeLessThanOrEqual(HOUSE_ROOM_MAX_BYTES);
  });

  it('parses house.scenes query includeBuiltIn false string as boolean false', () => {
    expect(api.house.scenes.query.parse({ includeBuiltIn: 'false' }).includeBuiltIn).toBe(false);
    expect(api.house.scenes.query.parse({ includeBuiltIn: 'true' }).includeBuiltIn).toBe(true);
    expect(api.house.scenes.query.parse({ includeBuiltIn: false }).includeBuiltIn).toBe(false);
    expect(api.house.scenes.query.parse({}).includeBuiltIn).toBeUndefined();
  });

  it('converts stored Whombat scenes to and from automation scene definitions, up to 60 actions', () => {
    const actions = Array.from({ length: 60 }, (_, i) => ({
      deviceId: `hdv_l${i}`,
      capabilityId: `hcp_l${i}`,
      action: { kind: 'turn_on' as const, brightness: 50 },
    }));
    const def = houseSceneToDefinition({ id: 'hsc_evening', name: 'Evening', actions });
    const parsed = HouseSceneDefinition.parse(def);
    expect(parsed.actions).toHaveLength(60);
    expect(parsed.actions[0]).toEqual({
      deviceId: 'hdv_l0',
      capabilityId: 'hcp_l0',
      command: { kind: 'turn_on', brightness: 50 },
    });
    const roundTripped = houseSceneDefinitionToActions(parsed);
    expect(roundTripped).toEqual(actions);
    // Non-scene commands (such as locks) cannot be converted into stored Whombat scene actions.
    expect(
      houseSceneDefinitionToActions({
        id: 'hsc_bad',
        name: 'Bad',
        actions: [{ deviceId: 'hdv_d1', capabilityId: 'hcp_d1', command: { kind: 'door', command: 'lock' } }],
      }),
    ).toBeNull();
  });
});
