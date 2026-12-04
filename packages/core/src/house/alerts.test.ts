import { describe, expect, it } from 'vitest';
import {
  type HouseCapability,
  HouseColdWatch,
  type HouseDevice,
  type HouseSnapshot,
  type HouseViewer,
} from '../domain/house.js';
import { linkPath } from '../domain/links.js';
import {
  evaluateHouseAlerts,
  filterSustainedColdWarmAlerts,
  formatHouseAlert,
  formatHouseAlertCheckName,
  HOUSE_COLD_WARM_SUSTAIN_MS,
  HOUSE_DOOR_OPEN_MS,
  HOUSE_SOURCE_DOWN_GRACE_MS,
  HOUSE_WATCH_CHECKS,
  houseRoomHref,
  houseThingId,
  isHouseAlertClearlyResolved,
  parseHouseThingId,
} from './alerts.js';
import { projectDeviceDetail, projectOverview, projectRoom } from './project.js';

const NOW_MS = Date.parse('2026-12-03T14:30:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const THIRTY_MIN_AGO = new Date(NOW_MS - 30 * 60_000).toISOString();
const FIVE_MIN_AGO = new Date(NOW_MS - 5 * 60_000).toISOString();

function makeCap(overrides: Partial<HouseCapability> & { id: string; deviceId: string }): HouseCapability {
  return {
    kind: 'sensor',
    name: 'Sensor',
    available: true,
    readOnly: true,
    seenWith: 'see',
    actedWith: 'none',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
    },
    source: {
      engine: 'homeassistant',
      sourceId: 'hsr_ha1',
      externalId: overrides.id,
      deviceExternalId: overrides.deviceId,
      entityId: `sensor.${overrides.id}`,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    state: {
      available: true,
      stale: false,
      lastChanged: THIRTY_MIN_AGO,
    },
    ...overrides,
  };
}

function makeDevice(overrides: Partial<HouseDevice> & { id: string; name: string }): HouseDevice {
  return {
    placement: 'room',
    roomId: 'hrm_kitchen',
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
      sourceId: 'hsr_ha1',
      externalId: overrides.id,
      deviceExternalId: overrides.id,
      entityId: null,
      unregistered: false,
      ambiguous: false,
      temperatureUnit: 'C',
    },
    capabilities: [],
    ...overrides,
  };
}

function baseSnapshot(
  devices: HouseDevice[],
  sourcesNotAnswering: HouseSnapshot['sourcesNotAnswering'] = [],
): HouseSnapshot {
  return {
    houseId: 'hse_main',
    name: 'Home',
    revision: 1,
    liveVersion: 10,
    serverStartId: 'srv_1',
    temperatureUnit: 'C',
    timeZone: 'Europe/Amsterdam',
    climateLimits: null,
    insideSensorIds: [],
    groups: [{ id: 'hgr_ground', name: 'Downstairs', kind: 'rooms', position: 0, externalFloorId: null }],
    rooms: [
      {
        id: 'hrm_kitchen',
        groupId: 'hgr_ground',
        name: 'Kitchen',
        icon: null,
        position: 0,
        externalAreaId: null,
      },
      {
        id: 'hrm_garage',
        groupId: 'hgr_ground',
        name: 'Garage',
        icon: null,
        position: 1,
        externalAreaId: null,
      },
    ],
    devices,
    scenes: [],
    outsideWeather: null,
    gridPower: null,
    needsLookCount: 0,
    sourcesNotAnswering,
  };
}

describe('House alert checks, evaluation, projection and formatting', () => {
  it('declares calm watch defaults (6 ON, 4 OFF), parses house thing ids, and validates coldWatch in °C', () => {
    const byCheck = new Map(HOUSE_WATCH_CHECKS.map((c) => [c.check, c.startsOn]));
    expect(HOUSE_WATCH_CHECKS).toHaveLength(10);
    expect(byCheck.get('house.leak')).toBe(true);
    expect(byCheck.get('house.smoke')).toBe(true);
    expect(byCheck.get('house.carbon_monoxide')).toBe(true);
    expect(byCheck.get('house.gas_heat')).toBe(true);
    expect(byCheck.get('house.cold_warm')).toBe(true);
    expect(byCheck.get('house.source_down')).toBe(true);

    expect(byCheck.get('house.low_battery')).toBe(false);
    expect(byCheck.get('house.device_offline')).toBe(false);
    expect(byCheck.get('house.door_open')).toBe(false);
    expect(byCheck.get('house.warning')).toBe(false);

    // Cold watch limit validates after converting to °C (-40 °C..40 °C), so 46 °F fridge limits pass.
    expect(HouseColdWatch.safeParse({ kind: 'fridge', maxTemp: 46, unit: 'F' }).success).toBe(true);
    expect(HouseColdWatch.safeParse({ kind: 'fridge', maxTemp: 104, unit: 'F' }).success).toBe(true);
    expect(HouseColdWatch.safeParse({ kind: 'fridge', maxTemp: 120, unit: 'F' }).success).toBe(false);
    expect(HouseColdWatch.safeParse({ kind: 'freezer', maxTemp: -50, unit: 'F' }).success).toBe(false);
    expect(HouseColdWatch.safeParse({ kind: 'freezer', maxTemp: -12, unit: 'C' }).success).toBe(true);

    const tid = houseThingId('hse_main');
    expect(tid).toBe('house:hse_main');
    expect(parseHouseThingId(tid)).toBe('hse_main');
    expect(parseHouseThingId('server:srv_1')).toBeNull();
    expect(houseRoomHref('hrm_kitchen')).toBe('/house?room=hrm_kitchen');
    expect(houseRoomHref()).toBe('/house');
    expect(linkPath('home', { type: 'house', roomId: 'hrm_kitchen' })).toBe('/home/house?room=hrm_kitchen');
    expect(linkPath('home', { type: 'house' })).toBe('/home/house');
  });

  it('evaluates all 10 house alert checks accurately without noisy cascades or duplicates', () => {
    const devices: HouseDevice[] = [
      // 1. Leak
      makeDevice({
        id: 'hdv_sink',
        name: 'Under sink',
        capabilities: [
          makeCap({
            id: 'hcp_leak',
            deviceId: 'hdv_sink',
            kind: 'binary',
            meta: { deviceClass: 'moisture', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
        ],
      }),
      // 2. Smoke
      makeDevice({
        id: 'hdv_smoke',
        name: 'Hall smoke',
        capabilities: [
          makeCap({
            id: 'hcp_smoke',
            deviceId: 'hdv_smoke',
            kind: 'binary',
            meta: { deviceClass: 'smoke', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
        ],
      }),
      // 3. CO (numeric ppm >= 50)
      makeDevice({
        id: 'hdv_co',
        name: 'Boiler CO',
        capabilities: [
          makeCap({
            id: 'hcp_co',
            deviceId: 'hdv_co',
            kind: 'sensor',
            meta: { deviceClass: 'carbon_monoxide', unit: 'ppm', min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, value: 65 },
          }),
        ],
      }),
      // 3b. Gas & high heat (urgent life-safety, separate from routine warning)
      makeDevice({
        id: 'hdv_gas',
        name: 'Utility gas',
        capabilities: [
          makeCap({
            id: 'hcp_gas',
            deviceId: 'hdv_gas',
            kind: 'binary',
            meta: { deviceClass: 'gas', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
          makeCap({
            id: 'hcp_heat',
            deviceId: 'hdv_gas',
            kind: 'binary',
            meta: { deviceClass: 'heat', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
        ],
      }),
      // 4. Warm freezer (°F sensor reading 20°F vs −12°C limit = 10.4°F -> warm!)
      makeDevice({
        id: 'hdv_freezer',
        name: 'Garage freezer',
        roomId: 'hrm_garage',
        capabilities: [
          makeCap({
            id: 'hcp_freezer_temp',
            deviceId: 'hdv_freezer',
            kind: 'sensor',
            meta: {
              deviceClass: 'temperature',
              unit: '°F',
              min: null,
              max: null,
              step: null,
              coldWatch: { kind: 'freezer', maxTemp: -12, unit: 'C' },
            },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, value: 20, unit: '°F' },
          }),
        ],
      }),
      // 5. Low battery (both numeric 10% and binary flag -> deduplicated to 1 alert with batteryPct: 10)
      makeDevice({
        id: 'hdv_therm',
        name: 'Kitchen sensor',
        capabilities: [
          makeCap({
            id: 'hcp_batt_pct',
            deviceId: 'hdv_therm',
            kind: 'sensor',
            meta: { deviceClass: 'battery', unit: '%', min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, value: 10 },
          }),
          makeCap({
            id: 'hcp_batt_bin',
            deviceId: 'hdv_therm',
            kind: 'binary',
            meta: { deviceClass: 'battery', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
        ],
      }),
      // 6. Offline device on healthy source -> fires; offline device on down source -> suppressed!
      makeDevice({
        id: 'hdv_offline_ok_src',
        name: 'Garden plug',
        available: false,
        missingSince: THIRTY_MIN_AGO,
      }),
      makeDevice({
        id: 'hdv_offline_down_src',
        name: 'Victron inverter',
        placement: 'technical',
        roomId: null,
        available: false,
        source: {
          engine: 'victron',
          sourceId: 'hsr_vic1',
          externalId: 'vic:1',
          deviceExternalId: 'vic:1',
          entityId: null,
          unregistered: false,
          ambiguous: false,
        },
      }),
      // 7. Pulse door with paired contact open 30m -> fires ONCE (paired contact not duplicated); recently opened door -> quiet
      makeDevice({
        id: 'hdv_garage_door',
        name: 'Garage door',
        roomId: 'hrm_garage',
        deviceClass: 'door',
        capabilities: [
          makeCap({
            id: 'hcp_garage_pulse',
            deviceId: 'hdv_garage_door',
            kind: 'switch',
            name: 'Garage door',
            seenWith: 'doors',
            actedWith: 'doors',
            meta: {
              deviceClass: null,
              unit: null,
              min: null,
              max: null,
              step: null,
              doorKind: 'pulse',
              pairedContactId: 'hcp_garage_contact',
            },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO },
          }),
          makeCap({
            id: 'hcp_garage_contact',
            deviceId: 'hdv_garage_door',
            kind: 'binary',
            seenWith: 'doors',
            meta: {
              deviceClass: 'garage_door',
              unit: null,
              min: null,
              max: null,
              step: null,
              isContact: true,
            },
            state: {
              available: true,
              stale: false,
              lastChanged: THIRTY_MIN_AGO,
              contactOpen: true,
              on: true,
            },
          }),
        ],
      }),
      makeDevice({
        id: 'hdv_front_recent',
        name: 'Front door',
        deviceClass: 'door',
        capabilities: [
          makeCap({
            id: 'hcp_front_contact',
            deviceId: 'hdv_front_recent',
            kind: 'binary',
            seenWith: 'doors',
            meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
            state: { available: true, stale: false, lastChanged: FIVE_MIN_AGO, contactOpen: true, on: true },
          }),
        ],
      }),
      // 8. Warning in Technical
      makeDevice({
        id: 'hdv_tech_warn',
        name: 'Heat pump',
        placement: 'technical',
        roomId: null,
        capabilities: [
          makeCap({
            id: 'hcp_warn',
            deviceId: 'hdv_tech_warn',
            kind: 'binary',
            seenWith: 'technical',
            meta: { deviceClass: 'problem', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, on: true },
          }),
        ],
      }),
    ];

    const snap = baseSnapshot(devices, [
      {
        sourceId: 'hsr_vic1',
        engine: 'victron',
        connectionId: 'con_vic',
        name: 'Victron GX',
        since: THIRTY_MIN_AGO,
      },
    ]);

    expect(HOUSE_DOOR_OPEN_MS).toBe(15 * 60_000);
    const alerts = evaluateHouseAlerts(snap, NOW_ISO);
    const checks = alerts.map((a) => a.check);

    expect(checks).toEqual([
      'house.leak',
      'house.smoke',
      'house.carbon_monoxide',
      'house.gas_heat',
      'house.gas_heat',
      'house.cold_warm',
      'house.source_down',
      'house.low_battery',
      'house.device_offline',
      'house.door_open',
      'house.warning',
    ]);

    const gasAlerts = alerts.filter((a) => a.check === 'house.gas_heat');
    expect(gasAlerts.every((a) => a.urgent)).toBe(true);
    expect(gasAlerts.map((a) => a.hazard).sort()).toEqual(['gas', 'heat']);
    const gasAlert = gasAlerts.find((a) => a.hazard === 'gas');
    const heatAlert = gasAlerts.find((a) => a.hazard === 'heat');
    if (!gasAlert || !heatAlert) throw new Error('Expected gas and heat alerts');
    expect(formatHouseAlert(gasAlert, 'en').title).toContain('Kitchen');
    expect(formatHouseAlert(gasAlert, 'nl').title).toContain('Kitchen');
    expect(formatHouseAlert(heatAlert, 'en').title).not.toBe(formatHouseAlert(heatAlert, 'nl').title);

    const cold = alerts.find((a) => a.check === 'house.cold_warm');
    expect(cold).toBeDefined();
    expect(cold?.temperature).toBeCloseTo(-6.7, 1);
    expect(cold?.limitTemp).toBe(-12);
    expect(cold?.tempUnit).toBe('C');

    const batt = alerts.find((a) => a.check === 'house.low_battery');
    expect(batt?.batteryPct).toBe(10);

    // Offline device on down Victron source was NOT emitted separately.
    expect(alerts.filter((a) => a.check === 'house.device_offline').map((a) => a.deviceId)).toEqual([
      'hdv_offline_ok_src',
    ]);
    // Door open emitted once for the pulse door, not duplicated for paired contact or recent front door.
    expect(alerts.filter((a) => a.check === 'house.door_open').map((a) => a.capabilityId)).toEqual([
      'hcp_garage_pulse',
    ]);
  });

  it('projects alerts strictly by alerts, doors and technical permissions and formats EN/NL copy', () => {
    const devices: HouseDevice[] = [
      makeDevice({
        id: 'hdv_freezer',
        name: 'Freezer',
        roomId: 'hrm_kitchen',
        capabilities: [
          makeCap({
            id: 'hcp_freezer',
            deviceId: 'hdv_freezer',
            kind: 'sensor',
            meta: {
              deviceClass: 'temperature',
              unit: '°C',
              min: null,
              max: null,
              step: null,
              coldWatch: { kind: 'freezer', maxTemp: -12, unit: 'C' },
            },
            state: { available: true, stale: false, lastChanged: THIRTY_MIN_AGO, value: -4, unit: '°C' },
          }),
        ],
      }),
      makeDevice({
        id: 'hdv_garage_door',
        name: 'Garage door',
        roomId: 'hrm_garage',
        deviceClass: 'door',
        capabilities: [
          makeCap({
            id: 'hcp_garage_contact',
            deviceId: 'hdv_garage_door',
            kind: 'binary',
            seenWith: 'doors',
            meta: {
              deviceClass: 'garage_door',
              unit: null,
              min: null,
              max: null,
              step: null,
              isContact: true,
            },
            state: {
              available: true,
              stale: false,
              lastChanged: THIRTY_MIN_AGO,
              contactOpen: true,
              on: true,
            },
          }),
        ],
      }),
    ];

    const snap = baseSnapshot(devices);
    const active = evaluateHouseAlerts(snap, NOW_ISO);
    const snapWithAlerts: HouseSnapshot = { ...snap, alerts: active, needsLookCount: active.length };

    const owner: HouseViewer = { role: 'owner' };
    const memberAlertsNoDoors: HouseViewer = {
      role: 'member',
      permissions: { see: true, use: true, doors: false, cameras: false, alerts: true, technical: false },
    };
    const memberNoAlerts: HouseViewer = {
      role: 'member',
      permissions: { see: true, use: true, doors: true, cameras: true, alerts: false, technical: true },
    };

    const forYou = [
      { kind: 'room' as const, roomId: 'hrm_kitchen' },
      { kind: 'device' as const, deviceId: 'hdv_freezer' },
    ];

    const ovOwner = projectOverview(snapWithAlerts, owner, forYou);
    expect(ovOwner?.summary.needsLookCount).toBe(2);
    expect(ovOwner?.alerts?.length).toBe(2);
    expect(ovOwner?.forYou[0]?.kind === 'room' && ovOwner.forYou[0].alert?.check).toBe('house.cold_warm');
    expect(ovOwner?.forYou[1]?.kind === 'device' && ovOwner.forYou[1].alert?.check).toBe('house.cold_warm');

    const ovMemberAlerts = projectOverview(snapWithAlerts, memberAlertsNoDoors, forYou);
    expect(ovMemberAlerts?.summary.needsLookCount).toBe(1);
    expect(ovMemberAlerts?.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);

    const ovMemberNoAlerts = projectOverview(snapWithAlerts, memberNoAlerts, forYou);
    expect(ovMemberNoAlerts?.summary.needsLookCount).toBeNull();
    expect(ovMemberNoAlerts?.alerts).toBeNull();
    expect(ovMemberNoAlerts?.forYou[0]?.kind === 'room' && ovMemberNoAlerts.forYou[0].alert).toBeUndefined();

    const roomOwner = projectRoom(snapWithAlerts, 'hrm_kitchen', owner);
    expect(roomOwner?.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);
    const roomNoAlerts = projectRoom(snapWithAlerts, 'hrm_kitchen', memberNoAlerts);
    expect(roomNoAlerts?.alerts).toBeNull();

    const devOwner = projectDeviceDetail(snapWithAlerts, 'hdv_freezer', owner);
    expect(devOwner?.alerts?.map((a) => a.check)).toEqual(['house.cold_warm']);
    const devNoAlerts = projectDeviceDetail(snapWithAlerts, 'hdv_freezer', memberNoAlerts);
    expect(devNoAlerts?.alerts).toBeNull();

    // Formatting checks: EN and NL carry facts (device name, minus-sign temp, limit, clock) cleanly.
    const coldAlert = active.find((a) => a.check === 'house.cold_warm');
    if (!coldAlert) throw new Error('Expected cold_warm alert');
    const en = formatHouseAlert(coldAlert, 'en', { timeZone: 'Europe/Amsterdam' });
    const nl = formatHouseAlert(coldAlert, 'nl', { timeZone: 'Europe/Amsterdam' });
    expect(en.title).toContain('Freezer');
    expect(en.detail).toContain('−4°C');
    expect(en.detail).toContain('−12°C');
    expect(en.detail).toContain('15:00');
    expect(nl.detail).toContain('−4°C');
    expect(nl.detail).not.toBe(en.detail);
    // A decimal reading in the reader's own way of writing numbers.
    const colder = { ...coldAlert, temperature: -4.46 };
    expect(formatHouseAlert(colder, 'nl-NL', { timeZone: 'Europe/Amsterdam' }).detail).toContain('−4,5°C');
    expect(formatHouseAlert(colder, 'en', { timeZone: 'Europe/Amsterdam' }).detail).toContain('−4.5°C');

    expect(formatHouseAlertCheckName('house.leak', 'en')).not.toBe(
      formatHouseAlertCheckName('house.leak', 'nl'),
    );
  });

  it('prevents flapping: source_down grace & startup skip, 30m cold_warm sustain, and definite-clear resolution', () => {
    const twoMinAgo = new Date(NOW_MS - 2 * 60_000).toISOString();
    const fourMinAgo = new Date(NOW_MS - 4 * 60_000).toISOString();
    expect(HOUSE_SOURCE_DOWN_GRACE_MS).toBe(3 * 60_000);
    expect(HOUSE_COLD_WARM_SUSTAIN_MS).toBe(30 * 60_000);

    // 1. Source down for only 2 min does NOT alert; after 4 min DOES alert; starting source NEVER alerts.
    const snapGrace = baseSnapshot(
      [],
      [
        {
          sourceId: 'hsr_brief',
          engine: 'homeassistant',
          connectionId: 'c1',
          name: 'HA Brief',
          since: twoMinAgo,
        },
        {
          sourceId: 'hsr_long',
          engine: 'homeassistant',
          connectionId: 'c2',
          name: 'HA Long',
          since: fourMinAgo,
        },
      ],
    );
    snapGrace.startingSourceIds = ['hsr_starting'];
    const graceAlerts = evaluateHouseAlerts(snapGrace, NOW_ISO);
    expect(graceAlerts.map((a) => a.sourceId)).toEqual(['hsr_long']);

    // 2. Sustained cold_warm filtering (30 min from firstSeen, or already open).
    const freezerDev = makeDevice({
      id: 'hdv_freezer',
      name: 'Freezer',
      capabilities: [
        makeCap({
          id: 'hcp_freezer',
          deviceId: 'hdv_freezer',
          kind: 'sensor',
          meta: {
            deviceClass: 'temperature',
            unit: '°C',
            min: null,
            max: null,
            step: null,
            coldWatch: { kind: 'freezer', maxTemp: -12, unit: 'C' },
          },
          state: { available: true, stale: false, lastChanged: null, value: -5, unit: '°C' },
        }),
      ],
    });
    const rawCold = evaluateHouseAlerts(baseSnapshot([freezerDev]), NOW_ISO);
    expect(rawCold).toHaveLength(1);
    const seen10m = new Map([['cap:hcp_freezer', new Date(NOW_MS - 10 * 60_000)]]);
    expect(filterSustainedColdWarmAlerts(rawCold, seen10m, NOW_ISO)).toHaveLength(0);
    const seen31m = new Map([['cap:hcp_freezer', new Date(NOW_MS - 31 * 60_000)]]);
    const sustained = filterSustainedColdWarmAlerts(rawCold, seen31m, NOW_ISO);
    expect(sustained).toHaveLength(1);
    expect(sustained[0]?.since).toBe(new Date(NOW_MS - 31 * 60_000).toISOString());
    // Already-open alert passes even if firstSeen map was empty.
    expect(
      filterSustainedColdWarmAlerts(rawCold, new Map(), NOW_ISO, {
        alreadyOpenIds: new Set(['house.cold_warm:cap:hcp_freezer']),
      }),
    ).toHaveLength(1);

    // 3. Definite-clear resolution: unknown/unavailable/starting keeps alert OPEN; definite fine reading CLOSES it.
    const leakOpenRef = {
      checkId: 'house.leak' as const,
      subjectId: 'cap:hcp_leak',
      deviceId: 'hdv_sink',
      capabilityId: 'hcp_leak',
      sourceId: 'hsr_ha1',
    };
    const leakUnavailableSnap = baseSnapshot([
      makeDevice({
        id: 'hdv_sink',
        name: 'Under sink',
        capabilities: [
          makeCap({
            id: 'hcp_leak',
            deviceId: 'hdv_sink',
            kind: 'binary',
            available: false,
            meta: { deviceClass: 'moisture', unit: null, min: null, max: null, step: null },
            state: { available: false, stale: true, lastChanged: null },
          }),
        ],
      }),
    ]);
    expect(isHouseAlertClearlyResolved(leakOpenRef, leakUnavailableSnap)).toBe(false);

    const leakUnknownReadingSnap = baseSnapshot([
      makeDevice({
        id: 'hdv_sink',
        name: 'Under sink',
        capabilities: [
          makeCap({
            id: 'hcp_leak',
            deviceId: 'hdv_sink',
            kind: 'binary',
            available: true,
            meta: { deviceClass: 'moisture', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: null },
          }),
        ],
      }),
    ]);
    expect(isHouseAlertClearlyResolved(leakOpenRef, leakUnknownReadingSnap)).toBe(false);

    const leakDrySnap = baseSnapshot([
      makeDevice({
        id: 'hdv_sink',
        name: 'Under sink',
        capabilities: [
          makeCap({
            id: 'hcp_leak',
            deviceId: 'hdv_sink',
            kind: 'binary',
            available: true,
            meta: { deviceClass: 'moisture', unit: null, min: null, max: null, step: null },
            state: { available: true, stale: false, lastChanged: NOW_ISO, on: false },
          }),
        ],
      }),
    ]);
    expect(isHouseAlertClearlyResolved(leakOpenRef, leakDrySnap)).toBe(true);

    // Open source_down stays open while source is starting or still in sourcesNotAnswering, closes when answering.
    const srcOpenRef = {
      checkId: 'house.source_down' as const,
      subjectId: 'source:hsr_ha1',
      deviceId: null,
      capabilityId: null,
      sourceId: 'hsr_ha1',
    };
    expect(
      isHouseAlertClearlyResolved(srcOpenRef, { ...baseSnapshot([]), startingSourceIds: ['hsr_ha1'] }),
    ).toBe(false);
    expect(isHouseAlertClearlyResolved(srcOpenRef, baseSnapshot([]))).toBe(true);

    // 4. Open alert whose sensor stopped answering formats clearly in EN and NL without placeholder dashes.
    const unavailableLeak = formatHouseAlert(
      {
        id: 'house.leak:cap:hcp_leak',
        check: 'house.leak',
        subjectId: 'cap:hcp_leak',
        subjectName: 'Under sink',
        tone: 'bad',
        urgent: true,
        roomId: 'hrm_kitchen',
        roomName: 'Kitchen',
        deviceId: 'hdv_sink',
        capabilityId: 'hcp_leak',
        sourceId: 'hsr_ha1',
        since: THIRTY_MIN_AGO,
        sensorUnavailable: true,
      },
      'en',
    );
    expect(unavailableLeak.title).toContain('Kitchen');
    expect(unavailableLeak.detail.toLowerCase()).toContain('not answering');
    expect(unavailableLeak.note.toLowerCase()).toContain('not answering');

    const unavailableColdNl = formatHouseAlert(
      {
        id: 'house.cold_warm:cap:hcp_freezer',
        check: 'house.cold_warm',
        subjectId: 'cap:hcp_freezer',
        subjectName: 'Freezer',
        tone: 'bad',
        urgent: false,
        roomId: 'hrm_kitchen',
        roomName: 'Kitchen',
        deviceId: 'hdv_freezer',
        capabilityId: 'hcp_freezer',
        sourceId: 'hsr_ha1',
        since: THIRTY_MIN_AGO,
        sensorUnavailable: true,
      },
      'nl',
    );
    expect(unavailableColdNl.title).toContain('Freezer');
    expect(unavailableColdNl.detail).not.toContain('—');
    expect(unavailableColdNl.detail.toLowerCase()).toContain('reageert niet');
  });
});
