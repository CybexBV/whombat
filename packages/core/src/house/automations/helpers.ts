/**
 * Pure state transitions and schedule math for house automation helpers
 * (mode switches, bounded numbers/counters, timers, selects, texts, datetimes, and weekly schedules).
 */
import { instantsForLocal, localParts, offsetAt } from '../../automations/schedule.js';
import {
  type HouseDatetimeHelperDefinition,
  type HouseDatetimeHelperMode,
  type HouseHelperDefinition,
  type HouseHelperOperation,
  type HouseHelperState,
  type HouseScheduleHelperDefinition,
  isValidHelperDatetimeValue,
  parseScheduleClockMinutes,
} from './model.js';

export type HouseHelperTimerEvent = 'started' | 'finished' | 'cancelled' | 'paused' | 'resumed';

export interface HouseHelperTransition {
  next: HouseHelperState | null;
  timerEvent: HouseHelperTimerEvent | null;
}

/** Normalizes a valid helper datetime string (replacing `T` with space and trimming trailing `:00` seconds). */
export function normalizeHelperDatetimeValue(mode: HouseDatetimeHelperMode, raw: string): string | null {
  const v = raw.trim();
  if (!isValidHelperDatetimeValue(mode, v)) return null;
  if (mode === 'date') return v;
  if (mode === 'time') {
    return v.length === 8 && v.endsWith(':00') ? v.slice(0, 5) : v;
  }
  const normalized = v.replace('T', ' ');
  return normalized.length === 19 && normalized.endsWith(':00') ? normalized.slice(0, 16) : normalized;
}

/** Compares two helper datetime values, treating `HH:MM` and `HH:MM:00` (and `T` vs space) as equal. */
export function helperDatetimeEquals(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return a === b;
  const norm = (s: string) => {
    const t = s.trim().replace('T', ' ');
    return t.endsWith(':00') && (t.length === 8 || t.length === 19) ? t.slice(0, -3) : t;
  };
  return norm(a) === norm(b);
}

/** Extracts `HH:MM` from a `time` or `datetime` helper value, or null for `date`/empty. */
export function helperClockTimeHHMM(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim();
  if (/^([01]\d|2[0-3]):[0-5]\d/.test(v)) return v.slice(0, 5);
  const m = /[ T]([01]\d|2[0-3]):([0-5]\d)/.exec(v);
  return m ? `${m[1]}:${m[2]}` : null;
}

/** Resolves a local wall-clock time to its earliest UTC epoch ms, shifting past a DST gap. */
function resolveLocalInstant(
  local: { year: number; month: number; day: number; hour: number; minute: number; second?: number },
  timeZone: string,
): number {
  const secMs = (local.second ?? 0) * 1000;
  const instants = instantsForLocal(
    { year: local.year, month: local.month, day: local.day, hour: local.hour, minute: local.minute },
    timeZone,
  );
  if (instants.length > 0 && instants[0] !== undefined) return instants[0] + secMs;
  const guess = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const before = offsetAt(guess - 24 * 3600_000, timeZone);
  return guess - before + secMs;
}

/** Evaluates whether a weekly `schedule` helper is active (`on`) at `nowMs` in `timeZone`. */
export function evaluateScheduleHelper(
  def: Pick<HouseScheduleHelperDefinition, 'blocks'>,
  nowMs: number,
  timeZone: string,
): boolean {
  if (def.blocks.length === 0) return false;
  const p = localParts(nowMs, timeZone);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  const nowMinutes = p.hour * 60 + p.minute;
  return def.blocks.some(
    (b) =>
      b.day === weekday &&
      nowMinutes >= parseScheduleClockMinutes(b.from) &&
      nowMinutes < parseScheduleClockMinutes(b.to),
  );
}

/** Finds the next timestamp strictly after `nowMs` when a weekly `schedule` helper flips between on and off. */
export function nextScheduleHelperBoundary(
  def: Pick<HouseScheduleHelperDefinition, 'blocks'>,
  nowMs: number,
  timeZone: string,
): { atMs: number; nextOn: boolean } | null {
  if (def.blocks.length === 0) return null;
  const currentOn = evaluateScheduleHelper(def, nowMs, timeZone);
  const start = localParts(nowMs, timeZone);
  const candidates: number[] = [];

  for (let offset = 0; offset <= 7; offset++) {
    const dayDate = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const year = dayDate.getUTCFullYear();
    const month = dayDate.getUTCMonth() + 1;
    const day = dayDate.getUTCDate();
    const weekday = dayDate.getUTCDay();

    for (const block of def.blocks) {
      if (block.day !== weekday) continue;
      const fromMin = parseScheduleClockMinutes(block.from);
      const fromInst = resolveLocalInstant(
        { year, month, day, hour: Math.floor(fromMin / 60), minute: fromMin % 60 },
        timeZone,
      );
      if (fromInst > nowMs) candidates.push(fromInst);

      const toMin = parseScheduleClockMinutes(block.to);
      if (toMin === 24 * 60) {
        const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
        const toInst = resolveLocalInstant(
          {
            year: nextDay.getUTCFullYear(),
            month: nextDay.getUTCMonth() + 1,
            day: nextDay.getUTCDate(),
            hour: 0,
            minute: 0,
          },
          timeZone,
        );
        if (toInst > nowMs) candidates.push(toInst);
      } else {
        const toInst = resolveLocalInstant(
          { year, month, day, hour: Math.floor(toMin / 60), minute: toMin % 60 },
          timeZone,
        );
        if (toInst > nowMs) candidates.push(toInst);
      }
    }
  }

  candidates.sort((a, b) => a - b);
  let lastChecked = -1;
  for (const atMs of candidates) {
    if (atMs === lastChecked) continue;
    lastChecked = atMs;
    const nextOn = evaluateScheduleHelper(def, atMs, timeZone);
    if (nextOn !== currentOn) return { atMs, nextOn };
  }
  return null;
}

/** Computes the next fire timestamp strictly after `afterMs` for a `datetime_at` helper trigger. */
export function computeNextDatetimeHelperTrigger(
  def: Pick<HouseDatetimeHelperDefinition, 'mode'>,
  state: HouseHelperState | undefined,
  days: readonly number[] | undefined,
  afterMs: number,
  timeZone: string,
): number | null {
  if (!state || state.kind !== 'datetime' || !state.value) return null;
  const v = state.value.trim();

  if (def.mode === 'time') {
    const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(v);
    if (!m) return null;
    const hour = Number(m[1]);
    const minute = Number(m[2]);
    const second = m[3] !== undefined ? Number(m[3]) : 0;
    const start = localParts(afterMs, timeZone);
    for (let offset = 0; offset <= 7; offset++) {
      const dayDate = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
      const weekday = dayDate.getUTCDay();
      if (days && days.length > 0 && !days.includes(weekday)) continue;
      const year = dayDate.getUTCFullYear();
      const month = dayDate.getUTCMonth() + 1;
      const day = dayDate.getUTCDate();
      const instants = instantsForLocal({ year, month, day, hour, minute }, timeZone);
      const list =
        instants.length > 0
          ? instants.map((t) => t + second * 1000)
          : [resolveLocalInstant({ year, month, day, hour, minute, second }, timeZone)];
      for (const inst of list) {
        if (inst > afterMs) return inst;
      }
    }
    return null;
  }

  if (def.mode === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    if (days && days.length > 0 && !days.includes(weekday)) return null;
    const inst = resolveLocalInstant({ year, month, day, hour: 0, minute: 0, second: 0 }, timeZone);
    return inst > afterMs ? inst : null;
  }

  const m = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] !== undefined ? Number(m[6]) : 0;
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  if (days && days.length > 0 && !days.includes(weekday)) return null;
  const inst = resolveLocalInstant({ year, month, day, hour, minute, second }, timeZone);
  return inst > afterMs ? inst : null;
}

/** Compares `nowMs` in `timeZone` against a `datetime` helper's value (`< 0` before, `0` equal, `> 0` after). */
export function compareNowToDatetimeHelper(
  mode: HouseDatetimeHelperMode,
  value: string,
  nowMs: number,
  timeZone: string,
): number | null {
  const p = localParts(nowMs, timeZone);
  if (mode === 'time') {
    const m = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
    if (!m) return null;
    const targetSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + (m[3] ? Number(m[3]) : 0);
    const nowSec = p.hour * 3600 + p.minute * 60 + p.second;
    return nowSec - targetSec;
  }
  if (mode === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!m) return null;
    const target = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const today = Date.UTC(p.year, p.month - 1, p.day);
    return today - target;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(value.trim());
  if (!m) return null;
  const target = resolveLocalInstant(
    {
      year: Number(m[1]),
      month: Number(m[2]),
      day: Number(m[3]),
      hour: Number(m[4]),
      minute: Number(m[5]),
      second: m[6] ? Number(m[6]) : 0,
    },
    timeZone,
  );
  return nowMs - target;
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
    else if (op.op === 'number_reset') raw = def.initial;
    else return { next: null, timerEvent: null };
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

  if (def.kind === 'select' && prev.kind === 'select') {
    const opts = def.options;
    const idx = opts.findIndex((o) => o === prev.option || o.toLowerCase() === prev.option.toLowerCase());
    let nextOption: string | undefined;
    if (op.op === 'select_option') {
      const want = op.option.trim();
      nextOption = opts.find((o) => o === want) ?? opts.find((o) => o.toLowerCase() === want.toLowerCase());
    } else if (op.op === 'select_first') {
      nextOption = opts[0];
    } else if (op.op === 'select_last') {
      nextOption = opts[opts.length - 1];
    } else if (op.op === 'select_next') {
      const cycle = op.cycle !== false;
      if (idx < 0) nextOption = opts[0];
      else if (idx + 1 < opts.length) nextOption = opts[idx + 1];
      else if (cycle) nextOption = opts[0];
    } else if (op.op === 'select_previous') {
      const cycle = op.cycle !== false;
      if (idx < 0) nextOption = opts[opts.length - 1];
      else if (idx - 1 >= 0) nextOption = opts[idx - 1];
      else if (cycle) nextOption = opts[opts.length - 1];
    }
    if (!nextOption || nextOption === prev.option) return { next: null, timerEvent: null };
    return { next: { kind: 'select', option: nextOption, changedAt: now }, timerEvent: null };
  }

  if (def.kind === 'text' && prev.kind === 'text') {
    if (op.op !== 'text_set') return { next: null, timerEvent: null };
    if (op.value.length < def.minLength || op.value.length > def.maxLength) {
      return { next: null, timerEvent: null };
    }
    if (op.value === prev.value) return { next: null, timerEvent: null };
    return { next: { kind: 'text', value: op.value, changedAt: now }, timerEvent: null };
  }

  if (def.kind === 'datetime' && prev.kind === 'datetime') {
    if (op.op !== 'datetime_set') return { next: null, timerEvent: null };
    const normalized = normalizeHelperDatetimeValue(def.mode, op.value);
    if (!normalized) return { next: null, timerEvent: null };
    if (helperDatetimeEquals(normalized, prev.value)) return { next: null, timerEvent: null };
    return { next: { kind: 'datetime', value: normalized, changedAt: now }, timerEvent: null };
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
