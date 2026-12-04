/**
 * "Why it's on" resolver for lights in an open room:
 * - For Home Assistant lights:
 *   1. If a Whombat action record's Home Assistant context id matches the light's last change context id,
 *      credit that action's actor.
 *   2. Otherwise, for an open room and within Home Assistant's recorder window (10 days default), check
 *      Home Assistant's logbook via `logbook/get_events` filtered by `context_id` ±5s around `lastChanged`:
 *      - state-change entries in HA carry no `context_id`/`context_parent_id`; matching relies on the
 *        `context_id` filter plus `entity_id`;
 *      - an automation or script is named from `context_domain`/`context_entity_id`/`context_name`;
 *      - a person is named ONLY through the owner's confirmed user mapping (`house_people_map`) via `context_user_id`.
 *   3. Anything else shows just the time (with `olderThanDay: true` after 24 hours).
 * - For native (non-Home-Assistant) lights:
 *   Matches Whombat's own action records (`house_actions`) and house automation runs (`automation_runs` /
 *   `automation_run_steps`) that turned this light on within a tight window around `lastChanged`; otherwise
 *   shows just the time.
 */
import type {
  HouseAutomationProgram,
  HouseAutomationStep,
  HouseCause,
  HouseSceneAction,
  HouseSequenceDefinition,
} from '@whombat/core';

export const RECORDER_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;
export const LOGBOOK_PAD_MS = 5_000;
/** How far before `lastChanged` a native Whombat action or automation step may have started and still explain it. */
export const NATIVE_CAUSE_BEFORE_MS = 15_000;
/** How far after `lastChanged` a native record may be timestamped (small hub/server clock skew). */
export const NATIVE_CAUSE_AFTER_MS = 5_000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60_000;
const CACHE_MAX = 400;

export interface WhombatActionCause {
  actionId: string;
  haContextId: string;
  actorName: string;
}

export interface ConfirmedHaUser {
  haUserId: string;
  personName: string;
}

export interface HaLogbookEntry {
  when?: unknown;
  name?: unknown;
  entity_id?: unknown;
  domain?: unknown;
  state?: unknown;
  context_user_id?: unknown;
  context_event_type?: unknown;
  context_domain?: unknown;
  context_service?: unknown;
  context_entity_id?: unknown;
  context_name?: unknown;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Pure resolution of why a light is on from evidence (Whombat action record or linked HA logbook entries). */
export function resolveLightCause(input: {
  entityId: string;
  lastChanged: string;
  contextId: string | null;
  now: Date;
  whombatAction: WhombatActionCause | null;
  logbookEntries: readonly HaLogbookEntry[];
  confirmedUsers: ReadonlyMap<string, string>;
}): HouseCause {
  const sinceMs = Date.parse(input.lastChanged);
  const olderThanDay = Number.isFinite(sinceMs) && input.now.getTime() - sinceMs >= ONE_DAY_MS;

  // 1. Whombat's own action record counts only when its HA context id equals the light's last change context id.
  if (input.contextId && input.whombatAction && input.whombatAction.haContextId === input.contextId) {
    return {
      kind: 'whombat',
      since: input.lastChanged,
      olderThanDay,
      byName: input.whombatAction.actorName,
      automationName: null,
      actionId: input.whombatAction.actionId,
    };
  }

  // 2. Context-filtered Home Assistant logbook entry for this entity (fetched with `context_id` filter).
  const matching = findContextLogbookEntry(input.entityId, input.contextId, input.logbookEntries);
  if (matching) {
    const ctxDomain = str(matching.context_domain);
    const ctxEntityId = str(matching.context_entity_id);
    const isAutomationOrScript =
      ctxDomain === 'automation' ||
      ctxDomain === 'script' ||
      Boolean(ctxEntityId?.startsWith('automation.') || ctxEntityId?.startsWith('script.'));
    if (isAutomationOrScript) {
      const automationName = str(matching.context_name) ?? ctxEntityId;
      if (automationName) {
        return {
          kind: 'automation',
          since: input.lastChanged,
          olderThanDay,
          byName: null,
          automationName: automationName.slice(0, 160),
          actionId: null,
        };
      }
    }

    const userId = str(matching.context_user_id);
    if (userId) {
      const confirmedName = input.confirmedUsers.get(userId);
      if (confirmedName) {
        return {
          kind: 'ha_user',
          since: input.lastChanged,
          olderThanDay,
          byName: confirmedName.slice(0, 120),
          automationName: null,
          actionId: null,
        };
      }
    }
  }

  // 3. No verified cause: just the time (and day when on longer than a day).
  return {
    kind: 'unknown',
    since: input.lastChanged,
    olderThanDay,
    byName: null,
    automationName: null,
    actionId: null,
  };
}

function findContextLogbookEntry(
  entityId: string,
  contextId: string | null,
  entries: readonly HaLogbookEntry[],
): HaLogbookEntry | null {
  if (!contextId) return null;
  const forEntity = entries.filter((e) => str(e.entity_id) === entityId);
  if (forEntity.length === 0) return null;
  return forEntity.find((e) => str(e.state) === 'on') ?? forEntity[0] ?? null;
}

/** True when `lastChanged` falls within Home Assistant's recorder retention window. */
export function withinRecorderWindow(lastChanged: string, now: Date, windowMs = RECORDER_WINDOW_MS): boolean {
  const ms = Date.parse(lastChanged);
  if (!Number.isFinite(ms)) return false;
  const age = now.getTime() - ms;
  return age >= -LOGBOOK_PAD_MS && age <= windowMs;
}

/** In-memory cache of Home Assistant `logbook/get_events` lookups keyed by `(sourceId, entityId, lastChanged)`. */
export class LogbookCauseCache {
  readonly #entries = new Map<string, { entries: HaLogbookEntry[]; at: number }>();

  get(key: string, nowMs: number): HaLogbookEntry[] | null {
    const hit = this.#entries.get(key);
    if (!hit) return null;
    if (nowMs - hit.at > CACHE_TTL_MS) {
      this.#entries.delete(key);
      return null;
    }
    return hit.entries;
  }

  set(key: string, entries: HaLogbookEntry[], nowMs: number): void {
    if (this.#entries.size >= CACHE_MAX) {
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { entries, at: nowMs });
  }

  clear(): void {
    this.#entries.clear();
  }
}

export interface NativeWhombatActionCandidate {
  actionId: string;
  actorName: string;
  action: { kind: string; brightness?: number | null };
  state: string;
  createdAtMs: number;
  settledAtMs: number | null;
}

export interface NativeAutomationRunCandidate {
  automationName: string;
  status: string;
  startedAtMs: number;
  finishedAtMs: number | null;
  /** Timestamps (in ms) of succeeded/uncertain capability or scene steps that could turn this light on. */
  stepTimestampsMs: readonly number[];
  /** True when the run has recorded step rows (so empty `stepTimestampsMs` means no matching step ran). */
  hasRecordedSteps: boolean;
}

/** True when a light command can turn a light on (explicitly excluding `turn_off` and 0% brightness). */
export function actionTurnsLightOn(action: { kind: string; brightness?: number | null }): boolean {
  if (
    action.kind === 'turn_on' ||
    action.kind === 'toggle' ||
    action.kind === 'set_color_temp' ||
    action.kind === 'set_color'
  ) {
    return true;
  }
  if (action.kind === 'set_brightness') {
    return typeof action.brightness === 'number' && action.brightness > 0;
  }
  return false;
}

/**
 * Returns which executed step kinds (`'capability'` and/or `'scene'`) in a house automation program
 * can turn on `(deviceId, capabilityId)`, walking nested branches, repeats, sequences, and Whombat scenes.
 */
export function houseProgramLightOnKinds(
  program: Pick<HouseAutomationProgram, 'steps'>,
  target: { deviceId: string; capabilityId: string },
  lookup: {
    scenes: ReadonlyMap<string, readonly HouseSceneAction[]>;
    sequences: ReadonlyMap<string, Pick<HouseSequenceDefinition, 'steps'>>;
  },
): Set<'capability' | 'scene'> {
  const kinds = new Set<'capability' | 'scene'>();
  const visitedSequences = new Set<string>();

  const walk = (steps: readonly HouseAutomationStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'capability') {
        if (
          step.deviceId === target.deviceId &&
          step.capabilityId === target.capabilityId &&
          actionTurnsLightOn(step.command)
        ) {
          kinds.add('capability');
        }
      } else if (step.kind === 'scene') {
        const actions = lookup.scenes.get(step.sceneId);
        if (
          actions?.some(
            (a) =>
              a.deviceId === target.deviceId &&
              a.capabilityId === target.capabilityId &&
              actionTurnsLightOn(a.action),
          )
        ) {
          kinds.add('scene');
        }
      } else if (step.kind === 'sequence') {
        if (visitedSequences.has(step.sequenceId)) continue;
        visitedSequences.add(step.sequenceId);
        const seq = lookup.sequences.get(step.sequenceId);
        if (seq) walk(seq.steps);
      } else if (step.kind === 'if') {
        walk(step.then);
        if (step.else) walk(step.else);
      } else if (step.kind === 'choose') {
        for (const opt of step.options) walk(opt.steps);
        if (step.default) walk(step.default);
      } else if (step.kind === 'repeat') {
        walk(step.steps);
      }
    }
  };

  walk(program.steps);
  return kinds;
}

/**
 * Top-level-only light-on step kinds for legacy runs recorded before step `output` stored target device/capability.
 * Never descends into `if`, `choose`, or `repeat`, and stops at mid-run stop gates (`condition` / stopping `wait_for`),
 * so an untaken branch in an older run can never be credited for turning on a different light.
 */
export function houseProgramTopLevelLightOnKinds(
  program: Pick<HouseAutomationProgram, 'steps'>,
  target: { deviceId: string; capabilityId: string },
  lookup: {
    scenes: ReadonlyMap<string, readonly HouseSceneAction[]>;
    sequences: ReadonlyMap<string, Pick<HouseSequenceDefinition, 'steps'>>;
  },
): Set<'capability' | 'scene'> {
  const kinds = new Set<'capability' | 'scene'>();
  const visitedSequences = new Set<string>();

  const walkTop = (steps: readonly HouseAutomationStep[]): void => {
    for (const step of steps) {
      if (step.kind === 'capability') {
        if (
          step.deviceId === target.deviceId &&
          step.capabilityId === target.capabilityId &&
          actionTurnsLightOn(step.command)
        ) {
          kinds.add('capability');
        }
      } else if (step.kind === 'scene') {
        const actions = lookup.scenes.get(step.sceneId);
        if (
          actions?.some(
            (a) =>
              a.deviceId === target.deviceId &&
              a.capabilityId === target.capabilityId &&
              actionTurnsLightOn(a.action),
          )
        ) {
          kinds.add('scene');
        }
      } else if (step.kind === 'sequence') {
        if (visitedSequences.has(step.sequenceId)) continue;
        visitedSequences.add(step.sequenceId);
        const seq = lookup.sequences.get(step.sequenceId);
        if (seq) walkTop(seq.steps);
      } else if (
        step.kind === 'condition' ||
        (step.kind === 'wait_for' && step.continueOnTimeout === false)
      ) {
        break;
      }
    }
  };

  walkTop(program.steps);
  return kinds;
}

export type StepOutputLightOnMatch = 'matched' | 'unmatched' | 'legacy';

/**
 * Checks whether a recorded house run step's `output` proves it turned `target` on.
 * - `'matched'`: `output` carries target device/capability info and matches a light-on command for `target`.
 * - `'unmatched'`: `output` carries target info and did NOT turn `target` on (wrong device, wrong control,
 *   failed/blocked, or turned off) — or the step is not a capability/scene step.
 * - `'legacy'`: `output` was recorded before step target attribution existed (no device/capability/targets).
 */
export function stepOutputLightOnMatch(
  step: { name: string; state: string; output: unknown },
  target: { deviceId: string; capabilityId: string },
): StepOutputLightOnMatch {
  const out =
    step.output && typeof step.output === 'object' && !Array.isArray(step.output)
      ? (step.output as Record<string, unknown>)
      : null;

  if (step.name === 'capability') {
    const hasTarget = typeof out?.deviceId === 'string' || typeof out?.capabilityId === 'string';
    if (!hasTarget) return 'legacy';
    if (step.state !== 'succeeded' && step.state !== 'uncertain') return 'unmatched';
    if (out?.deviceId !== target.deviceId || out?.capabilityId !== target.capabilityId) {
      return 'unmatched';
    }
    if (typeof out?.commandKind === 'string') {
      return actionTurnsLightOn({
        kind: out.commandKind,
        brightness: typeof out.brightness === 'number' ? out.brightness : null,
      })
        ? 'matched'
        : 'unmatched';
    }
    return 'matched';
  }

  if (step.name === 'scene') {
    if (!Array.isArray(out?.targets)) return 'legacy';
    if (step.state !== 'succeeded' && step.state !== 'uncertain' && step.state !== 'failed') {
      return 'unmatched';
    }
    for (const raw of out.targets) {
      if (!raw || typeof raw !== 'object') continue;
      const t = raw as Record<string, unknown>;
      if (t.deviceId !== target.deviceId || t.capabilityId !== target.capabilityId) continue;
      if (typeof t.commandKind === 'string') {
        if (
          actionTurnsLightOn({
            kind: t.commandKind,
            brightness: typeof t.brightness === 'number' ? t.brightness : null,
          })
        ) {
          return 'matched';
        }
      } else {
        return 'matched';
      }
    }
    return 'unmatched';
  }

  return 'unmatched';
}

function windowDistanceMs(startMs: number, endMs: number, targetMs: number): number | null {
  const lo = Math.min(startMs, endMs);
  const hi = Math.max(startMs, endMs);
  if (targetMs < lo - NATIVE_CAUSE_AFTER_MS || targetMs > hi + NATIVE_CAUSE_BEFORE_MS) return null;
  if (targetMs >= lo && targetMs <= hi) return 0;
  return targetMs < lo ? lo - targetMs : targetMs - hi;
}

/**
 * Pure resolution of why a native (non-HA) light is on from Whombat's own action records and house
 * automation runs within a tight window around `lastChanged`. Never guesses outside the window.
 */
export function resolveNativeLightCause(input: {
  lastChanged: string;
  now: Date;
  actions: readonly NativeWhombatActionCandidate[];
  automationRuns: readonly NativeAutomationRunCandidate[];
}): HouseCause {
  const sinceMs = Date.parse(input.lastChanged);
  const olderThanDay = Number.isFinite(sinceMs) && input.now.getTime() - sinceMs >= ONE_DAY_MS;
  if (!Number.isFinite(sinceMs)) {
    return {
      kind: 'unknown',
      since: input.lastChanged,
      olderThanDay: false,
      byName: null,
      automationName: null,
      actionId: null,
    };
  }

  let best: { dist: number; ts: number; cause: HouseCause } | null = null;
  const consider = (dist: number, ts: number, cause: HouseCause): void => {
    if (!best || dist < best.dist || (dist === best.dist && ts > best.ts)) {
      best = { dist, ts, cause };
    }
  };

  for (const a of input.actions) {
    if (a.state === 'failed' || !actionTurnsLightOn(a.action)) continue;
    const endMs = a.settledAtMs ?? a.createdAtMs;
    const dist = windowDistanceMs(a.createdAtMs, endMs, sinceMs);
    if (dist === null) continue;
    const name = a.actorName.trim();
    if (!name) continue;
    consider(dist, endMs, {
      kind: 'whombat',
      since: input.lastChanged,
      olderThanDay,
      byName: name.slice(0, 120),
      automationName: null,
      actionId: a.actionId,
    });
  }

  for (const r of input.automationRuns) {
    const name = r.automationName.trim();
    if (!name) continue;
    if (r.hasRecordedSteps) {
      let stepBest: { dist: number; ts: number } | null = null;
      for (const stepMs of r.stepTimestampsMs) {
        const dist = windowDistanceMs(stepMs, stepMs, sinceMs);
        if (dist === null) continue;
        if (!stepBest || dist < stepBest.dist || (dist === stepBest.dist && stepMs > stepBest.ts)) {
          stepBest = { dist, ts: stepMs };
        }
      }
      if (!stepBest) continue;
      consider(stepBest.dist, stepBest.ts, {
        kind: 'automation',
        since: input.lastChanged,
        olderThanDay,
        byName: null,
        automationName: name.slice(0, 160),
        actionId: null,
      });
    } else if (r.status === 'succeeded') {
      const endMs = r.finishedAtMs ?? r.startedAtMs;
      const dist = windowDistanceMs(r.startedAtMs, endMs, sinceMs);
      if (dist === null) continue;
      consider(dist, endMs, {
        kind: 'automation',
        since: input.lastChanged,
        olderThanDay,
        byName: null,
        automationName: name.slice(0, 160),
        actionId: null,
      });
    }
  }

  if (best) return (best as { cause: HouseCause }).cause;

  return {
    kind: 'unknown',
    since: input.lastChanged,
    olderThanDay,
    byName: null,
    automationName: null,
    actionId: null,
  };
}
