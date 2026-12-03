import { describe, expect, it } from 'vitest';
import type { AutomationDefinition } from '../../domain/automation.js';
import type { HouseCapabilityMeta, HouseClimateLimits } from '../../domain/house.js';
import {
  checkCapabilityActionAllowed,
  checkHouseAutomationAllowed,
  checkHouseSequenceAllowed,
  type HouseAllowlistLookup,
  isHelperOperationIdempotent,
  isHouseActionIdempotent,
} from './allowlist.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationDefinition,
  HouseHelperDefinition,
  type HouseSceneDefinition,
  HouseSequenceDefinition,
  type HouseSpot,
  SIREN_MAX_RUN_SECONDS,
  validateHouseAutomationStructure,
  validateHouseSequenceStructure,
} from './model.js';
import { decideHouseAutomationPlacement, inspectServerAutomationFeatures } from './placement.js';
import { evaluateSunCondition, nextSunEventAfter, sunTimesForSpot } from './sun.js';

function baseMeta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return {
    deviceClass: null,
    unit: null,
    min: null,
    max: null,
    step: null,
    ...overrides,
  };
}

function makeCap(overrides: Partial<HouseAutomationCapabilityInfo>): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_1',
    capabilityId: 'hcp_1',
    deviceName: 'Living room lamp',
    capabilityName: 'Lamp',
    roomName: 'Living room',
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'see',
    actedWith: 'use',
    meta: baseMeta(),
    ...overrides,
  };
}

function makeLookup(
  caps: HouseAutomationCapabilityInfo[],
  opts: {
    scenes?: HouseSceneDefinition[];
    sequences?: HouseSequenceDefinition[];
    helpers?: HouseHelperDefinition[];
    houseClimateLimits?: HouseClimateLimits | null;
    houseTempUnit?: 'C' | 'F';
  } = {},
): HouseAllowlistLookup {
  const capMap = new Map(caps.map((c) => [`${c.deviceId}:${c.capabilityId}`, c]));
  const sceneMap = new Map((opts.scenes ?? []).map((s) => [s.id, s]));
  const seqMap = new Map((opts.sequences ?? []).map((s) => [s.id, s]));
  const helperMap = new Map((opts.helpers ?? []).map((h) => [h.id, h]));
  return {
    getCapability: (d, c) => capMap.get(`${d}:${c}`),
    getScene: (id) => sceneMap.get(id),
    getSequence: (id) => seqMap.get(id),
    getHelper: (id) => helperMap.get(id),
    houseClimateLimits: opts.houseClimateLimits ?? null,
    houseTempUnit: opts.houseTempUnit ?? 'C',
  };
}

function makeAutomation(overrides: Partial<HouseAutomationDefinition> = {}): HouseAutomationDefinition {
  return HouseAutomationDefinition.parse({
    id: 'aut_house_1',
    name: 'Evening lights',
    version: 1,
    enabled: true,
    triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -15 }],
    conditions: [],
    actions: [
      {
        kind: 'capability',
        deviceId: 'hdv_light',
        capabilityId: 'hcp_light',
        command: { kind: 'turn_on' },
      },
    ],
    mode: 'restart',
    maxRunsPerHour: 60,
    ...overrides,
  });
}

describe('house automation model & structural validation', () => {
  it('parses every trigger, condition, action, helper and sequence shape', () => {
    const modeHelper = HouseHelperDefinition.parse({
      kind: 'mode',
      id: 'hhp_guest',
      name: 'Guest mode',
      initial: false,
    });
    const numHelper = HouseHelperDefinition.parse({
      kind: 'number',
      id: 'hhp_water_min',
      name: 'Watering minutes',
      min: 1,
      max: 30,
      step: 1,
      unit: 'min',
      initial: 10,
    });
    const timerHelper = HouseHelperDefinition.parse({
      kind: 'timer',
      id: 'hhp_hall_timer',
      name: 'Hallway timer',
      defaultDurationSeconds: 180,
    });
    expect(modeHelper.kind).toBe('mode');
    expect(numHelper).toMatchObject({ kind: 'number', initial: 10 });
    expect(timerHelper).toMatchObject({ kind: 'timer', defaultDurationSeconds: 180 });

    const parsed = HouseAutomationDefinition.parse({
      id: 'aut_full',
      name: 'Full example',
      version: 2,
      triggers: [
        { kind: 'state', deviceId: 'hdv_1', capabilityId: 'hcp_1', to: 'on', from: 'off', forSeconds: 30 },
        { kind: 'numeric', deviceId: 'hdv_2', capabilityId: 'hcp_2', above: 15, below: 25, forSeconds: 60 },
        { kind: 'sun', event: 'sunset', offsetMinutes: -20, days: [1, 2, 3, 4, 5] },
        { kind: 'schedule', schedule: { kind: 'cron', expr: '0 7 * * 1-5' }, timeZone: 'Europe/Amsterdam' },
        { kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 15 } },
        { kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'double_press' },
        { kind: 'presence', event: 'arrives', personId: 'prn_sam' },
        { kind: 'presence', event: 'leaves' },
        { kind: 'presence', event: 'everyone_away', forSeconds: 300 },
        { kind: 'presence', event: 'first_home' },
        { kind: 'helper', helperId: 'hhp_guest', change: 'mode', to: true },
        { kind: 'helper', helperId: 'hhp_water_min', change: 'numeric', above: 20 },
        { kind: 'helper', helperId: 'hhp_hall_timer', change: 'timer', event: 'finished' },
      ],
      conditions: [
        { kind: 'state', deviceId: 'hdv_1', capabilityId: 'hcp_1', is: ['on', 'open'], forSeconds: 10 },
        { kind: 'numeric', deviceId: 'hdv_2', capabilityId: 'hcp_2', below: 18 },
        { kind: 'presence', match: 'person_home', personId: 'prn_sam' },
        { kind: 'presence', match: 'anyone_home' },
        { kind: 'time', after: '22:00', before: '07:00', days: [1, 2, 3, 4, 5] },
        { kind: 'sun', is: 'night', sunsetOffsetMinutes: -15, sunriseOffsetMinutes: 15 },
        { kind: 'helper', helperId: 'hhp_guest', check: 'mode', is: false },
        {
          kind: 'any',
          conditions: [
            { kind: 'helper', helperId: 'hhp_water_min', check: 'number', above: 5 },
            {
              kind: 'not',
              condition: { kind: 'helper', helperId: 'hhp_hall_timer', check: 'timer', status: 'running' },
            },
          ],
        },
      ],
      actions: [
        {
          kind: 'capability',
          id: 'lamp',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_on', brightness: 70 },
        },
        { kind: 'scene', id: 'cozy', sceneId: 'hsc_cozy' },
        { kind: 'helper', id: 'mark', helperId: 'hhp_guest', operation: { op: 'mode_on' } },
        { kind: 'wait', id: 'pause', seconds: 30 },
        { kind: 'notify', id: 'tell', title: 'Garden', message: 'Watering finished.', severity: 'info' },
        { kind: 'sequence', id: 'seq', sequenceId: 'hsq_night' },
      ],
      mode: 'ignore',
      maxRunsPerHour: 20,
    });

    expect(parsed.version).toBe(2);
    expect(parsed.mode).toBe('ignore');
    expect(parsed.triggers).toHaveLength(13);
    expect(parsed.actions).toHaveLength(6);
  });

  it('rejects invalid cron, invalid numeric bounds, invalid presence personId, and sequence cycles', () => {
    expect(
      HouseAutomationDefinition.safeParse({
        id: 'aut_bad_cron',
        name: 'Bad cron',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: 'not a cron' } }],
        actions: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);

    expect(
      HouseAutomationDefinition.safeParse({
        id: 'aut_bad_num',
        name: 'Bad numeric',
        version: 1,
        triggers: [{ kind: 'numeric', deviceId: 'hdv_1', capabilityId: 'hcp_1', above: 25, below: 15 }],
        actions: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);

    expect(
      HouseAutomationDefinition.safeParse({
        id: 'aut_bad_pres',
        name: 'Bad presence',
        version: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away', personId: 'prn_sam' }],
        actions: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);

    // Sequence cycle detection and duplicate step id detection.
    const seqA = HouseSequenceDefinition.parse({
      id: 'hsq_a',
      name: 'A',
      version: 1,
      steps: [{ kind: 'sequence', sequenceId: 'hsq_b' }],
    });
    const seqB = HouseSequenceDefinition.parse({
      id: 'hsq_b',
      name: 'B',
      version: 1,
      steps: [{ kind: 'sequence', sequenceId: 'hsq_a' }],
    });
    const seqMap = new Map([
      [seqA.id, seqA],
      [seqB.id, seqB],
    ]);
    const seqProblems = validateHouseSequenceStructure(seqA, (id) => seqMap.get(id));
    expect(seqProblems.some((p) => p.code === 'sequence_cycle')).toBe(true);

    const dupAuto = makeAutomation({
      actions: [
        { kind: 'wait', id: 'same', seconds: 5 },
        { kind: 'wait', id: 'same', seconds: 10 },
      ],
    });
    expect(validateHouseAutomationStructure(dupAuto).some((p) => p.code === 'duplicate_step_id')).toBe(true);
  });
});

describe('sun times and sun conditions for made-up places', () => {
  // Made-up European town "Oakridge" (lat 52.00, lon 5.00, Europe/Amsterdam).
  const oakridge: HouseSpot = { lat: 52.0, lon: 5.0, timeZone: 'Europe/Amsterdam' };
  // Made-up southern-hemisphere town "Southbay" (-33.87, 151.21, Australia/Sydney).
  const southbay: HouseSpot = { lat: -33.87, lon: 151.21, timeZone: 'Australia/Sydney' };
  // Made-up arctic town "Northfjord" (69.65, 18.96, Europe/Oslo).
  const northfjord: HouseSpot = { lat: 69.65, lon: 18.96, timeZone: 'Europe/Oslo' };

  const minutesDiff = (actual: number | null, iso: string) =>
    actual === null ? Number.POSITIVE_INFINITY : Math.abs(actual - Date.parse(iso)) / 60_000;

  it('computes solstice and equinox sunrise and sunset accurately for Oakridge', () => {
    // 2026-06-21 (CEST, UTC+2): sunrise ~05:19 local (03:19 UTC), sunset ~22:02 local (20:02 UTC).
    const summer = sunTimesForSpot('2026-06-21', oakridge);
    expect(summer.polar).toBeNull();
    expect(minutesDiff(summer.rise, '2026-06-21T03:19:00Z')).toBeLessThan(3);
    expect(minutesDiff(summer.set, '2026-06-21T20:02:00Z')).toBeLessThan(3);

    // 2026-12-21 (CET, UTC+1): sunrise ~08:45 local (07:45 UTC), sunset ~16:29 local (15:29 UTC).
    const winter = sunTimesForSpot('2026-12-21', oakridge);
    expect(winter.polar).toBeNull();
    expect(minutesDiff(winter.rise, '2026-12-21T07:45:00Z')).toBeLessThan(3);
    expect(minutesDiff(winter.set, '2026-12-21T15:29:00Z')).toBeLessThan(3);

    // 2026-03-20 (equinox, CET, UTC+1): ~12h daylight.
    const equinox = sunTimesForSpot('2026-03-20', oakridge);
    expect(equinox.rise).not.toBeNull();
    expect(equinox.set).not.toBeNull();
    const daylightHours = ((equinox.set as number) - (equinox.rise as number)) / 3_600_000;
    expect(daylightHours).toBeGreaterThan(11.9);
    expect(daylightHours).toBeLessThan(12.3);
  });

  it('computes next sunrise/sunset with offsets and weekday filters across UTC day boundaries', () => {
    // Southbay on 2026-01-01: sunrise is 2025-12-31T18:47Z (05:47 AEDT).
    const beforeRise = Date.parse('2025-12-31T18:00:00Z');
    const nextRise = nextSunEventAfter('sunrise', -30, beforeRise, southbay);
    expect(minutesDiff(nextRise, '2025-12-31T18:17:00Z')).toBeLessThan(3);

    // Offset pushing past sunset at Oakridge on 2026-06-21: sunset ~20:02Z + 30m = 20:32Z.
    const beforeSet = Date.parse('2026-06-21T19:00:00Z');
    const nextSet = nextSunEventAfter('sunset', 30, beforeSet, oakridge);
    expect(minutesDiff(nextSet, '2026-06-21T20:32:00Z')).toBeLessThan(3);

    // Weekday filter: 2026-06-21 is Sunday (0); asking for Monday (1) advances to 2026-06-22 sunset.
    const monSet = nextSunEventAfter('sunset', 0, beforeSet, oakridge, [1]);
    expect(minutesDiff(monSet, '2026-06-22T20:02:00Z')).toBeLessThan(3);
  });

  it('evaluates sun conditions for day/night across midnight, offsets, polar regions, and missing spot', () => {
    // Oakridge on 2026-12-21: rise ~07:45Z, set ~15:29Z.
    const midday = Date.parse('2026-12-21T12:00:00Z');
    const evening = Date.parse('2026-12-21T18:00:00Z');
    const afterMidnight = Date.parse('2026-12-22T01:30:00Z');
    const justBeforeSunset = Date.parse('2026-12-21T15:20:00Z');

    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'day', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        midday,
        oakridge,
      ),
    ).toBe(true);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        midday,
        oakridge,
      ),
    ).toBe(false);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        evening,
        oakridge,
      ),
    ).toBe(true);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        afterMidnight,
        oakridge,
      ),
    ).toBe(true);

    // 15 minutes before sunset counts as night when sunsetOffsetMinutes is -15.
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: -15 },
        justBeforeSunset,
        oakridge,
      ),
    ).toBe(true);

    // after: sunset, before: sunrise spans midnight cleanly.
    expect(
      evaluateSunCondition(
        { kind: 'sun', after: 'sunset', afterOffsetMinutes: 0, before: 'sunrise', beforeOffsetMinutes: 0 },
        afterMidnight,
        oakridge,
      ),
    ).toBe(true);

    // Polar summer (all day) & polar winter (all night) at Northfjord.
    const polarSummer = Date.parse('2026-06-21T12:00:00Z');
    const polarWinter = Date.parse('2026-12-21T12:00:00Z');
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'day', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        polarSummer,
        northfjord,
      ),
    ).toBe(true);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        polarSummer,
        northfjord,
      ),
    ).toBe(false);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        polarWinter,
        northfjord,
      ),
    ).toBe(true);
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'day', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        polarWinter,
        northfjord,
      ),
    ).toBe(false);

    // Polar summer: nextSunEventAfter skips polar-day dates and finds the first sunset later in summer.
    const nextPolarSet = nextSunEventAfter('sunset', 0, polarSummer, northfjord);
    expect(nextPolarSet).not.toBeNull();
    expect(nextPolarSet as number).toBeGreaterThan(Date.parse('2026-07-20T00:00:00Z'));

    // Missing spot fails closed.
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        evening,
        null,
      ),
    ).toBe(false);
  });
});

describe('house automation allowlist (safety limits)', () => {
  const light = makeCap({ deviceId: 'hdv_light', capabilityId: 'hcp_light', kind: 'light' });
  const fan = makeCap({ deviceId: 'hdv_fan', capabilityId: 'hcp_fan', kind: 'fan' });
  const media = makeCap({ deviceId: 'hdv_media', capabilityId: 'hcp_media', kind: 'media' });
  const outletSwitch = makeCap({
    deviceId: 'hdv_outlet',
    capabilityId: 'hcp_outlet',
    kind: 'switch',
    meta: baseMeta({ deviceClass: 'outlet' }),
  });
  const everydaySwitch = makeCap({
    deviceId: 'hdv_sw_ok',
    capabilityId: 'hcp_sw_ok',
    kind: 'switch',
    ownerSetClass: true,
    deviceClass: 'everyday',
    actedWith: 'use',
  });
  const unmarkedSwitch = makeCap({
    deviceId: 'hdv_sw_unmarked',
    capabilityId: 'hcp_sw_unmarked',
    kind: 'switch',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    meta: baseMeta({ needsClass: true }),
  });
  const doorWordSwitch = makeCap({
    deviceId: 'hdv_poort_sw',
    capabilityId: 'hcp_poort_sw',
    deviceName: 'Poort relay',
    capabilityName: 'Poort',
    kind: 'switch',
    deviceClass: 'door',
    actedWith: 'doors',
    seenWith: 'doors',
    meta: baseMeta({ doorKind: 'pulse' }),
  });
  const blindCover = makeCap({
    deviceId: 'hdv_blind',
    capabilityId: 'hcp_blind',
    kind: 'cover',
    meta: baseMeta({ deviceClass: 'blind', supportsPosition: true, supportsStop: true }),
  });
  const unmarkedCover = makeCap({
    deviceId: 'hdv_cov_unmarked',
    capabilityId: 'hcp_cov_unmarked',
    kind: 'cover',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    meta: baseMeta({ needsClass: true }),
  });
  const garageCover = makeCap({
    deviceId: 'hdv_garage',
    capabilityId: 'hcp_garage',
    deviceName: 'Garage',
    capabilityName: 'Garage door',
    kind: 'cover',
    deviceClass: 'door',
    actedWith: 'doors',
    seenWith: 'doors',
    meta: baseMeta({ deviceClass: 'garage', doorKind: 'cover' }),
  });
  const climate = makeCap({
    deviceId: 'hdv_clim',
    capabilityId: 'hcp_clim',
    kind: 'climate',
    meta: baseMeta({ min: 10, max: 30, step: 0.5, hvacModes: ['heat', 'off'] }),
    deviceClimateLimits: { minTemp: 17, maxTemp: 22, unit: 'C' },
    sourceTempUnit: 'C',
  });
  const lock = makeCap({
    deviceId: 'hdv_lock',
    capabilityId: 'hcp_lock',
    deviceName: 'Front door lock',
    capabilityName: 'Lock',
    kind: 'lock',
    deviceClass: 'door',
    actedWith: 'doors',
    seenWith: 'doors',
    meta: baseMeta({ doorKind: 'lock', needsCode: false }),
  });
  const codedLock = makeCap({
    deviceId: 'hdv_coded_lock',
    capabilityId: 'hcp_coded_lock',
    kind: 'lock',
    deviceClass: 'door',
    actedWith: 'none',
    seenWith: 'doors',
    meta: baseMeta({ doorKind: 'lock', needsCode: true }),
  });
  const alarm = makeCap({
    deviceId: 'hdv_alarm',
    capabilityId: 'hcp_alarm',
    deviceName: 'House alarm',
    capabilityName: 'Alarm',
    kind: 'alarm',
    deviceClass: 'door',
    actedWith: 'doors',
    seenWith: 'doors',
    meta: baseMeta({ doorKind: 'alarm', needsCode: false }),
  });
  const wateringValve = makeCap({
    deviceId: 'hdv_water',
    capabilityId: 'hcp_water',
    deviceName: 'Garden sprinklers',
    capabilityName: 'Lawn zone',
    kind: 'valve',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    isWateringValve: true,
    wateringMaxRunSeconds: 900,
    meta: baseMeta({ deviceClass: 'watering' }),
  });
  const wateringNoLimit = makeCap({
    deviceId: 'hdv_water_nolim',
    capabilityId: 'hcp_water_nolim',
    kind: 'valve',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    isWateringValve: true,
    wateringMaxRunSeconds: null,
  });
  const mainValve = makeCap({
    deviceId: 'hdv_gas',
    capabilityId: 'hcp_gas',
    deviceName: 'Main water shutoff',
    capabilityName: 'Shutoff valve',
    kind: 'valve',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    meta: baseMeta({ deviceClass: 'water' }),
  });
  const buttonCap = makeCap({
    deviceId: 'hdv_btn',
    capabilityId: 'hcp_btn',
    kind: 'button',
    ownerSetClass: true,
    deviceClass: 'everyday',
    actedWith: 'use',
  });
  const haScene = makeCap({
    deviceId: 'hdv_hascene',
    capabilityId: 'hcp_hascene',
    engine: 'homeassistant',
    kind: 'scene',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    meta: baseMeta({ haDomain: 'scene' }),
  });
  const haScript = makeCap({
    deviceId: 'hdv_hascript',
    capabilityId: 'hcp_hascript',
    engine: 'homeassistant',
    kind: 'scene',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    meta: baseMeta({ haDomain: 'script' }),
  });
  const siren = makeCap({
    deviceId: 'hdv_siren',
    capabilityId: 'hcp_siren',
    deviceName: 'Indoor siren',
    capabilityName: 'Siren',
    kind: 'switch',
    deviceClass: 'owner',
    actedWith: 'owner',
    seenWith: 'owner',
    isSiren: true,
    meta: baseMeta({ haDomain: 'siren' }),
  });
  const sensor = makeCap({
    deviceId: 'hdv_sensor',
    capabilityId: 'hcp_sensor',
    kind: 'sensor',
    readOnly: true,
    actedWith: 'none',
  });
  const technicalSwitch = makeCap({
    deviceId: 'hdv_tech',
    capabilityId: 'hcp_tech',
    kind: 'switch',
    placement: 'technical',
    actedWith: 'owner',
    seenWith: 'technical',
    meta: baseMeta({ deviceClass: 'outlet' }),
  });

  const safeScene: HouseSceneDefinition = {
    id: 'hsc_safe',
    name: 'Evening',
    actions: [
      { deviceId: 'hdv_light', capabilityId: 'hcp_light', command: { kind: 'turn_on', brightness: 60 } },
      { deviceId: 'hdv_blind', capabilityId: 'hcp_blind', command: { kind: 'set_cover', position: 0 } },
    ],
  };
  const unsafeScene: HouseSceneDefinition = {
    id: 'hsc_unsafe',
    name: 'Open up',
    actions: [
      { deviceId: 'hdv_light', capabilityId: 'hcp_light', command: { kind: 'turn_on' } },
      { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'unlock' } },
    ],
  };

  const helpers: HouseHelperDefinition[] = [
    { kind: 'mode', id: 'hhp_mode', name: 'Away mode', initial: false },
    { kind: 'number', id: 'hhp_num', name: 'Minutes', min: 1, max: 20, initial: 5 },
    { kind: 'timer', id: 'hhp_timer', name: 'Hall', defaultDurationSeconds: 60 },
  ];

  const allCaps = [
    light,
    fan,
    media,
    outletSwitch,
    everydaySwitch,
    unmarkedSwitch,
    doorWordSwitch,
    blindCover,
    unmarkedCover,
    garageCover,
    climate,
    lock,
    codedLock,
    alarm,
    wateringValve,
    wateringNoLimit,
    mainValve,
    buttonCap,
    haScene,
    haScript,
    siren,
    sensor,
    technicalSwitch,
  ];
  const lookup = makeLookup(allCaps, {
    scenes: [safeScene, unsafeScene],
    helpers,
    houseClimateLimits: { minTemp: 16, maxTemp: 23, unit: 'C' },
  });

  it('allows every permitted capability, safe-direction lock/alarm, watering within limit, safe scenes, helpers and notices', () => {
    const saveCtx = { ...lookup, phase: 'save' as const, triggeredByAlarm: false };
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_light', capabilityId: 'hcp_light', command: { kind: 'turn_on', brightness: 50 } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'set_color_temp', colorTempK: 2700 },
        },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'set_color', rgb: [255, 200, 120] },
        },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_fan', capabilityId: 'hcp_fan', command: { kind: 'turn_on' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_media', capabilityId: 'hcp_media', command: { kind: 'turn_off' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_outlet', capabilityId: 'hcp_outlet', command: { kind: 'turn_on' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sw_ok', capabilityId: 'hcp_sw_ok', command: { kind: 'toggle' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_blind', capabilityId: 'hcp_blind', command: { kind: 'set_cover', position: 40 } },
        saveCtx,
      ).allowed,
    ).toBe(true);

    const climOk = checkCapabilityActionAllowed(
      {
        deviceId: 'hdv_clim',
        capabilityId: 'hcp_clim',
        command: { kind: 'set_temperature', temperature: 20 },
      },
      saveCtx,
    );
    expect(climOk).toEqual({ allowed: true, resolvedTemperature: 20 });

    const waterOn = checkCapabilityActionAllowed(
      {
        deviceId: 'hdv_water',
        capabilityId: 'hcp_water',
        command: { kind: 'turn_on' },
        durationSeconds: 600,
      },
      saveCtx,
    );
    expect(waterOn).toEqual({ allowed: true, effectiveDurationSeconds: 600, deadlineKind: 'watering' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_water', capabilityId: 'hcp_water', command: { kind: 'turn_off' } },
        saveCtx,
      ).allowed,
    ).toBe(true);

    // Safe-direction lock & alarm.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'lock' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', command: { kind: 'door', command: 'arm_home' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', command: { kind: 'door', command: 'arm_away' } },
        saveCtx,
      ).allowed,
    ).toBe(true);

    // Full automation with safe scene, helper, wait and notice.
    const auto = makeAutomation({
      actions: [
        { kind: 'scene', sceneId: 'hsc_safe', onError: 'continue' },
        { kind: 'helper', helperId: 'hhp_mode', operation: { op: 'mode_on' }, onError: 'continue' },
        { kind: 'wait', seconds: 10 },
        { kind: 'notify', message: 'Evening mode on.', severity: 'info' },
      ],
    });
    expect(checkHouseAutomationAllowed(auto, lookup)).toEqual({ allowed: true });
  });

  it('refuses every forbidden capability and unsafe command with an explicit refusal code', () => {
    const saveCtx = { ...lookup, phase: 'save' as const, triggeredByAlarm: false };

    // Unlocking & disarming & code-protected locks.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'unlock' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'unlock_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', command: { kind: 'door', command: 'disarm' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'disarm_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_coded_lock',
          capabilityId: 'hcp_coded_lock',
          command: { kind: 'door', command: 'lock' },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'needs_code' });

    // Doors, gates, garages (open, close, stop, and pulse switch).
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_garage', capabilityId: 'hcp_garage', command: { kind: 'door', command: 'open' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'door_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_garage', capabilityId: 'hcp_garage', command: { kind: 'door', command: 'close' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'door_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_garage',
          capabilityId: 'hcp_garage',
          command: { kind: 'set_cover', command: 'close' },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'door_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_poort_sw', capabilityId: 'hcp_poort_sw', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'door_not_allowed' });

    // Switch whose entityId contains a door word (`switch.garage_relay`) is refused even with a benign name.
    const entityWordSwitch = makeCap({
      deviceId: 'hdv_ent_door',
      capabilityId: 'hcp_ent_door',
      deviceName: 'Relay 1',
      capabilityName: 'Relay',
      entityId: 'switch.garage_relay',
      kind: 'switch',
      meta: baseMeta({ deviceClass: 'outlet' }),
    });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_ent_door', capabilityId: 'hcp_ent_door', command: { kind: 'turn_on' } },
        { ...makeLookup([entityWordSwitch]), phase: 'save', triggeredByAlarm: false },
      ),
    ).toEqual({ allowed: false, code: 'door_not_allowed' });

    // Non-watering valve (both open and close) and watering limit checks.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_gas', capabilityId: 'hcp_gas', command: { kind: 'turn_on' }, durationSeconds: 60 },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'valve_not_watering' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_gas', capabilityId: 'hcp_gas', command: { kind: 'turn_off' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'valve_not_watering' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_water_nolim',
          capabilityId: 'hcp_water_nolim',
          command: { kind: 'turn_on' },
          durationSeconds: 60,
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'watering_limit_not_set' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_water', capabilityId: 'hcp_water', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'watering_duration_required' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          command: { kind: 'turn_on' },
          durationSeconds: 901,
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'watering_duration_exceeds_limit' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_water', capabilityId: 'hcp_water', command: { kind: 'toggle' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'command_not_allowed' });

    // Button, unmarked switch, unmarked cover, technical switch, sensor.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_btn', capabilityId: 'hcp_btn', command: { kind: 'press' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'button_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sw_unmarked', capabilityId: 'hcp_sw_unmarked', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'switch_unmarked' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_cov_unmarked',
          capabilityId: 'hcp_cov_unmarked',
          command: { kind: 'set_cover', command: 'close' },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'cover_unmarked' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_tech', capabilityId: 'hcp_tech', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'owner_only_capability' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sensor', capabilityId: 'hcp_sensor', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'read_only_capability' });

    // Home Assistant scenes and scripts.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_hascene', capabilityId: 'hcp_hascene', command: { kind: 'activate_scene' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'ha_scene_or_script_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_hascript', capabilityId: 'hcp_hascript', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'ha_scene_or_script_not_allowed' });

    // Climate mode and out-of-limits / out-of-range targets.
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_climate_mode', mode: 'heat' },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'climate_mode_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_temperature', temperature: 25 },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'climate_out_of_limits' });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_temperature', temperature: 5 },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'climate_out_of_range' });

    // Whombat scene with one disallowed action is refused as a whole with nested code.
    const badSceneAuto = makeAutomation({
      actions: [{ kind: 'scene', sceneId: 'hsc_unsafe', onError: 'continue' }],
    });
    expect(checkHouseAutomationAllowed(badSceneAuto, lookup)).toEqual({
      allowed: false,
      code: 'scene_action_not_allowed',
      nestedCode: 'unlock_not_allowed',
      actionIndex: 1,
    });

    // Helper mismatches and range checks.
    const badHelperAuto = makeAutomation({
      actions: [
        {
          kind: 'helper',
          helperId: 'hhp_num',
          operation: { op: 'number_set', value: 99 },
          onError: 'continue',
        },
      ],
    });
    expect(checkHouseAutomationAllowed(badHelperAuto, lookup)).toEqual({
      allowed: false,
      code: 'helper_out_of_range',
      actionIndex: 0,
    });
  });

  it('allows a siren only when triggered by an armed firing alarm and capped at five minutes', () => {
    // Non-alarm automation refused at save time.
    const sunsetSiren = makeAutomation({
      triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });
    expect(checkHouseAutomationAllowed(sunsetSiren, lookup)).toEqual({
      allowed: false,
      code: 'siren_requires_alarm_trigger',
      actionIndex: 0,
    });

    // Mixed triggers (alarm + sunset) refused at save time.
    const mixedSiren = makeAutomation({
      triggers: [
        { kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' },
        { kind: 'sun', event: 'sunset', offsetMinutes: 0 },
      ],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });
    expect(checkHouseAutomationAllowed(mixedSiren, lookup)).toEqual({
      allowed: false,
      code: 'siren_requires_alarm_trigger',
      actionIndex: 0,
    });

    // Pure alarm-triggered automation > 5 minutes refused.
    const longSiren = makeAutomation({
      triggers: [{ kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          durationSeconds: SIREN_MAX_RUN_SECONDS + 1,
          onError: 'continue',
        },
      ],
    });
    expect(checkHouseAutomationAllowed(longSiren, lookup)).toEqual({
      allowed: false,
      code: 'siren_duration_exceeds_limit',
      actionIndex: 0,
    });

    // Pure alarm-triggered automation <= 5 minutes allowed at save time.
    const okSiren = makeAutomation({
      triggers: [{ kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
          onError: 'continue',
        },
      ],
    });
    expect(checkHouseAutomationAllowed(okSiren, lookup)).toEqual({ allowed: true });

    // Standalone named sequence cannot sound a siren.
    const sirenSeq = HouseSequenceDefinition.parse({
      id: 'hsq_siren',
      name: 'Sound siren',
      version: 1,
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
        },
      ],
    });
    expect(checkHouseSequenceAllowed(sirenSeq, lookup)).toEqual({
      allowed: false,
      code: 'siren_requires_alarm_trigger',
      actionIndex: 0,
    });

    // Run-time checks: disarmed -> refused; armed but not firing -> refused; armed & firing -> allowed.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_siren', capabilityId: 'hcp_siren', command: { kind: 'turn_on' } },
        { ...lookup, phase: 'run', alarmStatus: { armed: false, firing: false } },
      ),
    ).toEqual({ allowed: false, code: 'siren_alarm_not_armed' });

    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_siren', capabilityId: 'hcp_siren', command: { kind: 'turn_on' } },
        { ...lookup, phase: 'run', alarmStatus: { armed: true, firing: false } },
      ),
    ).toEqual({ allowed: false, code: 'siren_alarm_not_firing' });

    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_siren', capabilityId: 'hcp_siren', command: { kind: 'turn_on' } },
        { ...lookup, phase: 'run', alarmStatus: { armed: true, firing: true } },
      ),
    ).toEqual({ allowed: true, effectiveDurationSeconds: 300, deadlineKind: 'siren' });
  });

  it('classifies idempotent vs non-idempotent actions accurately', () => {
    expect(isHouseActionIdempotent({ kind: 'turn_off' }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_brightness', brightness: 40 }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_temperature', temperature: 20 }, 'climate')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_cover', position: 50 }, 'cover')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'lock' }, 'lock')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'arm_away' }, 'alarm')).toBe(true);

    expect(isHouseActionIdempotent({ kind: 'toggle' }, 'light')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'valve')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'turn_off' }, 'valve')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'switch', { isSiren: true })).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'press' }, 'button')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'activate_scene' }, 'scene')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'open' }, 'cover')).toBe(false);

    expect(isHelperOperationIdempotent({ op: 'mode_on' })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'mode_toggle' })).toBe(false);
    expect(isHelperOperationIdempotent({ op: 'number_set', value: 5 })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'number_increment', by: 1 })).toBe(false);
    expect(isHelperOperationIdempotent({ op: 'timer_cancel' })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'timer_start' })).toBe(false);
  });
});

describe('runner placement (house service vs server)', () => {
  const nativeLight = makeCap({ deviceId: 'hdv_n1', capabilityId: 'hcp_n1', engine: 'native' });
  const nativeMotion = makeCap({
    deviceId: 'hdv_n2',
    capabilityId: 'hcp_n2',
    engine: 'native',
    kind: 'binary',
    readOnly: true,
    actedWith: 'none',
  });
  const bridgeLight = makeCap({ deviceId: 'hdv_ha1', capabilityId: 'hcp_ha1', engine: 'homeassistant' });
  const victronSensor = makeCap({
    deviceId: 'hdv_v1',
    capabilityId: 'hcp_v1',
    engine: 'victron',
    kind: 'energy',
    readOnly: true,
    actedWith: 'none',
  });
  const protectCam = makeCap({
    deviceId: 'hdv_p1',
    capabilityId: 'hcp_p1',
    engine: 'protect',
    kind: 'binary',
    readOnly: true,
    actedWith: 'none',
  });
  const serverDev = makeCap({
    deviceId: 'hdv_d1',
    capabilityId: 'hcp_d1',
    engine: 'device',
    kind: 'sensor',
    readOnly: true,
    actedWith: 'none',
  });

  const bridgeScene: HouseSceneDefinition = {
    id: 'hsc_bridge',
    name: 'Mixed scene',
    actions: [{ deviceId: 'hdv_ha1', capabilityId: 'hcp_ha1', command: { kind: 'turn_on' } }],
  };
  const nativeScene: HouseSceneDefinition = {
    id: 'hsc_native',
    name: 'Native scene',
    actions: [{ deviceId: 'hdv_n1', capabilityId: 'hcp_n1', command: { kind: 'turn_on' } }],
  };
  const bridgeSeq = HouseSequenceDefinition.parse({
    id: 'hsq_bridge',
    name: 'Bridge seq',
    version: 1,
    steps: [
      { kind: 'capability', deviceId: 'hdv_ha1', capabilityId: 'hcp_ha1', command: { kind: 'turn_off' } },
    ],
  });

  const lookup = makeLookup([nativeLight, nativeMotion, bridgeLight, victronSensor, protectCam, serverDev], {
    scenes: [bridgeScene, nativeScene],
    sequences: [bridgeSeq],
  });

  it('places all-native automations (including presence, sun, schedule, helpers, notices, native scenes) on house', () => {
    const auto = makeAutomation({
      triggers: [
        { kind: 'state', deviceId: 'hdv_n2', capabilityId: 'hcp_n2', to: 'on' },
        { kind: 'presence', event: 'first_home' },
        { kind: 'sun', event: 'sunset', offsetMinutes: -10 },
      ],
      conditions: [{ kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 }],
      actions: [
        { kind: 'scene', sceneId: 'hsc_native', onError: 'continue' },
        { kind: 'wait', seconds: 30 },
        { kind: 'notify', message: 'Welcome home.', severity: 'info' },
      ],
    });
    expect(decideHouseAutomationPlacement({ automation: auto, lookup })).toEqual({
      ok: true,
      runner: 'house',
      reasons: ['all_native'],
    });
  });

  it('places automations touching bridge, Victron, Protect or server devices on server (including via scenes or sequences)', () => {
    const withBridgeAction = makeAutomation({
      triggers: [{ kind: 'state', deviceId: 'hdv_n2', capabilityId: 'hcp_n2', to: 'on' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_ha1',
          capabilityId: 'hcp_ha1',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });
    expect(decideHouseAutomationPlacement({ automation: withBridgeAction, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_bridge'],
    });

    const withVictronTrigger = makeAutomation({
      triggers: [{ kind: 'numeric', deviceId: 'hdv_v1', capabilityId: 'hcp_v1', above: 2500 }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_n1',
          capabilityId: 'hcp_n1',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });
    expect(decideHouseAutomationPlacement({ automation: withVictronTrigger, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_victron'],
    });

    const withProtectCond = makeAutomation({
      triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
      conditions: [{ kind: 'state', deviceId: 'hdv_p1', capabilityId: 'hcp_p1', is: 'on' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_n1',
          capabilityId: 'hcp_n1',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });
    expect(decideHouseAutomationPlacement({ automation: withProtectCond, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_protect'],
    });

    const withServerDev = makeAutomation({
      triggers: [{ kind: 'numeric', deviceId: 'hdv_d1', capabilityId: 'hcp_d1', below: 5 }],
      actions: [{ kind: 'notify', message: 'Cold.', severity: 'warning' }],
    });
    expect(decideHouseAutomationPlacement({ automation: withServerDev, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_server_device'],
    });

    const viaBridgeScene = makeAutomation({
      actions: [{ kind: 'scene', sceneId: 'hsc_bridge', onError: 'continue' }],
    });
    expect(decideHouseAutomationPlacement({ automation: viaBridgeScene, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_bridge'],
    });

    const viaBridgeSeq = makeAutomation({
      actions: [{ kind: 'sequence', sequenceId: 'hsq_bridge', onError: 'continue' }],
    });
    expect(decideHouseAutomationPlacement({ automation: viaBridgeSeq, lookup })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['uses_bridge'],
    });
  });

  it('refuses automations that need Dusty, mail, or an approval for the house', () => {
    const auto = makeAutomation({
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_n1',
          capabilityId: 'hcp_n1',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });

    expect(
      decideHouseAutomationPlacement({ automation: auto, lookup, serverFeatures: { needsDusty: true } }),
    ).toEqual({ ok: false, code: 'needs_dusty', reasons: ['needs_dusty'] });

    expect(
      decideHouseAutomationPlacement({ automation: auto, lookup, serverFeatures: { needsMail: true } }),
    ).toEqual({ ok: false, code: 'needs_mail', reasons: ['needs_mail'] });

    expect(
      decideHouseAutomationPlacement({ automation: auto, lookup, serverFeatures: { needsApproval: true } }),
    ).toEqual({ ok: false, code: 'needs_approval', reasons: ['needs_approval'] });

    // Inspecting unified AutomationDefinition features directly.
    const dustyDef: Pick<AutomationDefinition, 'triggers' | 'steps'> = {
      triggers: [{ kind: 'mail', connectionId: 'con_mail_1' }],
      steps: [
        {
          id: 'ask',
          kind: 'dispatch_agent',
          prompt: 'Read the mail.',
          conversation: 'run',
          thread: 'run',
          retries: 0,
        },
        {
          id: 'confirm',
          kind: 'request_approval',
          title: 'Confirm',
          details: 'Proceed?',
          approverIds: [],
          onDecline: 'stop',
          retries: 0,
        },
      ],
    };
    const features = inspectServerAutomationFeatures(dustyDef);
    expect(features.needsDusty).toBe(true);
    expect(features.needsMail).toBe(true);
    expect(features.needsApproval).toBe(true);
  });
});
