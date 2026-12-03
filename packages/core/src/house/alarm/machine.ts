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
  type HouseAlarmState,
  type HouseAlarmTriggerInfo,
  initialHouseAlarmRuntimeState,
  isArmedMode,
  isBinarySensorActive,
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
  | 'disabled';

export interface HouseAlarmTransition {
  from: HouseAlarmState;
  to: HouseAlarmState;
  reason: HouseAlarmTransitionReason;
  state: HouseAlarmRuntimeState;
  at: number;
  actor: HouseAlarmActorRef | null;
  /** Open sensors skipped on arming until they close. */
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

function cloneRuntime(rt: HouseAlarmRuntimeState): HouseAlarmRuntimeState {
  return {
    ...rt,
    bypassedSensors: rt.bypassedSensors.map((s) => ({ ...s })),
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
  private runtime: HouseAlarmRuntimeState;
  private started = false;
  private timerHandle: HouseAlarmTimerHandle | null = null;
  private timerTargetMs: number | null = null;

  private readonly sensorInfo = new Map<string, HouseAlarmSensorInfo>();
  private readonly sensorStates = new Map<string, HouseCapabilityState>();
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
    return cloneRuntime(this.runtime);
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
   */
  async start(recovery?: HouseAlarmRuntimeState | null): Promise<HouseAlarmStartReport> {
    this.cancelTimer();
    const now = this.clock.now();
    if (recovery) {
      this.runtime = cloneRuntime(recovery);
    } else {
      this.runtime = initialHouseAlarmRuntimeState(isoAt(now));
    }
    this.started = true;

    if (!this.config.enabled) {
      if (this.runtime.state !== 'disarmed') {
        const from = this.runtime.state;
        this.runtime = initialHouseAlarmRuntimeState(isoAt(now));
        this.track(Promise.resolve(this.host.onSilenceSirens('alarm_disarmed')));
        this.emitTransition({ from, to: 'disarmed', reason: 'disabled', actor: null, at: now });
        await this.flush();
        return { state: 'disarmed', resumedFromDeadline: false, settledOverdue: true };
      }
      return { state: 'disarmed', resumedFromDeadline: false, settledOverdue: false };
    }

    const st = this.runtime.state;
    const deadlineMs = this.runtime.deadlineAt ? Date.parse(this.runtime.deadlineAt) : null;
    const validDeadline = deadlineMs !== null && Number.isFinite(deadlineMs) ? deadlineMs : null;

    if (st === 'arming') {
      if (validDeadline === null || validDeadline <= now) {
        this.completeArming(now);
        await this.flush();
        return { state: this.runtime.state, resumedFromDeadline: false, settledOverdue: true };
      }
      this.scheduleTimer(validDeadline);
      return { state: 'arming', resumedFromDeadline: true, settledOverdue: false };
    }

    if (st === 'pending') {
      if (validDeadline === null || validDeadline <= now) {
        const trigger = this.runtime.trigger ?? this.fallbackTrigger(now);
        this.enterTriggered(trigger, 'entry_delay_expired', now);
        await this.flush();
        return { state: 'triggered', resumedFromDeadline: false, settledOverdue: true };
      }
      this.scheduleTimer(validDeadline);
      return { state: 'pending', resumedFromDeadline: true, settledOverdue: false };
    }

    if (st === 'triggered') {
      if (validDeadline === null || validDeadline <= now) {
        this.finishTriggerWindow(now);
        await this.flush();
        return { state: this.runtime.state, resumedFromDeadline: false, settledOverdue: true };
      }
      this.scheduleTimer(validDeadline);
      return { state: 'triggered', resumedFromDeadline: true, settledOverdue: false };
    }

    return { state: st, resumedFromDeadline: false, settledOverdue: false };
  }

  stop(): void {
    this.started = false;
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

  /** Replaces known sensor metadata and baseline live states without firing rising-edge triggers. */
  syncSensors(entries: readonly { info: HouseAlarmSensorInfo; state?: HouseCapabilityState | null }[]): void {
    this.sensorInfo.clear();
    const keep = new Set<string>();
    for (const entry of entries) {
      const k = sensorKey(entry.info.deviceId, entry.info.capabilityId);
      keep.add(k);
      this.sensorInfo.set(k, entry.info);
      if (entry.state) this.sensorStates.set(k, entry.state);
    }
    for (const k of [...this.sensorStates.keys()]) {
      if (!keep.has(k)) this.sensorStates.delete(k);
    }
  }

  updateConfig(nextConfig: HouseAlarmConfig): void {
    const now = this.clock.now();
    this.config = nextConfig;
    if (!nextConfig.enabled && this.runtime.state !== 'disarmed') {
      this.cancelTimer();
      const from = this.runtime.state;
      this.runtime = initialHouseAlarmRuntimeState(isoAt(now));
      this.track(Promise.resolve(this.host.onSilenceSirens('alarm_disarmed')));
      this.emitTransition({ from, to: 'disarmed', reason: 'disabled', actor: null, at: now });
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
  }

  // -------------------------------------------------------------------------------------------------------------
  // Commands (Arm / Disarm)
  // -------------------------------------------------------------------------------------------------------------

  /**
   * Arms the house into `mode` (`armed_home`, `armed_away`, or `armed_night`).
   * Any sensor configured for `mode` that is currently open is named in `bypassedSensors` and
   * ignored until it closes, while arming continues normally.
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
    const openSensors = this.findOpenSensorsForMode(mode);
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
        bypassedSensors: openSensors,
        trigger: null,
        changedBy: actor,
      };
      if (this.started) this.scheduleTimer(deadlineMs);
      this.emitTransition({
        from,
        to: 'arming',
        reason: 'arming_started',
        actor,
        at: now,
        bypassedOnArm: openSensors,
      });
    } else {
      this.runtime = {
        state: mode,
        targetMode: mode,
        previousArmedMode: mode,
        stateChangedAt: isoAt(now),
        deadlineAt: null,
        bypassedSensors: openSensors,
        trigger: null,
        changedBy: actor,
      };
      this.emitTransition({
        from,
        to: mode,
        reason: 'armed',
        actor,
        at: now,
        bypassedOnArm: openSensors,
      });
    }

    return {
      ok: true,
      state: this.getState(),
      bypassedSensors: openSensors.map((s) => ({ ...s })),
    };
  }

  /**
   * Disarms the alarm and silences all sirens. Permitted ONLY for a human `person` actor;
   * automations and Dusty are always refused.
   */
  disarm(actor: HouseAlarmActorRef): HouseAlarmDisarmResult {
    if (actor.kind !== 'person') {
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
    this.track(Promise.resolve(this.host.onSilenceSirens('alarm_disarmed')));
    this.emitTransition({ from, to: 'disarmed', reason: 'disarmed', actor, at: now });
    return { ok: true, state: this.getState() };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Sensor Events & Timer Ticks
  // -------------------------------------------------------------------------------------------------------------

  /** Feeds a live binary sensor reading into the alarm state machine. */
  onSensorStateChange(deviceId: string, capabilityId: string, state: HouseCapabilityState): void {
    const k = sensorKey(deviceId, capabilityId);
    const prevState = this.sensorStates.get(k);
    const prevActive = isBinarySensorActive(prevState);
    this.sensorStates.set(k, state);

    if (!this.config.enabled) return;

    const now = this.clock.now();
    const active = isBinarySensorActive(state);
    const info = this.sensorInfo.get(k);

    // 1. 24-hour safety sensors (smoke, CO, water leaks) fire immediately in EVERY state, including disarmed.
    const matchedSafety = this.matchSafetySensor(capabilityId, info);
    if (matchedSafety.matches) {
      if (active && !prevActive && this.runtime.state !== 'triggered') {
        const trigger = this.buildTriggerInfo(deviceId, capabilityId, info, matchedSafety.safetyKind, now);
        this.enterTriggered(trigger, 'safety_triggered', now);
      }
      return;
    }

    // 2. A bypassed sensor that closes automatically rejoins monitoring for this armed session.
    if (state.available && !active && this.runtime.bypassedSensors.length > 0) {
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
        return;
      }
    }

    // 3. Armed intrusion sensors only trip when actively armed (`armed_home`, `armed_away`, `armed_night`).
    if (!isArmedMode(this.runtime.state)) return;
    const mode = this.runtime.state;
    const sensorCfg = this.config.sensors.find(
      (s) => s.deviceId === deviceId && s.capabilityId === capabilityId && s.modes.includes(mode),
    );
    if (!sensorCfg) return;

    // Still bypassed from arming: ignore until it closes.
    if (
      this.runtime.bypassedSensors.some((b) => b.deviceId === deviceId && b.capabilityId === capabilityId)
    ) {
      return;
    }

    if (!active || prevActive) return;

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

  private completeArming(now: number): void {
    const mode = this.runtime.targetMode ?? 'armed_away';
    const openNow = this.findOpenSensorsForMode(mode);
    const actor = this.runtime.changedBy;
    this.runtime = {
      state: mode,
      targetMode: null,
      previousArmedMode: mode,
      stateChangedAt: isoAt(now),
      deadlineAt: null,
      bypassedSensors: openNow,
      trigger: null,
      changedBy: actor,
    };
    this.emitTransition({
      from: 'arming',
      to: mode,
      reason: 'arming_completed',
      actor,
      at: now,
      bypassedOnArm: openNow,
    });
  }

  private enterTriggered(
    trigger: HouseAlarmTriggerInfo,
    reason: 'sensor_triggered' | 'safety_triggered' | 'entry_delay_expired',
    now: number,
  ): void {
    this.cancelTimer();
    const from = this.runtime.state;
    const previousArmedMode: HouseAlarmArmedMode | null = isArmedMode(from)
      ? from
      : from === 'pending'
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

    if (this.config.sirens.length > 0) {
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
        }),
      ),
    );
  }

  private finishTriggerWindow(now: number): void {
    const nextState: HouseAlarmState = this.config.disarmAfterTrigger
      ? 'disarmed'
      : (this.runtime.previousArmedMode ?? 'disarmed');
    const previousArmedMode = isArmedMode(nextState) ? nextState : null;
    const bypassedSensors = isArmedMode(nextState) ? this.findOpenSensorsForMode(nextState) : [];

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

    this.track(Promise.resolve(this.host.onSilenceSirens('expired')));
    this.emitTransition({
      from: 'triggered',
      to: nextState,
      reason: 'trigger_expired',
      actor: null,
      at: now,
    });
  }

  private sensorsForMode(mode: HouseAlarmArmedMode): HouseAlarmSensorConfig[] {
    return this.config.sensors.filter((s) => s.modes.includes(mode));
  }

  private findOpenSensorsForMode(mode: HouseAlarmArmedMode): HouseAlarmBypassedSensor[] {
    const open: HouseAlarmBypassedSensor[] = [];
    for (const s of this.sensorsForMode(mode)) {
      const k = sensorKey(s.deviceId, s.capabilityId);
      const st = this.sensorStates.get(k);
      if (!isBinarySensorActive(st)) continue;
      const info = this.sensorInfo.get(k);
      open.push({
        deviceId: s.deviceId,
        capabilityId: s.capabilityId,
        name: info?.name ?? s.capabilityId,
        roomId: info?.roomId ?? null,
        roomName: info?.roomName ?? null,
      });
    }
    return open;
  }

  private matchSafetySensor(
    capabilityId: string,
    info: HouseAlarmSensorInfo | undefined,
  ): { matches: boolean; safetyKind: HouseAlarmSafetyKind | null } {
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
    if (this.config.safetySensors.extraSensorIds.includes(capabilityId as never)) {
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
