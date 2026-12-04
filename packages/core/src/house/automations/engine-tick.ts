/**
 * Clock wake computation, tick execution, and weekly schedule-helper boundary transitions for
 * `HouseAutomationEngine`. Split out of `engine.ts` to keep the main engine file compact.
 */
import type { DeadlineController } from './engine-deadlines.js';
import type { ActiveRun } from './engine-executor.js';
import {
  computeNextClockTrigger,
  type HelperScheduleLookup,
  isClockTrigger,
  type ScheduledTrigger,
} from './engine-schedules.js';
import type { ActionContextRegistry } from './engine-state.js';
import {
  holdStillValid,
  type PendingHold,
  processHelperStateChange,
  processHelperTimerEvent,
  type TriggerDeviceRef,
  type TriggerWorldView,
} from './engine-triggers.js';
import type {
  HouseApplyHelperResult,
  HouseAutomationHost,
  HouseAutomationRunEvent,
  HouseRemoteHelperUpdate,
} from './engine-types.js';
import type { HouseWaitingRuns } from './engine-waits.js';
import {
  applyHelperOperationTransition,
  evaluateScheduleHelper,
  inferRemoteTimerEvent,
  nextScheduleHelperBoundary,
} from './helpers.js';
import {
  type HouseAutomationEntry,
  type HouseAutomationSpot,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperOperation,
  type HouseHelperState,
  initialHelperState,
} from './model.js';

export interface EngineTickDeps {
  now: number;
  spot: HouseAutomationSpot | null;
  timeZone?: string | null;
  missedScheduleGraceMs: number;
  host: HouseAutomationHost;
  contexts: ActionContextRegistry;
  deadlines: DeadlineController;
  waits: HouseWaitingRuns;
  automations: ReadonlyMap<string, HouseAutomationEntry>;
  helperDefs: ReadonlyMap<HouseHelperId, HouseHelperDefinition>;
  helperStates: Map<HouseHelperId, HouseHelperState>;
  holds: Map<string, PendingHold>;
  activeRuns: ReadonlyMap<string, ActiveRun>;
  schedules: Map<string, ScheduledTrigger>;
  worldView: () => TriggerWorldView;
  triggerEntries: () => HouseAutomationEntry[];
  triggerCallbacks: () => {
    setHold: (hold: PendingHold) => void;
    deleteHold: (key: string) => void;
    startAutomation: (
      entry: HouseAutomationEntry,
      kind: string,
      tid?: string | null,
      td?: TriggerDeviceRef | null,
    ) => boolean;
  };
  helperScheduleLookup: () => HelperScheduleLookup;
  onTriggerFired: (
    entry: HouseAutomationEntry,
    kind: string,
    triggerId?: string | null,
    triggerDevice?: TriggerDeviceRef | null,
  ) => boolean;
  maybeStartAutomation: (
    entry: HouseAutomationEntry,
    triggerKind: string,
    skipConditions?: boolean,
    triggerId?: string | null,
    triggerDevice?: TriggerDeviceRef | null,
  ) => boolean;
  driveRun: (run: ActiveRun) => Promise<void>;
  trackTask: (p: Promise<unknown>) => void;
  trackSafeCall: (fn: () => unknown) => void;
  emitEvent: (event: HouseAutomationRunEvent) => void;
}

/** Computes the earliest timestamp when the engine next needs to wake (or null if idle). */
export function computeNextEngineWake(input: {
  now: number;
  spot: HouseAutomationSpot | null;
  timeZone?: string | null;
  deadlines: DeadlineController;
  helperDefs: ReadonlyMap<HouseHelperId, HouseHelperDefinition>;
  helperStates: ReadonlyMap<HouseHelperId, HouseHelperState>;
  holds: ReadonlyMap<string, PendingHold>;
  activeRuns: ReadonlyMap<string, ActiveRun>;
  schedules: ReadonlyMap<string, ScheduledTrigger>;
}): number | null {
  let earliest: number | null = input.deadlines.nextWakeAt();
  const consider = (t: number | null) => {
    if (t !== null && (earliest === null || t < earliest)) earliest = t;
  };
  for (const hs of input.helperStates.values()) {
    if (hs.kind === 'timer' && hs.status === 'running' && hs.endsAt !== null) consider(hs.endsAt);
  }
  const tz = input.spot?.timeZone ?? input.timeZone ?? null;
  if (tz) {
    for (const def of input.helperDefs.values()) {
      if (def.kind === 'schedule') {
        const boundary = nextScheduleHelperBoundary(def, input.now, tz);
        if (boundary) consider(boundary.atMs);
      }
    }
  }
  for (const hold of input.holds.values()) consider(hold.dueAt);
  for (const run of input.activeRuns.values()) {
    if (!run.cancelled && run.waitUntil !== null) consider(run.waitUntil);
  }
  for (const sched of input.schedules.values()) consider(sched.nextFireAt);
  return earliest;
}

/** Evaluates all `schedule` helpers at `now`, persisting changes and optionally firing transitions. */
export function syncEngineScheduleHelpers(
  deps: Pick<
    EngineTickDeps,
    | 'spot'
    | 'timeZone'
    | 'host'
    | 'helperDefs'
    | 'helperStates'
    | 'holds'
    | 'triggerEntries'
    | 'triggerCallbacks'
    | 'trackSafeCall'
  >,
  now: number,
  emitTransitions: boolean,
): void {
  const tz = deps.spot?.timeZone ?? deps.timeZone ?? null;
  if (!tz) return;
  for (const def of deps.helperDefs.values()) {
    if (def.kind !== 'schedule') continue;
    const on = evaluateScheduleHelper(def, now, tz);
    const prev = deps.helperStates.get(def.id);
    if (prev && prev.kind === 'schedule' && prev.on === on) continue;
    const next: HouseHelperState = { kind: 'schedule', on, changedAt: now };
    deps.helperStates.set(def.id, next);
    deps.trackSafeCall(() => deps.host.onHelperChanged?.(def.id, next, now));
    if (emitTransitions && prev && prev.kind === 'schedule') {
      processHelperStateChange({
        helperId: def.id,
        prev,
        next,
        originAutomationId: null,
        now,
        holds: deps.holds,
        automations: deps.triggerEntries(),
        cb: deps.triggerCallbacks(),
      });
    }
  }
}

/** Syncs helper definitions and optional initial states into the engine maps. */
export function syncEngineHelpers(
  deps: {
    now: number;
    spot: HouseAutomationSpot | null;
    timeZone?: string | null;
    helperDefs: Map<HouseHelperId, HouseHelperDefinition>;
    helperStates: Map<HouseHelperId, HouseHelperState>;
  },
  defs: readonly HouseHelperDefinition[],
  states?: Readonly<Record<string, HouseHelperState>>,
): void {
  const tz = deps.spot?.timeZone ?? deps.timeZone ?? null;
  const keep = new Set<HouseHelperId>();
  for (const def of defs) {
    keep.add(def.id);
    deps.helperDefs.set(def.id, def);
    const provided = states?.[def.id];
    const existing = deps.helperStates.get(def.id);
    if (provided) {
      if (!existing || provided.changedAt >= existing.changedAt) {
        deps.helperStates.set(def.id, provided);
      }
    } else if (!existing) {
      const initial = initialHelperState(def, 0);
      if (def.kind === 'schedule' && initial.kind === 'schedule' && tz) {
        deps.helperStates.set(def.id, {
          kind: 'schedule',
          on: evaluateScheduleHelper(def, deps.now, tz),
          changedAt: 0,
        });
      } else {
        deps.helperStates.set(def.id, initial);
      }
    }
  }
  for (const id of [...deps.helperDefs.keys()]) {
    if (!keep.has(id)) {
      deps.helperDefs.delete(id);
      deps.helperStates.delete(id);
    }
  }
}

/** Applies a remote helper update using last-writer-wins (`changedAt`) and fires matching triggers. */
export function applyRemoteEngineHelper(
  deps: Pick<
    EngineTickDeps,
    'now' | 'helperDefs' | 'helperStates' | 'holds' | 'triggerEntries' | 'triggerCallbacks' | 'onTriggerFired'
  > & {
    started: boolean;
    rebuildDatetimeSchedules: (helperId: HouseHelperId) => void;
    rescheduleWakeup: () => void;
  },
  remote: HouseRemoteHelperUpdate,
): HouseApplyHelperResult {
  const def = deps.helperDefs.get(remote.helperId);
  const current = deps.helperStates.get(remote.helperId) ?? null;
  if (!def || def.kind !== remote.state.kind) {
    return { applied: false, state: current };
  }
  const remoteAt = remote.changedAt ?? remote.state.changedAt;
  if (current && remoteAt <= current.changedAt) {
    return { applied: false, state: current };
  }
  const next: HouseHelperState = { ...remote.state, changedAt: remoteAt };
  deps.helperStates.set(remote.helperId, next);

  if (deps.started && current) {
    if (current.kind === 'timer' && next.kind === 'timer') {
      const timerEvent = inferRemoteTimerEvent(current.status, next.status);
      if (timerEvent) {
        processHelperTimerEvent({
          helperId: remote.helperId,
          event: timerEvent,
          originAutomationId: null,
          automations: deps.triggerEntries(),
          startAutomation: (entry, kind, tid) => deps.onTriggerFired(entry, kind, tid),
        });
      }
    } else {
      processHelperStateChange({
        helperId: remote.helperId,
        prev: current,
        next,
        originAutomationId: null,
        now: deps.now,
        holds: deps.holds,
        automations: deps.triggerEntries(),
        cb: deps.triggerCallbacks(),
      });
    }
    if (def.kind === 'datetime') {
      deps.rebuildDatetimeSchedules(remote.helperId);
    }
    deps.rescheduleWakeup();
  }
  return { applied: true, state: next };
}

/** Applies a helper operation inside the engine, notifying host and firing matching triggers. */
export async function applyEngineHelperAction(
  deps: Pick<
    EngineTickDeps,
    | 'now'
    | 'host'
    | 'helperDefs'
    | 'helperStates'
    | 'holds'
    | 'triggerEntries'
    | 'triggerCallbacks'
    | 'onTriggerFired'
  > & {
    started: boolean;
    rebuildDatetimeSchedules: (helperId: HouseHelperId) => void;
    rescheduleWakeup: () => void;
  },
  helperId: HouseHelperId,
  op: HouseHelperOperation,
  originAutomationId: string | null,
): Promise<void> {
  const def = deps.helperDefs.get(helperId);
  if (!def) return;
  const { now } = deps;
  const prev = deps.helperStates.get(helperId) ?? initialHelperState(def, now);
  const { next, timerEvent } = applyHelperOperationTransition(def, prev, op, now);
  if (!next) return;

  deps.helperStates.set(helperId, next);
  await deps.host.onHelperChanged?.(helperId, next, next.changedAt);
  if (timerEvent) {
    processHelperTimerEvent({
      helperId,
      event: timerEvent,
      originAutomationId,
      automations: deps.triggerEntries(),
      startAutomation: (entry, kind, tid) => deps.onTriggerFired(entry, kind, tid),
    });
  } else {
    processHelperStateChange({
      helperId,
      prev,
      next,
      originAutomationId,
      now,
      holds: deps.holds,
      automations: deps.triggerEntries(),
      cb: deps.triggerCallbacks(),
    });
  }
  if (def.kind === 'datetime' && deps.started) {
    deps.rebuildDatetimeSchedules(helperId);
  }
  deps.rescheduleWakeup();
}

/** Runs one engine tick: deadlines, helper timers, schedule helpers, holds, waits, and clock schedules. */
export function runEngineTick(deps: EngineTickDeps): void {
  const { now } = deps;
  deps.contexts.prune(now);

  for (const dl of deps.deadlines.collectDue(now)) {
    deps.trackTask(deps.deadlines.enforce(dl, 'expired'));
  }

  for (const [helperId, hs] of [...deps.helperStates]) {
    if (hs.kind === 'timer' && hs.status === 'running' && hs.endsAt !== null && hs.endsAt <= now) {
      const finished: HouseHelperState = {
        kind: 'timer',
        status: 'idle',
        durationSeconds: hs.durationSeconds,
        endsAt: null,
        remainingMs: null,
        changedAt: now,
      };
      deps.helperStates.set(helperId, finished);
      deps.trackSafeCall(() => deps.host.onHelperChanged?.(helperId, finished, now));
      processHelperTimerEvent({
        helperId,
        event: 'finished',
        originAutomationId: null,
        automations: deps.triggerEntries(),
        startAutomation: (entry, kind, tid) => deps.onTriggerFired(entry, kind, tid),
      });
    }
  }

  syncEngineScheduleHelpers(deps, now, true);

  const world = deps.worldView();
  const startedByHold = new Set<string>();
  for (const [holdKey, hold] of [...deps.holds]) {
    if (hold.dueAt > now) continue;
    deps.holds.delete(holdKey);
    const waiting = deps.waits.get(hold.automationId);
    if (waiting) {
      if (holdStillValid(hold, world)) deps.waits.finish(waiting, false);
      continue;
    }
    const entry = deps.automations.get(hold.automationId);
    if (!entry?.enabled || entry.program.revision !== hold.automationRevision) continue;
    if (!holdStillValid(hold, world)) continue;
    if (startedByHold.has(entry.id)) continue;
    startedByHold.add(entry.id);
    deps.maybeStartAutomation(
      entry,
      hold.trigger.kind,
      false,
      hold.trigger.id ?? null,
      hold.triggerDevice ?? null,
    );
  }

  for (const run of [...deps.activeRuns.values()]) {
    if (run.cancelled || run.running || run.waitUntil === null || run.waitUntil > now) continue;
    if (run.waitFor) {
      deps.waits.finish(run, true);
      continue;
    }
    run.waitUntil = null;
    deps.trackTask(deps.driveRun(run));
  }

  const startedBySchedule = new Set<string>();
  for (const sched of [...deps.schedules.values()]) {
    if (sched.nextFireAt === null || sched.nextFireAt > now) continue;
    const dueAt = sched.nextFireAt;
    const entry = deps.automations.get(sched.automationId);
    if (!entry?.enabled || entry.program.revision !== sched.automationRevision) {
      deps.schedules.delete(sched.key);
      continue;
    }
    const trigger = entry.program.triggers[sched.triggerIndex];
    if (!trigger || !isClockTrigger(trigger)) {
      deps.schedules.delete(sched.key);
      continue;
    }
    sched.nextFireAt = computeNextClockTrigger(
      trigger,
      now,
      sched.anchor,
      deps.spot,
      deps.helperScheduleLookup(),
      deps.timeZone,
    );
    if (now - dueAt > deps.missedScheduleGraceMs) {
      deps.emitEvent({
        kind: 'schedule_missed',
        automationId: entry.id,
        triggerIndex: sched.triggerIndex,
        dueAt,
        at: now,
      });
      continue;
    }
    if (startedBySchedule.has(entry.id)) continue;
    startedBySchedule.add(entry.id);
    deps.maybeStartAutomation(entry, trigger.kind, false, trigger.id ?? null);
  }
}
