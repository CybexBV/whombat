/**
 * Pure Whombat House alarm mode state machine.
 *
 * Independent of Node APIs, storage, and automation engine internals: clock, timers, and host
 * effects are injected so the server runs it today and `whombat-house` can run the exact same
 * logic later when every sensor and siren is native.
 */
import type { HouseActionErrorCode, HouseCapabilityState } from '../../domain/house.js';
import type { HouseId } from '../../ids.js';
import {
  ALARM_SIREN_MAX_SECONDS,
  alarmStatusOf,
  type HouseAlarmActorRef,
  type HouseAlarmArmedMode,
  type HouseAlarmBypassedSensor,
  type HouseAlarmConfig,
  type HouseAlarmFiredAlert,
  type HouseAlarmRuntimeState,
  type HouseAlarmSafetyKind,
  type HouseAlarmSensorConfig,
  type HouseAlarmSensorInfo,
  type HouseAlarmSirenConfig,
  type HouseAlarmSkipReason,
  type HouseAlarmState,
  type HouseAlarmTriggerInfo,
  initialHouseAlarmRuntimeState,
  isArmedMode,
  isBinarySensorActive,
  isSensorReporting,
  safetyKindForCapability,
} from './model.js';

/** Clamp timer delays safely below Node's 32-bit signed setTimeout ceiling. */
const MAX_TIMEOUT_MS = 1_000_000_000;

export interface HouseAlarmClock {
  now(): number;
}

export interface HouseAlarmTimerHandle {
  cancel(): void;
}

export interface HouseAlarmTimers {
  setTimeout(fn: () => void, ms: number): HouseAlarmTimerHandle;
}

export type HouseAlarmTransitionReason =
  | 'armed'
  | 'arming_started'
  | 'arming_completed'
  | 'disarmed'
  | 'sensor_pending'
  | 'sensor_triggered'
  | 'safety_triggered'
  | 'entry_delay_expired'
  | 'trigger_expired'
  | 'bypass_cleared'
  | 'active_sensors_changed'
  | 'disabled';

/** What the host hands `start()`: the stored state, with the active sensors it saved (none in an older row). */
export type HouseAlarmRecoveryState = Omit<HouseAlarmRuntimeState, 'activeSensorIds'> & {
  activeSensorIds?: HouseAlarmRuntimeState['activeSensorIds'];
};

/** The state the machine keeps; its active sensors live in their own set and join it when it is read. */
type MachineRuntime = Omit<HouseAlarmRuntimeState, 'activeSensorIds'>;

export interface HouseAlarmTransition {
  from: HouseAlarmState;
  to: HouseAlarmState;
  reason: HouseAlarmTransitionReason;
  state: HouseAlarmRuntimeState;
  at: number;
  actor: HouseAlarmActorRef | null;
  /**
   * Sensors named at arming: open ones (left out until they close) and silent ones (`reason: 'offline'`, still
   * watched).
   */
  bypassedOnArm?: readonly HouseAlarmBypassedSensor[];
  /** Previously bypassed sensors that closed and rejoined monitoring. */
  rejoinedSensors?: readonly HouseAlarmBypassedSensor[];
}

export interface HouseAlarmHost {
  onStateChanged(transition: HouseAlarmTransition): void | Promise<void>;
  onSoundSirens(req: {
    sirens: readonly HouseAlarmSirenConfig[];
    trigger: HouseAlarmTriggerInfo;
    firedAt: number;
  }): void | Promise<void>;
  onSilenceSirens(reason: 'alarm_disarmed' | 'expired'): void | Promise<void>;
  onAlarmFired(alert: HouseAlarmFiredAlert): void | Promise<void>;
}

export interface HouseAlarmMachineOptions {
  houseId: HouseId;
  config: HouseAlarmConfig;
  clock: HouseAlarmClock;
  timers: HouseAlarmTimers;
  host: HouseAlarmHost;
}

export type HouseAlarmArmResult =
  | {
      ok: true;
      state: HouseAlarmRuntimeState;
      bypassedSensors: HouseAlarmBypassedSensor[];
      alreadyInState?: boolean;
    }
  | {
      ok: false;
      code: HouseActionErrorCode;
    };

export type HouseAlarmDisarmResult =
  | {
      ok: true;
      state: HouseAlarmRuntimeState;
      alreadyInState?: boolean;
    }
  | {
      ok: false;
      code: HouseActionErrorCode;
    };

export interface HouseAlarmStartReport {
  state: HouseAlarmState;
  resumedFromDeadline: boolean;
  settledOverdue: boolean;
}

function sensorKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}:${capabilityId}`;
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

function cloneRuntime(rt: MachineRuntime, active: Iterable<string>): HouseAlarmRuntimeState {
  return {
    state: rt.state,
    targetMode: rt.targetMode,
    previousArmedMode: rt.previousArmedMode,
    stateChangedAt: rt.stateChangedAt,
    deadlineAt: rt.deadlineAt,
    bypassedSensors: rt.bypassedSensors.map((s) => ({ ...s })),
    activeSensorIds: [...active].sort() as HouseAlarmRuntimeState['activeSensorIds'],
    trigger: rt.trigger ? { ...rt.trigger } : null,
    changedBy: rt.changedBy ? { ...rt.changedBy } : null,
  };
}

export class HouseAlarmMachine {
  private readonly houseId: HouseId;
  private readonly clock: HouseAlarmClock;
  private readonly timers: HouseAlarmTimers;
  private readonly host: HouseAlarmHost;

  private config: HouseAlarmConfig;
  private runtime: MachineRuntime;
  private started = false;
  private timerHandle: HouseAlarmTimerHandle | null = null;
  private timerTargetMs: number | null = null;

  private readonly sensorInfo = new Map<string, HouseAlarmSensorInfo>();
  private readonly sensorStates = new Map<string, HouseCapabilityState>();
  /**
   * Whether each sensor was active at its last real reading, kept while it isn't reporting: a silent door is judged
   * against how it was last seen, so one last seen closed that comes back open is a break-in.
   */
  private readonly lastReported = new Map<string, boolean>();
  /**
   * Sensors the alarm counts as active (safety sensors always, the sensors of the mode it watches now). It is saved
   * with every change, so after a restart a sensor whose first reading is still active doesn't fire again.
   */
  private activeSensorIds = new Set<string>();
  /**
   * Sensors that set off the alarm sounding now. A safety sensor among them that dries and gets wet again (a
   * flapping leak) doesn't fire again in the same alarm: one alert and one round of sirens is enough.
   */
  private readonly firedThisAlarm = new Set<string>();
  /** Readings that arrived before `start()`: judged once the stored state is back. */
  private pendingSensorChanges: Array<{
    deviceId: string;
    capabilityId: string;
    state: HouseCapabilityState;
  }> = [];
  private readonly inflight = new Set<Promise<void>>();

  constructor(options: HouseAlarmMachineOptions) {
    this.houseId = options.houseId;
    this.config = options.config;
    this.clock = options.clock;
    this.timers = options.timers;
    this.host = options.host;
    this.runtime = initialHouseAlarmRuntimeState(isoAt(this.clock.now()));
  }

  // -------------------------------------------------------------------------------------------------------------
  // Inspection
  // -------------------------------------------------------------------------------------------------------------

  getConfig(): HouseAlarmConfig {
    return this.config;
  }

  getState(): HouseAlarmRuntimeState {
    return cloneRuntime(this.runtime, this.activeSensorIds);
  }

  alarmStatus(): { armed: boolean; firing: boolean } {
    return alarmStatusOf(this.runtime.state);
  }

  nextDeadlineAt(): number | null {
    return this.timerTargetMs;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle & Restart Recovery
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Restores persisted alarm state on startup and resumes any stored deadline without resetting
   * delays to zero. Overdue `arming`, `pending`, or `triggered` deadlines settle immediately.
   *
   * Readings seeded with `syncSensors()` before start, and readings that arrived before it, are judged after the
   * stored state is back, against the sensors stored as active: a sensor that was active before the restart and
   * still is doesn't fire again, one that became active while Whombat was down does.
   */
  async start(recovery?: HouseAlarmRecoveryState | null): Promise<HouseAlarmStartReport> {
    this.cancelTimer();
    const now = this.clock.now();
    this.runtime = recovery
      ? { ...recovery, bypassedSensors: recovery.bypassedSensors.map((s) => ({ ...s })) }
      : initialHouseAlarmRuntimeState(isoAt(now));
    this.activeSensorIds = new Set(recovery?.activeSensorIds ?? []);
    this.firedThisAlarm.clear();
    if (this.runtime.state === 'triggered' && this.runtime.trigger) {
      this.firedThisAlarm.add(sensorKey(this.runtime.trigger.deviceId, this.runtime.trigger.capabilityId));
    }
    const seeded = [...this.sensorStates].filter(([, st]) => st.available);
    const queued = this.pendingSensorChanges.splice(0, this.pendingSensorChanges.length);
    this.started = true;

    if (!this.config.enabled) {
      const settledOverdue = this.runtime.state !== 'disarmed' || this.activeSensorIds.size > 0;
      if (this.runtime.state !== 'disarmed') {
        this.disableNow(now);
      } else if (this.activeSensorIds.size > 0) {
        this.activeSensorIds.clear();
        this.emitActiveSensorsChanged(now);
      }
      await this.flush();
      return { state: 'disarmed', resumedFromDeadline: false, settledOverdue };
    }

    let resumedFromDeadline = false;
    let settledOverdue = false;
    const st = this.runtime.state;
    const deadlineMs = this.runtime.deadlineAt ? Date.parse(this.runtime.deadlineAt) : null;
    const validDeadline = deadlineMs !== null && Number.isFinite(deadlineMs) ? deadlineMs : null;

    if (st === 'arming' || st === 'pending' || st === 'triggered') {
      if (validDeadline === null || validDeadline <= now) {
        if (st === 'arming') {
          this.completeArming(now);
        } else if (st === 'pending') {
          this.enterTriggered(this.runtime.trigger ?? this.fallbackTrigger(now), 'entry_delay_expired', now);
        } else {
          this.finishTriggerWindow(now);
        }
        settledOverdue = true;
      } else {
        this.scheduleTimer(validDeadline);
        resumedFromDeadline = true;
      }
    }

    for (const [k, reading] of seeded) {
      const info = this.sensorInfo.get(k);
      if (!info) continue;
      this.judgeReading(
        info.deviceId,
        info.capabilityId,
        reading,
        this.activeSensorIds.has(info.capabilityId),
      );
    }
    for (const ev of queued) {
      this.onSensorStateChange(ev.deviceId, ev.capabilityId, ev.state);
    }

    await this.flush();
    return { state: this.runtime.state, resumedFromDeadline, settledOverdue };
  }

  stop(): void {
    this.started = false;
    this.pendingSensorChanges = [];
    this.cancelTimer();
  }

  async flush(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // World & Configuration Sync
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Replaces the known sensors. A reading only seeds a sensor the machine has none for: later changes come through
   * `onSensorStateChange`, so a reload never swallows a door that opened in between without judging it.
   */
  syncSensors(entries: readonly { info: HouseAlarmSensorInfo; state?: HouseCapabilityState | null }[]): void {
    this.sensorInfo.clear();
    const keep = new Set<string>();
    for (const entry of entries) {
      const k = sensorKey(entry.info.deviceId, entry.info.capabilityId);
      keep.add(k);
      this.sensorInfo.set(k, entry.info);
      if (entry.state && !this.sensorStates.has(k)) {
        this.sensorStates.set(k, entry.state);
        if (entry.state.available) this.lastReported.set(k, isBinarySensorActive(entry.state));
      }
    }
    for (const k of [...this.sensorStates.keys()]) {
      if (!keep.has(k)) this.sensorStates.delete(k);
    }
    for (const k of [...this.lastReported.keys()]) {
      if (!keep.has(k)) this.lastReported.delete(k);
    }
  }

  updateConfig(nextConfig: HouseAlarmConfig): void {
    const now = this.clock.now();
    const becameTrial = nextConfig.trial && !this.config.trial;
    this.config = nextConfig;
    // Switched to a trial while it sounds: the sirens go quiet now, the alarm itself keeps firing.
    if (becameTrial && nextConfig.enabled && this.runtime.state === 'triggered' && this.started) {
      this.track(Promise.resolve(this.host.onSilenceSirens('expired')));
    }
    if (!nextConfig.enabled) {
      if (this.runtime.state !== 'disarmed') {
        this.disableNow(now);
      } else if (this.activeSensorIds.size > 0) {
        this.activeSensorIds.clear();
        if (this.started) this.emitActiveSensorsChanged(now);
      }
      return;
    }

    // Prune bypassed sensors that are no longer configured for the active/target mode.
    const activeMode = isArmedMode(this.runtime.state)
      ? this.runtime.state
      : this.runtime.state === 'arming'
        ? this.runtime.targetMode
        : null;
    if (activeMode && this.runtime.bypassedSensors.length > 0) {
      const configuredKeys = new Set(
        this.sensorsForMode(activeMode).map((s) => sensorKey(s.deviceId, s.capabilityId)),
      );
      const kept = this.runtime.bypassedSensors.filter((b) =>
        configuredKeys.has(sensorKey(b.deviceId, b.capabilityId)),
      );
      if (kept.length !== this.runtime.bypassedSensors.length) {
        this.runtime = { ...this.runtime, bypassedSensors: kept };
      }
    }

    // Which sensors count may have changed (a sensor added or a safety kind turned on): what is active now is
    // where the alarm starts from, not an edge that fires.
    if (this.started && this.trackActiveNow()) this.emitActiveSensorsChanged(now);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Commands (Arm / Disarm)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Arms the house into `mode` (`armed_home`, `armed_away`, or `armed_night`).
   * Any sensor configured for `mode` that is open, or not reporting, is named in `bypassedSensors`. Open ones (and
   * silent ones last seen open) are ignored until they report closed; the other silent ones stay watched, so their
   * first reading that says open sets the alarm off as usual.
   */
  arm(mode: HouseAlarmArmedMode, actor: HouseAlarmActorRef): HouseAlarmArmResult {
    if (!this.config.enabled) return { ok: false, code: 'unavailable' };
    if (this.runtime.state === 'pending' || this.runtime.state === 'triggered') {
      return { ok: false, code: 'not_allowed' };
    }
    if (
      this.runtime.state === mode ||
      (this.runtime.state === 'arming' && this.runtime.targetMode === mode)
    ) {
      return {
        ok: true,
        state: this.getState(),
        bypassedSensors: this.runtime.bypassedSensors.map((s) => ({ ...s })),
        alreadyInState: true,
      };
    }

    const now = this.clock.now();
    const from = this.runtime.state;
    const { named, leftOut } = this.findSkippedSensorsForMode(mode);
    const exitDelay = this.config.exitDelaySeconds[mode];

    this.cancelTimer();
    if (exitDelay > 0) {
      const deadlineMs = now + exitDelay * 1000;
      this.runtime = {
        state: 'arming',
        targetMode: mode,
        previousArmedMode: null,
        stateChangedAt: isoAt(now),
        deadlineAt: isoAt(deadlineMs),
        bypassedSensors: leftOut,
        trigger: null,
        changedBy: actor,
      };
      this.trackActiveNow();
      if (this.started) this.scheduleTimer(deadlineMs);
      this.emitTransition({
        from,
        to: 'arming',
        reason: 'arming_started',
        actor,
        at: now,
        bypassedOnArm: named,
      });
    } else {
      this.runtime = {
        state: mode,
        targetMode: mode,
        previousArmedMode: mode,
        stateChangedAt: isoAt(now),
        deadlineAt: null,
        bypassedSensors: leftOut,
        trigger: null,
        changedBy: actor,
      };
      this.trackActiveNow();
      this.emitTransition({
        from,
        to: mode,
        reason: 'armed',
        actor,
        at: now,
        bypassedOnArm: named,
      });
    }

    return {
      ok: true,
      state: this.getState(),
      bypassedSensors: named.map((s) => ({ ...s })),
    };
  }

  /**
   * Disarms the alarm and silences all sirens. A person may, and so may an automation the owner made (as Home
   * Assistant's do, so the owner's own can come over); Dusty never does.
   */
  disarm(actor: HouseAlarmActorRef): HouseAlarmDisarmResult {
    if (actor.kind !== 'person' && actor.kind !== 'automation') {
      return { ok: false, code: 'not_allowed' };
    }
    if (!this.config.enabled) {
      return { ok: false, code: 'unavailable' };
    }
    if (this.runtime.state === 'disarmed') {
      return { ok: true, state: this.getState(), alreadyInState: true };
    }

    const now = this.clock.now();
    const from = this.runtime.state;
    this.cancelTimer();
    this.runtime = {
      state: 'disarmed',
      targetMode: null,
      previousArmedMode: null,
      stateChangedAt: isoAt(now),
      deadlineAt: null,
      bypassedSensors: [],
      trigger: null,
      changedBy: actor,
    };
    this.trackActiveNow();
    this.track(Promise.resolve(this.host.onSilenceSirens('alarm_disarmed')));
    this.emitTransition({ from, to: 'disarmed', reason: 'disarmed', actor, at: now });
    return { ok: true, state: this.getState() };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Sensor Events & Timer Ticks
  // -------------------------------------------------------------------------------------------------------------

  /** Feeds a live binary sensor reading into the alarm state machine. */
  onSensorStateChange(deviceId: string, capabilityId: string, state: HouseCapabilityState): void {
    if (!this.started) {
      this.pendingSensorChanges.push({ deviceId, capabilityId, state });
      return;
    }
    const k = sensorKey(deviceId, capabilityId);
    const prevActive = this.knownActive(k, capabilityId);
    this.sensorStates.set(k, state);
    if (state.available) this.lastReported.set(k, isBinarySensorActive(state));
    this.judgeReading(deviceId, capabilityId, state, prevActive);
  }

  /** Evaluates any due deadline against the injected clock (invoked by the timer or directly in tests). */
  tick(): void {
    if (!this.started || !this.config.enabled) return;
    const now = this.clock.now();
    if (!this.runtime.deadlineAt) return;
    const deadlineMs = Date.parse(this.runtime.deadlineAt);
    if (!Number.isFinite(deadlineMs)) return;

    if (deadlineMs > now) {
      this.scheduleTimer(deadlineMs);
      return;
    }

    this.cancelTimer();
    if (this.runtime.state === 'arming') {
      this.completeArming(now);
    } else if (this.runtime.state === 'pending') {
      const trigger = this.runtime.trigger ?? this.fallbackTrigger(now);
      this.enterTriggered(trigger, 'entry_delay_expired', now);
    } else if (this.runtime.state === 'triggered') {
      this.finishTriggerWindow(now);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internal Transitions
  // -------------------------------------------------------------------------------------------------------------

  /** Judges one reading against whether the sensor was active before, and saves a changed active set. */
  private judgeReading(
    deviceId: string,
    capabilityId: string,
    state: HouseCapabilityState,
    prevActive: boolean,
  ): void {
    if (!state.available || !this.config.enabled) return;
    const now = this.clock.now();
    const info = this.sensorInfo.get(sensorKey(deviceId, capabilityId));
    const active = isBinarySensorActive(state);

    let setChanged = false;
    if (active && !this.activeSensorIds.has(capabilityId)) {
      if (this.tracksSensor(deviceId, capabilityId, info)) {
        this.activeSensorIds.add(capabilityId);
        setChanged = true;
      }
    } else if (!active && this.activeSensorIds.delete(capabilityId)) {
      setChanged = true;
    }

    const emitted = this.reactToReading(deviceId, capabilityId, info, active, prevActive, now);
    if (setChanged && !emitted) this.emitActiveSensorsChanged(now);
  }

  /** What a reading does to the alarm; true when it emitted a transition (which carries the active set too). */
  private reactToReading(
    deviceId: string,
    capabilityId: string,
    info: HouseAlarmSensorInfo | undefined,
    active: boolean,
    prevActive: boolean,
    now: number,
  ): boolean {
    // 1. 24-hour safety sensors (smoke, CO, water leaks) fire immediately in EVERY state, including disarmed. Also
    //    while the alarm already sounds (for a break-in, say): a fire or a leak is news of its own, with its own
    //    alert, and the sirens sound again. Not a sensor that already fired in this alarm, though.
    const matchedSafety = this.matchSafetySensor(capabilityId, info);
    if (matchedSafety.matches) {
      if (!active || prevActive) return false;
      if (this.runtime.state === 'triggered' && this.firedThisAlarm.has(sensorKey(deviceId, capabilityId))) {
        return false;
      }
      const trigger = this.buildTriggerInfo(deviceId, capabilityId, info, matchedSafety.safetyKind, now);
      this.enterTriggered(trigger, 'safety_triggered', now);
      return true;
    }

    // 2. A bypassed sensor that closes automatically rejoins monitoring for this armed session.
    if (!active && this.runtime.bypassedSensors.length > 0) {
      const idx = this.runtime.bypassedSensors.findIndex(
        (b) => b.deviceId === deviceId && b.capabilityId === capabilityId,
      );
      if (idx >= 0) {
        const removed = this.runtime.bypassedSensors[idx] as HouseAlarmBypassedSensor;
        const remaining = this.runtime.bypassedSensors.filter((_, i) => i !== idx);
        this.runtime = { ...this.runtime, bypassedSensors: remaining };
        this.emitTransition({
          from: this.runtime.state,
          to: this.runtime.state,
          reason: 'bypass_cleared',
          actor: null,
          at: now,
          rejoinedSensors: [removed],
        });
        return true;
      }
    }

    // 3. Armed intrusion sensors only trip when actively armed (`armed_home`, `armed_away`, `armed_night`).
    if (!isArmedMode(this.runtime.state)) return false;
    const mode = this.runtime.state;
    const sensorCfg = this.config.sensors.find(
      (s) => s.deviceId === deviceId && s.capabilityId === capabilityId && s.modes.includes(mode),
    );
    if (!sensorCfg) return false;

    // Still bypassed from arming: ignore until it closes.
    if (
      this.runtime.bypassedSensors.some((b) => b.deviceId === deviceId && b.capabilityId === capabilityId)
    ) {
      return false;
    }

    if (!active || prevActive) return false;

    const trigger = this.buildTriggerInfo(deviceId, capabilityId, info, null, now);
    const entryDelay = sensorCfg.instant ? 0 : this.config.entryDelaySeconds[mode];
    if (entryDelay > 0) {
      const deadlineMs = now + entryDelay * 1000;
      this.cancelTimer();
      this.runtime = {
        ...this.runtime,
        state: 'pending',
        targetMode: mode,
        previousArmedMode: mode,
        stateChangedAt: isoAt(now),
        deadlineAt: isoAt(deadlineMs),
        trigger,
        changedBy: null,
      };
      if (this.started) this.scheduleTimer(deadlineMs);
      this.emitTransition({
        from: mode,
        to: 'pending',
        reason: 'sensor_pending',
        actor: null,
        at: now,
      });
    } else {
      this.enterTriggered(trigger, 'sensor_triggered', now);
    }
    return true;
  }

  private completeArming(now: number): void {
    const mode = this.runtime.targetMode ?? 'armed_away';
    const { named, leftOut } = this.findSkippedSensorsForMode(mode);
    const actor = this.runtime.changedBy;
    this.runtime = {
      state: mode,
      targetMode: null,
      previousArmedMode: mode,
      stateChangedAt: isoAt(now),
      deadlineAt: null,
      bypassedSensors: leftOut,
      trigger: null,
      changedBy: actor,
    };
    this.trackActiveNow();
    this.emitTransition({
      from: 'arming',
      to: mode,
      reason: 'arming_completed',
      actor,
      at: now,
      bypassedOnArm: named,
    });
  }

  private enterTriggered(
    trigger: HouseAlarmTriggerInfo,
    reason: 'sensor_triggered' | 'safety_triggered' | 'entry_delay_expired',
    now: number,
  ): void {
    this.cancelTimer();
    const from = this.runtime.state;
    if (from !== 'triggered') this.firedThisAlarm.clear();
    this.firedThisAlarm.add(sensorKey(trigger.deviceId, trigger.capabilityId));
    // Where the alarm goes back to afterwards: the mode it was armed in or arming into, or (sounding again for a
    // fire) where the first firing would have gone back to. Only a firing while disarmed goes back to disarmed.
    const previousArmedMode: HouseAlarmArmedMode | null = isArmedMode(from)
      ? from
      : from === 'arming'
        ? this.runtime.targetMode
        : from === 'pending' || from === 'triggered'
          ? this.runtime.previousArmedMode
          : null;
    const deadlineMs = now + this.config.triggerDurationSeconds * 1000;

    this.runtime = {
      state: 'triggered',
      targetMode: previousArmedMode,
      previousArmedMode,
      stateChangedAt: isoAt(now),
      deadlineAt: isoAt(deadlineMs),
      bypassedSensors: this.runtime.bypassedSensors,
      trigger,
      changedBy: null,
    };

    if (this.started) this.scheduleTimer(deadlineMs);
    this.emitTransition({ from, to: 'triggered', reason, actor: null, at: now });

    // A trial run tells but never sounds: the old alarm beside it has the sirens.
    if (this.config.sirens.length > 0 && !this.config.trial) {
      const cappedSirens = this.config.sirens.map((s) => ({
        ...s,
        durationSeconds: Math.min(ALARM_SIREN_MAX_SECONDS, Math.max(1, s.durationSeconds)),
      }));
      this.track(
        Promise.resolve(
          this.host.onSoundSirens({
            sirens: cappedSirens,
            trigger,
            firedAt: now,
          }),
        ),
      );
    }

    this.track(
      Promise.resolve(
        this.host.onAlarmFired({
          houseId: this.houseId,
          alarmName: this.config.name,
          previousState: from,
          trigger,
          firedAt: now,
          notifyPrincipalIds: this.config.notifyPrincipalIds,
          ...(this.config.trial ? { trial: true } : {}),
        }),
      ),
    );
  }

  private finishTriggerWindow(now: number): void {
    const nextState: HouseAlarmState = this.config.disarmAfterTrigger
      ? 'disarmed'
      : (this.runtime.previousArmedMode ?? 'disarmed');
    const previousArmedMode = isArmedMode(nextState) ? nextState : null;
    const bypassedSensors = isArmedMode(nextState) ? this.findSkippedSensorsForMode(nextState).leftOut : [];

    this.runtime = {
      state: nextState,
      targetMode: previousArmedMode,
      previousArmedMode,
      stateChangedAt: isoAt(now),
      deadlineAt: null,
      bypassedSensors,
      trigger: null,
      changedBy: null,
    };
    this.trackActiveNow();

    this.track(Promise.resolve(this.host.onSilenceSirens('expired')));
    this.emitTransition({
      from: 'triggered',
      to: nextState,
      reason: 'trigger_expired',
      actor: null,
      at: now,
    });
  }

  /** Turning the alarm off disarms it without a person: sirens stop and nothing counts as active any more. */
  private disableNow(now: number): void {
    this.cancelTimer();
    const from = this.runtime.state;
    this.runtime = initialHouseAlarmRuntimeState(isoAt(now));
    this.activeSensorIds.clear();
    this.track(Promise.resolve(this.host.onSilenceSirens('alarm_disarmed')));
    this.emitTransition({ from, to: 'disarmed', reason: 'disabled', actor: null, at: now });
  }

  /**
   * Safety sensors always count, and so do the sensors left out at arming and those of the mode the alarm watches
   * now; a motion sensor only used when away doesn't, so it doesn't cause a save each time someone walks by at home.
   */
  private tracksSensor(
    deviceId: string,
    capabilityId: string,
    info: HouseAlarmSensorInfo | undefined,
  ): boolean {
    if (this.matchSafetySensor(capabilityId, info).matches) return true;
    const same = (s: { deviceId: string; capabilityId: string }) =>
      s.deviceId === deviceId && s.capabilityId === capabilityId;
    if (this.runtime.bypassedSensors.some(same)) return true;
    const mode = this.watchedMode();
    return mode !== null && this.config.sensors.some((s) => same(s) && s.modes.includes(mode));
  }

  /** The armed mode whose sensors matter now: the one armed, being armed, or to go back to after an alarm. */
  private watchedMode(): HouseAlarmArmedMode | null {
    const { state, targetMode, previousArmedMode } = this.runtime;
    if (isArmedMode(state)) return state;
    if (state === 'arming') return targetMode;
    if (state === 'pending' || state === 'triggered') return previousArmedMode;
    return null;
  }

  /**
   * Whether a sensor is active as far as the alarm knows: its reading, else its last real reading (it went silent),
   * else what the alarm saved as active (none since a restart), so a leak still wet after a reconnect doesn't fire
   * twice.
   */
  private knownActive(k: string, capabilityId: string): boolean {
    const st = this.sensorStates.get(k);
    if (st?.available) return isBinarySensorActive(st);
    return this.lastReported.get(k) ?? this.activeSensorIds.has(capabilityId);
  }

  /**
   * Recounts the active sensors for the alarm's current state, from their readings (or what was saved, for a
   * sensor with no usable reading). True when the set changed.
   */
  private trackActiveNow(): boolean {
    const next = new Set<string>();
    for (const [k, info] of this.sensorInfo) {
      const active = this.knownActive(k, info.capabilityId);
      if (active && this.tracksSensor(info.deviceId, info.capabilityId, info)) next.add(info.capabilityId);
    }
    const changed =
      next.size !== this.activeSensorIds.size || [...next].some((id) => !this.activeSensorIds.has(id));
    this.activeSensorIds = next;
    return changed;
  }

  private emitActiveSensorsChanged(now: number): void {
    this.emitTransition({
      from: this.runtime.state,
      to: this.runtime.state,
      reason: 'active_sensors_changed',
      actor: null,
      at: now,
    });
  }

  private sensorsForMode(mode: HouseAlarmArmedMode): HouseAlarmSensorConfig[] {
    return this.config.sensors.filter((s) => s.modes.includes(mode));
  }

  /**
   * The sensors of `mode` named at arming. Open ones are left out until they report closed. Silent ones (no reading,
   * unavailable, or their source down) are named but stay watched: a battery door sensor that dozed off still has
   * to catch the break-in. Only a silent one last seen open is left out too, as open, since its next "open" says
   * nothing new.
   */
  private findSkippedSensorsForMode(mode: HouseAlarmArmedMode): {
    named: HouseAlarmBypassedSensor[];
    leftOut: HouseAlarmBypassedSensor[];
  } {
    const named: HouseAlarmBypassedSensor[] = [];
    const leftOut: HouseAlarmBypassedSensor[] = [];
    for (const s of this.sensorsForMode(mode)) {
      const k = sensorKey(s.deviceId, s.capabilityId);
      const silent = !isSensorReporting(this.sensorStates.get(k));
      const open = this.knownActive(k, s.capabilityId);
      const reason: HouseAlarmSkipReason | null = open ? 'open' : silent ? 'offline' : null;
      if (!reason) continue;
      const info = this.sensorInfo.get(k);
      const entry: HouseAlarmBypassedSensor = {
        deviceId: s.deviceId,
        capabilityId: s.capabilityId,
        name: info?.name ?? s.capabilityId,
        roomId: info?.roomId ?? null,
        roomName: info?.roomName ?? null,
        reason,
      };
      named.push(entry);
      if (open) leftOut.push({ ...entry });
    }
    return { named, leftOut };
  }

  private matchSafetySensor(
    capabilityId: string,
    info: HouseAlarmSensorInfo | undefined,
  ): { matches: boolean; safetyKind: HouseAlarmSafetyKind | null } {
    if (this.config.safetySensors.extraSensorIds.includes(capabilityId as never)) {
      return { matches: true, safetyKind: info ? safetyKindForCapability(info) : null };
    }
    // Its type says smoke, CO or leak, but the owner left it out (a rain sensor reports as moisture too).
    if (this.config.safetySensors.excludedSensorIds.includes(capabilityId as never)) {
      return { matches: false, safetyKind: null };
    }
    const safetyKind = info ? safetyKindForCapability(info) : null;
    if (safetyKind === 'smoke' && this.config.safetySensors.smoke) {
      return { matches: true, safetyKind };
    }
    if (safetyKind === 'carbon_monoxide' && this.config.safetySensors.carbonMonoxide) {
      return { matches: true, safetyKind };
    }
    if (safetyKind === 'water_leak' && this.config.safetySensors.waterLeak) {
      return { matches: true, safetyKind };
    }
    return { matches: false, safetyKind: null };
  }

  private buildTriggerInfo(
    deviceId: string,
    capabilityId: string,
    info: HouseAlarmSensorInfo | undefined,
    safetyKind: HouseAlarmSafetyKind | null,
    now: number,
  ): HouseAlarmTriggerInfo {
    return {
      deviceId: deviceId as HouseAlarmTriggerInfo['deviceId'],
      capabilityId: capabilityId as HouseAlarmTriggerInfo['capabilityId'],
      sensorName: info?.name ?? capabilityId,
      roomId: info?.roomId ?? null,
      roomName: info?.roomName ?? null,
      safetyKind,
      triggeredAt: isoAt(now),
      ...(info?.cameraDeviceId ? { cameraDeviceId: info.cameraDeviceId } : {}),
      ...(info?.cameraCapabilityId ? { cameraCapabilityId: info.cameraCapabilityId } : {}),
    };
  }

  private fallbackTrigger(now: number): HouseAlarmTriggerInfo {
    return {
      deviceId: 'hdv_unknown',
      capabilityId: 'hcp_unknown',
      sensorName: this.config.name,
      roomId: null,
      roomName: null,
      safetyKind: null,
      triggeredAt: isoAt(now),
    };
  }

  private emitTransition(input: Omit<HouseAlarmTransition, 'state'>): void {
    const transition: HouseAlarmTransition = {
      ...input,
      state: this.getState(),
    };
    this.track(Promise.resolve(this.host.onStateChanged(transition)));
  }

  private scheduleTimer(targetMs: number): void {
    this.cancelTimer();
    const delayMs = Math.max(0, Math.min(MAX_TIMEOUT_MS, targetMs - this.clock.now()));
    this.timerTargetMs = targetMs;
    this.timerHandle = this.timers.setTimeout(() => {
      this.timerHandle = null;
      this.timerTargetMs = null;
      this.tick();
    }, delayMs);
  }

  private cancelTimer(): void {
    if (this.timerHandle) {
      this.timerHandle.cancel();
      this.timerHandle = null;
    }
    this.timerTargetMs = null;
  }

  private track(p: Promise<void>): void {
    const wrapped = p
      .catch(() => undefined)
      .finally(() => {
        this.inflight.delete(wrapped);
      });
    this.inflight.add(wrapped);
  }
}
