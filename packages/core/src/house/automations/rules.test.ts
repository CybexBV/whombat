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
  HouseAutomationEntry,
  HouseAutomationProgram,
  type HouseAutomationSpot,
  HouseHelperDefinition,
  type HouseSceneDefinition,
  HouseSequenceDefinition,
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

function makeProgram(overrides: Partial<HouseAutomationProgram> = {}): HouseAutomationProgram {
  return HouseAutomationProgram.parse({
    revision: 1,
    triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -15 }],
    conditions: [],
    steps: [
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

// ---------------------------------------------------------------------------------------------------------------
// Model & Structural Validation
// ---------------------------------------------------------------------------------------------------------------

describe('house automation model & structural validation', () => {
  it('parses mode, number, and timer helper definitions', () => {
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
  });

  it('parses HouseAutomationEntry pairing list row id/enabled with HouseAutomationProgram and foreign steps', () => {
    const parsed = HouseAutomationEntry.parse({
      id: 'aut_full',
      enabled: true,
      program: {
        revision: 2,
        triggers: [
          { kind: 'state', deviceId: 'hdv_1', capabilityId: 'hcp_1', to: 'on', from: 'off', forSeconds: 30 },
          {
            kind: 'numeric',
            deviceId: 'hdv_2',
            capabilityId: 'hcp_2',
            above: 15,
            below: 25,
            forSeconds: 60,
          },
          { kind: 'sun', event: 'sunset', offsetMinutes: -20, days: [1, 2, 3, 4, 5] },
          { kind: 'schedule', schedule: { kind: 'cron', expr: '0 7 * * 1-5' }, timeZone: 'Europe/Amsterdam' },
          { kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 15, anchor: 1_700_000_000_000 } },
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
        steps: [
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
          {
            kind: 'foreign',
            id: 'chat',
            stepKind: 'post_message',
            payload: { conversationId: 'cnv_home', text: 'Done.' },
          },
        ],
        mode: 'ignore',
        maxRunsPerHour: 20,
      },
    });

    expect(parsed.id).toBe('aut_full');
    expect(parsed.program.revision).toBe(2);
    expect(parsed.program.mode).toBe('ignore');
    expect(parsed.program.triggers).toHaveLength(13);
    expect(parsed.program.steps).toHaveLength(7);
  });

  it('rejects an invalid cron expression', () => {
    expect(
      HouseAutomationProgram.safeParse({
        revision: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: 'not a cron' } }],
        steps: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);
  });

  it('rejects numeric triggers where above is not less than below', () => {
    expect(
      HouseAutomationProgram.safeParse({
        revision: 1,
        triggers: [{ kind: 'numeric', deviceId: 'hdv_1', capabilityId: 'hcp_1', above: 25, below: 15 }],
        steps: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);
  });

  it('rejects personId on household-wide presence triggers', () => {
    expect(
      HouseAutomationProgram.safeParse({
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away', personId: 'prn_sam' }],
        steps: [{ kind: 'wait', seconds: 5 }],
      }).success,
    ).toBe(false);
  });

  it('detects sequence cycles and duplicate step ids', () => {
    const seqA = HouseSequenceDefinition.parse({
      id: 'hsq_a',
      name: 'A',
      revision: 1,
      steps: [{ kind: 'sequence', sequenceId: 'hsq_b' }],
    });
    const seqB = HouseSequenceDefinition.parse({
      id: 'hsq_b',
      name: 'B',
      revision: 1,
      steps: [{ kind: 'sequence', sequenceId: 'hsq_a' }],
    });
    const seqMap = new Map([
      [seqA.id, seqA],
      [seqB.id, seqB],
    ]);
    expect(validateHouseSequenceStructure(seqA, (id) => seqMap.get(id)).map((p) => p.code)).toContain(
      'sequence_cycle',
    );

    const dupProg = makeProgram({
      steps: [
        { kind: 'wait', id: 'same', seconds: 5 },
        { kind: 'wait', id: 'same', seconds: 10 },
      ],
    });
    expect(validateHouseAutomationStructure(dupProg).map((p) => p.code)).toContain('duplicate_step_id');
  });

  it('memoises exponential nested sequence fan-out in O(V+E) and rejects with expanded_steps_exceeded', () => {
    const capInfo = makeCap({ deviceId: 'hdv_x', capabilityId: 'hcp_x', kind: 'light' });

    for (const depth of [2, 3, 4]) {
      const seqs = new Map<string, HouseSequenceDefinition>();
      for (let d = depth; d >= 1; d--) {
        const steps =
          d === depth
            ? Array.from({ length: 50 }, () => ({
                kind: 'capability' as const,
                deviceId: 'hdv_x',
                capabilityId: 'hcp_x',
                command: { kind: 'turn_on' as const },
              }))
            : Array.from({ length: 50 }, () => ({
                kind: 'sequence' as const,
                sequenceId: `hsq_${d + 1}`,
              }));
        seqs.set(
          `hsq_${d}`,
          HouseSequenceDefinition.parse({ id: `hsq_${d}`, name: `S${d}`, revision: 1, steps }),
        );
      }

      const program = HouseAutomationProgram.parse({
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        steps: Array.from({ length: 50 }, () => ({ kind: 'sequence' as const, sequenceId: 'hsq_1' })),
      });
      const lookup = makeLookup([capInfo], { sequences: [...seqs.values()] });

      const start = Date.now();
      const problems = validateHouseAutomationStructure(program, (id) => seqs.get(id));
      const allow = checkHouseAutomationAllowed(program, lookup);
      const placement = decideHouseAutomationPlacement({ program, lookup });
      const elapsedMs = Date.now() - start;

      expect(elapsedMs).toBeLessThan(200);
      expect(problems.some((p) => p.code === 'expanded_steps_exceeded')).toBe(true);
      expect(allow).toMatchObject({ allowed: false, code: 'expanded_steps_exceeded' });
      expect(placement).toMatchObject({ ok: false, code: 'expanded_steps_exceeded' });
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Solar Math & Sun Conditions
// ---------------------------------------------------------------------------------------------------------------

describe('sun times and sun conditions for made-up places', () => {
  const oakridge: HouseAutomationSpot = { lat: 52.0, lon: 5.0, timeZone: 'Europe/Amsterdam' };
  const southbay: HouseAutomationSpot = { lat: -33.87, lon: 151.21, timeZone: 'Australia/Sydney' };
  const northfjord: HouseAutomationSpot = { lat: 69.65, lon: 18.96, timeZone: 'Europe/Oslo' };

  const minutesDiff = (actual: number | null, iso: string) =>
    actual === null ? Number.POSITIVE_INFINITY : Math.abs(actual - Date.parse(iso)) / 60_000;

  it('computes solstice and equinox sunrise and sunset accurately for Oakridge', () => {
    const summer = sunTimesForSpot('2026-06-21', oakridge);
    expect(summer.polar).toBeNull();
    expect(minutesDiff(summer.rise, '2026-06-21T03:19:00Z')).toBeLessThan(3);
    expect(minutesDiff(summer.set, '2026-06-21T20:02:00Z')).toBeLessThan(3);

    const winter = sunTimesForSpot('2026-12-21', oakridge);
    expect(winter.polar).toBeNull();
    expect(minutesDiff(winter.rise, '2026-12-21T07:45:00Z')).toBeLessThan(3);
    expect(minutesDiff(winter.set, '2026-12-21T15:29:00Z')).toBeLessThan(3);

    const equinox = sunTimesForSpot('2026-03-20', oakridge);
    const daylightHours = ((equinox.set as number) - (equinox.rise as number)) / 3_600_000;
    expect(daylightHours).toBeGreaterThan(11.9);
    expect(daylightHours).toBeLessThan(12.3);
  });

  it('computes next sunrise/sunset with offsets and weekday filters across UTC day boundaries', () => {
    const beforeRise = Date.parse('2025-12-31T18:00:00Z');
    const nextRise = nextSunEventAfter('sunrise', -30, beforeRise, southbay);
    expect(minutesDiff(nextRise, '2025-12-31T18:17:00Z')).toBeLessThan(3);

    const beforeSet = Date.parse('2026-06-21T19:00:00Z');
    const nextSet = nextSunEventAfter('sunset', 30, beforeSet, oakridge);
    expect(minutesDiff(nextSet, '2026-06-21T20:32:00Z')).toBeLessThan(3);

    const monSet = nextSunEventAfter('sunset', 0, beforeSet, oakridge, [1]);
    expect(minutesDiff(monSet, '2026-06-22T20:02:00Z')).toBeLessThan(3);
  });

  it('evaluates day/night sun conditions across midnight and with offsets', () => {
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
    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: -15 },
        justBeforeSunset,
        oakridge,
      ),
    ).toBe(true);
    expect(
      evaluateSunCondition(
        { kind: 'sun', after: 'sunset', afterOffsetMinutes: 0, before: 'sunrise', beforeOffsetMinutes: 0 },
        afterMidnight,
        oakridge,
      ),
    ).toBe(true);
  });

  it('handles polar summer, polar winter, and missing house spot safely', () => {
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

    const nextPolarSet = nextSunEventAfter('sunset', 0, polarSummer, northfjord);
    expect(nextPolarSet).not.toBeNull();
    expect(nextPolarSet as number).toBeGreaterThan(Date.parse('2026-07-20T00:00:00Z'));

    expect(
      evaluateSunCondition(
        { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
        polarWinter,
        null,
      ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Safety Allowlist & Idempotency
// ---------------------------------------------------------------------------------------------------------------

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
  // A switch nobody marked, as House classifies it now: everyday.
  const unmarkedSwitch = makeCap({
    deviceId: 'hdv_sw_unmarked',
    capabilityId: 'hcp_sw_unmarked',
    deviceName: 'Pond pump',
    capabilityName: 'Pond pump',
    kind: 'switch',
  });
  // A switch the owner keeps to themselves.
  const ownersSwitch = makeCap({
    deviceId: 'hdv_sw_owner',
    capabilityId: 'hcp_sw_owner',
    deviceName: 'Server rack',
    capabilityName: 'Server rack',
    kind: 'switch',
    deviceClass: 'owner',
    ownerSetClass: true,
    actedWith: 'owner',
    seenWith: 'owner',
  });
  // A switch that is one of a device's settings stays the owner's.
  const settingSwitch = makeCap({
    deviceId: 'hdv_sw_setting',
    capabilityId: 'hcp_sw_setting',
    deviceName: 'Camera',
    capabilityName: 'Status light',
    kind: 'switch',
    meta: baseMeta({ entityCategory: 'config' }),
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
  // A cover nobody marked and without a class, as House classifies it now: everyday.
  const unmarkedCover = makeCap({
    deviceId: 'hdv_cov_unmarked',
    capabilityId: 'hcp_cov_unmarked',
    deviceName: 'Skylight',
    capabilityName: 'Skylight',
    kind: 'cover',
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

  const lookup = makeLookup(
    [
      light,
      fan,
      media,
      outletSwitch,
      everydaySwitch,
      unmarkedSwitch,
      ownersSwitch,
      settingSwitch,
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
    ],
    {
      scenes: [safeScene, unsafeScene],
      helpers,
      houseClimateLimits: { minTemp: 16, maxTemp: 23, unit: 'C' },
    },
  );
  const saveCtx = { ...lookup, phase: 'save' as const, triggeredByAlarm: false };

  it('allows lights, fans, media, outlets, everyday switches, everyday blinds, and safe climate targets', () => {
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_light', capabilityId: 'hcp_light', command: { kind: 'turn_on', brightness: 50 } },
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
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_temperature', temperature: 20 },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: true, resolvedTemperature: 20 });
  });

  it('allows safe-direction lock and alarm commands, safe scenes, helpers, waits, notices, and foreign steps', () => {
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'lock' } },
        saveCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', command: { kind: 'door', command: 'arm_away' } },
        saveCtx,
      ).allowed,
    ).toBe(true);

    const prog = makeProgram({
      steps: [
        { kind: 'scene', sceneId: 'hsc_safe', onError: 'continue' },
        { kind: 'helper', helperId: 'hhp_mode', operation: { op: 'mode_on' }, onError: 'continue' },
        { kind: 'wait', seconds: 10 },
        { kind: 'notify', message: 'Evening mode on.', severity: 'info' },
        { kind: 'foreign', stepKind: 'post_message', payload: { text: 'Hi' }, onError: 'continue' },
      ],
    });
    expect(checkHouseAutomationAllowed(prog, lookup)).toEqual({ allowed: true });
  });

  it('refuses unlocking and code-protected locks, and lets an automation disarm', () => {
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
    ).toEqual({ allowed: true });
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
  });

  it('refuses doors, garages, gates, and switches whose entityId matches a door word', () => {
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_garage', capabilityId: 'hcp_garage', command: { kind: 'door', command: 'open' } },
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
  });

  it('enforces watering valve classification, owner limit, and explicit duration', () => {
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          command: { kind: 'turn_on' },
          durationSeconds: 600,
        },
        saveCtx,
      ),
    ).toEqual({ allowed: true, effectiveDurationSeconds: 600, deadlineKind: 'watering' });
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
  });

  it('switches and moves unmarked switches and covers, which are everyday', () => {
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sw_unmarked', capabilityId: 'hcp_sw_unmarked', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: true });
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_cov_unmarked',
          capabilityId: 'hcp_cov_unmarked',
          command: { kind: 'set_cover', command: 'close' },
        },
        saveCtx,
      ),
    ).toEqual({ allowed: true });
  });

  it('refuses buttons, owner-kept switches, settings, technical/read-only targets, HA scenes/scripts, bad climate/scenes/helpers', () => {
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_btn', capabilityId: 'hcp_btn', command: { kind: 'press' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'button_not_allowed' });
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sw_owner', capabilityId: 'hcp_sw_owner', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'owner_only_capability' });
    // Even if a stale classification let members use it, a setting stays the owner's for automations.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_sw_setting', capabilityId: 'hcp_sw_setting', command: { kind: 'turn_on' } },
        saveCtx,
      ),
    ).toEqual({ allowed: false, code: 'owner_only_capability' });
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
    expect(
      checkHouseAutomationAllowed(
        makeProgram({ steps: [{ kind: 'scene', sceneId: 'hsc_unsafe', onError: 'continue' }] }),
        lookup,
      ),
    ).toEqual({
      allowed: false,
      code: 'scene_action_not_allowed',
      nestedCode: 'unlock_not_allowed',
      actionIndex: 1,
    });
    expect(
      checkHouseAutomationAllowed(
        makeProgram({
          steps: [
            {
              kind: 'helper',
              helperId: 'hhp_num',
              operation: { op: 'number_set', value: 99 },
              onError: 'continue',
            },
          ],
        }),
        lookup,
      ),
    ).toEqual({ allowed: false, code: 'helper_out_of_range', actionIndex: 0 });
  });

  it('requires alarm-only triggers for sirens at both save time and run time', () => {
    const sunsetSiren = makeProgram({
      triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: 0 }],
      steps: [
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

    const mixedSiren = makeProgram({
      triggers: [
        { kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' },
        { kind: 'sun', event: 'sunset', offsetMinutes: 0 },
      ],
      steps: [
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

    const sirenSeq = HouseSequenceDefinition.parse({
      id: 'hsq_siren',
      name: 'Sound siren',
      revision: 1,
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

    // Run-time check ALSO enforces triggeredByAlarm even if the alarm is armed & firing.
    expect(
      checkCapabilityActionAllowed(
        { deviceId: 'hdv_siren', capabilityId: 'hcp_siren', command: { kind: 'turn_on' } },
        { ...lookup, phase: 'run', triggeredByAlarm: false, alarmStatus: { armed: true, firing: true } },
      ),
    ).toEqual({ allowed: false, code: 'siren_requires_alarm_trigger' });
  });

  it('caps siren duration at 5 minutes total per alarm firing', () => {
    const longSiren = makeProgram({
      triggers: [{ kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' }],
      steps: [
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

    const t0 = Date.parse('2026-06-21T10:00:00Z');
    // 180s into a firing: requesting 300s is capped to the 120s remaining.
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
        },
        {
          ...lookup,
          phase: 'run',
          triggeredByAlarm: true,
          alarmStatus: { armed: true, firing: true, firingStartedAt: t0 },
          nowMs: t0 + 180_000,
        },
      ),
    ).toEqual({ allowed: true, effectiveDurationSeconds: 120, deadlineKind: 'siren' });

    // Past 300s since firing started: refused with siren_firing_limit_reached.
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
        },
        {
          ...lookup,
          phase: 'run',
          triggeredByAlarm: true,
          alarmStatus: { armed: true, firing: true, firingStartedAt: t0 },
          nowMs: t0 + 301_000,
        },
      ),
    ).toEqual({ allowed: false, code: 'siren_firing_limit_reached' });
  });

  it('classifies idempotent vs non-idempotent capability and helper actions', () => {
    expect(isHouseActionIdempotent({ kind: 'turn_off' }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_brightness', brightness: 60 }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_color_temp', colorTempK: 3000 }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_color', rgb: [255, 200, 150] }, 'light')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_cover', position: 50 }, 'cover')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_temperature', temperature: 20 }, 'climate')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_climate_mode', mode: 'heat' }, 'climate')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'set_value', value: 'eco' }, 'sensor')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'lock' }, 'lock')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'arm_home' }, 'alarm')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'arm_away' }, 'alarm')).toBe(true);

    expect(isHouseActionIdempotent({ kind: 'toggle' }, 'light')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'valve')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'turn_off' }, 'valve')).toBe(true);
    expect(isHouseActionIdempotent({ kind: 'turn_on' }, 'switch', { isSiren: true })).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'press' }, 'button')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'activate_scene' }, 'scene')).toBe(false);
    expect(isHouseActionIdempotent({ kind: 'door', command: 'unlock' }, 'lock')).toBe(false);

    expect(isHelperOperationIdempotent({ op: 'mode_on' })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'mode_toggle' })).toBe(false);
    expect(isHelperOperationIdempotent({ op: 'number_set', value: 5 })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'number_increment', by: 1 })).toBe(false);
    expect(isHelperOperationIdempotent({ op: 'timer_cancel' })).toBe(true);
    expect(isHelperOperationIdempotent({ op: 'timer_start' })).toBe(false);
  });

  it('treats unknown action kinds as non-idempotent by default and handles set_media commands', () => {
    const asCmd = (value: unknown) => value as Parameters<typeof isHouseActionIdempotent>[0];

    // Fail-closed default: unknown kinds are never replayed after a crash.
    expect(isHouseActionIdempotent(asCmd({ kind: 'unlisted_future_action' }))).toBe(false);
    expect(isHouseActionIdempotent(asCmd({ kind: 'step_volume_up' }), 'media')).toBe(false);

    // Media transport & volume: play/pause/mute/unmute/volume are idempotent; next/previous/unknown are not.
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'play' }), 'media')).toBe(true);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'pause' }), 'media')).toBe(true);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'mute' }), 'media')).toBe(true);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'unmute' }), 'media')).toBe(true);
    expect(
      isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'volume', volume: 40 }), 'media'),
    ).toBe(true);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', volume: 40 }), 'media')).toBe(true);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'next' }), 'media')).toBe(false);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'previous' }), 'media')).toBe(false);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media', command: 'play_pause' }), 'media')).toBe(false);
    expect(isHouseActionIdempotent(asCmd({ kind: 'set_media' }), 'media')).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Runner Placement
// ---------------------------------------------------------------------------------------------------------------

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
    revision: 1,
    steps: [
      { kind: 'capability', deviceId: 'hdv_ha1', capabilityId: 'hcp_ha1', command: { kind: 'turn_off' } },
    ],
  });

  const lookup = makeLookup([nativeLight, nativeMotion, bridgeLight, victronSensor, protectCam, serverDev], {
    scenes: [bridgeScene, nativeScene],
    sequences: [bridgeSeq],
  });

  it('places a program that uses Whombat’s own alarm on server', () => {
    const ownAlarm = makeCap({
      deviceId: 'hdv_own_alarm',
      capabilityId: 'hcp_own_alarm',
      engine: 'native',
      kind: 'alarm',
      deviceClass: 'door',
      ownerSetClass: true,
      seenWith: 'doors',
      actedWith: 'doors',
      meta: { ...baseMeta(), doorKind: 'alarm', isWhombatAlarm: true },
    });
    const withAlarm = makeLookup([nativeLight, ownAlarm]);
    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          triggers: [
            { kind: 'state', deviceId: 'hdv_own_alarm', capabilityId: 'hcp_own_alarm', to: 'armed_away' },
          ],
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_n1',
              capabilityId: 'hcp_n1',
              command: { kind: 'turn_off' },
              onError: 'continue',
            },
          ],
        }),
        lookup: withAlarm,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_server_device'] });
  });

  it('places all-native programs (with presence, sun, scenes, waits, notices) on house', () => {
    const program = makeProgram({
      triggers: [
        { kind: 'state', deviceId: 'hdv_n2', capabilityId: 'hcp_n2', to: 'on' },
        { kind: 'presence', event: 'first_home' },
        { kind: 'sun', event: 'sunset', offsetMinutes: -10 },
      ],
      conditions: [{ kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 }],
      steps: [
        { kind: 'scene', sceneId: 'hsc_native', onError: 'continue' },
        { kind: 'wait', seconds: 30 },
        { kind: 'notify', message: 'Welcome home.', severity: 'info' },
      ],
    });
    expect(decideHouseAutomationPlacement({ program, lookup })).toEqual({
      ok: true,
      runner: 'house',
      reasons: ['all_native'],
    });
  });

  it('places programs touching bridges, Victron, Protect, server devices, or foreign steps on server', () => {
    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          triggers: [{ kind: 'state', deviceId: 'hdv_n2', capabilityId: 'hcp_n2', to: 'on' }],
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_ha1',
              capabilityId: 'hcp_ha1',
              command: { kind: 'turn_on' },
              onError: 'continue',
            },
          ],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_bridge'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          triggers: [{ kind: 'numeric', deviceId: 'hdv_v1', capabilityId: 'hcp_v1', above: 2500 }],
          steps: [{ kind: 'notify', message: 'Exporting.', severity: 'info' }],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_victron'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          conditions: [{ kind: 'state', deviceId: 'hdv_p1', capabilityId: 'hcp_p1', is: 'on' }],
          steps: [{ kind: 'notify', message: 'Motion.', severity: 'info' }],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_protect'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          triggers: [{ kind: 'numeric', deviceId: 'hdv_d1', capabilityId: 'hcp_d1', below: 5 }],
          steps: [{ kind: 'notify', message: 'Cold.', severity: 'warning' }],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_server_device'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({ steps: [{ kind: 'scene', sceneId: 'hsc_bridge', onError: 'continue' }] }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_bridge'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          steps: [{ kind: 'sequence', sequenceId: 'hsq_bridge', onError: 'continue' }],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_bridge'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          steps: [{ kind: 'foreign', stepKind: 'post_message', payload: {}, onError: 'continue' }],
        }),
        lookup,
      }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['uses_server_feature'] });
  });

  it('places programs needing Dusty, mail, or approval on server with ok: true', () => {
    const program = makeProgram({
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_n1',
          capabilityId: 'hcp_n1',
          command: { kind: 'turn_on' },
          onError: 'continue',
        },
      ],
    });

    expect(decideHouseAutomationPlacement({ program, lookup, serverFeatures: { needsDusty: true } })).toEqual(
      { ok: true, runner: 'server', reasons: ['needs_dusty'] },
    );

    expect(decideHouseAutomationPlacement({ program, lookup, serverFeatures: { needsMail: true } })).toEqual({
      ok: true,
      runner: 'server',
      reasons: ['needs_mail'],
    });

    expect(
      decideHouseAutomationPlacement({ program, lookup, serverFeatures: { needsApproval: true } }),
    ).toEqual({ ok: true, runner: 'server', reasons: ['needs_approval'] });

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
    expect(features).toMatchObject({ needsDusty: true, needsMail: true, needsApproval: true });
  });

  it('returns ok: false only for missing targets, unknown scenes/sequences, cycles, or oversized expansion', () => {
    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_missing',
              capabilityId: 'hcp_missing',
              command: { kind: 'turn_on' },
              onError: 'continue',
            },
          ],
        }),
        lookup,
      }),
    ).toEqual({ ok: false, code: 'unknown_capability', reasons: ['unknown_capability'] });

    expect(
      decideHouseAutomationPlacement({
        program: makeProgram({ steps: [{ kind: 'scene', sceneId: 'hsc_missing', onError: 'continue' }] }),
        lookup,
      }),
    ).toEqual({ ok: false, code: 'unknown_scene', reasons: ['unknown_scene'] });
  });
});
