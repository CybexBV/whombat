/**
 * The time, sun, and `datetime_at` helper triggers an engine waits for: each one's next fire time, and the
 * interval anchors it keeps so an interval schedule doesn't drift across edits and restarts.
 */
import { computeNextTimeTrigger } from './engine-state.js';
import { computeNextDatetimeHelperTrigger } from './helpers.js';
import type {
  HouseAutomationEntry,
  HouseAutomationSpot,
  HouseAutomationTrigger,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperState,
} from './model.js';

export interface ScheduledTrigger {
  key: string;
  automationId: string;
  automationRevision: number;
  triggerIndex: number;
  nextFireAt: number | null;
  anchor: number;
}

export interface HelperScheduleLookup {
  getHelperDef(helperId: HouseHelperId): HouseHelperDefinition | undefined;
  getHelperState(helperId: HouseHelperId): HouseHelperState | undefined;
}

/** True for triggers that fire from the engine's clock (`schedule`, `sun`, or `helper` `datetime_at`). */
export function isClockTrigger(trigger: HouseAutomationTrigger): boolean {
  return (
    trigger.kind === 'schedule' ||
    trigger.kind === 'sun' ||
    (trigger.kind === 'helper' && trigger.change === 'datetime_at')
  );
}

/** Computes the next fire timestamp after `afterMs` for any clock-driven trigger. */
export function computeNextClockTrigger(
  trigger: HouseAutomationTrigger,
  afterMs: number,
  savedAnchor: number,
  spot: HouseAutomationSpot | null,
  helpers?: HelperScheduleLookup,
  timeZone?: string | null,
): number | null {
  if (trigger.kind === 'schedule' || trigger.kind === 'sun') {
    return computeNextTimeTrigger(trigger, afterMs, savedAnchor, spot, timeZone);
  }
  if (trigger.kind === 'helper' && trigger.change === 'datetime_at') {
    const tz = spot?.timeZone ?? timeZone;
    if (!tz || !helpers) return null;
    const def = helpers.getHelperDef(trigger.helperId);
    if (def?.kind !== 'datetime') return null;
    const state = helpers.getHelperState(trigger.helperId);
    return computeNextDatetimeHelperTrigger(def, state, trigger.days, afterMs, tz);
  }
  return null;
}

/** Returns the first fire timestamp that fell in `(lastActiveAt, now]` for a clock-driven trigger, or null. */
export function firstMissedClockTrigger(
  trigger: HouseAutomationTrigger,
  lastActiveAt: number,
  now: number,
  spot: HouseAutomationSpot | null,
  savedAnchor?: number,
  helpers?: HelperScheduleLookup,
  timeZone?: string | null,
): number | null {
  if (!isClockTrigger(trigger)) return null;
  const due = computeNextClockTrigger(
    trigger,
    lastActiveAt,
    savedAnchor ?? lastActiveAt,
    spot,
    helpers,
    timeZone,
  );
  return due !== null && due <= now ? due : null;
}

/** Forgets the anchors of the triggers an edit changed, so they start from now. */
export function forgetChangedAnchors(
  anchors: Map<string, number>,
  automationId: string,
  prevTriggers: readonly HouseAutomationTrigger[],
  nextTriggers: readonly HouseAutomationTrigger[],
): void {
  const maxLen = Math.max(prevTriggers.length, nextTriggers.length);
  for (let i = 0; i < maxLen; i++) {
    const prev = prevTriggers[i];
    const next = nextTriggers[i];
    if (!prev || !next || JSON.stringify(prev) !== JSON.stringify(next)) {
      anchors.delete(`${automationId}:${i}`);
    }
  }
}

/** Plans an automation's time, sun, and `datetime_at` triggers again; `onAnchorSet` hears an interval anchor made or changed. */
export function planSchedules(
  schedules: Map<string, ScheduledTrigger>,
  anchors: Map<string, number>,
  entry: HouseAutomationEntry,
  now: number,
  spot: HouseAutomationSpot | null,
  onAnchorSet: (key: string, anchor: number) => void,
  helpers?: HelperScheduleLookup,
  timeZone?: string | null,
): void {
  clearSchedules(schedules, entry.id);
  entry.program.triggers.forEach((trigger, triggerIndex) => {
    if (!isClockTrigger(trigger)) return;
    const key = `${entry.id}:${triggerIndex}`;
    let anchor = now;
    if (trigger.kind === 'schedule' && trigger.schedule.kind === 'interval') {
      const existingAnchor = anchors.get(key);
      anchor = trigger.schedule.anchor ?? existingAnchor ?? now;
      if (existingAnchor !== anchor) {
        anchors.set(key, anchor);
        onAnchorSet(key, anchor);
      }
    }
    schedules.set(key, {
      key,
      automationId: entry.id,
      automationRevision: entry.program.revision,
      triggerIndex,
      nextFireAt: computeNextClockTrigger(trigger, now, anchor, spot, helpers, timeZone),
      anchor,
    });
  });
}

export function clearSchedules(schedules: Map<string, ScheduledTrigger>, automationId: string): void {
  for (const [key, sched] of schedules) {
    if (sched.automationId === automationId) schedules.delete(key);
  }
}

export function clearScheduleAnchors(anchors: Map<string, number>, automationId: string): void {
  const prefix = `${automationId}:`;
  for (const key of [...anchors.keys()]) {
    if (key.startsWith(prefix)) anchors.delete(key);
  }
}
