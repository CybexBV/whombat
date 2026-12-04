/**
 * Runtime manager for Whombat House alarm mode (`HouseAlarmManager`), owned by `HouseService`.
 *
 * Runs one pure `HouseAlarmMachine` per house alongside a `HouseAutomationEngine` (used as the
 * crash-surviving siren deadline controller and alarm-status port). Persists every state
 * transition and siren deadline through the server's commit pipeline, enforces overdue siren
 * deadlines first on restart, resumes stored `arming`/`pending`/`triggered` deadlines without
 * resetting them to zero, and sends breakthrough alerts to people holding `alerts`.
 *
 * Saves for one house run one at a time in the order they were asked for, so a quick pair of changes (a window
 * closing and a door opening) can't land the older state last. A house whose alarm fails to load tries again by
 * itself (waiting longer each time) and at its next reading; every house refresh reloads its sensors.
 */
import {
  alarmRuntimeToCapabilityState,
  alarmStatusOf,
  armCommandToMode,
  type HouseActionBypassedSensor,
  type HouseActionCommand,
  type HouseActionErrorCode,
  type HouseActionOutcome,
  type HouseAlarmActorRef,
  type HouseAlarmCommand,
  type HouseAlarmConfig,
  type HouseAlarmFiredAlert,
  HouseAlarmMachine,
  type HouseAlarmRuntimeState,
  type HouseAlarmSensorInfo,
  type HouseAlarmStartReport,
  type HouseAlarmTimerHandle,
  type HouseAlarmTimers,
  type HouseAlarmTransition,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationExecuteResult,
  type HouseCapabilityState,
  isAlarmSirenCapability,
  safetyKindForCapability,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import { externalEffect } from '../commit/scope';
import { callTarget } from '../connections/call-target';
import {
  catalogConnections,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseRooms,
  houseSources,
} from '../db/schema/index';
import type { Services } from '../services';
import { assertHaWritable, houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import { houseAlarmPersistDeadlines, houseAlarmPersistState } from './alarm-commands';
import { type HouseAlarmStillFollowUp, sendAlarmFiredNotifications } from './alarm-notify';
import type { HouseEngine } from './engine';

/**
 * The alarm's status as its sirens go by. A trial run fires and tells but never sounds, so it never counts as firing
 * here: a siren already on its way when the owner starts one stops before it is switched on.
 */
function sirenStatusOf(runtime: HouseAlarmRuntimeState, trial: boolean | undefined, now: number) {
  const status = alarmStatusOf(runtime.state);
  if (trial) return { ...status, firing: false };
  if (runtime.state !== 'triggered') return status;
  const started = Date.parse(runtime.trigger?.triggeredAt ?? runtime.stateChangedAt);
  return { ...status, firingStartedAt: Number.isFinite(started) ? started : now };
}

export type HouseAlarmSirenExecutor = (req: {
  burrowId: string;
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
}) => Promise<HouseAutomationExecuteResult>;

interface SensorMetaRow {
  deviceId: string;
  capabilityId: string;
  sourceId: string;
  engine: string;
  externalId: string;
  entityId: string | null;
  kind: 'binary' | 'switch';
  meta: typeof houseCapabilities.$inferSelect.meta;
  info: HouseAlarmSensorInfo;
  /** False when its source is switched off or the device left it: it can't report, so it counts as offline. */
  reachable: boolean;
}

interface BurrowAlarmSlot {
  burrowId: string;
  houseId: string;
  deviceId: string;
  capabilityId: string;
  sourceId: string;
  machine: HouseAlarmMachine;
  engine: HouseAutomationEngine;
  sensorsByKey: Map<string, SensorMetaRow>;
  sirensByKey: Map<string, SensorMetaRow>;
}

/** One switch-off attempt made before a house or its sources were removed. */
export interface HouseAlarmSirenSilenced {
  deviceId: string;
  capabilityId: string;
  name: string;
  outcome: HouseActionOutcome;
  errorCode: HouseActionErrorCode | null;
}

/** What a sensor reads like when nothing can be heard from it. */
const NOT_REPORTING: HouseCapabilityState = { available: false, stale: true, lastChanged: null };

/** First wait before an alarm that failed to load tries again; it doubles each time up to the longest. */
const LOAD_RETRY_FIRST_MS = 5_000;
const LOAD_RETRY_LONGEST_MS = 5 * 60_000;
/** Wait before a fired-alarm alert that failed is sent once more. */
const ALERT_RETRY_MS = 2_000;

/** An error's kind for the log: its code or class, never its message, which can carry names or query data. */
function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name}:${code}` : err.name;
}

const DEFAULT_TIMERS: HouseAlarmTimers = {
  setTimeout(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return {
      cancel() {
        clearTimeout(handle);
      },
    };
  },
};

function capKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}:${capabilityId}`;
}

/** One change of the alarm's state, as the house automations hear it. */
export interface HouseAlarmChange {
  state: HouseAlarmRuntimeState;
  /** The automation that armed or disarmed it; null for a person, Dusty, a sensor or a timer. */
  automationId: string | null;
}

/** The alarm's stored state as the machine reads it back. */
export function alarmRuntimeOfRow(row: typeof houseAlarms.$inferSelect): HouseAlarmRuntimeState {
  return {
    state: row.state,
    targetMode: row.targetMode,
    previousArmedMode: row.previousArmedMode,
    stateChangedAt: row.stateChangedAt.toISOString(),
    deadlineAt: row.deadlineAt?.toISOString() ?? null,
    bypassedSensors: row.bypassedSensors ?? [],
    activeSensorIds: (row.activeSensorIds ?? []) as HouseAlarmRuntimeState['activeSensorIds'],
    trigger: row.triggerInfo ?? null,
    changedBy: row.changedBy ?? null,
  };
}

export class HouseAlarmManager {
  readonly #slots = new Map<string, BurrowAlarmSlot>();
  readonly #loading = new Map<string, Promise<HouseAlarmStartReport | null>>();
  /** Per house: the tail of its saves, so they run one at a time and in order (across restarts of its runtime). */
  readonly #saveChains = new Map<string, Promise<void>>();
  /** Per house: the tail of its reloads, so an older reload can't finish after a newer one and put old settings back. */
  readonly #reloadChains = new Map<string, Promise<void>>();
  /** Per house: bumped when its runtime stops, so a start still loading doesn't come back to life after it. */
  readonly #generations = new Map<string, number>();
  /** Per house whose alarm failed to load: how often it tried, when the next try is due, and its timer. */
  readonly #retries = new Map<
    string,
    { attempt: number; dueAt: number; timer: HouseAlarmTimerHandle | null }
  >();
  #stillFollowUp: HouseAlarmStillFollowUp | null = null;
  #sirenExecutor: HouseAlarmSirenExecutor | null = null;
  #timers: HouseAlarmTimers;
  readonly #sendAlert: typeof sendAlarmFiredNotifications;
  readonly #alertRetryMs: number;
  #closed = false;

  constructor(
    private readonly services: Services,
    private readonly deps: {
      engineFor: (kind: string) => HouseEngine | null;
      /** After each change anyone sees: the state it changed to, and the automation that made it, if one did. */
      onStateUpdated: (burrowId: string, change: HouseAlarmChange) => void;
      timers?: HouseAlarmTimers;
      stillFollowUp?: HouseAlarmStillFollowUp | null;
      sirenExecutor?: HouseAlarmSirenExecutor | null;
      /** Tests: how fired-alarm alerts are sent, and the wait before one is sent again. */
      sendAlert?: typeof sendAlarmFiredNotifications;
      alertRetryMs?: number;
    },
  ) {
    this.#timers = deps.timers ?? DEFAULT_TIMERS;
    this.#stillFollowUp = deps.stillFollowUp ?? null;
    this.#sirenExecutor = deps.sirenExecutor ?? null;
    this.#sendAlert = deps.sendAlert ?? sendAlarmFiredNotifications;
    this.#alertRetryMs = deps.alertRetryMs ?? ALERT_RETRY_MS;
  }

  /** Registers or clears the hook that sends a camera still after a fired-alarm alert (the stills part fills it). */
  setStillFollowUp(followUp: HouseAlarmStillFollowUp | null): void {
    this.#stillFollowUp = followUp;
  }

  /** Tests only: overrides the siren command executor or timer scheduler. */
  setTestHooks(hooks: { sirenExecutor?: HouseAlarmSirenExecutor | null; timers?: HouseAlarmTimers }): void {
    if (hooks.sirenExecutor !== undefined) this.#sirenExecutor = hooks.sirenExecutor;
    if (hooks.timers !== undefined) this.#timers = hooks.timers;
  }

  /** The settings the running alarm for `burrowId` uses, or null when none runs. */
  configFor(burrowId: string): HouseAlarmConfig | null {
    return this.#slots.get(burrowId)?.machine.getConfig() ?? null;
  }

  /** Current live runtime state for `burrowId` if loaded in memory, or null. */
  runtimeStateFor(burrowId: string): HouseAlarmRuntimeState | null {
    return this.#slots.get(burrowId)?.machine.getState() ?? null;
  }

  /** Awaits all in-flight state persistence, siren deadline, and notification hooks for `burrowId`. */
  async flushBurrow(burrowId: string): Promise<void> {
    const slot = this.#slots.get(burrowId);
    if (!slot) return;
    await slot.machine.flush();
    await slot.engine.flush();
    await this.#saveChains.get(burrowId);
  }

  /** Returns the entity ids on `sourceId` that must stay in HA's base live subscription for this house's alarm. */
  async subscribedEntityIdsForSource(houseId: string, sourceId: string): Promise<string[]> {
    const [row] = await this.services.db
      .select({ config: houseAlarms.config })
      .from(houseAlarms)
      .where(eq(houseAlarms.houseId, houseId));
    if (!row?.config.enabled) return [];

    const cfg = row.config;
    const excluded = new Set<string>(cfg.safetySensors.excludedSensorIds);
    const wantedCapIds = new Set<string>([
      ...cfg.sensors.map((s) => s.capabilityId),
      ...cfg.sirens.map((s) => s.capabilityId),
      ...cfg.safetySensors.extraSensorIds,
    ]);
    const caps = await this.services.db
      .select({
        id: houseCapabilities.id,
        kind: houseCapabilities.kind,
        entityId: houseCapabilities.entityId,
        meta: houseCapabilities.meta,
      })
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.houseId, houseId), eq(houseCapabilities.sourceId, sourceId)));

    const out: string[] = [];
    for (const c of caps) {
      if (!c.entityId) continue;
      if (wantedCapIds.has(c.id)) {
        out.push(c.entityId);
        continue;
      }
      if (c.kind === 'binary' && !excluded.has(c.id)) {
        const safety = safetyKindForCapability({ kind: c.kind, deviceClass: c.meta.deviceClass });
        if (
          (safety === 'smoke' && cfg.safetySensors.smoke) ||
          (safety === 'carbon_monoxide' && cfg.safetySensors.carbonMonoxide) ||
          (safety === 'water_leak' && cfg.safetySensors.waterLeak)
        ) {
          out.push(c.entityId);
        }
      }
    }
    return out;
  }

  /**
   * Loads and starts (or restarts after crash) the alarm runtime for `burrowId`. One that fails to load tries again
   * by itself, waiting longer each time, and at the house's next reading; null until it runs.
   */
  async startBurrow(burrowId: string): Promise<HouseAlarmStartReport | null> {
    if (this.#closed) return null;
    const inflight = this.#loading.get(burrowId);
    if (inflight) return inflight;
    const task = this.#startBurrowInner(burrowId)
      .then(
        (report) => {
          this.#clearRetry(burrowId);
          return report;
        },
        (err: unknown) => {
          this.#retryLater(burrowId, err);
          return null;
        },
      )
      .finally(() => {
        if (this.#loading.get(burrowId) === task) this.#loading.delete(burrowId);
      });
    this.#loading.set(burrowId, task);
    return task;
  }

  /** True while the house's alarm failed to load and waits to try again. */
  loadFailedFor(burrowId: string): boolean {
    return this.#retries.has(burrowId);
  }

  /**
   * Reloads alarm configuration & sensor metadata whenever the house refreshes (settings, syncs, device edits), one
   * reload at a time per house, each reading the settings once the one before it is done.
   */
  reloadBurrow(burrowId: string): Promise<void> {
    return this.#inTurn(this.#reloadChains, burrowId, () => this.#reloadBurrowNow(burrowId));
  }

  async #reloadBurrowNow(burrowId: string): Promise<void> {
    if (this.#closed) return;
    const existing = this.#slots.get(burrowId);
    if (!existing) {
      // Nothing runs yet: starting reads everything itself, and a start that fails tries again by itself, where a
      // read failing here first would leave the alarm off.
      await this.startBurrow(burrowId);
      return;
    }
    const [row] = await this.services.db.select().from(houseAlarms).where(eq(houseAlarms.burrowId, burrowId));
    if (!row) {
      this.stopBurrow(burrowId);
      return;
    }

    const { sensorsByKey, sirensByKey, sensorEntries, engineCapEntries, capabilityIds } =
      await this.#loadWorldForHouse(row.houseId, row);
    if (this.#slots.get(burrowId) !== existing) return;
    // The alarm's own state comes from the running alarm, not the stored row: a save still on its way would read as
    // the alarm having stopped, and the engine would switch sounding sirens off.
    const liveAlarm = alarmRuntimeToCapabilityState(existing.machine.getState());
    for (const entry of engineCapEntries) {
      if (entry.info.capabilityId === row.capabilityId) entry.state = liveAlarm;
    }
    existing.sensorsByKey = sensorsByKey;
    existing.sirensByKey = sirensByKey;
    const trialBefore = existing.machine.getConfig().trial ?? false;
    existing.engine.syncCapabilities(engineCapEntries);
    existing.machine.syncSensors(sensorEntries);
    existing.machine.updateConfig(row.config);
    if ((row.config.trial ?? false) !== trialBefore) {
      const now = this.services.clock().getTime();
      existing.engine.setAlarmStatus(sirenStatusOf(existing.machine.getState(), row.config.trial, now));
    }
    // A siren whose source was removed can't be reached any more: its deadline would retry forever.
    const gone = existing.engine.snapshotDeadlines().filter((d) => !capabilityIds.has(d.capabilityId));
    if (gone.length > 0) await existing.engine.forgetSirenDeadlines(gone);
    await existing.machine.flush();
    await existing.engine.flush();
  }

  stopBurrow(burrowId: string): void {
    this.#generations.set(burrowId, (this.#generations.get(burrowId) ?? 0) + 1);
    const slot = this.#slots.get(burrowId);
    if (!slot) return;
    slot.machine.stop();
    slot.engine.stop();
    this.#slots.delete(burrowId);
  }

  close(): void {
    this.#closed = true;
    for (const burrowId of [...this.#retries.keys()]) this.#clearRetry(burrowId);
    for (const burrowId of [...this.#slots.keys()]) {
      this.stopBurrow(burrowId);
    }
  }

  /** Feeds live state updates from a source (e.g. Home Assistant) into the alarm state machine. */
  async onSourceStateChanged(
    burrowId: string,
    sourceId: string,
    changedEntityIds?: readonly string[],
  ): Promise<void> {
    if (this.#closed) return;
    const slot = this.#slots.get(burrowId);
    if (!slot) {
      // An alarm that failed to load tries again at a reading once its wait is over; starting reads every sensor.
      if (this.#retryDue(burrowId)) await this.startBurrow(burrowId);
      return;
    }
    const filter = changedEntityIds?.length ? new Set(changedEntityIds) : null;

    for (const row of slot.sensorsByKey.values()) {
      if (row.sourceId !== sourceId || !row.reachable) continue;
      const key = row.entityId ?? row.externalId;
      if (filter && !filter.has(key)) continue;
      const engine = this.deps.engineFor(row.engine);
      const live = engine?.stateOf(row.sourceId, {
        externalId: row.externalId,
        entityId: row.entityId,
        kind: row.kind,
        meta: row.meta,
      });
      if (!live) continue;
      slot.machine.onSensorStateChange(row.deviceId, row.capabilityId, live.state);
    }

    for (const siren of slot.sirensByKey.values()) {
      if (siren.sourceId !== sourceId) continue;
      const key = siren.entityId ?? siren.externalId;
      if (filter && !filter.has(key)) continue;
      const engine = this.deps.engineFor(siren.engine);
      const live = engine?.stateOf(siren.sourceId, {
        externalId: siren.externalId,
        entityId: siren.entityId,
        kind: siren.kind,
        meta: siren.meta,
      });
      if (!live) continue;
      slot.engine.onStateChange({
        deviceId: siren.deviceId,
        capabilityId: siren.capabilityId,
        state: live.state,
        contextId: live.contextId,
      });
    }

    await slot.machine.flush();
    await slot.engine.flush();
  }

  /** Directly feeds a sensor reading, for an engine the server doesn't run (and tests). */
  async pushSensorState(
    burrowId: string,
    deviceId: string,
    capabilityId: string,
    state: HouseCapabilityState,
  ): Promise<void> {
    if (!this.#slots.has(burrowId) && this.#retryDue(burrowId)) await this.startBurrow(burrowId);
    const slot = this.#slots.get(burrowId);
    if (!slot) return;
    slot.machine.onSensorStateChange(deviceId, capabilityId, state);
    await slot.machine.flush();
    await slot.engine.flush();
  }

  /** Executes an `arm_home`, `arm_away`, `arm_night`, or `disarm` command on this house's alarm. */
  async applyDoorCommand(
    burrowId: string,
    command: HouseAlarmCommand,
    actor: HouseAlarmActorRef,
  ): Promise<{
    outcome: HouseActionOutcome;
    errorCode: HouseActionErrorCode | null;
    state: HouseAlarmRuntimeState | null;
    bypassedSensors: HouseActionBypassedSensor[];
  }> {
    if (!this.#slots.has(burrowId)) {
      await this.startBurrow(burrowId);
    }
    const slot = this.#slots.get(burrowId);
    if (!slot) {
      return { outcome: 'failed', errorCode: 'unavailable', state: null, bypassedSensors: [] };
    }

    // Read every sensor before arming so the open-at-arming bypass sees fresh readings. They go in as readings,
    // not a silent refresh: a smoke alarm that went off in between still fires.
    if (command !== 'disarm') this.#feedLiveSensors(slot);

    if (command === 'disarm') {
      const res = slot.machine.disarm(actor);
      await slot.machine.flush();
      await slot.engine.flush();
      if (!res.ok) {
        return {
          outcome: 'failed',
          errorCode: res.code,
          state: slot.machine.getState(),
          bypassedSensors: [],
        };
      }
      return { outcome: 'done', errorCode: null, state: res.state, bypassedSensors: [] };
    }

    const mode = armCommandToMode(command);
    const res = slot.machine.arm(mode, actor);
    await slot.machine.flush();
    await slot.engine.flush();
    if (!res.ok) {
      return { outcome: 'failed', errorCode: res.code, state: slot.machine.getState(), bypassedSensors: [] };
    }
    return {
      outcome: 'done',
      errorCode: null,
      state: res.state,
      bypassedSensors: res.bypassedSensors.map((s) => ({
        deviceId: s.deviceId,
        capabilityId: s.capabilityId,
        name: s.name,
        roomName: s.roomName,
        reason: s.reason ?? 'open',
      })),
    };
  }

  /**
   * Before a house or some of its sources are removed: when a siren on them may be sounding (the alarm fired, a
   * siren has a running deadline, or one reports on), switches each of them off once and says how each went.
   * Removal goes on whatever the outcome; nothing would be left to switch them off afterwards. `sourceIds` null:
   * every source of the house.
   */
  async silenceSirensBeforeRemoval(
    burrowId: string,
    sourceIds: readonly string[] | null,
  ): Promise<HouseAlarmSirenSilenced[]> {
    const [alarm] = await this.services.db
      .select({
        houseId: houseAlarms.houseId,
        state: houseAlarms.state,
        sirenDeadlines: houseAlarms.sirenDeadlines,
      })
      .from(houseAlarms)
      .where(eq(houseAlarms.burrowId, burrowId));
    if (!alarm) return [];

    const rows = await this.services.db
      .select({
        deviceId: houseCapabilities.deviceId,
        capabilityId: houseCapabilities.id,
        sourceId: houseCapabilities.sourceId,
        engine: houseDevices.engine,
        externalId: houseCapabilities.externalId,
        entityId: houseCapabilities.entityId,
        kind: houseCapabilities.kind,
        meta: houseCapabilities.meta,
        name: houseCapabilities.name,
        readOnly: houseCapabilities.readOnly,
      })
      .from(houseCapabilities)
      .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
      .where(eq(houseCapabilities.houseId, alarm.houseId));
    const sirens = rows.filter(
      (c) =>
        (sourceIds === null || sourceIds.includes(c.sourceId)) &&
        !c.readOnly &&
        isAlarmSirenCapability({ entityId: c.entityId, meta: c.meta }),
    );
    if (sirens.length === 0) return [];

    const slot = this.#slots.get(burrowId);
    const firing = (slot?.machine.getState().state ?? alarm.state) === 'triggered';
    const withDeadline = new Set(
      (slot?.engine.snapshotDeadlines() ?? alarm.sirenDeadlines ?? [])
        .filter((d) => d.kind === 'siren')
        .map((d) => capKey(d.deviceId, d.capabilityId)),
    );
    const reportsOn = (c: (typeof sirens)[number]) =>
      this.deps.engineFor(c.engine)?.stateOf(c.sourceId, {
        externalId: c.externalId,
        entityId: c.entityId,
        kind: c.kind,
        meta: c.meta,
      })?.state.on === true;
    const maySound =
      firing || sirens.some((c) => withDeadline.has(capKey(c.deviceId, c.capabilityId)) || reportsOn(c));
    if (!maySound) return [];

    return Promise.all(
      sirens.map(async (c) => {
        const res = await this.#executeSirenAction(burrowId, c.deviceId, c.capabilityId, {
          kind: 'turn_off',
        });
        return {
          deviceId: c.deviceId,
          capabilityId: c.capabilityId,
          name: c.name,
          outcome: res.outcome,
          errorCode: res.errorCode ?? null,
        };
      }),
    );
  }

  /** Tests only: triggers a clock tick on the alarm machine and siren deadline engine. */
  async tickForTest(burrowId: string): Promise<void> {
    const slot = this.#slots.get(burrowId);
    if (!slot) return;
    slot.machine.tick();
    slot.engine.tick();
    await slot.machine.flush();
    await slot.engine.flush();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------------------------

  async #startBurrowInner(burrowId: string): Promise<HouseAlarmStartReport | null> {
    const [row] = await this.services.db.select().from(houseAlarms).where(eq(houseAlarms.burrowId, burrowId));
    if (!row) {
      this.stopBurrow(burrowId);
      return null;
    }

    this.stopBurrow(burrowId);
    const generation = this.#generations.get(burrowId) ?? 0;

    const { sensorsByKey, sirensByKey, sensorEntries, engineCapEntries } = await this.#loadWorldForHouse(
      row.houseId,
      row,
    );

    const clock = { now: () => this.services.clock().getTime() };
    const timers = this.#timers;
    const log = this.services.log;

    const persistedDeadlines = new Map<string, HouseAutomationDeadline>(
      (row.sirenDeadlines ?? []).map((d) => [d.id, d]),
    );

    // `strict` is for a new deadline: a siren is only switched on once its deadline is stored, so a save that
    // can't happen (or doesn't land) throws and the engine leaves the siren off. Clearing one may fail quietly:
    // a stored deadline that already passed only switches an idle siren off again after a restart.
    const saveDeadlines = (strict: boolean) =>
      this.#queueSave(burrowId, async () => {
        if (this.#closed || this.services.schemaAccess === 'read-only') {
          if (strict) throw new Error('house alarm siren deadline cannot be saved now');
          return;
        }
        try {
          const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
          const res = await this.services.pipeline.commit(
            houseAlarmPersistDeadlines,
            { houseId: row.houseId, deadlines: [...persistedDeadlines.values()] },
            { burrowId, actorId },
          );
          if (res.status !== 'ok' || !res.result.persisted) {
            throw new Error('house alarm siren deadline was not saved');
          }
        } catch (err) {
          if (strict) throw err;
          log.warn(
            { houseId: row.houseId, err: err instanceof Error ? err.message : String(err) },
            'house alarm deadline persist failed',
          );
        }
      });

    const automationEngine = new HouseAutomationEngine({
      clock,
      timers,
      host: {
        executeCapabilityAction: async (req) =>
          this.#executeSirenAction(burrowId, req.deviceId, req.capabilityId, req.command),
        emitNotice: () => undefined,
        onDeadlineSet: async (deadline) => {
          persistedDeadlines.set(deadline.id, deadline);
          try {
            await saveDeadlines(true);
          } catch (err) {
            persistedDeadlines.delete(deadline.id);
            throw err;
          }
        },
        onDeadlineCleared: async (deadlineId) => {
          persistedDeadlines.delete(deadlineId);
          await saveDeadlines(false);
        },
      },
    });

    const persistedRuntime = alarmRuntimeOfRow(row);

    const persistedFiringStartedAt =
      persistedRuntime.state === 'triggered'
        ? (() => {
            const parsed = Date.parse(
              persistedRuntime.trigger?.triggeredAt ?? persistedRuntime.stateChangedAt,
            );
            return Number.isFinite(parsed) ? parsed : clock.now();
          })()
        : null;

    automationEngine.syncCapabilities(engineCapEntries);
    automationEngine.setAlarmStatus(sirenStatusOf(persistedRuntime, row.config.trial, clock.now()));

    const machine = new HouseAlarmMachine({
      houseId: row.houseId,
      config: row.config,
      clock,
      timers,
      host: {
        onStateChanged: async (transition: HouseAlarmTransition) => {
          // Keep BOTH host alarm status and live alarm capability state synchronized synchronously
          // before any siren action or async DB commit runs.
          const status = sirenStatusOf(transition.state, machine.getConfig().trial, transition.at);
          automationEngine.setAlarmStatus(
            status.firing ? { ...status, firingStartedAt: transition.at } : status,
          );
          // A fire or leak while the alarm already sounds is a firing of its own: the sirens get their time again.
          if (transition.from === 'triggered' && transition.reason === 'safety_triggered') {
            automationEngine.restartAlarmFiring(transition.at);
          }
          automationEngine.onStateChange({
            deviceId: row.deviceId,
            capabilityId: row.capabilityId,
            state: alarmRuntimeToCapabilityState(transition.state),
          });
          await this.#persistTransition(burrowId, row.houseId, transition);
          // Only the saved active sensors changed: nothing anyone sees.
          if (transition.reason !== 'active_sensors_changed')
            this.deps.onStateUpdated(burrowId, {
              state: transition.state,
              automationId:
                transition.actor?.kind === 'automation' ? (transition.actor.automationId ?? null) : null,
            });
        },
        onSoundSirens: async ({ sirens }) => {
          // Each siren on its own: one whose deadline can't be stored (or whose bridge is down) doesn't keep
          // the others quiet.
          await Promise.all(
            sirens.map(async (siren) => {
              try {
                await automationEngine.soundAlarmSiren({
                  deviceId: siren.deviceId,
                  capabilityId: siren.capabilityId,
                  durationSeconds: siren.durationSeconds,
                });
              } catch (err) {
                log.warn(
                  {
                    houseId: row.houseId,
                    capabilityId: siren.capabilityId,
                    err: err instanceof Error ? err.message : String(err),
                  },
                  'house alarm siren not sounded',
                );
              }
            }),
          );
        },
        onSilenceSirens: async (reason) => {
          await automationEngine.silenceAlarmSirens(
            reason === 'expired' ? 'alarm_stopped' : 'alarm_disarmed',
          );
        },
        onAlarmFired: (alert: HouseAlarmFiredAlert) => this.#sendAlertOnceMore(burrowId, row.houseId, alert),
      },
    });

    // 1. Enforce any overdue siren deadlines FIRST before resuming alarm transitions.
    await automationEngine.start({
      deadlines: row.sirenDeadlines ?? [],
      ...(persistedFiringStartedAt !== null ? { alarmFiringStartedAt: persistedFiringStartedAt } : {}),
    });

    // 2. Restore the stored state and its deadline without resetting it to zero; the readings taken while loading
    //    are judged against the sensors stored as active, after that.
    machine.syncSensors(sensorEntries);
    const report = await machine.start(persistedRuntime);

    if (this.#closed || (this.#generations.get(burrowId) ?? 0) !== generation) {
      machine.stop();
      automationEngine.stop();
      return null;
    }

    // 3. Only now does the house's runtime take readings; read every sensor once more so a change that happened
    //    while it was starting is judged too.
    const slot: BurrowAlarmSlot = {
      burrowId,
      houseId: row.houseId,
      deviceId: row.deviceId,
      capabilityId: row.capabilityId,
      sourceId: row.sourceId,
      machine,
      engine: automationEngine,
      sensorsByKey,
      sirensByKey,
    };
    this.#slots.set(burrowId, slot);
    this.#feedLiveSensors(slot);
    await machine.flush();
    await automationEngine.flush();
    return { ...report, state: machine.getState().state };
  }

  /**
   * Feeds every sensor's current reading into the alarm as a reading (judged as an edge, never absorbed). A sensor
   * whose bridge has nothing for it, or whose source is off, goes in as not reporting, so arming names it.
   */
  #feedLiveSensors(slot: BurrowAlarmSlot): void {
    for (const row of slot.sensorsByKey.values()) {
      const engine = this.deps.engineFor(row.engine);
      // Sensors of an engine the server doesn't run hand in their readings themselves (`pushSensorState`).
      if (row.reachable && !engine) continue;
      const live = row.reachable
        ? engine?.stateOf(row.sourceId, {
            externalId: row.externalId,
            entityId: row.entityId,
            kind: row.kind,
            meta: row.meta,
          })
        : null;
      slot.machine.onSensorStateChange(row.deviceId, row.capabilityId, live?.state ?? NOT_REPORTING);
    }
  }

  /**
   * Sends the fired-alarm alert, and once more after a short wait when that failed. Failures are logged with what
   * helps find the cause and nothing else: no names, rooms, recipients or message text.
   */
  async #sendAlertOnceMore(burrowId: string, houseId: string, alert: HouseAlarmFiredAlert): Promise<void> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await this.#sendAlert(this.services, burrowId, alert, this.#stillFollowUp);
        return;
      } catch (err) {
        const last = attempt === 2 || this.#closed;
        this.services.log.warn(
          { houseId, attempt, err: errorKind(err) },
          last ? 'house alarm alert not sent' : 'house alarm alert failed, sending it once more',
        );
        if (last) return;
        await new Promise<void>((resolve) => {
          this.#timers.setTimeout(resolve, this.#alertRetryMs);
        });
      }
    }
  }

  /** Schedules the next try for an alarm that failed to load, each wait twice the last up to five minutes. */
  #retryLater(burrowId: string, err: unknown): void {
    if (this.#closed) return;
    const prev = this.#retries.get(burrowId);
    prev?.timer?.cancel();
    const attempt = (prev?.attempt ?? 0) + 1;
    const delayMs = Math.min(LOAD_RETRY_LONGEST_MS, LOAD_RETRY_FIRST_MS * 2 ** Math.min(attempt - 1, 16));
    const entry: { attempt: number; dueAt: number; timer: HouseAlarmTimerHandle | null } = {
      attempt,
      dueAt: this.services.clock().getTime() + delayMs,
      timer: null,
    };
    entry.timer = this.#timers.setTimeout(() => {
      entry.timer = null;
      void this.startBurrow(burrowId);
    }, delayMs);
    this.#retries.set(burrowId, entry);
    this.services.log.warn(
      { burrowId, attempt, retryInMs: delayMs, err: errorKind(err) },
      'house alarm could not load, trying again',
    );
  }

  /**
   * Whether a reading may start a new try for an alarm that failed to load: only once its wait is over (the timer
   * may run late), never once per reading, or a busy Home Assistant would load the house many times a second.
   */
  #retryDue(burrowId: string): boolean {
    const retry = this.#retries.get(burrowId);
    return retry !== undefined && this.services.clock().getTime() >= retry.dueAt;
  }

  #clearRetry(burrowId: string): void {
    this.#retries.get(burrowId)?.timer?.cancel();
    this.#retries.delete(burrowId);
  }

  /** Runs `save` after every save already asked for this house, whatever became of them. */
  #queueSave<T>(burrowId: string, save: () => Promise<T>): Promise<T> {
    return this.#inTurn(this.#saveChains, burrowId, save);
  }

  /** Runs `work` after all the work already in `chains` for this house, whatever became of it. */
  #inTurn<T>(chains: Map<string, Promise<void>>, burrowId: string, work: () => Promise<T>): Promise<T> {
    const prev = chains.get(burrowId) ?? Promise.resolve();
    const next = prev.then(work);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    chains.set(burrowId, tail);
    void tail.then(() => {
      if (chains.get(burrowId) === tail) chains.delete(burrowId);
    });
    return next;
  }

  async #persistTransition(
    burrowId: string,
    houseId: string,
    transition: HouseAlarmTransition,
  ): Promise<void> {
    await this.#queueSave(burrowId, async () => {
      if (this.#closed || this.services.schemaAccess === 'read-only') return;
      try {
        const actorId = await smartHomePrincipal.ensure(this.services, burrowId);
        await this.services.pipeline.commit(
          houseAlarmPersistState,
          {
            houseId,
            from: transition.from,
            reason: transition.reason,
            runtime: transition.state,
          },
          { burrowId, actorId },
        );
      } catch (err) {
        this.services.log.warn(
          {
            houseId,
            from: transition.from,
            to: transition.to,
            err: err instanceof Error ? err.message : String(err),
          },
          'house alarm state persist failed',
        );
      }
    });
  }

  async #executeSirenAction(
    burrowId: string,
    deviceId: string,
    capabilityId: string,
    command: HouseActionCommand,
  ): Promise<HouseAutomationExecuteResult> {
    if (this.#sirenExecutor) {
      return this.#sirenExecutor({ burrowId, deviceId, capabilityId, command });
    }
    try {
      const [dev] = await this.services.db.select().from(houseDevices).where(eq(houseDevices.id, deviceId));
      const [cap] = await this.services.db
        .select()
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.id, capabilityId), eq(houseCapabilities.deviceId, deviceId)));
      if (!dev || !cap) return { outcome: 'failed', errorCode: 'no_entity' };

      const [src] = await this.services.db
        .select()
        .from(houseSources)
        .where(eq(houseSources.id, dev.sourceId));
      if (!src?.enabled || src.readOnly) return { outcome: 'failed', errorCode: 'read_only' };

      const engine = this.deps.engineFor(dev.engine);
      if (!engine) return { outcome: 'failed', errorCode: 'no_engine' };

      let boundCallTarget: string | null = null;
      if (src.engine === 'homeassistant' && src.connectionId) {
        const [conn] = await this.services.db
          .select()
          .from(catalogConnections)
          .where(eq(catalogConnections.id, src.connectionId));
        const writable = assertHaWritable(conn);
        boundCallTarget = callTarget(writable);
      }

      // Switching a siren off twice is harmless, so it may run before its command commits (removing a house).
      const res = await externalEffect(
        'house.alarm.siren',
        () =>
          engine.act({
            sourceId: src.id,
            connectionId: src.connectionId,
            expectedCallTarget: boundCallTarget,
            entityId: cap.entityId,
            externalId: cap.externalId,
            capabilityKind: cap.kind,
            doorKind: null,
            name: cap.name,
            action: command,
            isOwner: true,
          }),
        { idempotent: command.kind === 'turn_off' },
      );
      return {
        outcome: res.outcome,
        errorCode: res.errorCode,
        sourceContextId: res.haContextId,
      };
    } catch (err) {
      return { outcome: 'failed', errorCode: houseActionErrorCodeOf(err) };
    }
  }

  async #loadWorldForHouse(
    houseId: string,
    alarmRow: typeof houseAlarms.$inferSelect,
  ): Promise<{
    sensorsByKey: Map<string, SensorMetaRow>;
    sirensByKey: Map<string, SensorMetaRow>;
    sensorEntries: { info: HouseAlarmSensorInfo; state: HouseCapabilityState | null }[];
    engineCapEntries: { info: HouseAutomationCapabilityInfo; state: HouseCapabilityState }[];
    /** Every capability the house still has, hidden and offline ones included. */
    capabilityIds: Set<string>;
  }> {
    const [sources, rooms, devices, caps] = await Promise.all([
      this.services.db.select().from(houseSources).where(eq(houseSources.houseId, houseId)),
      this.services.db.select().from(houseRooms).where(eq(houseRooms.houseId, houseId)),
      this.services.db.select().from(houseDevices).where(eq(houseDevices.houseId, houseId)),
      this.services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId)),
    ]);

    const enabledSources = new Map(sources.filter((s) => s.enabled).map((s) => [s.id, s]));
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const deviceById = new Map(devices.map((d) => [d.id, d]));

    // Map each roomId to its first available camera capability (hook for milestone 3 stills).
    const cameraByRoom = new Map<string, { deviceId: string; capabilityId: string }>();
    for (const cap of caps) {
      if (cap.kind !== 'camera') continue;
      const dev = deviceById.get(cap.deviceId);
      if (!dev || dev.hidden || dev.goneAt !== null || !dev.roomId) continue;
      if (!enabledSources.has(dev.sourceId)) continue;
      if (!cameraByRoom.has(dev.roomId)) {
        cameraByRoom.set(dev.roomId, { deviceId: dev.id, capabilityId: cap.id });
      }
    }

    const sensorsByKey = new Map<string, SensorMetaRow>();
    const sirensByKey = new Map<string, SensorMetaRow>();
    const sensorEntries: { info: HouseAlarmSensorInfo; state: HouseCapabilityState | null }[] = [];
    const engineCapEntries: { info: HouseAutomationCapabilityInfo; state: HouseCapabilityState }[] = [];

    // Register Whombat's built-in alarm capability with the automation engine.
    const alarmState = alarmRuntimeToCapabilityState(alarmRuntimeOfRow(alarmRow));
    engineCapEntries.push({
      info: {
        deviceId: alarmRow.deviceId,
        capabilityId: alarmRow.capabilityId,
        kind: 'alarm',
        engine: 'native',
        placement: 'room',
        deviceClass: 'door',
        ownerSetClass: true,
        readOnly: false,
        available: true,
        seenWith: 'doors',
        actedWith: 'doors',
        deviceName: alarmRow.config.name,
        capabilityName: alarmRow.config.name,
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
          ...(alarmRow.config.trial ? { alarmTrial: true } : {}),
        },
      },
      state: alarmState,
    });

    // Hidden devices count: hiding is about screens, not safety. A sensor whose source is off or whose device left
    // it is kept by name, so arming can say it isn't reporting.
    for (const cap of caps) {
      const dev = deviceById.get(cap.deviceId);
      if (!dev) continue;
      const src = enabledSources.get(dev.sourceId);
      const reachable = src !== undefined && dev.goneAt === null;
      if (!reachable && cap.kind !== 'binary') continue;

      const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
      const eng = reachable ? this.deps.engineFor(dev.engine) : null;
      const live = eng?.stateOf(dev.sourceId, {
        externalId: cap.externalId,
        entityId: cap.entityId,
        kind: cap.kind,
        meta: cap.meta,
      });

      if (cap.kind === 'binary') {
        const cam = dev.roomId ? (cameraByRoom.get(dev.roomId) ?? null) : null;
        const info: HouseAlarmSensorInfo = {
          deviceId: dev.id,
          capabilityId: cap.id,
          kind: cap.kind,
          name: cap.name,
          roomId: dev.roomId,
          roomName,
          deviceClass: cap.meta.deviceClass ?? null,
          ...(cam ? { cameraDeviceId: cam.deviceId, cameraCapabilityId: cam.capabilityId } : {}),
        };
        sensorsByKey.set(capKey(dev.id, cap.id), {
          deviceId: dev.id,
          capabilityId: cap.id,
          sourceId: dev.sourceId,
          engine: dev.engine,
          externalId: cap.externalId,
          entityId: cap.entityId,
          kind: 'binary',
          meta: cap.meta,
          info,
          reachable,
        });
        sensorEntries.push({ info, state: live?.state ?? null });
      } else if (
        src &&
        !cap.readOnly &&
        !src.readOnly &&
        isAlarmSirenCapability({ entityId: cap.entityId, meta: cap.meta })
      ) {
        const info: HouseAlarmSensorInfo = {
          deviceId: dev.id,
          capabilityId: cap.id,
          kind: cap.kind,
          name: cap.name,
          roomId: dev.roomId,
          roomName,
          deviceClass: cap.meta.deviceClass ?? null,
        };
        sirensByKey.set(capKey(dev.id, cap.id), {
          deviceId: dev.id,
          capabilityId: cap.id,
          sourceId: dev.sourceId,
          engine: dev.engine,
          externalId: cap.externalId,
          entityId: cap.entityId,
          kind: 'switch',
          meta: cap.meta,
          info,
          reachable,
        });
        engineCapEntries.push({
          info: {
            deviceId: dev.id,
            capabilityId: cap.id,
            kind: cap.kind,
            engine: dev.engine,
            placement: dev.placement,
            deviceClass: dev.deviceClass,
            ownerSetClass: dev.ownerSetClass,
            readOnly: false,
            available: !dev.ambiguous && dev.missingSince === null && (live?.state.available ?? true),
            seenWith: 'see',
            actedWith: 'owner',
            deviceName: dev.name,
            capabilityName: cap.name,
            roomName,
            entityId: cap.entityId,
            isSiren: true,
            meta: cap.meta,
          },
          state: live?.state ?? { available: true, stale: false, lastChanged: null, on: false },
        });
      }
    }

    return {
      sensorsByKey,
      sirensByKey,
      sensorEntries,
      engineCapEntries,
      capabilityIds: new Set(caps.map((c) => c.id)),
    };
  }
}

export type HouseAlarmManagerConfig = HouseAlarmConfig;
