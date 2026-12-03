import { describe, expect, it } from 'vitest';
import type { HouseActionCommand, HouseCapabilityMeta, HouseCapabilityState } from '../../domain/house.js';
import {
  type HouseAutomationActionContext,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationExecuteResult,
  type HouseAutomationNotice,
  type HouseAutomationPendingAction,
  type HouseAutomationRunEvent,
  type HouseDeadlineClearReason,
  type HouseEngineClock,
  type HouseEngineTimerHandle,
  type HouseEngineTimers,
} from './engine.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationDefinition,
  type HouseHelperDefinition,
  type HouseHelperState,
  type HouseSceneDefinition,
  HouseSequenceDefinition,
  type HouseSpot,
} from './model.js';

// ---------------------------------------------------------------------------------------------------------------
// Deterministic Fake Clock & Timers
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

  /** Advances time smoothly, firing every scheduled timer at its exact due instant in order. */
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

  /** Jumps the clock directly to `targetIso` without firing intermediate timers (simulates sleep/stall). */
  jumpTo(targetIso: string): void {
    this.currentMs = Date.parse(targetIso);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Test Fixtures
// ---------------------------------------------------------------------------------------------------------------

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
  return {
    available: true,
    stale: false,
    lastChanged: null,
    ...overrides,
  };
}

interface RecordedCall {
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
  context: HouseAutomationActionContext;
}

function createHarness(startIso = '2026-06-21T10:00:00Z') {
  const clock = new FakeClockAndTimers(startIso);
  const calls: RecordedCall[] = [];
  const notices: HouseAutomationNotice[] = [];
  const deadlinesSet: HouseAutomationDeadline[] = [];
  const deadlinesCleared: Array<{ id: string; reason: HouseDeadlineClearReason }> = [];
  const pendingStarted: HouseAutomationPendingAction[] = [];
  const pendingSettled: Array<{ runId: string; stepIndex: number; outcome: string }> = [];
  const helperChanges: Array<{ helperId: string; state: HouseHelperState }> = [];
  const events: HouseAutomationRunEvent[] = [];

  let executeHandler: (req: RecordedCall) => Promise<HouseAutomationExecuteResult> = async () => ({
    outcome: 'done',
  });

  const engine = new HouseAutomationEngine({
    clock,
    timers: clock,
    host: {
      executeCapabilityAction: async (req) => {
        calls.push(req);
        return executeHandler(req);
      },
      emitNotice: (n) => {
        notices.push(n);
      },
      onDeadlineSet: (dl) => {
        deadlinesSet.push(dl);
      },
      onDeadlineCleared: (id, reason) => {
        deadlinesCleared.push({ id, reason });
      },
      onPendingActionStarted: (a) => {
        pendingStarted.push(a);
      },
      onPendingActionSettled: (runId, stepIndex, outcome) => {
        pendingSettled.push({ runId, stepIndex, outcome });
      },
      onHelperChanged: (helperId, st) => {
        helperChanges.push({ helperId, state: st });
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
    notices,
    deadlinesSet,
    deadlinesCleared,
    pendingStarted,
    pendingSettled,
    helperChanges,
    events,
    setExecuteHandler(fn: (req: RecordedCall) => Promise<HouseAutomationExecuteResult>) {
      executeHandler = fn;
    },
  };
}

const OAKRIDGE: HouseSpot = { lat: 52.0, lon: 5.0, timeZone: 'Europe/Amsterdam' };

// ---------------------------------------------------------------------------------------------------------------
// Triggers & Conditions
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: triggers and conditions', () => {
  it('fires state triggers (immediate, with from, and held forSeconds) and cancels holds on flap', async () => {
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
      HouseAutomationDefinition.parse({
        id: 'aut_on',
        name: 'Motion on',
        version: 1,
        triggers: [
          { kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', from: 'off', to: 'on' },
        ],
        actions: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_hold_off',
        name: 'Motion clear for 60s',
        version: 1,
        triggers: [
          { kind: 'state', deviceId: 'hdv_motion', capabilityId: 'hcp_motion', to: 'off', forSeconds: 60 },
        ],
        actions: [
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

    // Off -> on fires aut_on immediately.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:00:00Z' }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_on' });

    // On -> off starts 60s hold.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:00:00Z' }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    // Flapping back on at 30s cancels the hold!
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:00:30Z' }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(2); // aut_on fired again
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2); // old hold did NOT fire at 60s

    // Going off again and holding full 60s fires turn_off once.
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:01:10Z' }),
    });
    await h.clock.advance(60_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]?.command).toEqual({ kind: 'turn_off' });

    // Unseen flap: state stays off when re-reported, but lastChanged advanced -> hold does NOT fire!
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: true, lastChanged: '2026-06-21T10:02:10Z' }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(4);
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:02:20Z' }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_motion',
      capabilityId: 'hcp_motion',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:02:45Z' }),
    });
    await h.clock.advance(35_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(4);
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
      HouseAutomationDefinition.parse({
        id: 'aut_hot',
        name: 'Warm room fan',
        version: 1,
        triggers: [
          { kind: 'numeric', deviceId: 'hdv_temp', capabilityId: 'hcp_temp', above: 24, forSeconds: 30 },
        ],
        actions: [
          { kind: 'capability', deviceId: 'hdv_fan', capabilityId: 'hcp_fan', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    await h.engine.start();

    // 20 -> 25 crosses above 24, holds 30s -> fires.
    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 25 }),
    });
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    // 25 -> 26 stays above 24 -> does NOT fire again.
    h.engine.onStateChange({
      deviceId: 'hdv_temp',
      capabilityId: 'hcp_temp',
      state: stateOf({ temperature: 26 }),
    });
    await h.clock.advance(60_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);

    // 26 -> 23 -> 25 crosses again -> fires second time after 30s.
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

  it('fires sun triggers with offset, cron & interval schedules, and event triggers', async () => {
    // 2026-12-21 at Oakridge: sunset is ~15:29Z (16:29 CET).
    const h = createHarness('2026-12-21T15:00:00Z');
    h.engine.setSpot(OAKRIDGE);
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_dimmer', capabilityId: 'hcp_dimmer', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_sunset',
        name: 'Sunset -10m',
        version: 1,
        triggers: [{ kind: 'sun', event: 'sunset', offsetMinutes: -10 }],
        actions: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
        ],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_cron',
        name: '16:15 local',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '15 16 * * *' } }],
        actions: [{ kind: 'notify', message: 'Quarter past four.', severity: 'info' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_btn',
        name: 'Dimmer double press',
        version: 1,
        triggers: [
          { kind: 'event', deviceId: 'hdv_dimmer', capabilityId: 'hcp_dimmer', eventKind: 'double_press' },
        ],
        actions: [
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

    // Single press does not match double_press; double_press fires immediately.
    h.engine.onEvent({
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_dimmer',
      eventKind: 'press',
      at: h.clock.now(),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);

    h.engine.onEvent({
      deviceId: 'hdv_dimmer',
      capabilityId: 'hcp_dimmer',
      eventKind: 'double_press',
      at: h.clock.now(),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_off' });

    // Advance 30 minutes (15:00Z -> 15:30Z): 15:15Z (16:15 CET) cron fires AND sunset-10m (~15:19Z) fires!
    await h.clock.advance(30 * 60_000, () => h.engine.flush());
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]?.message).toBe('Quarter past four.');
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.command).toEqual({ kind: 'turn_on' });
  });

  it('fires presence triggers (arrives, leaves, first_home, everyone_away) and ignores unknown transitions', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncPresence({
      prn_sam: 'away',
      prn_anna: 'away',
      prn_mara: 'unknown',
    });
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_sam_in',
        name: 'Sam arrives',
        version: 1,
        triggers: [{ kind: 'presence', event: 'arrives', personId: 'prn_sam' }],
        actions: [{ kind: 'notify', message: 'Sam home.', severity: 'info' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_first',
        name: 'First home',
        version: 1,
        triggers: [{ kind: 'presence', event: 'first_home' }],
        actions: [{ kind: 'notify', message: 'First home.', severity: 'info' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_any_leaves',
        name: 'Anyone leaves',
        version: 1,
        triggers: [{ kind: 'presence', event: 'leaves' }],
        actions: [{ kind: 'notify', message: 'Someone left.', severity: 'info' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_all_away',
        name: 'Everyone away',
        version: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        actions: [{ kind: 'notify', message: 'House empty.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    // Mara: unknown -> home MUST NOT fire arrives or first_home.
    h.engine.onPresenceChange('prn_mara', 'home');
    await h.engine.flush();
    expect(h.notices).toHaveLength(0);

    // Mara goes back to away (home -> away fires leaves; everyone_away fires because Sam/Anna/Mara are all away!).
    h.engine.onPresenceChange('prn_mara', 'away');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Someone left.', 'House empty.']);

    h.notices.length = 0;

    // Sam arrives (away -> home): fires Sam arrives AND first_home.
    h.engine.onPresenceChange('prn_sam', 'home');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Sam home.', 'First home.']);

    h.notices.length = 0;

    // Anna arrives while Sam is already home: neither Sam arrives nor first_home fires.
    h.engine.onPresenceChange('prn_anna', 'home');
    await h.engine.flush();
    expect(h.notices).toHaveLength(0);

    // Sam goes unknown (12h timeout): NOT leaving!
    h.engine.onPresenceChange('prn_sam', 'unknown');
    await h.engine.flush();
    expect(h.notices).toHaveLength(0);

    // Anna leaves while Sam is unknown: leaves fires, everyone_away MUST NOT fire while Sam is unknown!
    h.engine.onPresenceChange('prn_anna', 'away');
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Someone left.']);
  });

  it('evaluates state, presence, time (including overnight weekdays), sun, and helper conditions', async () => {
    // 2026-06-20T01:30 CEST = 2026-06-19T23:30Z (Saturday 01:30 local -> Friday night tail!).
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
    const helpers: HouseHelperDefinition[] = [
      { kind: 'mode', id: 'hhp_guest', name: 'Guest mode', initial: false },
      { kind: 'number', id: 'hhp_level', name: 'Level', min: 0, max: 100, initial: 40 },
      { kind: 'timer', id: 'hhp_t', name: 'Timer', defaultDurationSeconds: 60 },
    ];
    h.engine.syncHelpers(helpers);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_cond',
        name: 'All conditions',
        version: 1,
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        conditions: [
          { kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', is: 'off', forSeconds: 600 },
          { kind: 'presence', match: 'person_home', personId: 'prn_sam' },
          // Weeknights (Mon-Fri 22:00-07:00) includes Saturday 01:30 local (Friday's overnight tail).
          { kind: 'time', after: '22:00', before: '07:00', days: [1, 2, 3, 4, 5] },
          { kind: 'sun', is: 'night', sunriseOffsetMinutes: 0, sunsetOffsetMinutes: 0 },
          { kind: 'helper', helperId: 'hhp_guest', check: 'mode', is: false },
          { kind: 'helper', helperId: 'hhp_level', check: 'number', above: 20, below: 80 },
          { kind: 'helper', helperId: 'hhp_t', check: 'timer', status: 'idle' },
        ],
        actions: [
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

    // Turning guest mode on causes the condition to fail.
    await h.engine.applyHelperOperation('hhp_guest', { op: 'mode_on' });
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Execution Modes, Helpers, Sequences, Rate Limits, Self-Changes & Versioning
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: modes, sequences, loops, self-changes and versions', () => {
  it('supports restart mode vs ignore mode across waits, and does not restart when conditions fail', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
      { info: cap({ deviceId: 'hdv_btn2', capabilityId: 'hcp_btn2', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncHelpers([{ kind: 'mode', id: 'hhp_allow', name: 'Allow', initial: true }]);

    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_restart',
        name: 'Restart light',
        version: 1,
        mode: 'restart',
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        conditions: [{ kind: 'helper', helperId: 'hhp_allow', check: 'mode', is: true }],
        actions: [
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
      HouseAutomationDefinition.parse({
        id: 'aut_ignore',
        name: 'Ignore notices',
        version: 1,
        mode: 'ignore',
        triggers: [{ kind: 'event', deviceId: 'hdv_btn2', capabilityId: 'hcp_btn2' }],
        actions: [
          { kind: 'notify', message: 'Started.', severity: 'info' },
          { kind: 'wait', seconds: 60 },
          { kind: 'notify', message: 'Finished.', severity: 'info' },
        ],
      }),
    ]);

    await h.engine.start();

    // Restart mode: trigger at t=0, re-trigger at t=40s -> old wait cancelled, turn_off fires at t=100s!
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    await h.clock.advance(40_000, () => h.engine.flush());
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();
    expect(h.calls).toHaveLength(2); // turn_on ran again

    // At t=60s (original deadline): must NOT turn off yet!
    await h.clock.advance(20_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2);

    // At t=70s, condition becomes false and trigger fires -> must NOT cancel active wait!
    await h.engine.applyHelperOperation('hhp_allow', { op: 'mode_off' });
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();

    // At t=100s: turn_off finally runs.
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(3);
    expect(h.calls[2]?.command).toEqual({ kind: 'turn_off' });

    // Ignore mode: second trigger during wait is ignored.
    h.engine.onEvent({
      deviceId: 'hdv_btn2',
      capabilityId: 'hcp_btn2',
      eventKind: 'press',
      at: h.clock.now(),
    });
    await h.engine.flush();
    await h.clock.advance(20_000, () => h.engine.flush());
    h.engine.onEvent({
      deviceId: 'hdv_btn2',
      capabilityId: 'hcp_btn2',
      eventKind: 'press',
      at: h.clock.now(),
    });
    await h.engine.flush();
    expect(h.events.some((e) => e.kind === 'run_ignored' && e.automationId === 'aut_ignore')).toBe(true);
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.notices.map((n) => n.message)).toEqual(['Started.', 'Finished.']);
  });

  it('runs named sequences and helper timers end to end', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncHelpers([
      { kind: 'timer', id: 'hhp_hall', name: 'Hall timer', defaultDurationSeconds: 120 },
    ]);
    h.engine.syncSequences([
      HouseSequenceDefinition.parse({
        id: 'hsq_welcome',
        name: 'Welcome',
        version: 1,
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_light',
            capabilityId: 'hcp_light',
            command: { kind: 'turn_on' },
          },
          { kind: 'helper', helperId: 'hhp_hall', operation: { op: 'timer_start', durationSeconds: 120 } },
        ],
      }),
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_timer_done',
        name: 'Hall timer finished',
        version: 1,
        triggers: [{ kind: 'helper', helperId: 'hhp_hall', change: 'timer', event: 'finished' }],
        actions: [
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
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_on' });

    // Advance 120s -> timer finishes -> aut_timer_done turns off light!
    await h.clock.advance(120_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]?.command).toEqual({ kind: 'turn_off' });
  });

  it('enforces the runs-per-hour limit to stop a loop (with no default cooldown)', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_a', capabilityId: 'hcp_a' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_b', capabilityId: 'hcp_b' }), state: stateOf({ on: false }) },
    ]);
    // Indirect ping-pong loop: A toggles B, B toggles A (each capped at 3 runs/hour).
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_a_to_b',
        name: 'A -> B',
        version: 1,
        maxRunsPerHour: 3,
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'on' }],
        actions: [
          { kind: 'capability', deviceId: 'hdv_b', capabilityId: 'hcp_b', command: { kind: 'turn_on' } },
        ],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_b_to_a',
        name: 'B -> A',
        version: 1,
        maxRunsPerHour: 3,
        triggers: [{ kind: 'state', deviceId: 'hdv_b', capabilityId: 'hcp_b', to: 'on' }],
        actions: [
          { kind: 'capability', deviceId: 'hdv_a', capabilityId: 'hcp_a', command: { kind: 'turn_off' } },
          { kind: 'capability', deviceId: 'hdv_b', capabilityId: 'hcp_b', command: { kind: 'turn_off' } },
          { kind: 'capability', deviceId: 'hdv_a', capabilityId: 'hcp_a', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    // Echo every capability command back as a live state change carrying the action's contextId.
    h.setExecuteHandler(async (req) => {
      const on = req.command.kind === 'turn_on';
      h.engine.onStateChange({
        deviceId: req.deviceId,
        capabilityId: req.capabilityId,
        state: stateOf({ on }),
        contextId: req.context.contextId,
      });
      return { outcome: 'done' };
    });

    await h.engine.start();

    // Kick off the ping-pong loop externally.
    h.engine.onStateChange({ deviceId: 'hdv_a', capabilityId: 'hcp_a', state: stateOf({ on: true }) });
    await h.engine.flush();

    // Runs without any 10-minute cooldown (all 3 runs happen immediately), then rate limit halts the loop!
    const startedA = h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_a_to_b');
    const limitedA = h.events.filter((e) => e.kind === 'rate_limited' && e.automationId === 'aut_a_to_b');
    expect(startedA).toHaveLength(3);
    expect(limitedA.length).toBeGreaterThanOrEqual(1);

    // After 1 hour, budget clears and a new trigger runs again.
    await h.clock.advance(3_600_001, () => h.engine.flush());
    h.engine.onStateChange({ deviceId: 'hdv_a', capabilityId: 'hcp_a', state: stateOf({ on: false }) });
    h.engine.onStateChange({ deviceId: 'hdv_a', capabilityId: 'hcp_a', state: stateOf({ on: true }) });
    await h.engine.flush();
    expect(
      h.events.filter((e) => e.kind === 'run_started' && e.automationId === 'aut_a_to_b').length,
    ).toBeGreaterThan(3);
  });

  it('ignores state changes made by the same automation (by contextId or sourceContextId) while other automations still see them', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_other', capabilityId: 'hcp_other' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_self',
        name: 'Self watcher',
        version: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', to: 'on' }],
        actions: [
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
      HouseAutomationDefinition.parse({
        id: 'aut_observer',
        name: 'Other watcher',
        version: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_light', capabilityId: 'hcp_light', to: 'on' }],
        actions: [
          {
            kind: 'capability',
            deviceId: 'hdv_other',
            capabilityId: 'hcp_other',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);

    let sourceSeq = 0;
    let selfSourceCtx = '';
    let observerSourceCtx = '';
    h.setExecuteHandler(async (req) => {
      const haCtx = `ha_ctx_${++sourceSeq}`;
      if (req.context.automationId === 'aut_self') selfSourceCtx = haCtx;
      if (req.context.automationId === 'aut_observer') observerSourceCtx = haCtx;
      const on = req.command.kind === 'turn_on';
      // Echo state change carrying the engine's contextId.
      h.engine.onStateChange({
        deviceId: req.deviceId,
        capabilityId: req.capabilityId,
        state: stateOf({ on }),
        contextId: req.context.contextId,
      });
      return { outcome: 'done', sourceContextId: haCtx };
    });

    await h.engine.start();

    // External person turns light on -> aut_self runs once (not infinitely!), aut_observer also runs.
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
    expect(selfSourceCtx).not.toBe('');
    expect(observerSourceCtx).not.toBe('');

    // A later state change carrying aut_self's own returned sourceContextId is ignored by aut_self.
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

    // A state change carrying ANOTHER automation's sourceContextId IS seen by aut_self!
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

  it('stops an older run at its next step when a newer version arrives or the automation is turned off', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    const v1 = HouseAutomationDefinition.parse({
      id: 'aut_ver',
      name: 'Two step',
      version: 1,
      triggers: [{ kind: 'event', deviceId: 'hdv_light', capabilityId: 'hcp_light' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_on' },
        },
        { kind: 'wait', seconds: 30 },
        {
          kind: 'capability',
          deviceId: 'hdv_light',
          capabilityId: 'hcp_light',
          command: { kind: 'turn_off' },
        },
      ],
    });
    h.engine.syncAutomations([v1]);

    await h.engine.start();
    h.engine.triggerAutomation('aut_ver', { skipConditions: true });
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    // Mid-run during the 30s wait: version 2 arrives (edited or turned off).
    await h.clock.advance(10_000, () => h.engine.flush());
    expect(h.engine.upsertAutomation({ ...v1, version: 2, enabled: false })).toBe(true);
    // Attempting to downgrade back to version 1 is ignored.
    expect(h.engine.upsertAutomation({ ...v1, version: 1, enabled: true })).toBe(false);

    // Advance past original 30s wait: step 2 (turn_off) MUST NOT run!
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);
    expect(
      h.events.some(
        (e) => e.kind === 'run_stopped' && e.automationId === 'aut_ver' && e.reason === 'disabled',
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Crash-Surviving Deadlines, Missed Schedules, Recovery & Offline Notices
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: deadlines, crash recovery, missed schedules and offline notices', () => {
  it('enforces watering and siren deadlines live, across version changes, on alarm disarm, and after a crash', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const waterCap = cap({
      deviceId: 'hdv_water',
      capabilityId: 'hcp_water',
      kind: 'valve',
      deviceClass: 'owner',
      actedWith: 'owner',
      seenWith: 'owner',
      isWateringValve: true,
      wateringMaxRunSeconds: 600,
      meta: meta({ deviceClass: 'watering' }),
    });
    const sirenCap = cap({
      deviceId: 'hdv_siren',
      capabilityId: 'hcp_siren',
      kind: 'switch',
      deviceClass: 'owner',
      actedWith: 'owner',
      seenWith: 'owner',
      isSiren: true,
      meta: meta({ haDomain: 'siren' }),
    });
    const alarmCap = cap({
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      kind: 'alarm',
      deviceClass: 'door',
      actedWith: 'doors',
      seenWith: 'doors',
      meta: meta({ doorKind: 'alarm' }),
    });

    h.engine.syncCapabilities([
      { info: waterCap, state: stateOf({ on: false }) },
      { info: sirenCap, state: stateOf({ on: false }) },
      { info: alarmCap, state: stateOf({ alarmState: 'armed_away' }) },
    ]);

    const waterAuto = HouseAutomationDefinition.parse({
      id: 'aut_water',
      name: 'Water lawn',
      version: 1,
      triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 6 * * *' }, timeZone: 'UTC' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
        },
      ],
    });
    const sirenAuto = HouseAutomationDefinition.parse({
      id: 'aut_siren',
      name: 'Alarm siren',
      version: 1,
      triggers: [{ kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          command: { kind: 'turn_on' },
        },
      ],
    });
    h.engine.syncAutomations([waterAuto, sirenAuto]);

    await h.engine.start();

    // Start watering for 300s -> deadline reported for store!
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    expect(h.deadlinesSet).toHaveLength(1);
    expect(h.deadlinesSet[0]?.kind).toBe('watering');
    expect(h.deadlinesSet[0]?.deadlineAt).toBe(Date.parse('2026-06-21T10:05:00Z'));

    // Even if the automation is disabled mid-watering, the deadline STILL shuts off the valve at 10:05!
    h.engine.upsertAutomation({ ...waterAuto, version: 2, enabled: false });
    await h.clock.advance(300_000, () => h.engine.flush());
    expect(h.calls.at(-1)).toMatchObject({
      deviceId: 'hdv_water',
      command: { kind: 'turn_off' },
      context: { isDeadlineShutoff: true },
    });
    expect(h.deadlinesCleared.some((c) => c.reason === 'expired')).toBe(true);

    // Alarm fires -> siren turns on with 5-minute (300s) deadline, then alarm disarms at 60s -> immediate shutoff!
    h.engine.onStateChange({
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.engine.flush();
    expect(h.deadlinesSet).toHaveLength(2);
    expect(h.deadlinesSet[1]?.kind).toBe('siren');
    expect(h.deadlinesSet[1]?.deadlineAt).toBe(Date.parse('2026-06-21T10:10:00Z'));

    await h.clock.advance(60_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      state: stateOf({ alarmState: 'disarmed' }),
    });
    await h.engine.flush();
    expect(h.calls.at(-1)).toMatchObject({
      deviceId: 'hdv_siren',
      command: { kind: 'turn_off' },
      context: { isDeadlineShutoff: true },
    });
    expect(h.deadlinesCleared.some((c) => c.reason === 'alarm_disarmed')).toBe(true);

    // Crash recovery: brand-new engine starts at 10:20 with an OVERDUE watering deadline (10:15) and a FUTURE siren deadline (10:22).
    const h2 = createHarness('2026-06-21T10:20:00Z');
    h2.engine.syncCapabilities([
      { info: waterCap, state: stateOf({ on: true }) },
      { info: sirenCap, state: stateOf({ on: true }) },
    ]);
    const overdue: HouseAutomationDeadline = {
      id: 'hdl_old_water',
      kind: 'watering',
      deviceId: 'hdv_water',
      capabilityId: 'hcp_water',
      automationId: 'aut_water',
      runId: 'hrun_1',
      startedAt: Date.parse('2026-06-21T10:05:00Z'),
      deadlineAt: Date.parse('2026-06-21T10:15:00Z'),
      shutoffCommand: { kind: 'turn_off' },
    };
    const future: HouseAutomationDeadline = {
      id: 'hdl_future_siren',
      kind: 'siren',
      deviceId: 'hdv_siren',
      capabilityId: 'hcp_siren',
      automationId: 'aut_siren',
      runId: 'hrun_2',
      startedAt: Date.parse('2026-06-21T10:17:00Z'),
      deadlineAt: Date.parse('2026-06-21T10:22:00Z'),
      shutoffCommand: { kind: 'turn_off' },
    };

    const startup = await h2.engine.start({ deadlines: [overdue, future] });
    expect(startup.enforcedDeadlines).toEqual([
      { deadlineId: 'hdl_old_water', deviceId: 'hdv_water', capabilityId: 'hcp_water', status: 'turned_off' },
    ]);
    expect(h2.calls).toHaveLength(1);
    expect(h2.calls[0]?.deviceId).toBe('hdv_water');
    expect(h2.calls[0]?.command).toEqual({ kind: 'turn_off' });

    // Future deadline switches off at 10:22.
    await h2.clock.advance(120_000, () => h2.engine.flush());
    expect(h2.calls).toHaveLength(2);
    expect(h2.calls[1]?.deviceId).toBe('hdv_siren');
    expect(h2.calls[1]?.command).toEqual({ kind: 'turn_off' });
  });

  it('skips missed schedules after downtime or clock jumps instead of running them late', async () => {
    // Box was last active at 06:50 UTC, restarts at 07:30 UTC; 07:00 cron was missed!
    const h = createHarness('2026-06-21T07:30:00Z');
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_morning',
        name: 'Morning light',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 7 * * *' }, timeZone: 'UTC' }],
        actions: [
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
    // Missed 07:00 schedule MUST NOT run at 07:30!
    expect(h.calls).toHaveLength(0);
    // Next wake is tomorrow at 07:00 UTC.
    expect(h.engine.nextWakeAt()).toBe(Date.parse('2026-06-22T07:00:00Z'));

    // Also simulate a 15-minute clock jump past tomorrow's 07:00 -> treated as missed, not run late!
    h.clock.jumpTo('2026-06-22T07:15:00Z');
    h.engine.tick();
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.engine.nextWakeAt()).toBe(Date.parse('2026-06-23T07:00:00Z'));

    // Advancing cleanly to 2026-06-23T07:00:00Z fires on time.
    h.clock.jumpTo('2026-06-23T07:00:00Z');
    h.engine.tick();
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);
  });

  it('replays only idempotent interrupted actions on recovery and marks non-idempotent or stale ones uncertain/stale', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_l1', capabilityId: 'hcp_l1' }), state: stateOf({ on: false }) },
      { info: cap({ deviceId: 'hdv_l2', capabilityId: 'hcp_l2' }), state: stateOf({ on: false }) },
      {
        info: cap({
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          kind: 'valve',
          deviceClass: 'owner',
          actedWith: 'owner',
          seenWith: 'owner',
          isWateringValve: true,
          wateringMaxRunSeconds: 600,
        }),
        state: stateOf({ on: false }),
      },
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_curr',
        name: 'Current',
        version: 2,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 8 * * *' }, timeZone: 'UTC' }],
        actions: [
          { kind: 'capability', deviceId: 'hdv_l1', capabilityId: 'hcp_l1', command: { kind: 'turn_off' } },
        ],
      }),
    ]);

    const startup = await h.engine.start({
      pendingActions: [
        // Idempotent & current version -> replayed!
        {
          runId: 'hrun_1',
          automationId: 'aut_curr',
          sequenceId: null,
          version: 2,
          stepIndex: 0,
          deviceId: 'hdv_l1',
          capabilityId: 'hcp_l1',
          command: { kind: 'turn_off' },
          contextId: 'hctx_old1',
          startedAt: Date.parse('2026-06-21T09:59:55Z'),
        },
        // Non-idempotent toggle -> NOT replayed, marked uncertain!
        {
          runId: 'hrun_2',
          automationId: 'aut_curr',
          sequenceId: null,
          version: 2,
          stepIndex: 1,
          deviceId: 'hdv_l2',
          capabilityId: 'hcp_l2',
          command: { kind: 'toggle' },
          contextId: 'hctx_old2',
          startedAt: Date.parse('2026-06-21T09:59:56Z'),
        },
        // Non-idempotent watering valve open -> NOT replayed, marked uncertain!
        {
          runId: 'hrun_3',
          automationId: 'aut_curr',
          sequenceId: null,
          version: 2,
          stepIndex: 0,
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
          contextId: 'hctx_old3',
          startedAt: Date.parse('2026-06-21T09:59:57Z'),
        },
        // Stale version (version 1 when automation is now version 2) -> skipped!
        {
          runId: 'hrun_4',
          automationId: 'aut_curr',
          sequenceId: null,
          version: 1,
          stepIndex: 0,
          deviceId: 'hdv_l1',
          capabilityId: 'hcp_l1',
          command: { kind: 'turn_off' },
          contextId: 'hctx_old4',
          startedAt: Date.parse('2026-06-21T09:59:58Z'),
        },
      ],
    });

    expect(startup.replayedActions).toEqual([{ runId: 'hrun_1', stepIndex: 0, outcome: 'done' }]);
    expect(startup.uncertainActions).toEqual([
      { runId: 'hrun_2', stepIndex: 1, reason: 'not_idempotent' },
      { runId: 'hrun_3', stepIndex: 0, reason: 'not_idempotent' },
    ]);
    expect(startup.skippedStaleActions).toEqual([{ runId: 'hrun_4', stepIndex: 0 }]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.deviceId).toBe('hdv_l1');
  });

  it('coalesces notices made while the server is down (latest per automation with original time) and flushes on reconnect', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_n1',
        name: 'Notice 1',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 8 * * *' }, timeZone: 'UTC' }],
        actions: [{ kind: 'notify', message: 'Freezer warm.', severity: 'alert' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_n2',
        name: 'Notice 2',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 8 * * *' }, timeZone: 'UTC' }],
        actions: [{ kind: 'notify', message: 'Watering done.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();
    h.engine.setServerConnected(false);

    // Fire aut_n1 at 10:00, aut_n2 at 10:01, and aut_n1 again at 10:05.
    h.engine.triggerAutomation('aut_n1', { skipConditions: true });
    await h.engine.flush();
    await h.clock.advance(60_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_n2', { skipConditions: true });
    await h.engine.flush();
    await h.clock.advance(240_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_n1', { skipConditions: true });
    await h.engine.flush();

    expect(h.notices).toHaveLength(0);
    expect(h.engine.pendingNotices()).toHaveLength(2);

    // Reconnect at 10:20 -> flushes latest notice per automation in chronological order with original occurredAt!
    await h.clock.advance(15 * 60_000, () => h.engine.flush());
    h.engine.setServerConnected(true);
    await h.engine.flush();

    expect(h.notices).toHaveLength(2);
    expect(h.notices[0]).toMatchObject({
      automationId: 'aut_n2',
      message: 'Watering done.',
      occurredAt: Date.parse('2026-06-21T10:01:00Z'),
    });
    expect(h.notices[1]).toMatchObject({
      automationId: 'aut_n1',
      message: 'Freezer warm.',
      occurredAt: Date.parse('2026-06-21T10:05:00Z'),
    });
  });

  it('re-checks the allowlist right before running when a scene is edited between save and execution', async () => {
    const h = createHarness();
    h.engine.syncCapabilities([
      { info: cap({ deviceId: 'hdv_light', capabilityId: 'hcp_light' }), state: stateOf({ on: false }) },
      {
        info: cap({
          deviceId: 'hdv_lock',
          capabilityId: 'hcp_lock',
          kind: 'lock',
          deviceClass: 'door',
          actedWith: 'doors',
          seenWith: 'doors',
          meta: meta({ doorKind: 'lock' }),
        }),
        state: stateOf({ lockState: 'locked' }),
      },
    ]);
    const scene: HouseSceneDefinition = {
      id: 'hsc_evening',
      name: 'Evening',
      actions: [{ deviceId: 'hdv_light', capabilityId: 'hcp_light', command: { kind: 'turn_on' } }],
    };
    h.engine.syncScenes([scene]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_scene',
        name: 'Run scene',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 20 * * *' }, timeZone: 'UTC' }],
        actions: [{ kind: 'scene', sceneId: 'hsc_evening' }],
      }),
    ]);

    await h.engine.start();

    // Scene is later edited to include an unlock action -> run-time check refuses the entire scene!
    h.engine.syncScenes([
      {
        ...scene,
        actions: [
          ...scene.actions,
          { deviceId: 'hdv_lock', capabilityId: 'hcp_lock', command: { kind: 'door', command: 'unlock' } },
        ],
      },
    ]);

    h.engine.triggerAutomation('aut_scene', { skipConditions: true });
    await h.engine.flush();

    expect(h.calls).toHaveLength(0);
    expect(
      h.events.some(
        (e) =>
          e.kind === 'step_refused' &&
          e.code === 'scene_action_not_allowed' &&
          e.nestedCode === 'unlock_not_allowed',
      ),
    ).toBe(true);
  });

  it('retries failed deadline shutoffs on startup, caps repeated watering extensions, and refuses siren if alarm disarms mid-wait', async () => {
    // 1. Overdue deadline fails shutoff on first try (device offline) -> retries and succeeds later.
    const h = createHarness('2026-06-21T10:00:00Z');
    const waterCap = cap({
      deviceId: 'hdv_water',
      capabilityId: 'hcp_water',
      kind: 'valve',
      deviceClass: 'owner',
      actedWith: 'owner',
      seenWith: 'owner',
      isWateringValve: true,
      wateringMaxRunSeconds: 600,
    });
    h.engine.syncCapabilities([{ info: waterCap, state: stateOf({ on: true }) }]);

    let attempts = 0;
    h.setExecuteHandler(async () => {
      attempts += 1;
      return attempts === 1 ? { outcome: 'failed', errorCode: 'not_reached' } : { outcome: 'done' };
    });

    const startup = await h.engine.start({
      deadlines: [
        {
          id: 'hdl_retry',
          kind: 'watering',
          deviceId: 'hdv_water',
          capabilityId: 'hcp_water',
          automationId: 'aut_water',
          runId: 'hrun_old',
          startedAt: Date.parse('2026-06-21T09:45:00Z'),
          deadlineAt: Date.parse('2026-06-21T09:55:00Z'),
          shutoffCommand: { kind: 'turn_off' },
        },
      ],
    });
    expect(startup.enforcedDeadlines).toEqual([
      {
        deadlineId: 'hdl_retry',
        deviceId: 'hdv_water',
        capabilityId: 'hcp_water',
        status: 'retry_scheduled',
      },
    ]);
    expect(h.engine.snapshotDeadlines()).toHaveLength(1);

    // After 30s retry interval, shutoff succeeds and clears the deadline!
    await h.clock.advance(30_000, () => h.engine.flush());
    expect(attempts).toBe(2);
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);

    // 2. Repeated watering turn_on cannot extend past startedAt + wateringMaxRunSeconds (600s).
    h.setExecuteHandler(async () => ({ outcome: 'done' }));
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_water_loop',
        name: 'Water loop',
        version: 1,
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 10 }, timeZone: 'UTC' }],
        actions: [
          {
            kind: 'capability',
            deviceId: 'hdv_water',
            capabilityId: 'hcp_water',
            command: { kind: 'turn_on' },
            durationSeconds: 400,
          },
        ],
      }),
    ]);
    const t0 = h.clock.now();
    h.engine.triggerAutomation('aut_water_loop', { skipConditions: true });
    await h.engine.flush();
    expect(h.engine.snapshotDeadlines()[0]?.deadlineAt).toBe(t0 + 400_000);

    // Re-trigger at t0 + 350s for another 400s -> capped at t0 + 600s (NOT t0 + 750s)!
    await h.clock.advance(350_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_water_loop', { skipConditions: true });
    await h.engine.flush();
    expect(h.engine.snapshotDeadlines()[0]?.deadlineAt).toBe(t0 + 600_000);

    // 3. Alarm disarms during a wait step before the siren action -> siren refused at run time!
    const hSiren = createHarness('2026-06-21T12:00:00Z');
    hSiren.engine.syncCapabilities([
      {
        info: cap({
          deviceId: 'hdv_alarm',
          capabilityId: 'hcp_alarm',
          kind: 'alarm',
          deviceClass: 'door',
          actedWith: 'doors',
          seenWith: 'doors',
          meta: meta({ doorKind: 'alarm' }),
        }),
        state: stateOf({ alarmState: 'armed_away' }),
      },
      {
        info: cap({
          deviceId: 'hdv_siren',
          capabilityId: 'hcp_siren',
          kind: 'switch',
          deviceClass: 'owner',
          actedWith: 'owner',
          seenWith: 'owner',
          isSiren: true,
        }),
        state: stateOf({ on: false }),
      },
    ]);
    hSiren.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_delayed_siren',
        name: 'Delayed siren',
        version: 1,
        triggers: [{ kind: 'state', deviceId: 'hdv_alarm', capabilityId: 'hcp_alarm', to: 'triggered' }],
        actions: [
          { kind: 'wait', seconds: 10 },
          {
            kind: 'capability',
            deviceId: 'hdv_siren',
            capabilityId: 'hcp_siren',
            command: { kind: 'turn_on' },
          },
        ],
      }),
    ]);
    await hSiren.engine.start();

    hSiren.engine.onStateChange({
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await hSiren.engine.flush();
    await hSiren.clock.advance(5_000, () => hSiren.engine.flush());

    // Owner disarms alarm before the 10s delay ends.
    hSiren.engine.onStateChange({
      deviceId: 'hdv_alarm',
      capabilityId: 'hcp_alarm',
      state: stateOf({ alarmState: 'disarmed' }),
    });
    await hSiren.clock.advance(5_000, () => hSiren.engine.flush());

    expect(hSiren.calls).toHaveLength(0);
    expect(hSiren.events.some((e) => e.kind === 'step_refused' && e.code === 'siren_alarm_not_armed')).toBe(
      true,
    );
  });

  it('stops a running automation mid-async step when version bumps, and passes source-unit resolvedTemperature for climate', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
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

    const autoV1 = HouseAutomationDefinition.parse({
      id: 'aut_mid_async',
      name: 'Async version stop',
      version: 1,
      triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 15 }, timeZone: 'UTC' }],
      actions: [
        {
          kind: 'capability',
          deviceId: 'hdv_clim',
          capabilityId: 'hcp_clim',
          command: { kind: 'set_temperature', temperature: 20 },
        },
        { kind: 'capability', deviceId: 'hdv_l2', capabilityId: 'hcp_l2', command: { kind: 'turn_on' } },
      ],
    });
    h.engine.syncAutomations([autoV1]);

    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((r) => {
      markFirstStarted = r;
    });
    let resolveFirstStep!: (res: HouseAutomationExecuteResult) => void;
    h.setExecuteHandler(async (req) => {
      if (req.deviceId === 'hdv_clim') {
        markFirstStarted();
        return new Promise<HouseAutomationExecuteResult>((r) => {
          resolveFirstStep = r;
        });
      }
      return { outcome: 'done' };
    });

    await h.engine.start();
    h.engine.triggerAutomation('aut_mid_async', { skipConditions: true });
    await firstStarted;

    // Step 0 is in flight; verify command keeps house unit (20 °C) and context carries resolvedTemperature (68 °F).
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'set_temperature', temperature: 20 });
    expect(h.calls[0]?.context.resolvedTemperature).toBe(68);

    // Bump version while step 0 is in flight.
    h.engine.upsertAutomation({ ...autoV1, version: 2 });
    resolveFirstStep({ outcome: 'done' });
    await h.engine.flush();

    // Step 1 MUST NOT execute!
    expect(h.calls).toHaveLength(1);
    expect(h.events.some((e) => e.kind === 'run_stopped' && e.reason === 'version_changed')).toBe(true);
  });

  it('supports helper mode & numeric triggers, timer pause/resume/cancel, and suppresses self-made helper triggers', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncHelpers([
      { kind: 'mode', id: 'hhp_away', name: 'Away', initial: false },
      { kind: 'number', id: 'hhp_score', name: 'Score', min: 0, max: 100, step: 5, initial: 10 },
      { kind: 'timer', id: 'hhp_cook', name: 'Cook', defaultDurationSeconds: 60 },
    ]);
    h.engine.syncAutomations([
      HouseAutomationDefinition.parse({
        id: 'aut_mode',
        name: 'Away toggled',
        version: 1,
        triggers: [{ kind: 'helper', helperId: 'hhp_away', change: 'mode', to: true }],
        actions: [
          { kind: 'helper', helperId: 'hhp_away', operation: { op: 'mode_off' } },
          { kind: 'helper', helperId: 'hhp_away', operation: { op: 'mode_on' } },
          { kind: 'notify', message: 'Away active.', severity: 'info' },
        ],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_num',
        name: 'Score high',
        version: 1,
        triggers: [{ kind: 'helper', helperId: 'hhp_score', change: 'numeric', above: 50 }],
        actions: [{ kind: 'notify', message: 'High score.', severity: 'info' }],
      }),
      HouseAutomationDefinition.parse({
        id: 'aut_timer',
        name: 'Cook finished',
        version: 1,
        triggers: [{ kind: 'helper', helperId: 'hhp_cook', change: 'timer', event: 'finished' }],
        actions: [{ kind: 'notify', message: 'Dinner ready.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();

    // External toggle of Away triggers aut_mode ONCE (its own mode_off -> mode_on does NOT re-trigger it!).
    await h.engine.applyHelperOperation('hhp_away', { op: 'mode_on' });
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Away active.']);

    // Number helper crossing above 50 fires aut_num once.
    await h.engine.applyHelperOperation('hhp_score', { op: 'number_set', value: 60 });
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Away active.', 'High score.']);

    // Timer start (60s) -> pause at 20s (40s left) -> wait 50s (must not finish while paused) -> resume -> finishes 40s later!
    await h.engine.applyHelperOperation('hhp_cook', { op: 'timer_start', durationSeconds: 60 });
    await h.clock.advance(20_000, () => h.engine.flush());
    await h.engine.applyHelperOperation('hhp_cook', { op: 'timer_pause' });
    expect(h.engine.snapshotHelperStates().hhp_cook).toMatchObject({ status: 'paused', remainingMs: 40_000 });

    await h.clock.advance(50_000, () => h.engine.flush());
    expect(h.notices).toHaveLength(2);

    await h.engine.applyHelperOperation('hhp_cook', { op: 'timer_resume' });
    await h.clock.advance(40_000, () => h.engine.flush());
    expect(h.notices.map((n) => n.message)).toEqual(['Away active.', 'High score.', 'Dinner ready.']);
  });
});
