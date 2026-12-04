/**
 * The time and sun triggers an engine waits for: each one's next fire time, and the interval anchors it keeps so an
 * interval schedule doesn't drift across edits and restarts.
 */
import { computeNextTimeTrigger } from './engine-state.js';
import type { HouseAutomationEntry, HouseAutomationSpot, HouseAutomationTrigger } from './model.js';

export interface ScheduledTrigger {
  key: string;
  automationId: string;
  automationRevision: number;
  triggerIndex: number;
  nextFireAt: number | null;
  anchor: number;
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

/** Plans an automation's time and sun triggers again; `onAnchorSet` hears an interval anchor made or changed. */
export function planSchedules(
  schedules: Map<string, ScheduledTrigger>,
  anchors: Map<string, number>,
  entry: HouseAutomationEntry,
  now: number,
  spot: HouseAutomationSpot | null,
  onAnchorSet: (key: string, anchor: number) => void,
): void {
  clearSchedules(schedules, entry.id);
  entry.program.triggers.forEach((trigger, triggerIndex) => {
    if (trigger.kind !== 'schedule' && trigger.kind !== 'sun') return;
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
      nextFireAt: computeNextTimeTrigger(trigger, now, anchor, spot),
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
