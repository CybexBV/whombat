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
} from './engine.js';
import {
  type HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  type HouseAutomationProgram,
  type HouseSceneDefinition,
  HouseSequenceDefinition,
} from './model.js';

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
  return HouseAutomationEntry.parse({ id, enabled, program: { revision: 1, ...program } });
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
    engineOpts?: Partial<HouseAutomationEngineOptions>;
    onDeadlineSetHook?: (dl: HouseAutomationDeadline) => void | Promise<void>;
    onDeadlineClearedHook?: (id: string, reason: HouseDeadlineClearReason) => void | Promise<void>;
    onPendingActionStartedHook?: () => void | Promise<void>;
    onHelperChangedHook?: () => void | Promise<void>;
    emitNoticeHook?: (n: HouseAutomationNotice) => void | Promise<void>;
  } = {},
) {
  const clock = new FakeClockAndTimers(startIso);
  const calls: RecordedCall[] = [];
  const notices: HouseAutomationNotice[] = [];
  const pendingNoticesSet: Array<{ ownerKey: string; notice: HouseAutomationNotice }> = [];
  const pendingNoticesCleared: string[] = [];
  const deadlinesSet: HouseAutomationDeadline[] = [];
  const deadlinesCleared: Array<{ id: string; reason: HouseDeadlineClearReason }> = [];
  const deadlineOps: string[] = [];
  const alarmFiringChanges: Array<number | null> = [];
  const events: HouseAutomationRunEvent[] = [];

  let executeHandler: (req: RecordedCall) => Promise<HouseAutomationExecuteResult> = async () => ({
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
      emitNotice: async (n) => {
        if (opts.emitNoticeHook) await opts.emitNoticeHook(n);
        notices.push(n);
      },
      onDeadlineSet: async (dl) => {
        deadlinesSet.push(dl);
        deadlineOps.push(`set:${dl.id}`);
        if (opts.onDeadlineSetHook) await opts.onDeadlineSetHook(dl);
      },
      onDeadlineCleared: (id, reason) => {
        deadlinesCleared.push({ id, reason });
        deadlineOps.push(`clear:${id}:${reason}`);
        if (opts.onDeadlineClearedHook) return opts.onDeadlineClearedHook(id, reason);
      },
      onPendingActionStarted: () => {
        if (opts.onPendingActionStartedHook) return opts.onPendingActionStartedHook();
      },
      onHelperChanged: () => {
        if (opts.onHelperChangedHook) return opts.onHelperChangedHook();
      },
      onAlarmFiringChanged: (at) => {
        alarmFiringChanges.push(at);
      },
      onPendingNoticeSet: (ownerKey, notice) => {
        pendingNoticesSet.push({ ownerKey, notice });
      },
      onPendingNoticeCleared: (ownerKey) => {
        pendingNoticesCleared.push(ownerKey);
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
    pendingNoticesSet,
    pendingNoticesCleared,
    deadlinesSet,
    deadlinesCleared,
    deadlineOps,
    alarmFiringChanges,
    events,
    setExecuteHandler(fn: (req: RecordedCall) => Promise<HouseAutomationExecuteResult>) {
      executeHandler = fn;
    },
  };
}

const VALVE = cap({
  deviceId: 'hdv_v',
  capabilityId: 'hcp_v',
  kind: 'valve',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isWateringValve: true,
  wateringMaxRunSeconds: 600,
  meta: meta({ deviceClass: 'watering' }),
});

const SIREN = cap({
  deviceId: 'hdv_s',
  capabilityId: 'hcp_s',
  kind: 'switch',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isSiren: true,
  meta: meta({ haDomain: 'siren' }),
});

const HW_SIREN = cap({
  deviceId: 'hdv_s_hw',
  capabilityId: 'hcp_s_hw',
  kind: 'switch',
  deviceClass: 'owner',
  actedWith: 'owner',
  seenWith: 'owner',
  isSiren: true,
  deviceEnforcesTimeLimit: true,
  meta: meta({ haDomain: 'siren' }),
});

const ALARM = cap({
  deviceId: 'hdv_a',
  capabilityId: 'hcp_a',
  kind: 'alarm',
  deviceClass: 'door',
  actedWith: 'doors',
  seenWith: 'doors',
  meta: meta({ doorKind: 'alarm' }),
});

// ---------------------------------------------------------------------------------------------------------------
// Sirens
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: siren safety limits', () => {
  it('caps total siren sound time at 5 minutes per alarm firing across chained turn_on steps (P3 repro)', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_siren', {
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_s',
            capabilityId: 'hcp_s',
            command: { kind: 'turn_on' },
            durationSeconds: 300,
          },
          { kind: 'wait', seconds: 301 },
          {
            kind: 'capability',
            deviceId: 'hdv_s',
            capabilityId: 'hcp_s',
            command: { kind: 'turn_on' },
            durationSeconds: 300,
          },
          { kind: 'wait', seconds: 301 },
          {
            kind: 'capability',
            deviceId: 'hdv_s',
            capabilityId: 'hcp_s',
            command: { kind: 'turn_on' },
            durationSeconds: 300,
          },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.engine.flush();
    await h.clock.advance(20 * 60_000, () => h.engine.flush());

    expect(h.calls.map((c) => c.command.kind)).toEqual(['turn_on', 'turn_off']);
    const refused = h.events.filter((e) => e.kind === 'step_refused');
    expect(refused).toHaveLength(2);
    expect(refused.every((e) => e.kind === 'step_refused' && e.code === 'siren_firing_limit_reached')).toBe(
      true,
    );
  });

  it('bounds remaining siren duration across a restart mid-firing and resets budget on a new firing after disarm', async () => {
    const t0 = Date.parse('2026-06-21T10:00:00Z');
    // Restart 200s into an active firing -> only 100s left in this firing!
    const h = createHarness('2026-06-21T10:03:20Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'triggered', lastChanged: '2026-06-21T10:00:00Z' }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_siren', {
        triggers: [
          { kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered', forSeconds: 190 },
        ],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_s',
            capabilityId: 'hcp_s',
            command: { kind: 'turn_on' },
            durationSeconds: 300,
          },
        ],
      }),
    ]);

    await h.engine.start({ alarmFiringStartedAt: t0, lastActiveAt: Date.parse('2026-06-21T10:03:05Z') });
    await h.engine.flush();
    // Firing started at 10:00:00, now is 10:03:20 -> only 100s left until 10:05:00!
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.context.durationSeconds).toBe(100);
    expect(h.deadlinesSet[0]?.deadlineAt).toBe(t0 + 300_000);

    // Alarm disarms and then re-arms and triggers a fresh firing -> fresh 300s budget!
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'disarmed' }),
    });
    await h.engine.flush();
    h.calls.length = 0;

    await h.clock.advance(400_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'armed_away' }),
    });
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.clock.advance(190_000, () => h.engine.flush());

    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.context.durationSeconds).toBe(110);
  });

  it('re-checks allowlist after onDeadlineSet resolves and refuses siren turn_on if disarmed mid-write (P6 repro)', async () => {
    let release!: () => void;
    const h = createHarness('2026-06-21T10:00:00Z', {
      onDeadlineSetHook: () =>
        new Promise<void>((r) => {
          release = r;
        }),
    });
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_siren', {
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          { kind: 'capability', deviceId: 'hdv_s', capabilityId: 'hcp_s', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    await h.engine.start();
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await Promise.resolve();

    // Disarm arrives while onDeadlineSet is still pending.
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'disarmed' }),
    });
    await Promise.resolve();

    release();
    await h.engine.flush();

    expect(h.calls.some((c) => c.command.kind === 'turn_on')).toBe(false);
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);
    expect(h.events.some((e) => e.kind === 'step_refused' && e.code === 'siren_alarm_not_armed')).toBe(true);
  });

  it('re-checks run revision after onDeadlineSet resolves and aborts before sending command if edited', async () => {
    let release!: () => void;
    const h = createHarness('2026-06-21T10:00:00Z', {
      onDeadlineSetHook: () =>
        new Promise<void>((r) => {
          release = r;
        }),
    });
    const entry = makeEntry('aut_water', {
      triggers: [{ kind: 'event', deviceId: 'hdv_v', capabilityId: 'hcp_v' }],
      steps: [
        {
          kind: 'capability',
          deviceId: 'hdv_v',
          capabilityId: 'hcp_v',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
        },
      ],
    });
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([entry]);

    await h.engine.start();
    h.engine.onEvent({ deviceId: 'hdv_v', capabilityId: 'hcp_v', eventKind: 'press', at: h.clock.now() });
    await Promise.resolve();

    // Automation disabled while deadline write is pending.
    h.engine.upsertAutomation({ ...entry, enabled: false, program: { ...entry.program, revision: 2 } });
    release();
    await h.engine.flush();

    expect(h.calls).toHaveLength(0);
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);
  });

  it('switches off EVERY siren capability on disarm, including hardware-timed sirens without an active deadline', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: HW_SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_siren_hw', {
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_s_hw',
            capabilityId: 'hcp_s_hw',
            command: { kind: 'turn_on' },
            durationSeconds: 300,
          },
        ],
      }),
    ]);
    h.setExecuteHandler(async (req) => ({
      outcome: 'done',
      deviceEnforcedTimeLimit: req.deviceId === 'hdv_s_hw',
    }));

    await h.engine.start();
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.engine.flush();

    // Hardware-timed siren cleared its own deadline on start.
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);
    expect(h.deadlinesCleared.some((c) => c.reason === 'device_enforced')).toBe(true);

    // Disarming must still send turn_off to BOTH hdv_s_hw and hdv_s!
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'disarmed' }),
    });
    await h.engine.flush();

    const offDevices = h.calls
      .filter((c) => c.command.kind === 'turn_off' && c.context.isDeadlineShutoff)
      .map((c) => c.deviceId)
      .sort();
    expect(offDevices).toEqual(['hdv_s', 'hdv_s_hw']);
  });

  it('requires both host alarm status and live alarm capability state to agree when both exist', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_siren', {
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          { kind: 'capability', deviceId: 'hdv_s', capabilityId: 'hcp_s', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    await h.engine.start();

    // Host says armed+not-firing while live alarm triggers -> refused (disagreement).
    h.engine.setAlarmStatus({ armed: true, firing: false });
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.events.some((e) => e.kind === 'step_refused' && e.code === 'siren_alarm_not_firing')).toBe(true);

    // Reverse disagreement: host says armed+firing while live alarm is only armed_away -> still not firing!
    h.events.length = 0;
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'armed_away' }),
    });
    h.engine.setAlarmStatus({ armed: true, firing: true });
    // Triggering after resetting with a 1s wait, then live alarm drops back to armed_away before turn_on!
    h.engine.syncAutomations([
      makeEntry('aut_siren', {
        revision: 2,
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          { kind: 'wait', seconds: 5 },
          { kind: 'capability', deviceId: 'hdv_s', capabilityId: 'hcp_s', command: { kind: 'turn_on' } },
        ],
      }),
    ]);
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.engine.flush();
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'armed_away' }),
    });
    await h.clock.advance(5_000, () => h.engine.flush());
    expect(h.calls.filter((c) => c.command.kind === 'turn_on')).toHaveLength(0);
    expect(h.events.some((e) => e.kind === 'step_refused' && e.code === 'siren_alarm_not_firing')).toBe(true);

    // Both host and live alarm agree on armed+firing -> allowed!
    h.calls.length = 0;
    h.engine.onStateChange({
      deviceId: 'hdv_a',
      capabilityId: 'hcp_a',
      state: stateOf({ alarmState: 'triggered' }),
    });
    await h.clock.advance(5_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_on' });
  });

  it('refuses siren at run time when triggered manually or by a non-alarm automation', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'triggered' }) },
      { info: cap({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', kind: 'button' }), state: stateOf() },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_alarm_only', {
        triggers: [{ kind: 'state', deviceId: 'hdv_a', capabilityId: 'hcp_a', to: 'triggered' }],
        steps: [
          { kind: 'capability', deviceId: 'hdv_s', capabilityId: 'hcp_s', command: { kind: 'turn_on' } },
        ],
      }),
      makeEntry('aut_btn_siren', {
        triggers: [{ kind: 'event', deviceId: 'hdv_btn', capabilityId: 'hcp_btn' }],
        steps: [
          { kind: 'capability', deviceId: 'hdv_s', capabilityId: 'hcp_s', command: { kind: 'turn_on' } },
        ],
      }),
    ]);

    await h.engine.start();

    // Even while alarm is firing, manual trigger and button trigger are both refused!
    h.engine.triggerAutomation('aut_alarm_only', { skipConditions: true });
    h.engine.onEvent({ deviceId: 'hdv_btn', capabilityId: 'hcp_btn', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();

    expect(h.calls).toHaveLength(0);
    const refused = h.events.filter((e) => e.kind === 'step_refused');
    expect(refused).toHaveLength(2);
    expect(refused.every((e) => e.kind === 'step_refused' && e.code === 'siren_requires_alarm_trigger')).toBe(
      true,
    );
  });

  it('switches off sirens at start when alarm disarmed or stopped firing during downtime (with or without deadline)', async () => {
    const t0 = Date.parse('2026-06-21T10:00:00Z');
    const savedDl: HouseAutomationDeadline = {
      id: 'hdl_siren_down',
      kind: 'siren',
      deviceId: 'hdv_s',
      capabilityId: 'hcp_s',
      automationId: 'aut_siren',
      runId: 'hrun_x',
      startedAt: t0,
      deadlineAt: t0 + 300_000,
      shutoffCommand: { kind: 'turn_off' },
    };

    // Disarmed while down with saved siren deadline -> turned off immediately at start, not 4 minutes later.
    const h1 = createHarness('2026-06-21T10:01:00Z');
    h1.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: true }) },
      { info: ALARM, state: stateOf({ alarmState: 'disarmed' }) },
    ]);
    await h1.engine.start({ deadlines: [savedDl], alarmFiringStartedAt: t0, lastActiveAt: t0 + 50_000 });
    await h1.engine.flush();
    expect(h1.calls.filter((c) => c.command.kind === 'turn_off')).toHaveLength(1);
    expect(h1.engine.snapshotDeadlines()).toHaveLength(0);
    expect(h1.alarmFiringChanges).toEqual([null]);
    await h1.clock.advance(250_000, () => h1.engine.flush());
    expect(h1.calls.filter((c) => c.command.kind === 'turn_off')).toHaveLength(1);

    // Armed but no longer firing at start with saved siren deadline -> turned off at start.
    const h2 = createHarness('2026-06-21T10:01:00Z');
    h2.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: true }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    await h2.engine.start({ deadlines: [savedDl], alarmFiringStartedAt: t0, lastActiveAt: t0 + 50_000 });
    await h2.engine.flush();
    expect(h2.calls.filter((c) => c.command.kind === 'turn_off')).toHaveLength(1);

    // Hardware-timed siren (no saved deadline) reported on while disarmed at start -> turned off at start.
    const h3 = createHarness('2026-06-21T10:01:00Z');
    h3.engine.syncCapabilities([
      { info: HW_SIREN, state: stateOf({ on: true }) },
      { info: ALARM, state: stateOf({ alarmState: 'disarmed' }) },
    ]);
    await h3.engine.start({ lastActiveAt: t0 + 50_000 });
    await h3.engine.flush();
    expect(h3.calls).toHaveLength(1);
    expect(h3.calls[0]).toMatchObject({ deviceId: 'hdv_s_hw', command: { kind: 'turn_off' } });
  });

  it('persists firing start settled at start-up and prefers a newer alarm start over a stale saved one', async () => {
    const t0 = Date.parse('2026-06-21T10:00:00Z');

    // Firing at start with no saved value -> saves settled firing start so a second restart cannot reset the 5m cap.
    const h1 = createHarness('2026-06-21T10:01:00Z');
    h1.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'triggered' }) },
    ]);
    await h1.engine.start({ lastActiveAt: t0 });
    expect(h1.alarmFiringChanges).toEqual([Date.parse('2026-06-21T10:01:00Z')]);

    // Stale persisted firing start (10:00) vs newer host firingStartedAt (11:59:55) -> prefers newer start!
    const tNew = Date.parse('2026-06-21T12:00:00Z');
    const h2 = createHarness('2026-06-21T12:00:00Z');
    h2.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'triggered' }) },
    ]);
    h2.engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: tNew - 5_000 });
    await h2.engine.start({ alarmFiringStartedAt: t0, lastActiveAt: tNew - 10_000 });
    expect(h2.alarmFiringChanges).toEqual([tNew - 5_000]);
  });

  it('does not repeat siren turn_off commands on unrelated capability updates while disarmed', async () => {
    const light = cap({});
    const h = createHarness('2026-06-21T10:10:00Z');
    h.engine.syncCapabilities([
      { info: SIREN, state: stateOf({ on: true }) },
      { info: ALARM, state: stateOf({ alarmState: 'disarmed' }) },
      { info: light, state: stateOf({ on: false }) },
    ]);
    await h.engine.start();
    await h.engine.flush();
    expect(h.calls).toHaveLength(1); // once at start

    for (let i = 0; i < 20; i++) {
      h.engine.upsertCapability(light, stateOf({ on: i % 2 === 0, brightness: i }));
    }
    await h.engine.flush();
    expect(h.calls).toHaveLength(1); // zero extra siren commands from 20 light updates
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Watering Deadlines & Random IDs
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: watering deadlines and restart-safe ids', () => {
  it('generates non-colliding random deadline ids after restart (P1 repro)', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_water', {
        triggers: [{ kind: 'event', deviceId: 'hdv_v', capabilityId: 'hcp_v' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_v',
            capabilityId: 'hcp_v',
            command: { kind: 'turn_on' },
            durationSeconds: 600,
          },
        ],
      }),
    ]);

    const persisted: HouseAutomationDeadline = {
      id: 'hdl_1',
      kind: 'watering',
      deviceId: 'hdv_old',
      capabilityId: 'hcp_old',
      automationId: 'aut_old',
      runId: 'hrun_9',
      startedAt: h.clock.now() - 60_000,
      deadlineAt: h.clock.now() + 300_000,
      shutoffCommand: { kind: 'turn_off' },
    };
    await h.engine.start({ deadlines: [persisted] });
    h.engine.onEvent({ deviceId: 'hdv_v', capabilityId: 'hcp_v', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();

    expect(h.deadlinesSet).toHaveLength(1);
    expect(h.deadlinesSet[0]?.id).not.toBe('hdl_1');
    expect(h.deadlinesSet[0]?.id).toMatch(/^hdl_[A-Za-z0-9_-]{12}$/);
    expect(h.calls[0]?.context.runId).toMatch(/^hrun_[A-Za-z0-9_-]{12}$/);
    expect(h.calls[0]?.context.contextId).toMatch(/^hctx_[A-Za-z0-9_-]{12}$/);
    expect(h.engine.snapshotDeadlines()).toHaveLength(2);
  });

  it('keeps a watering deadline when a routine off poll arrives while turn_on is in flight (P2 repro)', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_water', {
        triggers: [{ kind: 'event', deviceId: 'hdv_v', capabilityId: 'hcp_v' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_v',
            capabilityId: 'hcp_v',
            command: { kind: 'turn_on' },
            durationSeconds: 600,
          },
        ],
      }),
    ]);
    await h.engine.start();

    h.setExecuteHandler(async () => {
      h.engine.onStateChange({ deviceId: 'hdv_v', capabilityId: 'hcp_v', state: stateOf({ on: false }) });
      return { outcome: 'done' };
    });

    h.engine.onEvent({ deviceId: 'hdv_v', capabilityId: 'hcp_v', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();

    expect(h.engine.snapshotDeadlines()).toHaveLength(1);
    expect(h.deadlinesCleared).toHaveLength(0);

    // A stale off poll from BEFORE start does not clear it either; a genuine off AFTER start does.
    h.engine.onStateChange({
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      state: stateOf({ on: false, lastChanged: '2026-06-21T09:55:00Z' }),
    });
    await h.engine.flush();
    expect(h.engine.snapshotDeadlines()).toHaveLength(1);

    h.engine.onStateChange({
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      state: stateOf({ on: false, lastChanged: '2026-06-21T10:01:00Z' }),
    });
    await h.engine.flush();
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);
    expect(h.deadlinesCleared).toEqual([{ id: h.deadlinesSet[0]?.id as string, reason: 'turned_off' }]);
  });

  it('treats a thrown executeCapabilityAction error as not_confirmed and keeps the watering deadline armed (P2b repro)', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_water', {
        triggers: [{ kind: 'event', deviceId: 'hdv_v', capabilityId: 'hcp_v' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_v',
            capabilityId: 'hcp_v',
            command: { kind: 'turn_on' },
            durationSeconds: 600,
          },
        ],
      }),
    ]);
    await h.engine.start();

    h.setExecuteHandler(async () => {
      throw new Error('timeout');
    });

    h.engine.onEvent({ deviceId: 'hdv_v', capabilityId: 'hcp_v', eventKind: 'press', at: h.clock.now() });
    await h.engine.flush();

    expect(h.engine.snapshotDeadlines()).toHaveLength(1);
    expect(h.deadlinesCleared).toHaveLength(0);
    expect(
      h.events.some(
        (e) => e.kind === 'step_executed' && e.actionKind === 'capability' && e.outcome === 'not_confirmed',
      ),
    ).toBe(true);
  });

  it('saves the new deadline before clearing the old replaced one and caps repeated extensions', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_water', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 10 }, timeZone: 'UTC' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_v',
            capabilityId: 'hcp_v',
            command: { kind: 'turn_on' },
            durationSeconds: 400,
          },
        ],
      }),
    ]);

    await h.engine.start();
    const t0 = h.clock.now();
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    const firstId = h.deadlinesSet[0]?.id as string;
    expect(h.engine.snapshotDeadlines()[0]?.deadlineAt).toBe(t0 + 400_000);

    await h.clock.advance(350_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_water', { skipConditions: true });
    await h.engine.flush();
    const secondId = h.deadlinesSet[1]?.id as string;

    // New deadline saved BEFORE old deadline cleared, and capped at t0 + 600s!
    expect(h.deadlineOps).toEqual([`set:${firstId}`, `set:${secondId}`, `clear:${firstId}:replaced`]);
    expect(h.engine.snapshotDeadlines()[0]?.deadlineAt).toBe(t0 + 600_000);
  });

  it('enforces overdue deadlines on startup with retries when a valve is briefly offline', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);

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
          deviceId: 'hdv_v',
          capabilityId: 'hcp_v',
          automationId: 'aut_water',
          runId: 'hrun_old',
          startedAt: Date.parse('2026-06-21T09:45:00Z'),
          deadlineAt: Date.parse('2026-06-21T09:55:00Z'),
          shutoffCommand: { kind: 'turn_off' },
        },
      ],
    });
    expect(startup.enforcedDeadlines).toEqual([
      { deadlineId: 'hdl_retry', deviceId: 'hdv_v', capabilityId: 'hcp_v', status: 'retry_scheduled' },
    ]);

    await h.clock.advance(30_000, () => h.engine.flush());
    expect(attempts).toBe(2);
    expect(h.engine.snapshotDeadlines()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Crash Recovery, Held Trigger Survival, Throws, Step Budget & Offline Notices
// ---------------------------------------------------------------------------------------------------------------

describe('house automation engine: recovery, holds, host throws, budgets, and offline notices', () => {
  it('skips interrupted actions older than 60 seconds as stale (P5 repro) and replays recent idempotent ones', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([
      { info: ALARM, state: stateOf({ alarmState: 'disarmed' }) },
      { info: cap({ deviceId: 'hdv_l1', capabilityId: 'hcp_l1' }), state: stateOf({ on: false }) },
      { info: VALVE, state: stateOf({ on: false }) },
    ]);
    h.engine.syncAutomations([
      makeEntry('aut_arm', {
        revision: 1,
        triggers: [{ kind: 'presence', event: 'everyone_away' }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_a',
            capabilityId: 'hcp_a',
            command: { kind: 'door', command: 'arm_away' },
          },
        ],
      }),
    ]);

    const rep = await h.engine.start({
      pendingActions: [
        // 8 hours old -> stale, MUST NOT replay!
        {
          runId: 'hrun_old',
          automationId: 'aut_arm',
          sequenceId: null,
          revision: 1,
          stepIndex: 0,
          deviceId: 'hdv_a',
          capabilityId: 'hcp_a',
          command: { kind: 'door', command: 'arm_away' },
          contextId: 'hctx_old',
          startedAt: h.clock.now() - 8 * 3_600_000,
        },
        // 15 seconds old, idempotent, current revision -> replays!
        {
          runId: 'hrun_recent',
          automationId: 'aut_arm',
          sequenceId: null,
          revision: 1,
          stepIndex: 0,
          deviceId: 'hdv_l1',
          capabilityId: 'hcp_l1',
          command: { kind: 'turn_off' },
          contextId: 'hctx_recent',
          startedAt: h.clock.now() - 15_000,
        },
        // Recent but non-idempotent watering turn_on -> uncertain!
        {
          runId: 'hrun_water',
          automationId: 'aut_arm',
          sequenceId: null,
          revision: 1,
          stepIndex: 1,
          deviceId: 'hdv_v',
          capabilityId: 'hcp_v',
          command: { kind: 'turn_on' },
          durationSeconds: 300,
          contextId: 'hctx_w',
          startedAt: h.clock.now() - 5_000,
        },
      ],
    });

    expect(rep.skippedStaleActions).toEqual([{ runId: 'hrun_old', stepIndex: 0 }]);
    expect(rep.replayedActions).toEqual([{ runId: 'hrun_recent', stepIndex: 0, outcome: 'done' }]);
    expect(rep.uncertainActions).toEqual([{ runId: 'hrun_water', stepIndex: 1, reason: 'not_idempotent' }]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.deviceId).toBe('hdv_l1');
  });

  it('rebuilds future holds across restarts and fires overdue holds once only within (lastActiveAt, now]', async () => {
    const motionCap = cap({
      deviceId: 'hdv_m',
      capabilityId: 'hcp_m',
      kind: 'binary',
      readOnly: true,
      actedWith: 'none',
    });
    const holdEntry = makeEntry('aut_hold', {
      triggers: [{ kind: 'state', deviceId: 'hdv_m', capabilityId: 'hcp_m', to: 'off', forSeconds: 60 }],
      steps: [{ kind: 'notify', message: 'Cleared.', severity: 'info' }],
    });

    // 1. In-progress hold: changed 20s ago -> 40s left -> rebuilt on start and fires at +40s!
    const hFuture = createHarness('2026-06-21T10:00:20Z');
    hFuture.engine.syncCapabilities([
      { info: motionCap, state: stateOf({ on: false, lastChanged: '2026-06-21T10:00:00Z' }) },
    ]);
    hFuture.engine.syncAutomations([holdEntry]);
    const rFuture = await hFuture.engine.start();
    expect(rFuture.rebuiltHolds).toBe(1);
    expect(rFuture.firedOverdueHolds).toBe(0);
    await hFuture.clock.advance(39_000, () => hFuture.engine.flush());
    expect(hFuture.notices).toHaveLength(0);
    await hFuture.clock.advance(1_000, () => hFuture.engine.flush());
    expect(hFuture.notices).toHaveLength(1);

    // 2. Overdue during downtime: changed at 10:00:00 (due 10:01:00), down from 10:00:30 to 10:01:30 -> fires once at start!
    const hOverdue = createHarness('2026-06-21T10:01:30Z');
    hOverdue.engine.syncCapabilities([
      { info: motionCap, state: stateOf({ on: false, lastChanged: '2026-06-21T10:00:00Z' }) },
    ]);
    hOverdue.engine.syncAutomations([holdEntry]);
    const rOverdue = await hOverdue.engine.start({ lastActiveAt: Date.parse('2026-06-21T10:00:30Z') });
    await hOverdue.engine.flush();
    expect(rOverdue.firedOverdueHolds).toBe(1);
    expect(hOverdue.notices).toHaveLength(1);

    // 3. Already matured before shutdown (lastActiveAt = 10:01:10 >= dueAt 10:01:00) -> does NOT double-fire!
    const hAlready = createHarness('2026-06-21T10:02:00Z');
    hAlready.engine.syncCapabilities([
      { info: motionCap, state: stateOf({ on: false, lastChanged: '2026-06-21T10:00:00Z' }) },
    ]);
    hAlready.engine.syncAutomations([holdEntry]);
    const rAlready = await hAlready.engine.start({ lastActiveAt: Date.parse('2026-06-21T10:01:10Z') });
    await hAlready.engine.flush();
    expect(rAlready.firedOverdueHolds).toBe(0);
    expect(hAlready.notices).toHaveLength(0);

    // 4. Cold start without lastActiveAt does NOT fire a stale stretch from hours ago.
    const hCold = createHarness('2026-06-21T10:02:00Z');
    hCold.engine.syncCapabilities([
      { info: motionCap, state: stateOf({ on: false, lastChanged: '2026-06-21T07:00:00Z' }) },
    ]);
    hCold.engine.syncAutomations([holdEntry]);
    const rCold = await hCold.engine.start();
    await hCold.engine.flush();
    expect(rCold.firedOverdueHolds).toBe(0);
    expect(hCold.notices).toHaveLength(0);

    // 5. Helper hold also rebuilds from changedAt on start.
    const hHelper = createHarness('2026-06-21T10:00:20Z');
    hHelper.engine.syncHelpers([{ kind: 'mode', id: 'hhp_vac', name: 'Vacation', initial: false }]);
    hHelper.engine.syncAutomations([
      makeEntry('aut_hh', {
        triggers: [{ kind: 'helper', helperId: 'hhp_vac', change: 'mode', to: true, forSeconds: 60 }],
        steps: [{ kind: 'notify', message: 'Vacation held.', severity: 'info' }],
      }),
    ]);
    await hHelper.engine.start({
      helperStates: { hhp_vac: { kind: 'mode', on: true, changedAt: Date.parse('2026-06-21T10:00:00Z') } },
    });
    await hHelper.clock.advance(40_000, () => hHelper.engine.flush());
    expect(hHelper.notices.map((n) => n.message)).toEqual(['Vacation held.']);
  });

  it('buffers a failing notice without stopping the run and delivers it once reconnected', async () => {
    let fail = true;
    const h = createHarness('2026-06-21T10:00:00Z', {
      emitNoticeHook: async () => {
        if (fail) throw new Error('server link dropped');
      },
    });
    h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    h.engine.syncAutomations([
      makeEntry('aut_n', {
        mode: 'ignore',
        triggers: [{ kind: 'event', deviceId: 'hdv_light', capabilityId: 'hcp_light' }],
        steps: [
          { kind: 'notify', message: 'Doorbell', severity: 'info' },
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
    h.engine.onEvent({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      eventKind: 'press',
      at: h.clock.now(),
    });
    await h.engine.flush();

    // Notice was buffered (not lost), and the subsequent turn_on step still ran!
    expect(h.engine.pendingNotices()).toHaveLength(1);
    expect(h.pendingNoticesSet).toHaveLength(1);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.command).toEqual({ kind: 'turn_on' });
    expect(h.engine.activeRunIds()).toEqual([]);

    // Once link recovers, the buffered notice delivers cleanly.
    fail = false;
    h.engine.setServerConnected(true);
    await h.engine.flush();
    expect(h.notices.map((n) => n.message)).toEqual(['Doorbell']);
    expect(h.engine.pendingNotices()).toHaveLength(0);
  });

  it('catches throwing host persistence callbacks as step_error without wedging ignore-mode runs', async () => {
    const proc = (
      globalThis as {
        process?: {
          on?: (event: string, fn: () => void) => void;
          off?: (event: string, fn: () => void) => void;
        };
      }
    ).process;
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    proc?.on?.('unhandledRejection', onUnhandled);
    try {
      let fail = true;
      const h = createHarness('2026-06-21T10:00:00Z', {
        onPendingActionStartedHook: async () => {
          if (fail) throw new Error('disk full');
        },
      });
      h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
      h.engine.syncAutomations([
        makeEntry('aut_n', {
          mode: 'ignore',
          triggers: [{ kind: 'event', deviceId: 'hdv_light', capabilityId: 'hcp_light' }],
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

      h.engine.onEvent({
        deviceId: 'hdv_light',
        capabilityId: 'hcp_light',
        eventKind: 'press',
        at: h.clock.now(),
      });
      await h.engine.flush();
      expect(h.engine.activeRunIds()).toEqual([]);
      expect(h.calls).toHaveLength(0);
      expect(h.events.some((e) => e.kind === 'run_stopped' && e.reason === 'step_error')).toBe(true);

      fail = false;
      h.engine.onEvent({
        deviceId: 'hdv_light',
        capabilityId: 'hcp_light',
        eventKind: 'press',
        at: h.clock.now(),
      });
      await h.engine.flush();
      expect(h.engine.activeRunIds()).toEqual([]);
      expect(h.calls).toHaveLength(1);
      expect(unhandled).toBe(0);
    } finally {
      proc?.off?.('unhandledRejection', onUnhandled);
    }
  });

  it('enforces overdue deadlines first and stays started even when save hooks fail during start() or tick()', async () => {
    const t0 = Date.parse('2026-06-21T10:00:00Z');
    const overdueValve: HouseAutomationDeadline = {
      id: 'hdl_v',
      kind: 'watering',
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      automationId: 'aut_w',
      runId: 'hrun_w',
      startedAt: t0,
      deadlineAt: t0 + 300_000,
      shutoffCommand: { kind: 'turn_off' },
    };

    // 1. Failing onHelperChanged during start() must NOT prevent overdue valve shutoff or leave engine stopped.
    const h1 = createHarness('2026-06-21T10:10:00Z', {
      onHelperChangedHook: async () => {
        throw new Error('disk full');
      },
    });
    h1.engine.syncCapabilities([
      { info: VALVE, state: stateOf({ on: true }) },
      { info: SIREN, state: stateOf({ on: false }) },
      { info: ALARM, state: stateOf({ alarmState: 'armed_away' }) },
    ]);
    h1.engine.syncHelpers([{ kind: 'timer', id: 'hhp_t', name: 'T', defaultDurationSeconds: 10 }]);
    await expect(
      h1.engine.start({
        deadlines: [overdueValve],
        helperStates: {
          hhp_t: {
            kind: 'timer',
            status: 'running',
            durationSeconds: 10,
            endsAt: t0 + 10_000,
            remainingMs: null,
            changedAt: t0,
          },
        },
        lastActiveAt: t0 + 20_000,
      }),
    ).resolves.toMatchObject({
      enforcedDeadlines: [{ deadlineId: 'hdl_v', status: 'turned_off' }],
    });
    expect(h1.calls.some((c) => c.deviceId === 'hdv_v' && c.command.kind === 'turn_off')).toBe(true);

    // 2. Failing onDeadlineCleared during start() must NOT abort start() or stop the wake loop.
    const h2 = createHarness('2026-06-21T10:10:00Z', {
      onDeadlineClearedHook: async () => {
        throw new Error('db locked');
      },
    });
    h2.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);
    await expect(h2.engine.start({ deadlines: [overdueValve] })).resolves.toMatchObject({
      enforcedDeadlines: [{ deadlineId: 'hdl_v', status: 'turned_off' }],
    });
    expect(h2.engine.snapshotDeadlines()).toHaveLength(0);

    // 3. Synchronously throwing onHelperChanged inside tick() must NOT crash the timer or drop later valve deadlines.
    const h3 = createHarness('2026-06-21T10:00:00Z', {
      onHelperChangedHook: () => {
        throw new Error('db down');
      },
    });
    h3.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: false }) }]);
    h3.engine.syncHelpers([{ kind: 'timer', id: 'hhp_t', name: 'T', defaultDurationSeconds: 10 }], {
      hhp_t: {
        kind: 'timer',
        status: 'running',
        durationSeconds: 10,
        endsAt: t0 + 10_000,
        remainingMs: null,
        changedAt: t0,
      },
    });
    h3.engine.syncAutomations([
      makeEntry('aut_w', {
        triggers: [{ kind: 'schedule', timeZone: 'UTC', schedule: { kind: 'interval', everyMinutes: 1440 } }],
        steps: [
          {
            kind: 'capability',
            deviceId: 'hdv_v',
            capabilityId: 'hcp_v',
            command: { kind: 'turn_on' },
            durationSeconds: 60,
          },
        ],
      }),
    ]);
    await h3.engine.start();
    h3.engine.triggerAutomation('aut_w', { skipConditions: true });
    await h3.engine.flush();
    await h3.clock.advance(120_000, () => h3.engine.flush());
    expect(h3.calls.map((c) => c.command.kind)).toEqual(['turn_on', 'turn_off']);
  });

  it('enforces the per-run step budget to stop runtime sequence fan-out cleanly', async () => {
    const h = createHarness('2026-06-21T10:00:00Z', { engineOpts: { maxStepsPerRun: 25 } });
    h.engine.syncCapabilities([{ info: cap({}), state: stateOf({ on: false }) }]);
    const leafSeq = HouseSequenceDefinition.parse({
      id: 'hsq_leaf',
      name: 'Leaf',
      revision: 1,
      steps: Array.from({ length: 10 }, () => ({
        kind: 'capability' as const,
        deviceId: 'hdv_light',
        capabilityId: 'hcp_light',
        command: { kind: 'turn_on' as const },
      })),
    });
    h.engine.syncSequences([leafSeq]);
    h.engine.syncAutomations([
      makeEntry('aut_big', {
        triggers: [{ kind: 'event', deviceId: 'hdv_light', capabilityId: 'hcp_light' }],
        steps: Array.from({ length: 10 }, () => ({ kind: 'sequence' as const, sequenceId: 'hsq_leaf' })),
      }),
    ]);

    await h.engine.start();
    h.engine.onEvent({
      deviceId: 'hdv_light',
      capabilityId: 'hcp_light',
      eventKind: 'press',
      at: h.clock.now(),
    });
    await h.engine.flush();

    expect(h.calls.length).toBeLessThanOrEqual(25);
    expect(h.engine.activeRunIds()).toEqual([]);
    expect(h.events.some((e) => e.kind === 'run_stopped' && e.reason === 'step_budget_exceeded')).toBe(true);
  });

  it('persists offline notices through the host port and restores and flushes them after restart', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncAutomations([
      makeEntry('aut_n1', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 8 * * *' }, timeZone: 'UTC' }],
        steps: [{ kind: 'notify', message: 'Freezer warm.', severity: 'alert' }],
      }),
      makeEntry('aut_n2', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 8 * * *' }, timeZone: 'UTC' }],
        steps: [{ kind: 'notify', message: 'Watering done.', severity: 'info' }],
      }),
    ]);

    await h.engine.start();
    h.engine.setServerConnected(false);

    h.engine.triggerAutomation('aut_n1', { skipConditions: true });
    await h.engine.flush();
    await h.clock.advance(60_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_n2', { skipConditions: true });
    await h.engine.flush();
    await h.clock.advance(240_000, () => h.engine.flush());
    h.engine.triggerAutomation('aut_n1', { skipConditions: true });
    await h.engine.flush();

    expect(h.notices).toHaveLength(0);
    expect(h.pendingNoticesSet.length).toBe(3);
    const persisted = h.engine.pendingNotices();
    expect(persisted).toHaveLength(2);

    // Restart into a new engine while online: restores persisted notices and delivers them chronologically!
    const h2 = createHarness('2026-06-21T10:20:00Z');
    await h2.engine.start({ pendingNotices: persisted });
    await h2.engine.flush();

    expect(h2.notices).toHaveLength(2);
    expect(h2.notices[0]).toMatchObject({
      automationId: 'aut_n2',
      occurredAt: Date.parse('2026-06-21T10:01:00Z'),
    });
    expect(h2.notices[1]).toMatchObject({
      automationId: 'aut_n1',
      occurredAt: Date.parse('2026-06-21T10:05:00Z'),
    });
    expect(h2.pendingNoticesCleared).toEqual(['aut:aut_n2', 'aut:aut_n1']);
    expect(h2.engine.pendingNotices()).toHaveLength(0);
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
      makeEntry('aut_scene', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'cron', expr: '0 20 * * *' }, timeZone: 'UTC' }],
        steps: [{ kind: 'scene', sceneId: 'hsc_evening' }],
      }),
    ]);

    await h.engine.start();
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
});

describe('house automation engine: held triggers and deadlines from the other engine', () => {
  it('holds schedule and state starts, then starts only what the newest revision still has', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    const light = cap({ deviceId: 'hdv_l', capabilityId: 'hcp_l' });
    const motion = cap({ deviceId: 'hdv_m', capabilityId: 'hcp_m', kind: 'binary', readOnly: true });
    h.engine.syncCapabilities([
      { info: light, state: stateOf({ on: false }) },
      { info: motion, state: stateOf({ on: false }) },
    ]);
    const turnOn = [
      {
        kind: 'capability' as const,
        deviceId: 'hdv_l',
        capabilityId: 'hcp_l',
        command: { kind: 'turn_on' as const },
      },
    ];
    h.engine.syncAutomations([
      makeEntry('aut_every', {
        triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 1 }, timeZone: 'UTC' }],
        steps: turnOn,
      }),
      makeEntry('aut_motion', {
        triggers: [{ kind: 'state', deviceId: 'hdv_m', capabilityId: 'hcp_m', to: 'on' }],
        steps: turnOn,
      }),
    ]);
    h.engine.holdTriggers(true);
    await h.engine.start();
    await h.clock.advance(61_000, () => h.engine.flush());
    h.engine.onStateChange({
      deviceId: 'hdv_m',
      capabilityId: 'hcp_m',
      state: stateOf({ on: true, lastChanged: new Date(h.clock.now()).toISOString() }),
    });
    await h.engine.flush();
    expect(h.calls).toHaveLength(0);
    expect(h.engine.triggerAutomation('aut_motion', { skipConditions: true })).toBe(true);
    await h.engine.flush();
    expect(h.calls).toHaveLength(1);

    // The newest revision of the motion automation no longer starts on motion: only the schedule one runs.
    h.engine.upsertAutomation(
      makeEntry('aut_motion', {
        revision: 2,
        triggers: [{ kind: 'event', deviceId: 'hdv_m', capabilityId: 'hcp_m' }],
        steps: turnOn,
      }),
    );
    h.engine.holdTriggers(false);
    await h.engine.flush();
    expect(h.events.filter((e) => e.kind === 'run_started').map((e) => e.automationId)).toEqual([
      'aut_motion',
      'aut_every',
    ]);
  });

  it('keeps and enforces a deadline the other engine handed over, and drops it when that engine clears it', async () => {
    const h = createHarness('2026-06-21T10:00:00Z');
    h.engine.syncCapabilities([{ info: VALVE, state: stateOf({ on: true }) }]);
    await h.engine.start();
    const handed: HouseAutomationDeadline = {
      id: 'hdl_server1',
      kind: 'watering',
      deviceId: 'hdv_v',
      capabilityId: 'hcp_v',
      automationId: 'aut_server',
      runId: 'hrun_server',
      startedAt: h.clock.now(),
      deadlineAt: h.clock.now() + 60_000,
      shutoffCommand: { kind: 'turn_off' },
    };
    await h.engine.adoptDeadline(handed, true);
    expect(h.deadlinesSet.map((d) => d.id)).toEqual(['hdl_server1']);
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(h.calls.map((c) => [c.deviceId, c.command.kind, c.context.isDeadlineShutoff])).toEqual([
      ['hdv_v', 'turn_off', true],
    ]);
    expect(h.deadlinesCleared).toEqual([{ id: 'hdl_server1', reason: 'expired' }]);

    await h.engine.adoptDeadline({ ...handed, id: 'hdl_server2', deadlineAt: h.clock.now() + 60_000 }, true);
    await h.engine.dropDeadline('hdl_server2' as HouseAutomationDeadline['id']);
    await h.clock.advance(61_000, () => h.engine.flush());
    expect(h.calls).toHaveLength(1);
    expect(h.deadlinesCleared.at(-1)).toEqual({ id: 'hdl_server2', reason: 'cleared_elsewhere' });
  });
});
