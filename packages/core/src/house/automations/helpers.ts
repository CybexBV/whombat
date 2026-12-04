/**
 * Pure state transitions for house automation helpers (mode switches, bounded numbers, and timers).
 */
import type { HouseHelperDefinition, HouseHelperOperation, HouseHelperState } from './model.js';

export type HouseHelperTimerEvent = 'started' | 'finished' | 'cancelled' | 'paused' | 'resumed';

export interface HouseHelperTransition {
  next: HouseHelperState | null;
  timerEvent: HouseHelperTimerEvent | null;
}

/** Applies a helper operation to `prev` at `now`, returning the updated state (or null if unchanged). */
export function applyHelperOperationTransition(
  def: HouseHelperDefinition,
  prev: HouseHelperState,
  op: HouseHelperOperation,
  now: number,
): HouseHelperTransition {
  if (def.kind === 'mode' && prev.kind === 'mode') {
    const nextOn = op.op === 'mode_on' ? true : op.op === 'mode_off' ? false : !prev.on;
    if (nextOn === prev.on) return { next: null, timerEvent: null };
    return { next: { kind: 'mode', on: nextOn, changedAt: now }, timerEvent: null };
  }

  if (def.kind === 'number' && prev.kind === 'number') {
    let raw = prev.value;
    if (op.op === 'number_set') raw = op.value;
    else if (op.op === 'number_increment') raw = prev.value + (op.by ?? def.step ?? 1);
    else if (op.op === 'number_decrement') raw = prev.value - (op.by ?? def.step ?? 1);
    const clamped = Math.min(def.max, Math.max(def.min, raw));
    if (clamped === prev.value) return { next: null, timerEvent: null };
    return { next: { kind: 'number', value: clamped, changedAt: now }, timerEvent: null };
  }

  if (def.kind === 'timer' && prev.kind === 'timer') {
    if (op.op === 'timer_start') {
      const dur = op.durationSeconds ?? def.defaultDurationSeconds;
      return {
        next: {
          kind: 'timer',
          status: 'running',
          durationSeconds: dur,
          endsAt: now + dur * 1000,
          remainingMs: null,
          changedAt: now,
        },
        timerEvent: 'started',
      };
    }
    if (op.op === 'timer_pause' && prev.status === 'running' && prev.endsAt !== null) {
      return {
        next: {
          kind: 'timer',
          status: 'paused',
          durationSeconds: prev.durationSeconds,
          endsAt: null,
          remainingMs: Math.max(0, prev.endsAt - now),
          changedAt: now,
        },
        timerEvent: 'paused',
      };
    }
    if (op.op === 'timer_resume' && prev.status === 'paused') {
      return {
        next: {
          kind: 'timer',
          status: 'running',
          durationSeconds: prev.durationSeconds,
          endsAt: now + (prev.remainingMs ?? 0),
          remainingMs: null,
          changedAt: now,
        },
        timerEvent: 'resumed',
      };
    }
    if (op.op === 'timer_cancel' && prev.status !== 'idle') {
      return {
        next: {
          kind: 'timer',
          status: 'idle',
          durationSeconds: prev.durationSeconds,
          endsAt: null,
          remainingMs: null,
          changedAt: now,
        },
        timerEvent: 'cancelled',
      };
    }
    if (op.op === 'timer_finish' && prev.status !== 'idle') {
      return {
        next: {
          kind: 'timer',
          status: 'idle',
          durationSeconds: prev.durationSeconds,
          endsAt: null,
          remainingMs: null,
          changedAt: now,
        },
        timerEvent: 'finished',
      };
    }
  }

  return { next: null, timerEvent: null };
}

/** Infers a helper timer event from a remote LWW status transition. */
export function inferRemoteTimerEvent(
  prev: 'idle' | 'running' | 'paused',
  next: 'idle' | 'running' | 'paused',
): HouseHelperTimerEvent | null {
  if (prev === next) return null;
  if (prev === 'idle' && next === 'running') return 'started';
  if (prev === 'running' && next === 'paused') return 'paused';
  if (prev === 'paused' && next === 'running') return 'resumed';
  if (next === 'idle') return 'cancelled';
  return null;
}
