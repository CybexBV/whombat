import { describe, expect, it } from 'vitest';
import type { HouseCapabilityState } from '../../domain/house.js';
import { newId } from '../../ids.js';
import { checkCapabilityActionAllowed } from '../automations/allowlist.js';
import { type HouseAutomationDeadline, HouseAutomationEngine } from '../automations/engine.js';
import { deriveAlarmStatus } from '../automations/engine-state.js';
import type { HouseAutomationCapabilityInfo } from '../automations/model.js';
import { doorActionsForCapability } from '../doors.js';
import {
  ALARM_SIREN_MAX_SECONDS,
  alarmRuntimeToCapabilityState,
  alarmStatusOf,
  type HouseAlarmActorRef,
  type HouseAlarmConfig,
  type HouseAlarmFiredAlert,
  HouseAlarmMachine,
  type HouseAlarmRecoveryState,
  type HouseAlarmSensorInfo,
  type HouseAlarmTimers,
  type HouseAlarmTransition,
  mapHaManualAlarmConfig,
} from './index.js';

interface ScheduledTimer {
  id: number;
  at: number;
  fn: () => void;
  cancelled: boolean;
}

class FakeScheduler {
  nowMs: number;
  private nextId = 1;
  private readonly timers: ScheduledTimer[] = [];

  constructor(startMs = Date.parse('2026-12-03T10:00:00.000Z')) {
    this.nowMs = startMs;
  }

  clock = { now: () => this.nowMs };

  timersPort: HouseAlarmTimers = {
    setTimeout: (fn, ms) => {
      const entry: ScheduledTimer = {
        id: this.nextId++,
        at: this.nowMs + Math.max(0, ms),
        fn,
        cancelled: false,
      };
      this.timers.push(entry);
      return {
        cancel: () => {
          entry.cancelled = true;
        },
      };
    },
  };

  async advanceBy(ms: number): Promise<void> {
    const target = this.nowMs + ms;
    while (true) {
      const next = this.timers
        .filter((t) => !t.cancelled && t.at <= target)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!next) break;
      this.nowMs = next.at;
      next.cancelled = true;
      next.fn();
      // Let any microtasks queued by timer callbacks settle before checking subsequent timers.
      await Promise.resolve();
      await Promise.resolve();
    }
    this.nowMs = target;
  }
}

const HOUSE_ID = newId('house');
const ALARM_DEV_ID = newId('houseDevice');
const ALARM_CAP_ID = newId('houseCapability');
const FRONT_DOOR_DEV = newId('houseDevice');
const FRONT_DOOR_CAP = newId('houseCapability');
const HALL_MOTION_DEV = newId('houseDevice');
const HALL_MOTION_CAP = newId('houseCapability');
const BACK_WINDOW_DEV = newId('houseDevice');
const BACK_WINDOW_CAP = newId('houseCapability');
const SMOKE_DEV = newId('houseDevice');
const SMOKE_CAP = newId('houseCapability');
const CO_DEV = newId('houseDevice');
const CO_CAP = newId('houseCapability');
const LEAK_DEV = newId('houseDevice');
const LEAK_CAP = newId('houseCapability');
const SIREN_DEV = newId('houseDevice');
const SIREN_CAP = newId('houseCapability');
const HALL_ROOM = newId('houseRoom');
const KITCHEN_ROOM = newId('houseRoom');
const CAM_DEV = newId('houseDevice');
const CAM_CAP = newId('houseCapability');

const OWNER: HouseAlarmActorRef = { kind: 'person', principalId: newId('principal'), name: 'Mara' };
const AUTOMATION_ACTOR: HouseAlarmActorRef = {
  kind: 'automation',
  principalId: null,
  automationId: 'aut_night',
  name: 'Bedtime',
};
const DUSTY_ACTOR: HouseAlarmActorRef = { kind: 'dusty', principalId: newId('principal'), name: 'Dusty' };

function baseSensors(): HouseAlarmSensorInfo[] {
  return [
    {
      deviceId: FRONT_DOOR_DEV,
      capabilityId: FRONT_DOOR_CAP,
      kind: 'binary',
      name: 'Front door',
      roomId: HALL_ROOM,
      roomName: 'Hallway',
      deviceClass: 'door',
      cameraDeviceId: CAM_DEV,
      cameraCapabilityId: CAM_CAP,
    },
    {
      deviceId: HALL_MOTION_DEV,
      capabilityId: HALL_MOTION_CAP,
      kind: 'binary',
      name: 'Hallway motion',
      roomId: HALL_ROOM,
      roomName: 'Hallway',
      deviceClass: 'motion',
      cameraDeviceId: CAM_DEV,
      cameraCapabilityId: CAM_CAP,
    },
    {
      deviceId: BACK_WINDOW_DEV,
      capabilityId: BACK_WINDOW_CAP,
      kind: 'binary',
      name: 'Kitchen window',
      roomId: KITCHEN_ROOM,
      roomName: 'Kitchen',
      deviceClass: 'window',
    },
    {
      deviceId: SMOKE_DEV,
      capabilityId: SMOKE_CAP,
      kind: 'binary',
      name: 'Kitchen smoke detector',
      roomId: KITCHEN_ROOM,
      roomName: 'Kitchen',
      deviceClass: 'smoke',
    },
    {
      deviceId: CO_DEV,
      capabilityId: CO_CAP,
      kind: 'binary',
      name: 'Boiler CO sensor',
      roomId: KITCHEN_ROOM,
      roomName: 'Kitchen',
      deviceClass: 'carbon_monoxide',
    },
    {
      deviceId: LEAK_DEV,
      capabilityId: LEAK_CAP,
      kind: 'binary',
      name: 'Sink leak sensor',
      roomId: KITCHEN_ROOM,
      roomName: 'Kitchen',
      deviceClass: 'moisture',
    },
  ];
}

function closedState(): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: null, contactOpen: false, on: false };
}

function openState(): HouseCapabilityState {
  return { available: true, stale: false, lastChanged: null, contactOpen: true, on: true };
}

function makeConfig(overrides: Partial<HouseAlarmConfig> = {}): HouseAlarmConfig {
  return {
    enabled: true,
    name: 'House alarm',
    sensors: [
      {
        deviceId: FRONT_DOOR_DEV,
        capabilityId: FRONT_DOOR_CAP,
        modes: ['armed_home', 'armed_away', 'armed_night'],
        instant: false,
      },
      {
        deviceId: HALL_MOTION_DEV,
        capabilityId: HALL_MOTION_CAP,
        modes: ['armed_away'],
        instant: false,
      },
      {
        deviceId: BACK_WINDOW_DEV,
        capabilityId: BACK_WINDOW_CAP,
        modes: ['armed_home', 'armed_away', 'armed_night'],
        instant: true,
      },
    ],
    exitDelaySeconds: { armed_home: 0, armed_away: 30, armed_night: 0 },
    entryDelaySeconds: { armed_home: 20, armed_away: 20, armed_night: 10 },
    triggerDurationSeconds: 300,
    disarmAfterTrigger: false,
    sirens: [{ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 300 }],
    safetySensors: {
      smoke: true,
      carbonMonoxide: true,
      waterLeak: false,
      extraSensorIds: [],
      excludedSensorIds: [],
    },
    notifyPrincipalIds: null,
    ...overrides,
  };
}

function createHarness(
  options: {
    config?: HouseAlarmConfig;
    startMs?: number;
    openAtStart?: string[];
    silentAtStart?: string[];
  } = {},
) {
  const sched = new FakeScheduler(options.startMs);
  const transitions: HouseAlarmTransition[] = [];
  const alerts: HouseAlarmFiredAlert[] = [];
  const sirenEvents: Array<{ kind: 'sound' | 'silence'; at: number; reason?: string }> = [];

  const machine = new HouseAlarmMachine({
    houseId: HOUSE_ID,
    config: options.config ?? makeConfig(),
    clock: sched.clock,
    timers: sched.timersPort,
    host: {
      onStateChanged: (t) => {
        transitions.push(t);
      },
      onSoundSirens: () => {
        sirenEvents.push({ kind: 'sound', at: sched.nowMs });
      },
      onSilenceSirens: (reason) => {
        sirenEvents.push({ kind: 'silence', at: sched.nowMs, reason });
      },
      onAlarmFired: (alert) => {
        alerts.push(alert);
      },
    },
  });

  const open = new Set(options.openAtStart ?? []);
  const silent = new Set(options.silentAtStart ?? []);
  machine.syncSensors(
    baseSensors().map((info) => ({
      info,
      state: silent.has(info.capabilityId)
        ? { available: false, stale: false, lastChanged: null }
        : open.has(info.capabilityId)
          ? openState()
          : closedState(),
    })),
  );
  return { sched, machine, transitions, alerts, sirenEvents };
}

describe('HouseAlarmMachine transitions & delays', () => {
  it('runs full lifecycle: disarmed -> arming -> armed_away -> pending -> triggered -> armed_away -> disarmed', async () => {
    const h = createHarness();
    await h.machine.start();
    expect(h.machine.getState().state).toBe('disarmed');

    // Arm away starts 30s exit delay.
    const armed = h.machine.arm('armed_away', OWNER);
    expect(armed.ok).toBe(true);
    if (!armed.ok) return;
    expect(armed.state.state).toBe('arming');
    expect(armed.state.targetMode).toBe('armed_away');
    expect(armed.bypassedSensors).toEqual([]);

    // Sensor opened during exit delay does not trigger yet (we are still leaving).
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.machine.getState().state).toBe('arming');
    // Close door before exit delay finishes.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, closedState());

    await h.sched.advanceBy(29_000);
    expect(h.machine.getState().state).toBe('arming');

    await h.sched.advanceBy(1_000);
    expect(h.machine.getState().state).toBe('armed_away');
    expect(h.machine.getState().targetMode).toBeNull();

    // Front door opens -> enters 20s pending entry delay (sirens not yet sounded).
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.machine.getState().state).toBe('pending');
    expect(h.sirenEvents).toHaveLength(0);
    expect(h.alerts).toHaveLength(0);

    // 19s later: still pending.
    await h.sched.advanceBy(19_000);
    expect(h.machine.getState().state).toBe('pending');

    // 20s: triggered! Sirens sound, breakthrough alert fires with sensor, room, and paired camera.
    await h.sched.advanceBy(1_000);
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.sirenEvents).toHaveLength(1);
    expect(h.sirenEvents[0]?.kind).toBe('sound');
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]?.trigger.sensorName).toBe('Front door');
    expect(h.alerts[0]?.trigger.roomName).toBe('Hallway');
    expect(h.alerts[0]?.trigger.cameraDeviceId).toBe(CAM_DEV);
    expect(h.alerts[0]?.trigger.cameraCapabilityId).toBe(CAM_CAP);

    // Arming while triggered is refused.
    const armWhileTriggered = h.machine.arm('armed_home', OWNER);
    expect(armWhileTriggered).toEqual({ ok: false, code: 'not_allowed' });

    // After 300s trigger window expires, sirens silence and alarm returns to armed_away.
    await h.sched.advanceBy(300_000);
    expect(h.machine.getState().state).toBe('armed_away');
    expect(h.sirenEvents.at(-1)).toMatchObject({ kind: 'silence', reason: 'expired' });

    // Person disarms.
    const disarmed = h.machine.disarm(OWNER);
    expect(disarmed.ok).toBe(true);
    expect(h.machine.getState().state).toBe('disarmed');
  });

  it('arms immediately when exit delay is 0, respects mode sensor lists, and fires instantly for instant sensors', async () => {
    const h = createHarness();
    await h.machine.start();

    // armed_home has exitSeconds = 0 -> immediate transition to armed_home.
    const res = h.machine.arm('armed_home', OWNER);
    expect(res.ok).toBe(true);
    expect(h.machine.getState().state).toBe('armed_home');

    // Hallway motion is only configured for armed_away -> ignored in armed_home.
    h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, openState());
    expect(h.machine.getState().state).toBe('armed_home');

    // Kitchen window is configured as instant -> skips pending and triggers immediately!
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.sirenEvents).toHaveLength(1);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]?.trigger.sensorName).toBe('Kitchen window');
    expect(h.alerts[0]?.trigger.roomName).toBe('Kitchen');

    // Disarming from triggered immediately silences sirens.
    const disarmRes = h.machine.disarm(OWNER);
    expect(disarmRes.ok).toBe(true);
    expect(h.machine.getState().state).toBe('disarmed');
    expect(h.sirenEvents.at(-1)).toMatchObject({ kind: 'silence', reason: 'alarm_disarmed' });
  });

  it('arms night mode immediately and disarms cleanly from arming and pending states', async () => {
    const h = createHarness();
    await h.machine.start();

    // Arm night (0s exit delay).
    expect(h.machine.arm('armed_night', OWNER).ok).toBe(true);
    expect(h.machine.getState().state).toBe('armed_night');

    // Front door opens -> pending (10s entry delay for night).
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.machine.getState().state).toBe('pending');

    // Disarming during pending cancels the entry timer so it never triggers.
    expect(h.machine.disarm(OWNER).ok).toBe(true);
    await h.sched.advanceBy(20_000);
    expect(h.machine.getState().state).toBe('disarmed');
    expect(h.alerts).toHaveLength(0);

    // Disarming during arming cancels exit timer.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, closedState());
    expect(h.machine.arm('armed_away', OWNER).ok).toBe(true);
    expect(h.machine.getState().state).toBe('arming');
    expect(h.machine.disarm(OWNER).ok).toBe(true);
    await h.sched.advanceBy(60_000);
    expect(h.machine.getState().state).toBe('disarmed');
  });
});

describe('open sensor bypass at arming', () => {
  it('names open sensors, arms without them, auto-rejoins when closed, and triggers on subsequent open', async () => {
    const h = createHarness();
    await h.machine.start();

    // Leave kitchen window open before arming home (exitSeconds = 0).
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    const armRes = h.machine.arm('armed_home', OWNER);
    expect(armRes.ok).toBe(true);
    if (!armRes.ok) return;

    expect(armRes.state.state).toBe('armed_home');
    expect(armRes.bypassedSensors).toEqual([
      {
        deviceId: BACK_WINDOW_DEV,
        capabilityId: BACK_WINDOW_CAP,
        name: 'Kitchen window',
        roomId: KITCHEN_ROOM,
        roomName: 'Kitchen',
        reason: 'open',
      },
    ]);
    expect(alarmRuntimeToCapabilityState(armRes.state).alarmBypassedNames).toEqual(['Kitchen window']);

    // While bypassed, repeated open updates do NOT trigger the alarm.
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('armed_home');

    // Closing the window removes it from bypassedSensors and emits bypass_cleared.
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, closedState());
    expect(h.machine.getState().bypassedSensors).toEqual([]);
    expect(h.transitions.at(-1)?.reason).toBe('bypass_cleared');
    expect(h.transitions.at(-1)?.rejoinedSensors?.[0]?.name).toBe('Kitchen window');

    // Opening it now triggers immediately (because it is instant and back in monitoring).
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
  });

  it('bypasses a sensor that is still open when exit delay finishes', async () => {
    const h = createHarness();
    await h.machine.start();

    h.machine.arm('armed_away', OWNER);
    expect(h.machine.getState().state).toBe('arming');
    // Front door is left open as exit delay completes.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    await h.sched.advanceBy(30_000);

    expect(h.machine.getState().state).toBe('armed_away');
    expect(h.machine.getState().bypassedSensors.map((b) => b.name)).toEqual(['Front door']);
  });
});

describe('restart recovery in every state', () => {
  it('keeps disarmed and armed_* states intact across restarts', async () => {
    const startMs = Date.parse('2026-12-03T12:00:00.000Z');
    for (const mode of ['disarmed', 'armed_home', 'armed_away', 'armed_night'] as const) {
      // The bypassed kitchen window is still open after the restart, so it stays bypassed.
      const h = createHarness({ startMs, openAtStart: mode === 'armed_away' ? [BACK_WINDOW_CAP] : [] });
      const stored: HouseAlarmRecoveryState = {
        state: mode,
        targetMode: null,
        previousArmedMode: null,
        stateChangedAt: new Date(startMs - 60_000).toISOString(),
        deadlineAt: null,
        bypassedSensors:
          mode === 'armed_away'
            ? [
                {
                  deviceId: BACK_WINDOW_DEV,
                  capabilityId: BACK_WINDOW_CAP,
                  name: 'Kitchen window',
                  roomId: KITCHEN_ROOM,
                  roomName: 'Kitchen',
                },
              ]
            : [],
        activeSensorIds: mode === 'armed_away' ? [BACK_WINDOW_CAP] : [],
        trigger: null,
        changedBy: OWNER,
      };
      const report = await h.machine.start(stored);
      expect(report.state).toBe(mode);
      expect(report.settledOverdue).toBe(false);
      expect(h.machine.getState().state).toBe(mode);
      if (mode === 'armed_away') {
        expect(h.machine.getState().bypassedSensors).toHaveLength(1);
      }
    }
  });

  it('resumes arming from stored remaining deadline and completes overdue arming immediately', async () => {
    const startMs = Date.parse('2026-12-03T12:00:00.000Z');
    // 12 seconds left on a 30s exit delay -> completes after 12s, NOT 30s!
    const h1 = createHarness({ startMs });
    const rep1 = await h1.machine.start({
      state: 'arming',
      targetMode: 'armed_away',
      previousArmedMode: null,
      stateChangedAt: new Date(startMs - 18_000).toISOString(),
      deadlineAt: new Date(startMs + 12_000).toISOString(),
      bypassedSensors: [],
      trigger: null,
      changedBy: OWNER,
    });
    expect(rep1).toEqual({ state: 'arming', resumedFromDeadline: true, settledOverdue: false });
    await h1.sched.advanceBy(11_000);
    expect(h1.machine.getState().state).toBe('arming');
    await h1.sched.advanceBy(1_000);
    expect(h1.machine.getState().state).toBe('armed_away');

    // Overdue arming settles immediately on startup.
    const h2 = createHarness({ startMs });
    const rep2 = await h2.machine.start({
      state: 'arming',
      targetMode: 'armed_away',
      previousArmedMode: null,
      stateChangedAt: new Date(startMs - 40_000).toISOString(),
      deadlineAt: new Date(startMs - 10_000).toISOString(),
      bypassedSensors: [],
      trigger: null,
      changedBy: OWNER,
    });
    expect(rep2).toEqual({ state: 'armed_away', resumedFromDeadline: false, settledOverdue: true });
    expect(h2.machine.getState().state).toBe('armed_away');
  });

  it('resumes pending from stored remaining deadline and fires immediately when overdue', async () => {
    const startMs = Date.parse('2026-12-03T12:00:00.000Z');
    const trigger = {
      deviceId: FRONT_DOOR_DEV,
      capabilityId: FRONT_DOOR_CAP,
      sensorName: 'Front door',
      roomId: HALL_ROOM,
      roomName: 'Hallway',
      safetyKind: null,
      triggeredAt: new Date(startMs - 12_000).toISOString(),
      cameraDeviceId: CAM_DEV,
      cameraCapabilityId: CAM_CAP,
    };

    // 8 seconds left on a 20s entry delay -> triggers after 8s, NOT 20s!
    const h1 = createHarness({ startMs });
    const rep1 = await h1.machine.start({
      state: 'pending',
      targetMode: null,
      previousArmedMode: 'armed_away',
      stateChangedAt: new Date(startMs - 12_000).toISOString(),
      deadlineAt: new Date(startMs + 8_000).toISOString(),
      bypassedSensors: [],
      trigger,
      changedBy: null,
    });
    expect(rep1).toEqual({ state: 'pending', resumedFromDeadline: true, settledOverdue: false });
    await h1.sched.advanceBy(7_000);
    expect(h1.machine.getState().state).toBe('pending');
    await h1.sched.advanceBy(1_000);
    expect(h1.machine.getState().state).toBe('triggered');
    expect(h1.sirenEvents).toHaveLength(1);
    expect(h1.alerts).toHaveLength(1);

    // Overdue pending fires immediately on restart!
    const h2 = createHarness({ startMs });
    const rep2 = await h2.machine.start({
      state: 'pending',
      targetMode: null,
      previousArmedMode: 'armed_away',
      stateChangedAt: new Date(startMs - 30_000).toISOString(),
      deadlineAt: new Date(startMs - 10_000).toISOString(),
      bypassedSensors: [],
      trigger,
      changedBy: null,
    });
    expect(rep2).toEqual({ state: 'triggered', resumedFromDeadline: false, settledOverdue: true });
    expect(h2.sirenEvents).toHaveLength(1);
    expect(h2.alerts).toHaveLength(1);
  });

  it('resumes triggered from stored remaining deadline and silences immediately when overdue', async () => {
    const startMs = Date.parse('2026-12-03T12:00:00.000Z');
    const trigger = {
      deviceId: FRONT_DOOR_DEV,
      capabilityId: FRONT_DOOR_CAP,
      sensorName: 'Front door',
      roomId: HALL_ROOM,
      roomName: 'Hallway',
      safetyKind: null,
      triggeredAt: new Date(startMs - 240_000).toISOString(),
      cameraDeviceId: null,
      cameraCapabilityId: null,
    };

    // 60 seconds left on 300s trigger window -> silences and returns to armed_away after 60s.
    const h1 = createHarness({ startMs });
    const rep1 = await h1.machine.start({
      state: 'triggered',
      targetMode: null,
      previousArmedMode: 'armed_away',
      stateChangedAt: new Date(startMs - 240_000).toISOString(),
      deadlineAt: new Date(startMs + 60_000).toISOString(),
      bypassedSensors: [],
      trigger,
      changedBy: null,
    });
    expect(rep1).toEqual({ state: 'triggered', resumedFromDeadline: true, settledOverdue: false });
    await h1.sched.advanceBy(59_000);
    expect(h1.machine.getState().state).toBe('triggered');
    await h1.sched.advanceBy(1_000);
    expect(h1.machine.getState().state).toBe('armed_away');
    expect(h1.sirenEvents.at(-1)).toMatchObject({ kind: 'silence', reason: 'expired' });

    // Overdue triggered silences immediately and returns to armed_away (or disarmed if previousArmedMode is null).
    const h2 = createHarness({ startMs });
    const rep2 = await h2.machine.start({
      state: 'triggered',
      targetMode: null,
      previousArmedMode: null,
      stateChangedAt: new Date(startMs - 400_000).toISOString(),
      deadlineAt: new Date(startMs - 100_000).toISOString(),
      bypassedSensors: [],
      trigger,
      changedBy: null,
    });
    expect(rep2).toEqual({ state: 'disarmed', resumedFromDeadline: false, settledOverdue: true });
    expect(h2.sirenEvents.at(-1)).toMatchObject({ kind: 'silence', reason: 'expired' });
  });
});

describe('readings around a restart', () => {
  const leakConfig = () =>
    makeConfig({
      safetySensors: {
        smoke: true,
        carbonMonoxide: true,
        waterLeak: true,
        extraSensorIds: [],
        excludedSensorIds: [],
      },
    });

  function storedState(
    state: HouseAlarmRecoveryState['state'],
    activeSensorIds: string[] = [],
  ): HouseAlarmRecoveryState {
    return {
      state,
      targetMode: null,
      previousArmedMode: state === 'disarmed' ? null : (state as 'armed_away'),
      stateChangedAt: '2026-12-03T09:00:00.000Z',
      deadlineAt: null,
      bypassedSensors: [],
      activeSensorIds: activeSensorIds as NonNullable<HouseAlarmRecoveryState['activeSensorIds']>,
      trigger: null,
      changedBy: OWNER,
    };
  }

  it('holds a door that opens before start and judges it against the stored armed state', async () => {
    const h = createHarness();
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.transitions).toHaveLength(0);

    await h.machine.start(storedState('armed_away'));
    expect(h.machine.getState().state).toBe('pending');
    expect(h.machine.getState().trigger?.capabilityId).toBe(FRONT_DOOR_CAP);
  });

  it('fires a door that opened while Whombat was down, armed', async () => {
    const h = createHarness({ openAtStart: [FRONT_DOOR_CAP] });
    await h.machine.start(storedState('armed_away'));
    expect(h.machine.getState().state).toBe('pending');
  });

  it('does not fire a smoke or leak sensor again that was already active before the restart', async () => {
    const h = createHarness({ config: leakConfig(), openAtStart: [SMOKE_CAP, LEAK_CAP] });
    const report = await h.machine.start(storedState('disarmed', [LEAK_CAP, SMOKE_CAP]));
    expect(report.state).toBe('disarmed');
    expect(h.alerts).toHaveLength(0);
    expect(h.sirenEvents).toHaveLength(0);
    expect(h.machine.getState().activeSensorIds).toEqual([LEAK_CAP, SMOKE_CAP].sort());
  });

  it('fires a leak that started while Whombat was down', async () => {
    const h = createHarness({ config: leakConfig(), openAtStart: [LEAK_CAP] });
    await h.machine.start(storedState('disarmed'));
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.at(-1)?.trigger.safetyKind).toBe('water_leak');
  });

  it('judges the first reading after a late connection against what was stored', async () => {
    // Home Assistant isn't connected yet when the alarm loads: no readings at all.
    const sched = new FakeScheduler();
    const alerts: HouseAlarmFiredAlert[] = [];
    const machine = new HouseAlarmMachine({
      houseId: HOUSE_ID,
      config: leakConfig(),
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        onStateChanged: () => undefined,
        onSoundSirens: () => undefined,
        onSilenceSirens: () => undefined,
        onAlarmFired: (a) => {
          alerts.push(a);
        },
      },
    });
    machine.syncSensors(baseSensors().map((info) => ({ info, state: null })));
    await machine.start(storedState('disarmed', [LEAK_CAP]));

    // The leak that was wet before the restart is still wet: no second alarm.
    machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(machine.getState().state).toBe('disarmed');
    expect(alerts).toHaveLength(0);

    // Smoke wasn't stored as active: it fires.
    machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(machine.getState().state).toBe('triggered');
    expect(alerts).toHaveLength(1);
  });

  it('lets a bypassed window that closed while Whombat was down rejoin monitoring', async () => {
    const h = createHarness();
    await h.machine.start({
      ...storedState('armed_away', [BACK_WINDOW_CAP]),
      bypassedSensors: [
        {
          deviceId: BACK_WINDOW_DEV,
          capabilityId: BACK_WINDOW_CAP,
          name: 'Kitchen window',
          roomId: KITCHEN_ROOM,
          roomName: 'Kitchen',
        },
      ],
    });
    expect(h.machine.getState().bypassedSensors).toEqual([]);
    expect(h.transitions.at(-1)?.reason).toBe('bypass_cleared');
    expect(h.machine.getState().activeSensorIds).toEqual([]);
  });

  it('saves the active sensors with each change so the next start knows them', async () => {
    const h = createHarness();
    await h.machine.start();

    // A door opening while disarmed doesn't count, so nothing is saved.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.transitions).toHaveLength(0);

    // Armed with the door open: it is bypassed and counted.
    h.machine.arm('armed_home', OWNER);
    expect(h.transitions.at(-1)?.state.activeSensorIds).toEqual([FRONT_DOOR_CAP]);

    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.transitions.at(-1)?.state.activeSensorIds).toEqual([FRONT_DOOR_CAP, SMOKE_CAP].sort());

    // The smoke clears while the alarm still sounds: only the active set changes, and it is saved.
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, closedState());
    expect(h.transitions.at(-1)?.reason).toBe('active_sensors_changed');
    expect(h.transitions.at(-1)?.state.activeSensorIds).toEqual([FRONT_DOOR_CAP]);
  });
});

describe('24-hour safety sensors (smoke, CO, water leak)', () => {
  it('fires immediately on smoke even when disarmed, respects CO/water toggles, and returns to disarmed after window', async () => {
    const h = createHarness();
    await h.machine.start();
    expect(h.machine.getState().state).toBe('disarmed');

    // Water leak toggle is false -> ignored.
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.machine.getState().state).toBe('disarmed');
    expect(h.alerts).toHaveLength(0);

    // Smoke toggle is true -> fires IMMEDIATELY even in disarmed!
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.sirenEvents).toHaveLength(1);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]?.trigger.safetyKind).toBe('smoke');
    expect(h.alerts[0]?.trigger.sensorName).toBe('Kitchen smoke detector');
    expect(h.alerts[0]?.trigger.roomName).toBe('Kitchen');

    // Repeated open reading does not double-fire alerts.
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.alerts).toHaveLength(1);

    // After 5-minute window expires, sirens stop and alarm returns to disarmed (its state before smoke).
    await h.sched.advanceBy(ALARM_SIREN_MAX_SECONDS * 1000);
    expect(h.machine.getState().state).toBe('disarmed');
    expect(h.sirenEvents.at(-1)).toMatchObject({ kind: 'silence', reason: 'expired' });

    // Enable water leak toggle -> now rising edge on water leak fires!
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, closedState());
    h.machine.updateConfig(
      makeConfig({
        safetySensors: {
          smoke: true,
          carbonMonoxide: true,
          waterLeak: true,
          extraSensorIds: [],
          excludedSensorIds: [],
        },
      }),
    );
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.at(-1)?.trigger.safetyKind).toBe('water_leak');
  });

  it('also fires on CO during armed_home and entry pending', async () => {
    const h = createHarness();
    await h.machine.start();
    h.machine.arm('armed_home', OWNER);
    expect(h.machine.getState().state).toBe('armed_home');

    h.machine.onSensorStateChange(CO_DEV, CO_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.at(-1)?.trigger.safetyKind).toBe('carbon_monoxide');
  });
});

describe('siren deadline integration with HouseAutomationEngine', () => {
  function sirenCapability(): HouseAutomationCapabilityInfo {
    return {
      deviceId: SIREN_DEV,
      capabilityId: SIREN_CAP,
      deviceName: 'Hallway siren',
      capabilityName: 'Siren',
      roomName: 'Hallway',
      entityId: 'siren.hallway',
      engine: 'homeassistant',
      kind: 'switch',
      placement: 'room',
      deviceClass: 'owner',
      ownerSetClass: false,
      readOnly: false,
      available: true,
      seenWith: 'see',
      actedWith: 'owner',
      isSiren: true,
      meta: {
        deviceClass: 'siren',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: null,
        needsCode: false,
      },
    };
  }

  function alarmCapability(): HouseAutomationCapabilityInfo {
    return {
      deviceId: ALARM_DEV_ID,
      capabilityId: ALARM_CAP_ID,
      deviceName: 'House alarm',
      capabilityName: 'House alarm',
      roomName: null,
      entityId: null,
      engine: 'native',
      kind: 'alarm',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: true,
      readOnly: false,
      available: true,
      seenWith: 'doors',
      actedWith: 'doors',
      meta: {
        deviceClass: 'alarm',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: 'alarm',
        needsCode: false,
        supportsArmNight: true,
        isWhombatAlarm: true,
      },
    };
  }

  it('sounds siren with 5-minute engine deadline, switches off on expiry, and shuts off overdue sirens on restart', async () => {
    const sched = new FakeScheduler(Date.parse('2026-12-03T14:00:00.000Z'));
    const calls: Array<{ deviceId: string; command: string; at: number }> = [];
    let persistedDeadlines: HouseAutomationDeadline[] = [];

    const engine = new HouseAutomationEngine({
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        executeCapabilityAction: async (req) => {
          calls.push({ deviceId: req.deviceId, command: req.command.kind, at: sched.nowMs });
          return { outcome: 'done' };
        },
        emitNotice: () => undefined,
        onDeadlineSet: (dl) => {
          persistedDeadlines = [...persistedDeadlines.filter((d) => d.id !== dl.id), dl];
        },
        onDeadlineCleared: (id) => {
          persistedDeadlines = persistedDeadlines.filter((d) => d.id !== id);
        },
      },
    });

    const machine = new HouseAlarmMachine({
      houseId: HOUSE_ID,
      config: makeConfig(),
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        onStateChanged: (t) => {
          engine.setAlarmStatus({
            ...alarmStatusOf(t.to),
            ...(t.to === 'triggered' ? { firingStartedAt: t.at } : {}),
          });
          engine.onStateChange({
            deviceId: ALARM_DEV_ID,
            capabilityId: ALARM_CAP_ID,
            state: alarmRuntimeToCapabilityState(t.state),
          });
        },
        onSoundSirens: async ({ sirens }) => {
          for (const s of sirens) {
            await engine.soundAlarmSiren({
              deviceId: s.deviceId,
              capabilityId: s.capabilityId,
              durationSeconds: s.durationSeconds,
            });
          }
        },
        onSilenceSirens: async (reason) => {
          await engine.silenceAlarmSirens(reason === 'expired' ? 'alarm_stopped' : 'alarm_disarmed');
        },
        onAlarmFired: () => undefined,
      },
    });

    engine.syncCapabilities([
      { info: alarmCapability(), state: alarmRuntimeToCapabilityState(machine.getState()) },
      { info: sirenCapability(), state: { available: true, stale: false, lastChanged: null, on: false } },
    ]);
    await engine.start();
    machine.syncSensors(baseSensors().map((info) => ({ info, state: closedState() })));
    await machine.start();

    // Arm home and trigger instant kitchen window -> siren turns on and deadline is persisted for +300s.
    machine.arm('armed_home', OWNER);
    machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    await machine.flush();
    await engine.flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ deviceId: SIREN_DEV, command: 'turn_on' });
    expect(persistedDeadlines).toHaveLength(1);
    expect(persistedDeadlines[0]?.deadlineAt).toBe(sched.nowMs + ALARM_SIREN_MAX_SECONDS * 1000);

    // Simulate a crash and restart 6 minutes later (past the 5-minute siren deadline)!
    machine.stop();
    engine.stop();
    sched.nowMs += 360_000;

    const restartCalls: Array<{ deviceId: string; command: string }> = [];
    const engineAfterCrash = new HouseAutomationEngine({
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        executeCapabilityAction: async (req) => {
          restartCalls.push({ deviceId: req.deviceId, command: req.command.kind });
          return { outcome: 'done' };
        },
        emitNotice: () => undefined,
      },
    });
    engineAfterCrash.syncCapabilities([
      { info: alarmCapability(), state: alarmRuntimeToCapabilityState(machine.getState()) },
      { info: sirenCapability(), state: { available: true, stale: false, lastChanged: null, on: true } },
    ]);
    await engineAfterCrash.start({ deadlines: persistedDeadlines });

    // Overdue siren is switched off immediately on startup!
    expect(restartCalls).toEqual([{ deviceId: SIREN_DEV, command: 'turn_off' }]);
    expect(engineAfterCrash.snapshotDeadlines()).toEqual([]);
  });

  it('caps total siren run time to 5 minutes per alarm firing and silences all siren capabilities on disarm', async () => {
    const sched = new FakeScheduler(Date.parse('2026-12-03T15:00:00.000Z'));
    const calls: Array<{ deviceId: string; command: string }> = [];
    const engine = new HouseAutomationEngine({
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        executeCapabilityAction: async (req) => {
          calls.push({ deviceId: req.deviceId, command: req.command.kind });
          return { outcome: 'done' };
        },
        emitNotice: () => undefined,
      },
    });
    const firingStart = sched.nowMs;
    engine.syncCapabilities([
      {
        info: alarmCapability(),
        state: { available: true, stale: false, lastChanged: null, alarmState: 'triggered' },
      },
      { info: sirenCapability(), state: { available: true, stale: false, lastChanged: null, on: false } },
    ]);
    engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: firingStart });
    await engine.start({ alarmFiringStartedAt: firingStart });

    // 4 minutes into the firing, sounding a siren requesting 300s is capped to the remaining 60s of the firing.
    await sched.advanceBy(240_000);
    expect(
      await engine.soundAlarmSiren({ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 300 }),
    ).toBe('done');
    expect(engine.snapshotDeadlines()[0]?.deadlineAt).toBe(firingStart + ALARM_SIREN_MAX_SECONDS * 1000);

    // Disarming switches off the siren capability immediately.
    await engine.silenceAlarmSirens('alarm_disarmed');
    expect(calls.at(-1)).toEqual({ deviceId: SIREN_DEV, command: 'turn_off' });

    // After 5 full minutes from firingStart, further sounding in the same firing is refused.
    await sched.advanceBy(60_000);
    expect(
      await engine.soundAlarmSiren({ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 60 }),
    ).toBe('failed');
  });
  function racingEngine(hooks: {
    onDeadlineSet?: () => Promise<void>;
    execute?: (command: string) => Promise<void>;
  }) {
    const sched = new FakeScheduler(Date.parse('2026-12-03T14:00:00.000Z'));
    const calls: string[] = [];
    const engine = new HouseAutomationEngine({
      clock: sched.clock,
      timers: sched.timersPort,
      host: {
        // Recorded as each command finishes: the order the device ends up in.
        executeCapabilityAction: async (req) => {
          await hooks.execute?.(req.command.kind);
          calls.push(req.command.kind);
          return { outcome: 'done' };
        },
        emitNotice: () => undefined,
        onDeadlineSet: async () => {
          await hooks.onDeadlineSet?.();
        },
        onDeadlineCleared: async () => undefined,
      },
    });
    engine.syncCapabilities([
      { info: sirenCapability(), state: { available: true, stale: false, lastChanged: null, on: false } },
    ]);
    return { sched, calls, engine };
  }

  it('never switches a siren on when the alarm is disarmed while its deadline is being saved', async () => {
    let releaseSave: () => void = () => undefined;
    let saveStarted: () => void = () => undefined;
    const started = new Promise<void>((r) => {
      saveStarted = r;
    });
    const { sched, calls, engine } = racingEngine({
      onDeadlineSet: () =>
        new Promise<void>((r) => {
          releaseSave = r;
          saveStarted();
        }),
    });
    await engine.start({ deadlines: [] });
    engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: sched.nowMs });

    const sounding = engine.soundAlarmSiren({
      deviceId: SIREN_DEV,
      capabilityId: SIREN_CAP,
      durationSeconds: 300,
    });
    await started;
    // The person disarms while the deadline save is still in flight.
    engine.setAlarmStatus({ armed: false, firing: false });
    await engine.silenceAlarmSirens('alarm_disarmed');
    releaseSave();

    expect(await sounding).toBe('failed');
    await engine.flush();
    expect(calls).not.toContain('turn_on');
    expect(engine.snapshotDeadlines()).toEqual([]);
  });

  it('switches a siren off again when the alarm is disarmed while its switch-on is in flight', async () => {
    let releaseOn: () => void = () => undefined;
    let onStarted: () => void = () => undefined;
    const started = new Promise<void>((r) => {
      onStarted = r;
    });
    const { sched, calls, engine } = racingEngine({
      execute: (command) =>
        command === 'turn_on'
          ? new Promise<void>((r) => {
              releaseOn = r;
              onStarted();
            })
          : Promise.resolve(),
    });
    await engine.start({ deadlines: [] });
    engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: sched.nowMs });

    const sounding = engine.soundAlarmSiren({
      deviceId: SIREN_DEV,
      capabilityId: SIREN_CAP,
      durationSeconds: 300,
    });
    await started;
    engine.setAlarmStatus({ armed: false, firing: false });
    const silencing = engine.silenceAlarmSirens('alarm_disarmed');
    releaseOn();
    await Promise.all([sounding, silencing]);
    await engine.flush();

    expect(calls.at(-1)).toBe('turn_off');
    expect(engine.snapshotDeadlines()).toEqual([]);
  });

  it('never switches a siren on when its deadline cannot be saved', async () => {
    const { sched, calls, engine } = racingEngine({
      onDeadlineSet: () => Promise.reject(new Error('database unreachable')),
    });
    await engine.start({ deadlines: [] });
    engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: sched.nowMs });

    await expect(
      engine.soundAlarmSiren({ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 300 }),
    ).rejects.toThrow();
    expect(calls).not.toContain('turn_on');
    expect(engine.snapshotDeadlines()).toEqual([]);
  });

  it('gives a siren a fresh five minutes when a fire starts while it still sounds for a break-in', async () => {
    const { sched, engine } = racingEngine({});
    await engine.start({ deadlines: [] });
    const breakIn = sched.nowMs;
    engine.setAlarmStatus({ armed: true, firing: true, firingStartedAt: breakIn });
    await engine.soundAlarmSiren({ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 300 });
    expect(engine.snapshotDeadlines()[0]?.deadlineAt).toBe(breakIn + 300_000);

    sched.nowMs += 200_000;
    const fire = sched.nowMs;
    engine.restartAlarmFiring(fire);
    await engine.soundAlarmSiren({ deviceId: SIREN_DEV, capabilityId: SIREN_CAP, durationSeconds: 300 });
    expect(engine.snapshotDeadlines().map((d) => d.deadlineAt)).toEqual([fire + 300_000]);
  });
});

describe('permissions, allowlist, and HA manual alarm mapping', () => {
  it('allows arming by person, automation, and Dusty, and disarming by a person or an automation', async () => {
    const h = createHarness();
    await h.machine.start();

    // Automation may arm (safe direction).
    expect(h.machine.arm('armed_night', AUTOMATION_ACTOR).ok).toBe(true);
    expect(h.machine.getState().state).toBe('armed_night');

    // Dusty / assistant may NEVER disarm.
    expect(h.machine.disarm(DUSTY_ACTOR)).toEqual({ ok: false, code: 'not_allowed' });
    expect(h.machine.getState().state).toBe('armed_night');

    // An automation the owner made may disarm, and the state says which one did.
    expect(h.machine.disarm(AUTOMATION_ACTOR).ok).toBe(true);
    expect(h.machine.getState()).toMatchObject({
      state: 'disarmed',
      changedBy: { kind: 'automation', automationId: 'aut_night' },
    });

    // Person disarms cleanly.
    expect(h.machine.arm('armed_night', AUTOMATION_ACTOR).ok).toBe(true);
    expect(h.machine.disarm(OWNER).ok).toBe(true);
    expect(h.machine.getState().state).toBe('disarmed');

    // Dusty / assistant may arm.
    expect(h.machine.arm('armed_home', DUSTY_ACTOR).ok).toBe(true);
    expect(h.machine.getState().state).toBe('armed_home');
  });

  it('exposes arm_night in doorActionsForCapability and allows arming and disarming in automation allowlist', () => {
    const actions = doorActionsForCapability({
      readOnly: false,
      meta: {
        deviceClass: 'alarm',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: 'alarm',
        needsCode: false,
        supportsArmNight: true,
        isWhombatAlarm: true,
      },
    });
    expect(actions).toEqual([
      { kind: 'arm_home', asksFirst: false },
      { kind: 'arm_away', asksFirst: false },
      { kind: 'arm_night', asksFirst: false },
      { kind: 'disarm', asksFirst: true },
    ]);

    const alarmCap: HouseAutomationCapabilityInfo = {
      deviceId: ALARM_DEV_ID,
      capabilityId: ALARM_CAP_ID,
      deviceName: 'House alarm',
      capabilityName: 'House alarm',
      roomName: null,
      entityId: null,
      engine: 'native',
      kind: 'alarm',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: true,
      readOnly: false,
      available: true,
      seenWith: 'doors',
      actedWith: 'doors',
      meta: {
        deviceClass: 'alarm',
        unit: null,
        min: null,
        max: null,
        step: null,
        doorKind: 'alarm',
        needsCode: false,
        supportsArmNight: true,
        isWhombatAlarm: true,
      },
    };

    const allowCtx = {
      phase: 'run' as const,
      getCapability: (deviceId: string, capabilityId: string) =>
        deviceId === ALARM_DEV_ID && capabilityId === ALARM_CAP_ID ? alarmCap : undefined,
    };

    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: ALARM_DEV_ID,
          capabilityId: ALARM_CAP_ID,
          command: { kind: 'door', command: 'arm_home' },
        },
        allowCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: ALARM_DEV_ID,
          capabilityId: ALARM_CAP_ID,
          command: { kind: 'door', command: 'arm_away' },
        },
        allowCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: ALARM_DEV_ID,
          capabilityId: ALARM_CAP_ID,
          command: { kind: 'door', command: 'arm_night' },
        },
        allowCtx,
      ).allowed,
    ).toBe(true);
    expect(
      checkCapabilityActionAllowed(
        {
          deviceId: ALARM_DEV_ID,
          capabilityId: ALARM_CAP_ID,
          command: { kind: 'door', command: 'disarm' },
        },
        allowCtx,
      ).allowed,
    ).toBe(true);
  });

  it('gives every armed state Home Assistant’s top-level arming time unless the state sets its own', () => {
    // Home Assistant's own defaults: 60 s arming, 60 s delay, 120 s trigger, for armed_home too.
    expect(mapHaManualAlarmConfig({}).config.exitDelaySeconds).toEqual({
      armed_home: 60,
      armed_away: 60,
      armed_night: 60,
    });
    const mapped = mapHaManualAlarmConfig({ arming_time: 45, armed_night: { arming_time: 5 } });
    expect(mapped.config.exitDelaySeconds).toEqual({ armed_home: 45, armed_away: 45, armed_night: 5 });
    expect(mapped.config.triggerDurationSeconds).toBe(120);
  });

  it('notes that Home Assistant’s alarm could fire while disarmed, unless its disarmed trigger time is 0', () => {
    expect(mapHaManualAlarmConfig({}).notes).toContain('disarmed_trigger_uses_safety_sensors');
    expect(mapHaManualAlarmConfig({ trigger_time: 90 }).notes).toContain(
      'disarmed_trigger_uses_safety_sensors',
    );

    const off = mapHaManualAlarmConfig({ disarmed: { trigger_time: 0 } });
    expect(off.notes).not.toContain('disarmed_trigger_uses_safety_sensors');
    // Moving never turns safety sensors on by itself: the owner picks them.
    expect(off.config.safetySensors).toMatchObject({ smoke: false, carbonMonoxide: false, waterLeak: false });

    // A disarmed trigger time counts towards how long the alarm sounds; a state that can't trigger (0) doesn't.
    expect(mapHaManualAlarmConfig({ disarmed: { trigger_time: 600 } }).config.triggerDurationSeconds).toBe(
      600,
    );
    expect(
      mapHaManualAlarmConfig({
        trigger_time: 0,
        armed_away: { trigger_time: 0 },
        armed_night: { trigger_time: 90 },
      }).config.triggerDurationSeconds,
    ).toBe(90);
  });

  it('maps Home Assistant manual alarm panel configuration cleanly without PIN codes', () => {
    const mapped = mapHaManualAlarmConfig({
      name: 'Home Alarm',
      code: '1234',
      arming_time: 45,
      delay_time: 25,
      trigger_time: 4000,
      armed_home: { arming_time: 0, delay_time: 10 },
      armed_away: { arming_time: 60 },
      armed_night: { delay_time: 5, trigger_time: 120 },
      armed_vacation: { arming_time: 60 },
    });

    expect(mapped.config.enabled).toBe(true);
    expect(mapped.config.name).toBe('Home Alarm');
    expect(mapped.config.exitDelaySeconds).toEqual({ armed_home: 0, armed_away: 60, armed_night: 45 });
    expect(mapped.config.entryDelaySeconds).toEqual({ armed_home: 10, armed_away: 25, armed_night: 5 });
    expect(mapped.config.triggerDurationSeconds).toBe(3600);
    expect(mapped.notes).toContain('code_dropped');
    expect(mapped.notes).toContain('trigger_time_clamped');
    expect(mapped.notes).toContain('vacation_mode_mapped_to_away');
    expect(mapped.notes).toContain('sensors_and_sirens_need_selection');
  });
});

describe('review round 2: safety during an alarm, exclusions, bookkeeping and silent sensors', () => {
  const notReporting = (): HouseCapabilityState => ({ available: false, stale: true, lastChanged: null });

  it('reports a fire that starts while the alarm sounds for a break-in, and sounds the sirens again', async () => {
    const h = createHarness({ config: makeConfig({ triggerDurationSeconds: 3600 }) });
    await h.machine.start();
    h.machine.arm('armed_night', OWNER);
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.map((a) => a.trigger.sensorName)).toEqual(['Kitchen window']);

    // The sirens' own five minutes have passed; then the smoke detector goes off.
    await h.sched.advanceBy(6 * 60_000);
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.map((a) => a.trigger.safetyKind)).toEqual([null, 'smoke']);
    expect(h.sirenEvents.filter((e) => e.kind === 'sound')).toHaveLength(2);
    expect(h.transitions.at(-1)).toMatchObject({
      from: 'triggered',
      to: 'triggered',
      reason: 'safety_triggered',
    });
    expect(h.machine.getState().trigger?.capabilityId).toBe(SMOKE_CAP);

    // When the alarm stops it goes back to night mode, and the smoke that is still there doesn't fire again.
    await h.sched.advanceBy(60 * 60_000);
    expect(h.machine.getState().state).toBe('armed_night');
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.alerts).toHaveLength(2);
  });

  it('alerts once for a leak sensor that flaps while the alarm sounds for it', async () => {
    const h = createHarness({
      config: makeConfig({
        safetySensors: {
          smoke: true,
          carbonMonoxide: true,
          waterLeak: true,
          extraSensorIds: [],
          excludedSensorIds: [],
        },
      }),
    });
    await h.machine.start();
    // Wet, dry, wet, dry: four times in four minutes.
    for (let i = 0; i < 4; i++) {
      h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
      await h.sched.advanceBy(30_000);
      h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, closedState());
      await h.sched.advanceBy(30_000);
    }
    expect(h.alerts).toHaveLength(1);
    expect(h.sirenEvents.filter((e) => e.kind === 'sound')).toHaveLength(1);
    expect(h.machine.getState().state).toBe('triggered');

    // Once that alarm is over, a new leak is news again.
    await h.sched.advanceBy(300_000);
    expect(h.machine.getState().state).toBe('disarmed');
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.alerts).toHaveLength(2);
  });

  it('goes back to the mode being armed after a leak during the exit delay', async () => {
    const h = createHarness({
      config: makeConfig({
        safetySensors: {
          smoke: true,
          carbonMonoxide: true,
          waterLeak: true,
          extraSensorIds: [],
          excludedSensorIds: [],
        },
      }),
    });
    await h.machine.start();
    h.machine.arm('armed_away', OWNER);
    expect(h.machine.getState().state).toBe('arming');

    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts[0]?.trigger.safetyKind).toBe('water_leak');

    await h.sched.advanceBy(300_000);
    expect(h.machine.getState().state).toBe('armed_away');
  });

  it('never fires for a leak sensor the owner left out', async () => {
    const h = createHarness({
      config: makeConfig({
        safetySensors: {
          smoke: true,
          carbonMonoxide: true,
          waterLeak: true,
          extraSensorIds: [],
          excludedSensorIds: [LEAK_CAP],
        },
      }),
    });
    await h.machine.start();
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.machine.getState().state).toBe('disarmed');

    h.machine.arm('armed_home', OWNER);
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, closedState());
    h.machine.onSensorStateChange(LEAK_DEV, LEAK_CAP, openState());
    expect(h.machine.getState().state).toBe('armed_home');
    expect(h.alerts).toEqual([]);
    expect(h.machine.getState().activeSensorIds).not.toContain(LEAK_CAP);
  });

  it('saves nothing when a sensor of another mode comes and goes', async () => {
    const h = createHarness();
    await h.machine.start();
    h.machine.arm('armed_home', OWNER);
    const before = h.transitions.length;

    // Hallway motion only guards "away": someone walking by at home is nothing to save.
    for (let i = 0; i < 3; i++) {
      h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, openState());
      h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, closedState());
    }
    expect(h.transitions.length).toBe(before);
    h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, openState());
    expect(h.machine.getState().activeSensorIds).not.toContain(HALL_MOTION_CAP);

    // In "away" it counts.
    h.machine.disarm(OWNER);
    h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, closedState());
    h.machine.arm('armed_away', OWNER);
    await h.sched.advanceBy(30_000);
    h.machine.onSensorStateChange(HALL_MOTION_DEV, HALL_MOTION_CAP, openState());
    expect(h.machine.getState().activeSensorIds).toContain(HALL_MOTION_CAP);
  });

  it('names sensors that are not reporting at arming, and keeps watching them', async () => {
    const h = createHarness();
    await h.machine.start();
    // Both were last seen closed; the window then went silent and the door's source stopped answering.
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, notReporting());
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, { ...closedState(), stale: true });

    const armed = h.machine.arm('armed_home', OWNER);
    expect(armed.ok).toBe(true);
    if (!armed.ok) return;
    expect(armed.state.state).toBe('armed_home');
    expect(armed.bypassedSensors.map((b) => [b.name, b.reason])).toEqual([
      ['Front door', 'offline'],
      ['Kitchen window', 'offline'],
    ]);
    expect(h.transitions.at(-1)?.bypassedOnArm?.map((b) => b.reason)).toEqual(['offline', 'offline']);
    // Named, not left out: nothing waits to close.
    expect(h.machine.getState().bypassedSensors).toEqual([]);

    // The window's first reading since says open: that is a break-in (it is an instant sensor).
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.at(-1)?.trigger.sensorName).toBe('Kitchen window');
  });

  it('catches a break-in through a door that was not reporting when the house was armed for the night', async () => {
    const h = createHarness({ silentAtStart: [FRONT_DOOR_CAP] });
    await h.machine.start();
    const armed = h.machine.arm('armed_night', OWNER);
    expect(armed.ok && armed.bypassedSensors.map((b) => [b.name, b.reason])).toEqual([
      ['Front door', 'offline'],
    ]);

    await h.sched.advanceBy(3 * 3600_000);
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    // A door that wasn't seen open goes through the entry delay like any other.
    expect(h.machine.getState().state).toBe('pending');
    await h.sched.advanceBy(10_000);
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts.map((a) => a.trigger.sensorName)).toEqual(['Front door']);
  });

  it('leaves out a sensor last seen open that stopped reporting, until it reports closed', async () => {
    const h = createHarness();
    await h.machine.start();
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, notReporting());

    const armed = h.machine.arm('armed_home', OWNER);
    expect(armed.ok && armed.bypassedSensors.map((b) => [b.name, b.reason])).toEqual([
      ['Front door', 'open'],
    ]);
    expect(h.machine.getState().bypassedSensors.map((b) => b.capabilityId)).toEqual([FRONT_DOOR_CAP]);

    // Back and still open: nothing new.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.machine.getState().state).toBe('armed_home');
    // It closes and rejoins; opening it then is a break-in.
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, closedState());
    expect(h.machine.getState().bypassedSensors).toEqual([]);
    h.machine.onSensorStateChange(FRONT_DOOR_DEV, FRONT_DOOR_CAP, openState());
    expect(h.machine.getState().state).toBe('pending');
  });
});

describe('trial run beside the old alarm', () => {
  it('arms, fires and tells, but never sounds a siren', async () => {
    const h = createHarness({ config: makeConfig({ trial: true }) });
    await h.machine.start();
    h.machine.arm('armed_home', OWNER);
    expect(h.machine.getState().state).toBe('armed_home');

    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.machine.getState().state).toBe('triggered');
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]?.trial).toBe(true);
    expect(h.alerts[0]?.trigger.sensorName).toBe('Kitchen window');
    expect(h.sirenEvents.filter((e) => e.kind === 'sound')).toEqual([]);

    // A fire on a trial run tells too, still without sirens.
    h.machine.onSensorStateChange(SMOKE_DEV, SMOKE_CAP, openState());
    expect(h.alerts.length).toBeGreaterThan(1);
    expect(h.sirenEvents.filter((e) => e.kind === 'sound')).toEqual([]);
  });

  it('says nothing about a trial on an ordinary alarm', async () => {
    const h = createHarness();
    await h.machine.start();
    h.machine.arm('armed_home', OWNER);
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.alerts[0]?.trial).toBeUndefined();
    expect(h.sirenEvents.map((e) => e.kind)).toEqual(['sound']);
  });

  it('quiets sirens already sounding when the trial is switched on, and keeps the alarm going', async () => {
    const h = createHarness();
    await h.machine.start();
    h.machine.arm('armed_home', OWNER);
    h.machine.onSensorStateChange(BACK_WINDOW_DEV, BACK_WINDOW_CAP, openState());
    expect(h.sirenEvents.map((e) => e.kind)).toEqual(['sound']);

    h.machine.updateConfig(makeConfig({ trial: true }));
    await Promise.resolve();
    expect(h.sirenEvents.map((e) => e.kind)).toEqual(['sound', 'silence']);
    expect(h.machine.getState().state).toBe('triggered');
  });

  it('keeps automations’ sirens quiet: a triggered trial alarm is armed but not firing', () => {
    const capabilities = new Map<string, HouseAutomationCapabilityInfo>([
      [
        ALARM_CAP_ID,
        {
          id: ALARM_CAP_ID,
          deviceId: ALARM_DEV_ID,
          kind: 'alarm',
          name: 'House alarm',
          meta: { isWhombatAlarm: true, alarmTrial: true },
          roomId: null,
        } as unknown as HouseAutomationCapabilityInfo,
      ],
    ]);
    const states = new Map<string, HouseCapabilityState>([
      [ALARM_CAP_ID, { available: true, stale: false, lastChanged: null, alarmState: 'triggered' }],
    ]);
    expect(deriveAlarmStatus(null, capabilities, states)).toMatchObject({ armed: true, firing: false });

    const ordinary = new Map(capabilities);
    const info = capabilities.get(ALARM_CAP_ID) as HouseAutomationCapabilityInfo;
    ordinary.set(ALARM_CAP_ID, { ...info, meta: { ...info.meta, alarmTrial: undefined } });
    expect(deriveAlarmStatus(null, ordinary, states)).toMatchObject({ armed: true, firing: true });
  });
});
