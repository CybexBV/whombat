import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import type { HouseActionCommand, HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import {
  type HouseAutomationActionContext,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationEngineOptions,
  type HouseAutomationExecuteResult,
  type HouseAutomationNotice,
  type HouseAutomationRunEvent,
  type HouseDeadlineClearReason,
  type HouseEngineClock,
  type HouseEngineTimerHandle,
  type HouseEngineTimers,
  type HouseForeignStepRequest,
  type HouseForeignStepResult,
} from './engine.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  type HouseAutomationProgram,
  type HouseAutomationSpot,
  type HouseHelperDefinition,
  type HouseHelperState,
  HouseSequenceDefinition,
} from './model.js';

// ---------------------------------------------------------------------------------------------------------------
// Deterministic Fake Clock & Harness
// ---------------------------------------------------------------------------------------------------------------

class FakeClockAndTimers implements HouseEngineClock, HouseEngineTimers {
  private currentMs: number;
  private nextTimerId = 1;
  private readonly scheduled = new Map<number, { dueAt: number; fn: () => void }>();

  constructor(startIso: string) {
    this.currentMs = Date.parse(startIso);
  }

  now(): number {
    return this.currentMs;
  }

  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle {
    const id = this.nextTimerId++;
    this.scheduled.set(id, { dueAt: this.currentMs + Math.max(0, ms), fn });
    return {
      cancel: () => {
        this.scheduled.delete(id);
      },
    };
  }

  async advance(ms: number, flushFn?: () => Promise<void>): Promise<void> {
    const target = this.currentMs + ms;
    while (true) {
      let nextId: number | null = null;
      let nextDue = Number.POSITIVE_INFINITY;
      for (const [id, entry] of this.scheduled) {
        if (entry.dueAt <= target && entry.dueAt < nextDue) {
          nextDue = entry.dueAt;
          nextId = id;
        }
      }
      if (nextId === null) break;
      const entry = this.scheduled.get(nextId);
      this.scheduled.delete(nextId);
      this.currentMs = nextDue;
      entry?.fn();
      if (flushFn) await flushFn();
    }
    this.currentMs = target;
    if (flushFn) await flushFn();
  }

  jumpTo(targetIso: string): void {
    this.currentMs = Date.parse(targetIso);
  }
}

function meta(overrides: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta {
  return { deviceClass: null, unit: null, min: null, max: null, step: null, ...overrides };
}

function cap(overrides: Partial<HouseAutomationCapabilityInfo>): HouseAutomationCapabilityInfo {
  return {
    deviceId: 'hdv_light',
    capabilityId: 'hcp_light',
    deviceName: 'Hall light',
    capabilityName: 'Light',
    roomName: 'Hall',
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    kind: 'light',
    seenWith: 'see',
    actedWith: 'use',
    meta: meta(),
    ...overrides,
  };
}

function stateOf(overrides: Partial<HouseCapabilityState> = {}): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: null, ...overrides };
}

type ProgramInput = Omit<z.input<typeof HouseAutomationProgram>, 'revision'> & { revision?: number };

function makeEntry(id: string, program: ProgramInput, enabled = true): HouseAutomationEntry {
  return HouseAutomationEntry.parse({
    id,
    enabled,
    program: { revision: 1, ...program },
  });
}

interface RecordedCall {
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
  context: HouseAutomationActionContext;
}

function createHarness(
  startIso = '2026-06-21T10:00:00Z',
  opts: {
    withForeignHandler?: boolean;
    engineOpts?: Partial<HouseAutomationEngineOptions>;
  } = {},
) {
  const clock = new FakeClockAndTimers(startIso);
  const calls: RecordedCall[] = [];
  const foreignCalls: HouseForeignStepRequest[] = [];
  const notices: HouseAutomationNotice[] = [];
  const deadlinesSet: HouseAutomationDeadline[] = [];
  const deadlinesCleared: Array<{ id: string; reason: HouseDeadlineClearReason }> = [];
  const helperChanges: Array<{ helperId: string; state: HouseHelperState; changedAt: number }> = [];
  const anchorUpdates: Array<{ key: string; anchor: number }> = [];
  const events: HouseAutomationRunEvent[] = [];

  let executeHandler: (req: RecordedCall) => Promise<HouseAutomationExecuteResult> = async () => ({
    outcome: 'done',
  });
  let foreignHandler: (req: HouseForeignStepRequest) => Promise<HouseForeignStepResult> = async () => ({
    outcome: 'done',
  });

  const engine = new HouseAutomationEngine({
    clock,
    timers: clock,
    ...opts.engineOpts,
    host: {
      executeCapabilityAction: async (req) => {
        calls.push(req);
        return executeHandler(req);
      },
      emitNotice: (n) => {
        notices.push(n);
      },
      ...(opts.withForeignHandler
        ? {
            runForeignStep: async (req: HouseForeignStepRequest) => {
              foreignCalls.push(req);
              return foreignHandler(req);
            },
          }
        : {}),
      onDeadlineSet: (dl) => {
        deadlinesSet.push(dl);
      },
      onDeadlineCleared: (id, reason) => {
        deadlinesCleared.push({ id, reason });
      },
      onHelperChanged: (helperId, st, changedAt) => {
        helperChanges.push({ helperId, state: st, changedAt });
      },
      onScheduleAnchorSet: (key, anchor) => {
        anchorUpdates.push({ key, anchor });
      },
      onRunEvent: (ev) => {
        events.push(ev);
      },
    },
  });

  return {
    clock,
    engine,
    calls,
    foreignCalls,
    notices,
    deadlinesSet,
    deadlinesCleared,
    helperChanges,
    anchorUpdates,
    events,
    setExecuteHandler(fn: (req: RecordedCall) => Promise<HouseAutomationExecuteResult>) {
      executeHandler = fn;
    },
    setForeignHandler(fn: (req: HouseForeignStepRequest) => Promise<HouseForeignStepResult>) {
      foreignHandler = fn;
    },
  };
}

const OAKRIDGE: HouseAutomationSpot = { lat: 52.0, lon: 5.0, timeZone: 'Europe/Amsterdam' };

// ---------------------------------------------------------------------------------------------------------------
// Triggers & Conditions
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: triggers and conditions', () => {
  it('fires an immediate state trigger with from/to matching', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_motion',
          capabilityId: 'hcp_motion',
          kind: 'binary',
          readOnly: true,
          actedWith: 'none',
        }),
        state: stateOf({ on: false, lastChanged: '2026-06-21T09:50:00Z' }),
      },
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_on', {
        triggers: [
          { kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', from: 'off', to: 'on' },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:00:00Z' }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_on' });
  });

  it('holds a state trigger for forSeconds and cancels on flap or unseen lastChanged reset', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_motion',
          capabilityId: 'hcp_motion',
          kind: 'binary',
          readOnly: true,
          actedWith: 'none',
        }),
        state: stateOf({ on: true, lastChanged: '2026-06-21T09:59:00Z' }),
      },
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: true }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_hold', {
        triggers: [
          { kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', to: 'off', forSeconds: 60 },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_off' },
          },
        ],
      }),
    ]);

    await h.engine.start();

    // Start 60s hold, flap back at 30s -> cancelled.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:00:00Z' }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:00:30Z' }),
    });
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(0);

    // Unseen flap: state re-reported as off with newer lastChanged -> does NOT fire.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:01:10Z' }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:01:35Z' }),
    });
    await h.clock.advance(35_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(0);

    // Genuine uninterrupted 60s hold fires once.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:02:15Z' }),
    });
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:02:20Z' }),
    });
    await h.clock.advance(60_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);
  });

  it('ignores unavailable -> X state transitions unless from explicitly says unavailable', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_door',
          capabilityId: 'hcp_door',
          kind: 'binary',
          readOnly: true,
          actedWith: 'none',
        }),
        state: stateOf({ available: false }),
      },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_default', {
        triggers: [{ kind: 'state', deviceId: 'hdv_door', capabilityId: 'hcp_door', to: 'open' }],
        steps: [{ kind: 'notify', message: 'Default open.', severity: 'info' }],
      }),
      makeEntry('aut_explicit_unavail', {
        triggers: [
          {
            kind: 'state',
            deviceId: 'hdv_door',
            capabilityId: 'hcp_door',
            from: 'unavailable',
            to: 'open',
          },
        ],
        steps: [{ kind: 'notify', message: 'Recovered open.', severity: 'info' }],
      }),
      makeEntry('aut_went_offline', {
        triggers: [{ kind: 'state', deviceId: 'hdv_door', capabilityId: 'hcp_door', to: 'unavailable' }],
        steps: [{ kind: 'notify', message: 'Went offline.', severity: 'warning' }],
      }),
    ]);

    await h.engine.start();

    // Recovering unavailable -> open fires ONLY the trigger that explicitly specifies from: 'unavailable'.
    h.engine.onStateChange({
      deviceId: 'hdv_door',
      capabilityId: 'hcp_door',
      state: stateOf({ available: true, contactOpen: true }),
    });
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Recovered open.']);

    // Going open -> unavailable still fires to: 'unavailable'.
    h.engine.onStateChange({
      deviceId: 'hdv_door',
      capabilityId: 'hcp_door',
      state: stateOf({ available: false }),
    });
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Recovered open.', 'Went offline.']);
  });

  it('ignores capability events older than two minutes while firing fresh ones', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_btn', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press' }],
        steps: [{ kind: 'notify', message: 'Pressed.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    // 121 seconds old -> ignored.
    h.engine.onEvent({
      deviceId: 'hdv_btn',
      capabilityId: 'hcp_btn',
      eventKind: 'press',
      at: h.clock.now() - 121_000,
    });
    await h.engine.flush();
    expect(h.notices).toHaveLength(0);

    // 60 seconds old -> accepted.
    h.engine.onEvent({
      deviceId: 'hdv_btn',
      capabilityId: 'hcp_btn',
      eventKind: 'press',
      at: h.clock.now() - 60_000,
    });
    await h.engine.flush();
    expect(h.notices).toHaveLength(1);
  });

  it('starts at most one run when a single change matches two triggers of the same automation', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncPresence({ prn_sam: 'away' });
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_dup_pres', {
        triggers: [
          { kind: 'presence', event: 'arrives', personId: 'prn_sam' },
          { kind: 'presence', event: 'first_home' },
        ],
        steps: [{ kind: 'notify', message: 'Welcome.', severity: 'info' }],
      }),
      makeEntry('aut_dup_state', {
        triggers: [
          { kind: 'state', deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', to: 'on' },
          { kind: 'state', deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', from: 'off', to: 'on' },
        ],
        steps: [{ kind: 'notify', message: 'Lamp on.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    h.engine.onPresenceChange('prn_sam', 'home');
    h.engine.onStateChange({ deviceId: 'hdv_lamp', capabilityId: 'hcp_lamp', state: stateOf({ on: true }) });
    await h.engine.flush();

    expect(h.notices.filter((n) => n.automationId === 'aut_dup_pres')).toHaveLength(1);
    expect(h.notices.filter((n) => n.automationId === 'aut_dup_state')).toHaveLength(1);
  });

  it('fires numeric crossing triggers once per crossing and supports held numeric crossings', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_temp',
          capabilityId: 'hcp_temp',
          kind: 'sensor',
          readOnly: true,
          actedWith: 'none',
        }),
        state: stateOf({ temperature: 20 }),
      },
      {
        info: cap({ deviceId: 'hdv_fan', capabilityId: 'hcp_fan', kind: 'fan' }),
        state: stateOf({ on: false }),
      },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_hot', {
        triggers: [
          { kind: 'numeric', deviceId: 'hdv_temp', capabilityId: 'hcp_temp', above: 24, forSeconds: 30 },
        ],
        steps: [
          { kind: 'capability', deviceId: 'hdv_fan', capabilityId: 'hcp_fan', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    await h.engine.start();

    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 25 }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    // Staying above 24 does not re-fire.
    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 26 }),
    });
    await h.clock.advance(60_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    // Crossing back below then above 24 fires again after 30s.
    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 23 }),
    });
    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 25 }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2);
  });

  it('fires presence triggers conservatively and never triggers on unknown transitions', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncPresence({ prn_sam: 'away', prn_anna: 'away', prn_mara: 'unknown' });
    h.engine.syncAutomations([
      makeEntry('aut_sam_in', {
        triggers: [{ kind: 'presence', event: 'arrives', personId: 'prn_sam' }],
        steps: [{ kind: 'notify', message: 'Sam home.', severity: 'info' }],
      }),
      makeEntry('aut_first', {
        triggers: [{ kind: 'presence', event: 'first_home' }],
        steps: [{ kind: 'notify', message: 'First home.', severity: 'info' }],
      }),
      makeEntry('aut_any_leaves', {
        triggers: [{ kind: 'presence', event: 'leaves' }],
        steps: [{ kind: 'notify', message: 'Someone left.', severity: 'info' }],
      }),
      makeEntry('aut_all_away', {
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        steps: [{ kind: 'notify', message: 'House empty.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    h.engine.onPresenceChange('prn_mara', 'home');
    await h.engine.flush();
    expect(h.notices).toHaveLength(0);

    h.engine.onPresenceChange('prn_mara', 'away');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Someone left.', 'House empty.']);

    h.notices.length = 0;
    h.engine.onPresenceChange('prn_sam', 'home');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Sam home.', 'First home.']);

    h.notices.length = 0;
    h.engine.onPresenceChange('prn_anna', 'home');
    h.engine.onPresenceChange('prn_sam', 'unknown');
    h.engine.onPresenceChange('prn_anna', 'away');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Someone left.']);
  });

  it('evaluates state, presence, overnight weekday time, sun, and helper conditions together', async () => {
    const h = createHarness('2026-06-19T23:30:00Z');
    h.engine.setSpot(OAKRIDGE);
    h.engine.syncCapabilities([
      {
        info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }),
        state: stateOf({ on: false, lastChanged: '2026-06-19T23:00:00Z' }),
      },
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncPresence({ prn_sam: 'home' });
    h.engine.syncHelpers([
      { kind: 'mode', id: 'hhp_guest', name: 'Guest mode', initial: false },
      { kind: 'number', id: 'hhp_level', name: 'Level', min: 0, max: 100, initial: 40 },
      { kind: 'timer', id: 'hhp_t', name: 'Timer', defaultDurationSeconds: 60 },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_cond', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        conditions: [
          { kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', is: 'off', forSeconds: 600 },
          { kind: 'presence', match: 'person_home', personId: 'prn_sam' },
          { kind: 'time', after: '22:00', before: '07:00', days: [1, 2, 3, 4, 5] },
          { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
          { kind: 'helper', helperId: 'hhp_guest', check: 'mode', is: false },
          { kind: 'helper', helperId: 'hhp_level', check: 'number', above: 20, below: 80 },
          { kind: 'helper', helperId: 'hhp_t', check: 'timer', status: 'idle' },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    await h.engine.applyHelperOperation('hhp_guest', { op: 'mode_on' });
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Schedules, DST & Interval Anchors
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: schedules, DST, and interval anchors', () => {
  it('fires sun triggers with offset and local cron triggers at expected times', async () => {
    const h = createHarness('2026-12-21T15:00:00Z');
    h.engine.setSpot(OAKRIDGE);
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_sunset', {
        triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -10 }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
      makeEntry('aut_cron', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '15 16 * * *' } }],
        steps: [{ kind: 'notify', message: 'Quarter past four.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();
    await h.clock.advance(30 * 60_000, () => h.engine.flush());
    expect(h.notices.map((n) => n.message)).toEqual(['Quarter past four.']);
    expect(h.calls).toHaveLength(1);
  });

  it('handles Europe/Amsterdam spring-forward DST with shift vs skip policies', async () => {
    // 2026-03-29: Europe/Amsterdam jumps from 02:00 CET (01:00Z) to 03:00 CEST; 02:30 local does not exist.
    const h = createHarness('2026-03-29T00:00:00Z');
    h.engine.syncAutomations([
      makeEntry('aut_shift', {
        triggers: [
          {
            kind: 'schedule',
            schedule: { kind: 'cron', expr: '30 2 * * *' },
            timeZone: 'Europe/Amsterdam',
            dst: { skipped: 'shift', repeated: 'once' },
          },
        ],
        steps: [{ kind: 'notify', message: 'shifted', severity: 'info' }],
      }),
      makeEntry('aut_skip', {
        triggers: [
          {
            kind: 'schedule',
            schedule: { kind: 'cron', expr: '30 2 * * *' },
            timeZone: 'Europe/Amsterdam',
            dst: { skipped: 'skip', repeated: 'once' },
          },
        ],
        steps: [{ kind: 'notify', message: 'skipped', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    // Advance 2 hours (to 02:00Z = 04:00 CEST): shifted lands at 01:30Z (03:30 CEST); skipped does NOT fire today.
    await h.clock.advance(2 * 3_600_000, () => h.engine.flush());
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatchObject({
      automationId: 'aut_shift',
      occurredAt: Date.parse('2026-03-29T01:30:00Z'),
    });

    // Advance to next day 02:30 CEST (2026-03-30T00:30:00Z): both fire on Monday.
    await h.clock.advance(23 * 3_600_000, () => h.engine.flush());
    expect(h.notices.filter((n) => n.automationId === 'aut_skip')).toHaveLength(1);
    expect(h.notices.find((n) => n.automationId === 'aut_skip')?.occurredAt).toBe(
      Date.parse('2026-03-30T00:30:00Z'),
    );
  });

  it('handles Europe/Amsterdam fall-back DST with once vs twice policies', async () => {
    // 2026-10-25: 02:30 occurs twice in Europe/Amsterdam: 00:30Z (CEST) and 01:30Z (CET).
    const h = createHarness('2026-10-25T00:00:00Z');
    h.engine.syncAutomations([
      makeEntry('aut_once', {
        triggers: [
          {
            kind: 'schedule',
            schedule: { kind: 'cron', expr: '30 2 * * *' },
            timeZone: 'Europe/Amsterdam',
            dst: { skipped: 'shift', repeated: 'once' },
          },
        ],
        steps: [{ kind: 'notify', message: 'once', severity: 'info' }],
      }),
      makeEntry('aut_twice', {
        triggers: [
          {
            kind: 'schedule',
            schedule: { kind: 'cron', expr: '30 2 * * *' },
            timeZone: 'Europe/Amsterdam',
            dst: { skipped: 'shift', repeated: 'twice' },
          },
        ],
        steps: [{ kind: 'notify', message: 'twice', severity: 'info' }],
      }),
    ]);

    await h.engine.start();
    await h.clock.advance(3 * 3_600_000, () => h.engine.flush());

    expect(h.notices.filter((n) => n.automationId === 'aut_once').map((n) => n.occurredAt)).toEqual([
      Date.parse('2026-10-25T00:30:00Z'),
    ]);
    expect(h.notices.filter((n) => n.automationId === 'aut_twice').map((n) => n.occurredAt)).toEqual([
      Date.parse('2026-10-25T00:30:00Z'),
      Date.parse('2026-10-25T01:30:00Z'),
    ]);
  });

  it('does not drift an interval schedule across identical periodic syncs (P4 repro) or restarts', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    const entry = makeEntry('aut_int', {
      triggers: [
        { kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 60 }, timeZone: 'Europe/Amsterdam' },
      ],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_on' },
        },
      ],
    });
    h.engine.syncAutomations([entry]);

    await h.engine.start();
    expect(h.anchorUpdates).toEqual([{ key: 'aut_int:0', anchor: Date.parse('2026-06-21T10:00:00Z') }]);

    // Re-syncing identical entry every 45 min for 4.5 hours must still fire 4 times (11:00, 12:00, 13:00, 14:00).
    for (let i = 0; i < 6; i++) {
      await h.clock.advance(45 * 60_000, () => h.engine.flush());
      h.engine.syncAutomations([entry]);
    }
    expect(h.calls).toHaveLength(4);

    // Persisted anchor also survives a restart at 14:40 -> fires on schedule at 15:00 (not 15:40).
    const savedAnchors = h.engine.snapshotScheduleAnchors();
    const h2 = createHarness('2026-06-21T14:40:00Z');
    h2.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    h2.engine.syncAutomations([entry]);
    await h2.engine.start({ scheduleAnchors: savedAnchors });

    expect(h2.engine.nextWakeAt()).toBe(Date.parse('2026-06-21T15:00:00Z'));
    await h2.clock.advance(20 * 60_000, () => h2.engine.flush());
    expect(h2.calls).toHaveLength(1);
  });

  it('skips missed schedules after downtime or clock jumps instead of running them late', async () => {
    const h = createHarness('2026-06-21T07:30:00Z');
    h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_morning', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 7 * * *' }, timeZone: 'UTC' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);

    const startup = await h.engine.start({ lastActiveAt: Date.parse('2026-06-21T06:50:00Z') });
    expect(startup.missedSchedules).toEqual([
      { automationId: 'aut_morning', triggerIndex: 0, dueAt: Date.parse('2026-06-21T07:00:00Z') },
    ]);
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.engine.nextWakeAt()).toBe(Date.parse('2026-06-22T07:00:00Z'));

    h.clock.jumpTo('2026-06-22T07:15:00Z');
    h.engine.tick();
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);

    h.clock.jumpTo('2026-06-23T07:00:00Z');
    h.engine.tick();
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Modes, Sequences, Rate Limits, Self-Changes, Revisions, Foreign Steps & Helper LWW Sync
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: modes, limits, revisions, foreign steps, and helper sync', () => {
  it('restarts on re-trigger in restart mode without cancelling waits on false conditions', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({}), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncHelpers([{ kind: 'mode', id: 'hhp_allow', name: 'Allow', initial: true }]);
    h.engine.syncAutomations([
      makeEntry('aut_restart', {
        mode: 'restart',
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        conditions: [{ kind: 'helper', helperId: 'hhp_allow', check: 'mode', is: true }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
          { kind: 'wait', seconds: 60 },
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_off' },
          },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    await h.clock.advance(40_000, () => h.engine.flush());
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(2);

    await h.clock.advance(20_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2);

    await h.engine.applyHelperOperation('hhp_allow', { op: 'mode_off' });
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]?.command).toEqual({ kind: 'turn_off' });
  });

  it('ignores overlapping triggers in ignore mode', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_ignore', {
        mode: 'ignore',
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        steps: [
          { kind: 'notify', message: 'Started.', severity: 'info' },
          { kind: 'wait', seconds: 60 },
          { kind: 'notify', message: 'Finished.', severity: 'info' },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    await h.clock.advance(20_000, () => h.engine.flush());
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    await h.clock.advance(40_000, () => h.engine.flush());

    expect(h.events.some((e) => e.kind === 'run_ignored' && e.automationId === 'aut_ignore')).toBe(true);
    expect(h.notices.map((n) => n.message)).toEqual(['Started.', 'Finished.']);
  });

  it('enforces both the 10-runs-per-10s burst cap and the hourly cap, clearing history on removal', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    const entry = makeEntry('aut_burst', {
      maxRunsPerHour: 15,
      triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
      steps: [{ kind: 'notify', message: 'Ping.', severity: 'info' }],
    });
    h.engine.syncAutomations([entry]);

    await h.engine.start();

    // 11 rapid triggers in 1 second: 10 run, 11th hits the burst cap!
    for (let i = 0; i < 11; i++) {
      h.engine.onEvent({
        deviceId: 'hdv_btn',
        capabilityId: 'hcp_btn',
        eventKind: 'press',
        at: h.clock.now(),
      });
    }
    await h.engine.flush();
    expect(h.notices).toHaveLength(10);
    expect(h.events.some((e) => e.kind === 'rate_limited' && e.window === 'burst' && e.limit === 10)).toBe(
      true,
    );

    // After 10 seconds, burst window opens; 5 more succeed, 6th hits the 15/hour cap!
    await h.clock.advance(10_001, () => h.engine.flush());
    for (let i = 0; i < 6; i++) {
      h.engine.onEvent({
        deviceId: 'hdv_btn',
        capabilityId: 'hcp_btn',
        eventKind: 'press',
        at: h.clock.now(),
      });
    }
    await h.engine.flush();
    expect(h.notices).toHaveLength(15);
    expect(h.events.some((e) => e.kind === 'rate_limited' && e.window === 'hour' && e.limit === 15)).toBe(
      true,
    );

    // Removing and re-adding the automation drops its previous rate-limiter history.
    h.engine.removeAutomation('aut_burst');
    h.engine.upsertAutomation(entry);
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.notices).toHaveLength(16);
  });

  it('ignores self-made changes (by contextId or sourceContextId) while other automations still observe them', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_other', capabilityId: 'hcp_other' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_self', {
        triggers: [{ kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', to: 'on' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_off' },
          },
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
      makeEntry('aut_observer', {
        triggers: [{ kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', to: 'on' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_other',
            capabilityId: 'hcp_other',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);

    let seq = 0;
    let selfSourceCtx = '';
    let observerSourceCtx = '';
    h.setExecuteHandler(async (req) => {
      const haCtx = `ha_ctx_${++seq}`;
      if (req.context.automationId === 'aut_self') selfSourceCtx = haCtx;
      if (req.context.automationId === 'aut_observer') observerSourceCtx = haCtx;
      h.engine.onStateChange({
        deviceId: req.deviceId,
        capabilityId: req.capabilityId,
        state: stateOf({ on: req.command.kind === 'turn_on' }),
        contextId: req.context.contextId,
      });
      return { outcome: 'done', sourceContextId: haCtx };
    });

    await h.engine.start();
    h.engine.onStateChange({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      state: stateOf({ on: true }),
    });
    await h.engine.flush();
    expect(h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_self')).toHaveLength(1);
    expect(
      h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_observer').length,
    ).toBeGreaterThanOrEqual(1);

    // Self sourceContextId ignored by aut_self, observer sourceContextId triggers aut_self.
    h.engine.onStateChange({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      state: stateOf({ on: false }),
    });
    h.engine.onStateChange({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      state: stateOf({ on: true }),
      contextId: selfSourceCtx,
    });
    await h.engine.flush();
    expect(h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_self')).toHaveLength(1);

    h.engine.onStateChange({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      state: stateOf({ on: false }),
    });
    h.engine.onStateChange({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      state: stateOf({ on: true }),
      contextId: observerSourceCtx,
    });
    await h.engine.flush();
    expect(h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_self')).toHaveLength(2);
  });

  it('stops older runs when revision bumps mid-async step and passes source-unit resolvedTemperature', async () => {
    const h = createHarness();
    h.engine.setHouseClimateLimits({ minTemp: 17, maxTemp: 22, unit: 'C' }, 'C');
    h.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          kind: 'climate',
          sourceTempUnit: 'F',
          meta: meta({ min: 50, max: 86, step: 1 }),
        }),
        state: stateOf({ temperature: 68, targetTemp: 68, hvacMode: 'heat' }),
      },
      { info: cap({ deviceId: 'hdv_l2', capabilityId: 'hcp_l2' }), state: stateOf({ on: false }) },
    ]);

    const v1 = makeEntry('aut_rev', {
      revision: 1,
      triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 15 }, timeZone: 'UTC' }],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_temperature', temperature: 20 },
        },
        { kind: 'capability', deviceId: 'hdv_l2', capabilityId: 'hcp_l2', command: { kind: 'turn_on' } },
      ],
    });
    h.engine.syncAutomations([v1]);

    let markStarted!: () => void;
    const started = new Promise<void>((r) => {
      markStarted = r;
    });
    let resolveFirst!: (res: HouseAutomationExecuteResult) => void;
    h.setExecuteHandler(async (req) => {
      if (req.deviceId === 'hdv_clim') {
        markStarted();
        return new Promise<HouseAutomationExecuteResult>((r) => {
          resolveFirst = r;
        });
      }
      return { outcome: 'done' };
    });

    await h.engine.start();
    h.engine.triggerAutomation('aut_rev', { skipConditions: true });
    await started;

    expect(h.calls[0]?.command).toEqual({ kind: 'set_temperature', temperature: 20 });
    expect(h.calls[0]?.context.resolvedTemperature).toBe(68);

    // Bump revision mid-flight; older revision downgrade is rejected.
    expect(h.engine.upsertAutomation({ ...v1, program: { ...v1.program, revision: 2 } })).toBe(true);
    expect(h.engine.upsertAutomation(v1)).toBe(false);

    resolveFirst({ outcome: 'done' });
    await h.engine.flush();

    expect(h.calls).toHaveLength(1);
    expect(h.events.some((e) => e.kind === 'run_stopped' && e.reason === 'revision_changed')).toBe(true);
  });

  it('executes foreign steps when host provides runForeignStep and refuses them otherwise', async () => {
    const prog = makeEntry('aut_mixed', {
      triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
      steps: [
        {
          kind: 'foreign',
          id: 'post',
          stepKind: 'post_message',
          payload: { conversationId: 'cnv_home', text: 'Doorbell pressed.' },
          onError: 'stop',
        },
        {
          kind: 'capability',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_on' },
        },
      ],
    });

    // Server host: foreign step succeeds, then house step runs.
    const hServer = createHarness('2026-06-21T10:00:00Z', { withForeignHandler: true });
    hServer.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      { info: cap({}), state: stateOf({ on: false }) },
    ]);
    hServer.engine.syncAutomations([prog]);
    await hServer.engine.start();
    hServer.engine.onEvent({
      deviceId: 'hdv_btn',
      capabilityId: 'hcp_btn',
      eventKind: 'press',
      at: hServer.clock.now(),
    });
    await hServer.engine.flush();
    expect(hServer.foreignCalls).toHaveLength(1);
    expect(hServer.foreignCalls[0]).toMatchObject({
      stepKind: 'post_message',
      payload: { conversationId: 'cnv_home', text: 'Doorbell pressed.' },
    });
    expect(hServer.calls).toHaveLength(1);

    // House service host (no runForeignStep): refused with foreign_step_unsupported and stops on onError: 'stop'.
    const hHouse = createHarness('2026-06-21T10:00:00Z', { withForeignHandler: false });
    hHouse.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      { info: cap({}), state: stateOf({ on: false }) },
    ]);
    hHouse.engine.syncAutomations([prog]);
    await hHouse.engine.start();
    hHouse.engine.onEvent({
      deviceId: 'hdv_btn',
      capabilityId: 'hcp_btn',
      eventKind: 'press',
      at: hHouse.clock.now(),
    });
    await hHouse.engine.flush();
    expect(hHouse.calls).toHaveLength(0);
    expect(
      hHouse.events.some((e) => e.kind === 'step_refused' && e.code === 'foreign_step_unsupported'),
    ).toBe(true);
  });

  it('records a foreign step the server refuses at run time as refused and stops before the house step', async () => {
    const prog = makeEntry('aut_mixed', {
      triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
      steps: [
        { kind: 'foreign', id: 'post', stepKind: 'post_message', payload: { text: 'Hi.' }, onError: 'stop' },
        {
          kind: 'capability',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_on' },
        },
      ],
    });
    const h = createHarness('2026-06-21T10:00:00Z', { withForeignHandler: true });
    h.setForeignHandler(async () => ({ outcome: 'failed', refusalCode: 'foreign_house_action_refused' }));
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      { info: cap({}), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([prog]);
    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.events.some((e) => e.kind === 'step_refused' && e.code === 'foreign_house_action_refused')).toBe(
      true,
    );
  });

  it('runs named sequences and helper timer pause/resume/finish lifecycle', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    h.engine.syncHelpers([{ kind: 'timer', id: 'hhp_hall', name: 'Hall timer', defaultDurationSeconds: 60 }]);
    h.engine.syncSequences([
      HouseSequenceDefinition.parse({
        id: 'hsq_welcome',
        name: 'Welcome',
        revision: 1,
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
          { kind: 'helper', helperId: 'hhp_hall', operation: { op: 'timer_start', durationSeconds: 60 } },
        ],
      }),
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_timer_done', {
        triggers: [{ kind: 'helper', helperId: 'hhp_hall', change: 'timer', event: 'finished' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_off' },
          },
        ],
      }),
    ]);

    await h.engine.start();
    expect(h.engine.runSequence('hsq_welcome')).toBe(true);
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    await h.clock.advance(20_000, () => h.engine.flush());
    await h.engine.applyHelperOperation('hhp_hall', { op: 'timer_pause' });
    await h.clock.advance(50_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    await h.engine.applyHelperOperation('hhp_hall', { op: 'timer_resume' });
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.command).toEqual({ kind: 'turn_off' });
  });

  it('syncs helper state with last-writer-wins via onHelperChanged and applyHelper without echo loops', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const helpers: HouseHelperDefinition[] = [
      { kind: 'mode', id: 'hhp_vac', name: 'Vacation', initial: false },
    ];
    h.engine.syncHelpers(helpers);
    h.engine.syncAutomations([
      makeEntry('aut_vac', {
        triggers: [{ kind: 'helper', helperId: 'hhp_vac', change: 'mode', to: true }],
        steps: [{ kind: 'notify', message: 'Vacation enabled.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    // Remote state from 09:55 wins over untouched default (changedAt = 0), fires trigger, does NOT echo onHelperChanged.
    const tEarly = Date.parse('2026-06-21T09:55:00Z');
    const r1 = h.engine.applyHelper({
      helperId: 'hhp_vac',
      state: { kind: 'mode', on: true, changedAt: tEarly },
    });
    await h.engine.flush();
    expect(r1.applied).toBe(true);
    expect(h.notices.map((n) => n.message)).toEqual(['Vacation enabled.']);
    expect(h.helperChanges).toHaveLength(0);

    // Local change at 10:00 emits onHelperChanged with changedAt = 10:00.
    await h.engine.applyHelperOperation('hhp_vac', { op: 'mode_off' });
    expect(h.helperChanges).toHaveLength(1);
    expect(h.helperChanges[0]?.changedAt).toBe(Date.parse('2026-06-21T10:00:00Z'));

    // Older remote update (09:59) loses to local 10:00 state.
    const rOld = h.engine.applyHelper({
      helperId: 'hhp_vac',
      state: { kind: 'mode', on: true, changedAt: Date.parse('2026-06-21T09:59:00Z') },
    });
    expect(rOld.applied).toBe(false);
    expect(h.engine.snapshotHelperStates().hhp_vac).toMatchObject({ on: false });

    // Newer remote update (10:00:05) wins and fires trigger again without echoing.
    const rNew = h.engine.applyHelper({
      helperId: 'hhp_vac',
      state: { kind: 'mode', on: true, changedAt: Date.parse('2026-06-21T10:00:05Z') },
    });
    await h.engine.flush();
    expect(rNew.applied).toBe(true);
    expect(h.notices).toHaveLength(2);
    expect(h.helperChanges).toHaveLength(1);
  });

  it('treats a throwing runForeignStep as a failed step and follows its onError policy', async () => {
    const h = createHarness('2026-06-21T10:00:00Z', { withForeignHandler: true });
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      { info: cap({}), state: stateOf({ on: false }) },
    ]);
    h.setForeignHandler(async () => {
      throw new Error('upstream timeout');
    });
    h.engine.syncAutomations([
      makeEntry('aut_continue', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'cont' }],
        steps: [
          { kind: 'foreign', stepKind: 'post_message', payload: {}, onError: 'continue' },
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
      makeEntry('aut_stop', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'stop' }],
        steps: [
          { kind: 'foreign', stepKind: 'post_message', payload: {}, onError: 'stop' },
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_off' },
          },
        ],
      }),
    ]);

    await h.engine.start();

    // onError: 'continue' logs failed foreign step and still executes turn_on.
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'cont', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls.map((c) => c.command.kind)).toEqual(['turn_on']);
    expect(
      h.events.some(
        (e) =>
          e.kind === 'step_executed' &&
          e.automationId === 'aut_continue' &&
          e.actionKind === 'foreign' &&
          e.outcome === 'failed',
      ),
    ).toBe(true);

    // onError: 'stop' logs failed foreign step and stops before turn_off.
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'stop', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls.map((c) => c.command.kind)).toEqual(['turn_on']);
    expect(
      h.events.some(
        (e) => e.kind === 'run_stopped' && e.automationId === 'aut_stop' && e.reason === 'step_error',
      ),
    ).toBe(true);
  });

  it('applies newest-wins by changedAt when restoring saved helper states at start()', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const tOld = Date.parse('2026-06-21T09:50:00Z');
    const tNew = Date.parse('2026-06-21T09:58:00Z');
    h.engine.syncHelpers(
      [
        { kind: 'mode', id: 'hhp_keep_synced', name: 'Keep synced', initial: false },
        { kind: 'mode', id: 'hhp_take_saved', name: 'Take saved', initial: false },
      ],
      {
        hhp_keep_synced: { kind: 'mode', on: true, changedAt: tNew },
        hhp_take_saved: { kind: 'mode', on: false, changedAt: tOld },
      },
    );

    await h.engine.start({
      helperStates: {
        hhp_keep_synced: { kind: 'mode', on: false, changedAt: tOld },
        hhp_take_saved: { kind: 'mode', on: true, changedAt: tNew },
      },
    });

    const snap = h.engine.snapshotHelperStates();
    expect(snap.hhp_keep_synced).toEqual({ kind: 'mode', on: true, changedAt: tNew });
    expect(snap.hhp_take_saved).toEqual({ kind: 'mode', on: true, changedAt: tNew });
  });

  it('skips an unavailable target only on steps that say so, and stops on the others', async () => {
    const steps = (skip: boolean) => [
      {
        kind: 'capability' as const,
        deviceId: 'hdv_lamp_off',
        capabilityId: 'hcp_lamp_off',
        command: { kind: 'turn_on' as const },
        onError: 'stop' as const,
        ...(skip ? { skipUnavailable: true } : {}),
      },
      { kind: 'notify' as const, message: skip ? 'Went on.' : 'Should not run.', severity: 'info' as const },
    ];
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      {
        info: cap({ deviceId: 'hdv_lamp_off', capabilityId: 'hcp_lamp_off', available: false }),
        state: stateOf({ available: false }),
      },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_skip', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        steps: steps(true),
      }),
      makeEntry('aut_stop', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        steps: steps(false),
      }),
    ]);
    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.notices.map((n) => n.message)).toEqual(['Went on.']);
  });

  it('still runs split-out lock steps when a scene light fails or the scene was deleted', async () => {
    const h = createHarness('2026-06-21T22:00:00Z');
    h.setExecuteHandler(async (req) => {
      if (req.deviceId === 'hdv_bad_lamp') return { outcome: 'failed', errorCode: 'not_answering' };
      return { outcome: 'done' };
    });
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      {
        info: cap({ deviceId: 'hdv_bad_lamp', capabilityId: 'hcp_bad_lamp', kind: 'light' }),
        state: stateOf({ on: true }),
      },
      {
        info: cap({ deviceId: 'hdv_good_lamp', capabilityId: 'hcp_good_lamp', kind: 'light' }),
        state: stateOf({ on: true }),
      },
      {
        info: cap({
          deviceId: 'hdv_front_door',
          capabilityId: 'hcp_front_door',
          kind: 'lock',
          seenWith: 'doors',
          actedWith: 'doors',
          meta: { deviceClass: 'lock', doorKind: 'lock', unit: null, min: null, max: null, step: null },
        }),
        state: stateOf({ lockState: 'unlocked' }),
      },
    ]);
    h.engine.syncScenes([
      {
        id: 'hsc_goodnight' as never,
        name: 'Goodnight',
        actions: [
          { deviceId: 'hdv_bad_lamp', capabilityId: 'hcp_bad_lamp', command: { kind: 'turn_off' } },
          { deviceId: 'hdv_good_lamp', capabilityId: 'hcp_good_lamp', command: { kind: 'turn_off' } },
        ],
      },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_bedtime', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        steps: [
          { kind: 'scene', sceneId: 'hsc_goodnight' as never, onError: 'continue', skipUnavailable: true },
          {
            kind: 'capability',
            deviceId: 'hdv_front_door',
            capabilityId: 'hcp_front_door',
            command: { kind: 'door', command: 'lock' },
            onError: 'stop',
            skipUnavailable: true,
          },
        ],
      }),
    ]);
    await h.engine.start();

    // 1. First light in the scene fails -> second light and the following door lock still run.
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls.map((c) => `${c.deviceId}:${c.command.kind}`)).toEqual([
      'hdv_bad_lamp:turn_off',
      'hdv_good_lamp:turn_off',
      'hdv_front_door:door',
    ]);
    expect(h.events).toContainEqual(
      expect.objectContaining({
        kind: 'step_executed',
        actionKind: 'scene',
        outcome: 'failed',
        sceneId: 'hsc_goodnight',
        targets: [{ deviceId: 'hdv_good_lamp', capabilityId: 'hcp_good_lamp', commandKind: 'turn_off' }],
      }),
    );
    expect(h.events).toContainEqual(
      expect.objectContaining({
        kind: 'step_executed',
        actionKind: 'capability',
        outcome: 'done',
        deviceId: 'hdv_front_door',
        capabilityId: 'hcp_front_door',
        commandKind: 'door',
      }),
    );

    // 2. Scene was deleted -> step_refused(scene_not_found) is recorded and the following door lock still runs.
    h.calls.length = 0;
    h.events.length = 0;
    h.engine.syncScenes([]);
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.events.some((e) => e.kind === 'step_refused' && e.code === 'scene_not_found')).toBe(true);
    expect(h.calls.map((c) => `${c.deviceId}:${c.command.kind}`)).toEqual(['hdv_front_door:door']);
  });
});
