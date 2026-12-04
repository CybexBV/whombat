import { describe, expect, it } from 'vitest';
import type { HouseActionCommand, HouseCapabilityState } from '../../domain/house.js';
import { mixRgbWhite } from '../color.js';
import { checkHouseAutomationAllowed, isHouseActionIdempotent } from './allowlist.js';
import {
  HouseAutomationEngine,
  type HouseAutomationHost,
  type HouseAutomationNotice,
  type HouseEngineTimerHandle,
} from './engine.js';
import { evaluateHouseCondition, evaluateTimeCondition } from './evaluate.js';
import { referencedTriggerIds, usesExtendedHouseAutomationModel } from './extended.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationProgram,
  type HouseHelperDefinition,
} from './model.js';
import { renderNotifyMessage } from './notify-format.js';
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
  let nextTimerId = 1;
  const scheduled = new Map<number, { dueAt: number; fn: () => void }>();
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
    timers: {
      setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
        const id = nextTimerId++;
        scheduled.set(id, { dueAt: now + Math.max(0, ms), fn });
        return {
          cancel: () => {
            scheduled.delete(id);
          },
        };
      },
    },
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
    async advanceTimers(ms: number) {
      const target = now + ms;
      while (true) {
        let nextId: number | null = null;
        let nextDue = Number.POSITIVE_INFINITY;
        for (const [id, entry] of scheduled) {
          if (entry.dueAt <= target && entry.dueAt < nextDue) {
            nextDue = entry.dueAt;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const entry = scheduled.get(nextId);
        scheduled.delete(nextId);
        now = nextDue;
        entry?.fn();
        await engine.flush();
      }
      now = target;
      await engine.flush();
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

    const androidTv = makeCap({
      deviceId: 'hdv_atv',
      capabilityId: 'hcp_atv',
      kind: 'media',
      engine: 'homeassistant',
      meta: {
        deviceClass: null,
        unit: null,
        min: null,
        max: null,
        step: null,
        mediaSources: ['Example App'],
        haPlatform: 'androidtv',
      },
    });
    const nativeTv = makeCap({
      deviceId: 'hdv_nat',
      capabilityId: 'hcp_nat',
      kind: 'media',
      engine: 'native',
      meta: {
        deviceClass: null,
        unit: null,
        min: null,
        max: null,
        step: null,
        mediaSources: ['Example App'],
        haPlatform: 'androidtv',
      },
    });
    const atvLookup = {
      getCapability: (d: string, c: string) =>
        d === 'hdv_atv' && c === 'hcp_atv'
          ? androidTv
          : d === 'hdv_nat' && c === 'hcp_nat'
            ? nativeTv
            : undefined,
    };
    const appProgram = (deviceId: string, capabilityId: string, source: string) =>
      HouseAutomationProgram.parse({
        revision: 1,
        triggers: [{ kind: 'sun', event: 'sunset' }],
        steps: [{ kind: 'capability', deviceId, capabilityId, command: { kind: 'set_media', source } }],
      });
    expect(
      checkHouseAutomationAllowed(appProgram('hdv_atv', 'hcp_atv', 'com.example.app'), atvLookup),
    ).toEqual({ allowed: true });
    expect(
      checkHouseAutomationAllowed(appProgram('hdv_atv', 'hcp_atv', 'Unknown App'), atvLookup),
    ).toMatchObject({ allowed: false, code: 'command_not_allowed' });
    expect(
      checkHouseAutomationAllowed(appProgram('hdv_nat', 'hcp_nat', 'com.example.app'), atvLookup),
    ).toMatchObject({ allowed: false, code: 'command_not_allowed' });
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

  it('uses state words (not brightness/temperature/position) for non-sensor capabilities without an attribute', () => {
    const step = {
      kind: 'notify' as const,
      message: 'fallback',
      severity: 'alert' as const,
      parts: [
        { kind: 'text' as const, text: 'State: ' },
        { kind: 'reading' as const, deviceId: 'hdv_x', capabilityId: 'hcp_x' },
      ],
    };
    const render = (kind: HouseAutomationCapabilityInfo['kind'], state: Partial<HouseCapabilityState>) =>
      renderNotifyMessage(step, {
        getCapabilityState: () => ({ kind, state: makeState(state) }),
        getHelperState: () => undefined,
      });

    expect(render('light', { on: true, brightness: 80 })).toBe('State: on');
    expect(render('light', { on: false, brightness: 0 })).toBe('State: off');
    expect(render('climate', { hvacMode: 'heat', temperature: 19.5 })).toBe('State: heat');
    expect(render('cover', { coverState: 'open', position: 100 })).toBe('State: open');
    expect(render('switch', { on: true })).toBe('State: on');
    expect(render('sensor', { value: 21.4 })).toBe('State: 21.4');
    expect(render('energy', { powerW: 340 })).toBe('State: 340');
  });

  it('carries triggerId through held triggers, schedule ticks, sun ticks, and rebuilt holds at start', async () => {
    const startMs = Date.parse('2026-06-15T19:50:00.000Z');
    const h = createHarness(startMs);
    h.engine.setSpot({ lat: 52.37, lon: 4.9, timeZone: 'Europe/Amsterdam' });

    const door = makeCap({ deviceId: 'hdv_door', capabilityId: 'hcp_door', kind: 'binary' });
    const lamp = makeCap({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', kind: 'light' });
    h.engine.syncCapabilities([
      { info: door, state: makeState({ contactOpen: false }) },
      { info: lamp, state: makeState({ on: false }) },
    ]);

    const program = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [
        {
          kind: 'state',
          id: 'door_held',
          deviceId: 'hdv_door',
          capabilityId: 'hcp_door',
          to: 'open',
          forSeconds: 30,
        },
        { kind: 'schedule', id: 'every_5m', schedule: { kind: 'interval', everyMinutes: 5 } },
        { kind: 'sun', id: 'dusk', event: 'sunset', offsetMinutes: 0 },
      ],
      steps: [
        {
          kind: 'choose',
          options: [
            {
              conditions: [{ kind: 'trigger', ids: ['door_held'] }],
              steps: [{ kind: 'notify', message: 'held fired' }],
            },
            {
              conditions: [{ kind: 'trigger', ids: ['every_5m'] }],
              steps: [{ kind: 'notify', message: 'schedule fired' }],
            },
            {
              conditions: [{ kind: 'trigger', ids: ['dusk'] }],
              steps: [{ kind: 'notify', message: 'sun fired' }],
            },
          ],
        },
      ],
    });
    expect([...referencedTriggerIds(program)].sort()).toEqual(['door_held', 'dusk', 'every_5m']);

    h.engine.upsertAutomation({ id: 'aut_paths', enabled: true, program });
    await h.engine.start();

    // 1. Held state trigger fires after 30s with triggerId = 'door_held'.
    h.engine.onStateChange({
      deviceId: 'hdv_door',
      capabilityId: 'hcp_door',
      state: makeState({ contactOpen: true, lastChanged: new Date(startMs).toISOString() }),
    });
    await h.advanceTimers(30_000);
    expect(h.notices.map((n) => n.message)).toContain('held fired');

    // 2. Interval schedule tick fires at +5 minutes with triggerId = 'every_5m'.
    await h.advanceTimers(5 * 60_000);
    expect(h.notices.map((n) => n.message)).toContain('schedule fired');

    // 3. Sun trigger fires at sunset in Amsterdam (~20:03Z on June 15) with triggerId = 'dusk'.
    await h.advanceTimers(60 * 60_000);
    expect(h.notices.map((n) => n.message)).toContain('sun fired');

    // 4. Rebuilt hold at start preserves triggerId (both remaining hold and overdue hold).
    const rebuildNow = Date.parse('2026-06-15T12:00:00.000Z');
    const hRebuild = createHarness(rebuildNow);
    hRebuild.engine.syncCapabilities([
      {
        info: door,
        state: makeState({ contactOpen: true, lastChanged: new Date(rebuildNow - 10_000).toISOString() }),
      },
    ]);
    const holdOnly = HouseAutomationProgram.parse({
      revision: 1,
      triggers: [
        {
          kind: 'state',
          id: 'rebuilt_hold',
          deviceId: 'hdv_door',
          capabilityId: 'hcp_door',
          to: 'open',
          forSeconds: 30,
        },
      ],
      conditions: [{ kind: 'trigger', ids: ['rebuilt_hold'] }],
      steps: [{ kind: 'notify', message: 'rebuilt fired' }],
    });
    hRebuild.engine.upsertAutomation({ id: 'aut_rebuilt', enabled: true, program: holdOnly });
    await hRebuild.engine.start();
    expect(hRebuild.notices).toHaveLength(0);
    await hRebuild.advanceTimers(20_000);
    expect(hRebuild.notices.map((n) => n.message)).toEqual(['rebuilt fired']);
  });
});

describe('usesExtendedHouseAutomationModel', () => {
  const base = HouseAutomationProgram.parse({
    revision: 1,
    triggers: [{ kind: 'sun', event: 'sunset' }],
    steps: [{ kind: 'capability', deviceId: 'hdv_1', capabilityId: 'hcp_1', command: { kind: 'turn_on' } }],
  });

  it('distinguishes plain minor-60 programs from extended minor-69 programs', () => {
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
