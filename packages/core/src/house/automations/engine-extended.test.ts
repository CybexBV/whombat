import { describe, expect, it } from 'vitest';
import type { HouseActionCommand, HouseCapabilityState } from '../../domain/house.js';
import { mixRgbWhite } from '../color.js';
import { checkHouseAutomationAllowed, isHouseActionIdempotent } from './allowlist.js';
import { HouseAutomationEngine, type HouseAutomationHost, type HouseAutomationNotice } from './engine.js';
import { evaluateHouseCondition, evaluateTimeCondition } from './evaluate.js';
import { usesExtendedHouseAutomationModel } from './extended.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationProgram,
  type HouseHelperDefinition,
} from './model.js';
import { decideHouseAutomationPlacement } from './placement.js';

function makeCap(
  overrides: Partial<HouseAutomationCapabilityInfo> & {
    deviceId: string;
    capabilityId: string;
    kind: HouseAutomationCapabilityInfo['kind'];
  },
): HouseAutomationCapabilityInfo {
  return {
    deviceName: 'Example device',
    capabilityName: 'Example capability',
    roomName: 'Hall',
    engine: 'native',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    seenWith: 'see',
    actedWith: 'use',
    readOnly: false,
    placement: 'room',
    meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
    ...overrides,
  };
}

function makeState(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: '2026-12-01T12:00:00.000Z', ...overrides };
}

function createHarness(initialNow = Date.parse('2026-12-15T12:00:00.000Z')) {
  let now = initialNow;
  const actions: Array<{ deviceId: string; capabilityId: string; command: HouseActionCommand }> = [];
  const notices: HouseAutomationNotice[] = [];
  const host: HouseAutomationHost = {
    async executeCapabilityAction(req) {
      actions.push({ deviceId: req.deviceId, capabilityId: req.capabilityId, command: req.command });
      return { outcome: 'done' };
    },
    emitNotice(notice) {
      notices.push(notice);
    },
  };
  const engine = new HouseAutomationEngine({
    host,
    clock: { now: () => now },
    timers: { setTimeout: () => ({ cancel() {} }) },
  });
  return {
    engine,
    actions,
    notices,
    setNow: (ms: number) => {
      now = ms;
    },
    advance: (ms: number) => {
      now += ms;
      engine.tick();
    },
  };
}

describe('mixRgbWhite', () => {
  it('leaves colour untouched at white=0 and mixes luminance-preserving white otherwise', () => {
    expect(mixRgbWhite([255, 0, 0], 0)).toEqual([255, 0, 0]);
    expect(mixRgbWhite([0, 0, 0], 200)).toEqual([200, 200, 200]);
    expect(mixRgbWhite([255, 0, 0], 255)).toEqual([255, 128, 128]);
    expect(mixRgbWhite([255, 120, 40], 100)).toEqual([255, 158, 101]);
  });
});

describe('months on HouseTimeCondition', () => {
  it('matches only the configured calendar months and handles overnight month boundaries', () => {
    const winter = { kind: 'time' as const, months: [11, 12, 1, 2], timeZone: 'UTC' };
    expect(evaluateTimeCondition(winter, Date.parse('2026-12-10T10:00:00.000Z'))).toBe(true);
    expect(evaluateTimeCondition(winter, Date.parse('2026-06-10T10:00:00.000Z'))).toBe(false);

    // Overnight 22:00–07:00 restricted to December still covers 01:00 on Jan 1 (early-morning tail of Dec 31).
    const decNights = {
      kind: 'time' as const,
      after: '22:00',
      before: '07:00',
      months: [12],
      timeZone: 'UTC',
    };
    expect(evaluateTimeCondition(decNights, Date.parse('2027-01-01T01:00:00.000Z'))).toBe(true);
    expect(evaluateTimeCondition(decNights, Date.parse('2027-01-01T23:00:00.000Z'))).toBe(false);
  });
});

describe('trigger id and trigger condition in the engine', () => {
  it('routes a choose step according to which named trigger fired the run', async () => {
    const h = createHarness();
    const sensorA = makeCap({ deviceId: 'hdv_a', capabilityId: 'hcp_a', kind: 'binary', readOnly: true });
    const sensorB = makeCap({ deviceId: 'hdv_b', capabilityId: 'hcp_b', kind: 'binary', readOnly: true });
    const strip = makeCap({
      deviceId: 'hdv_strip',
      capabilityId: 'hcp_strip',
      kind: 'light',
      meta: {
        deviceClass: null,
        unit: null,
        min: null,
        max: null,
        step: null,
        supportsColor: true,
        supportsWhite: true,
      },
    });
    h.engine.syncCapabilities([
      { info: sensorA, state: makeState({ on: false }) },
      { info: sensorB, state: makeState({ on: false }) },
      { info: strip, state: makeState({ on: false }) },
    ]);

    const program = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [
        { kind: 'state', id: 'motion_a', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'on' },
        { kind: 'state', id: 'motion_b', deviceId: 'hdv_b', capabilityId: 'hcp_b', to: 'on' },
      ],
      steps: [
        {
          kind: 'choose',
          options: [
            {
              conditions: [{ kind: 'trigger', ids: ['motion_a'] }],
              steps: [
                {
                  kind: 'capability',
                  deviceId: 'hdv_strip',
                  capabilityId: 'hcp_strip',
                  command: { kind: 'turn_on', rgb: [255, 100, 0], white: 180 },
                },
              ],
            },
            {
              conditions: [{ kind: 'trigger', ids: ['motion_b'] }],
              steps: [
                {
                  kind: 'capability',
                  deviceId: 'hdv_strip',
                  capabilityId: 'hcp_strip',
                  command: { kind: 'turn_off' },
                },
              ],
            },
          ],
        },
      ],
    });

    h.engine.upsertAutomation({ id: 'aut_trig', enabled: true, program });
    await h.engine.start();

    h.engine.onStateChange({ deviceId: 'hdv_a', capabilityId: 'hcp_a', state: makeState({ on: true }) });
    await h.engine.flush();
    expect(h.actions).toEqual([
      {
        deviceId: 'hdv_strip',
        capabilityId: 'hcp_strip',
        command: { kind: 'turn_on', rgb: [255, 100, 0], white: 180 },
      },
    ]);

    h.engine.onStateChange({ deviceId: 'hdv_b', capabilityId: 'hcp_b', state: makeState({ on: true }) });
    await h.engine.flush();
    expect(h.actions[1]).toEqual({
      deviceId: 'hdv_strip',
      capabilityId: 'hcp_strip',
      command: { kind: 'turn_off' },
    });

    // Manual start has no trigger id, so neither trigger branch matches.
    const countBefore = h.actions.length;
    h.engine.triggerAutomation('aut_trig');
    await h.engine.flush();
    expect(h.actions.length).toBe(countBefore);
  });

  it('evaluates trigger condition false when triggerId is absent', () => {
    expect(
      evaluateHouseCondition(
        { kind: 'trigger', ids: ['evening'] },
        {
          nowMs: 0,
          spot: null,
          presence: new Map(),
          getCapabilityState: () => undefined,
          getHelperState: () => undefined,
          triggerId: null,
        },
      ),
    ).toBe(false);
  });
});

describe('media actions and allowlist', () => {
  const speaker = makeCap({
    deviceId: 'hdv_tv',
    capabilityId: 'hcp_tv',
    kind: 'media',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      mediaSources: ['HDMI 1', 'Radio'],
    },
  });
  const lookup = {
    getCapability: (d: string, c: string) => (d === 'hdv_tv' && c === 'hcp_tv' ? speaker : undefined),
  };

  it('allows set_media controls and known sources, and refuses unknown sources', () => {
    const okProgram = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', source: 'HDMI 1' },
        },
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', volume: 30 },
        },
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', command: 'pause' },
        },
      ],
    });
    expect(checkHouseAutomationAllowed(okProgram, lookup)).toEqual({ allowed: true });
    expect(isHouseActionIdempotent({ kind: 'set_media', source: 'HDMI 1' }, 'media')).toBe(true);

    const badSource = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', source: 'HDMI 9' },
        },
      ],
    });
    expect(checkHouseAutomationAllowed(badSource, lookup)).toMatchObject({
      allowed: false,
      code: 'command_not_allowed',
    });
  });

  it('runs set_media commands through the engine', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([{ info: speaker, state: makeState({ mediaState: 'playing' }) }]);
    const program = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', source: 'Radio' },
        },
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', volume: 35 },
        },
        {
          kind: 'capability',
          deviceId: 'hdv_tv',
          capabilityId: 'hcp_tv',
          command: { kind: 'set_media', command: 'mute' },
        },
      ],
    });
    h.engine.upsertAutomation({ id: 'aut_media', enabled: true, program });
    await h.engine.start();
    h.engine.triggerAutomation('aut_media', { skipConditions: true });
    await h.engine.flush();
    expect(h.actions.map((a) => a.command)).toEqual([
      { kind: 'set_media', source: 'Radio' },
      { kind: 'set_media', volume: 35 },
      { kind: 'set_media', command: 'mute' },
    ]);
  });
});

describe('notify with live reading parts', () => {
  it('renders sensor values, attributes, rounding, int truncation, helper values, and unavailable fallback', async () => {
    const h = createHarness();
    const sensor = makeCap({
      deviceId: 'hdv_boiler',
      capabilityId: 'hcp_temp',
      kind: 'sensor',
      readOnly: true,
    });
    const climate = makeCap({
      deviceId: 'hdv_heat',
      capabilityId: 'hcp_heat',
      kind: 'climate',
    });
    const helper: HouseHelperDefinition = {
      kind: 'number',
      id: 'hhp_limit',
      name: 'Limit',
      min: 0,
      max: 100,
      initial: 22.8,
    };
    h.engine.syncCapabilities([
      { info: sensor, state: makeState({ temperature: 63.456 }) },
      { info: climate, state: makeState({ temperature: 19.8, targetTemp: 21.5 }) },
    ]);
    h.engine.syncHelpers([helper]);

    const program = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [{ kind: 'sun', event: 'sunset' }],
      steps: [
        {
          kind: 'notify',
          title: 'Boiler check',
          message: 'Boiler [Boiler]°C, target [Thermostat]°C, limit [Limit]',
          parts: [
            { kind: 'text', text: 'Boiler ' },
            { kind: 'reading', deviceId: 'hdv_boiler', capabilityId: 'hcp_temp', round: 1 },
            { kind: 'text', text: '°C, target ' },
            {
              kind: 'reading',
              deviceId: 'hdv_heat',
              capabilityId: 'hcp_heat',
              attribute: 'targetTemp',
              asInt: true,
            },
            { kind: 'text', text: '°C, limit ' },
            { kind: 'reading_helper', helperId: 'hhp_limit', round: 0 },
          ],
        },
      ],
    });

    // Read-only sensors are allowed in notify readings, and placement follows their engine.
    expect(
      checkHouseAutomationAllowed(program, {
        getCapability: (d, c) =>
          d === 'hdv_boiler' && c === 'hcp_temp'
            ? sensor
            : d === 'hdv_heat' && c === 'hcp_heat'
              ? climate
              : undefined,
        getHelper: (id) => (id === 'hhp_limit' ? helper : undefined),
      }),
    ).toEqual({ allowed: true });

    const bridgedSensor = { ...sensor, engine: 'homeassistant' as const };
    expect(
      decideHouseAutomationPlacement({
        program,
        lookup: {
          getCapability: (d, c) =>
            d === 'hdv_boiler' && c === 'hcp_temp'
              ? bridgedSensor
              : d === 'hdv_heat' && c === 'hcp_heat'
                ? climate
                : undefined,
        },
      }),
    ).toMatchObject({ ok: true, runner: 'server', reasons: ['uses_bridge'] });

    h.engine.upsertAutomation({ id: 'aut_alert', enabled: true, program });
    await h.engine.start();
    h.engine.triggerAutomation('aut_alert', { skipConditions: true });
    await h.engine.flush();
    expect(h.notices[0]?.message).toBe('Boiler 63.5°C, target 21°C, limit 23');

    // Unavailable sensor renders cleanly as 'unavailable'.
    h.engine.onStateChange({
      deviceId: 'hdv_boiler',
      capabilityId: 'hcp_temp',
      state: makeState({ available: false, temperature: null }),
    });
    h.engine.triggerAutomation('aut_alert', { skipConditions: true });
    await h.engine.flush();
    expect(h.notices[1]?.message).toBe('Boiler unavailable°C, target 21°C, limit 23');
  });
});

describe('usesExtendedHouseAutomationModel', () => {
  const base = HouseAutomationProgram.parse({
    revision: 1,
    triggers: [{ kind: 'sun', event: 'sunset' }],
    steps: [{ kind: 'capability', deviceId: 'hdv_1', capabilityId: 'hcp_1', command: { kind: 'turn_on' } }],
  });

  it('distinguishes plain minor-60 programs from extended minor-62 programs', () => {
    expect(usesExtendedHouseAutomationModel(base)).toBe(false);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          triggers: [{ kind: 'sun', id: 'dusk', event: 'sunset' }],
        }),
      ),
    ).toBe(true);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          conditions: [{ kind: 'trigger', ids: ['dusk'] }],
        }),
      ),
    ).toBe(true);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          conditions: [{ kind: 'time', months: [1, 2] }],
        }),
      ),
    ).toBe(true);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_1',
              capabilityId: 'hcp_1',
              command: { kind: 'set_color', rgb: [255, 0, 0], white: 120 },
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          steps: [
            {
              kind: 'capability',
              deviceId: 'hdv_1',
              capabilityId: 'hcp_1',
              command: { kind: 'set_media', source: 'HDMI 1' },
            },
          ],
        }),
      ),
    ).toBe(true);
    expect(
      usesExtendedHouseAutomationModel(
        HouseAutomationProgram.parse({
          ...base,
          steps: [
            {
              kind: 'notify',
              message: 'Temp [T]',
              parts: [
                { kind: 'text', text: 'Temp ' },
                { kind: 'reading', deviceId: 'hdv_1', capabilityId: 'hcp_1' },
              ],
            },
          ],
        }),
      ),
    ).toBe(true);
  });
});
