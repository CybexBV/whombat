/**
 * Pure state extraction, numeric comparison, presence transition detection, and condition evaluation
 * for house automations.
 */
import { localParts } from '../../automations/schedule.js';
import type { HouseCapabilityKind, HouseCapabilityState } from '../../domain/house.js';
import {
  compareNowToDatetimeHelper,
  evaluateScheduleHelper,
  helperClockTimeHHMM,
  helperDatetimeEquals,
} from './helpers.js';
import type {
  HouseAutomationCondition,
  HouseAutomationSpot,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperState,
  HouseNumericAttribute,
  HousePresenceState,
  HouseStateAttribute,
  HouseTimeCondition,
} from './model.js';
import { evaluateSunCondition } from './sun.js';

// ---------------------------------------------------------------------------------------------------------------
// Capability State & Numeric Readers
// ---------------------------------------------------------------------------------------------------------------

/** Reads a discrete state token from `HouseCapabilityState` (returns `'unavailable'` when offline). */
export function readCapabilityState(
  kind: HouseCapabilityKind,
  state: HouseCapabilityState,
  attribute?: HouseStateAttribute,
): string | null {
  if (attribute === 'available') return state.available ? 'true' : 'false';
  if (!state.available) return 'unavailable';

  if (attribute) {
    switch (attribute) {
      case 'on':
        return typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null;
      case 'contactOpen':
        return typeof state.contactOpen === 'boolean' ? (state.contactOpen ? 'open' : 'closed') : null;
      case 'coverState':
        return state.coverState ?? null;
      case 'lockState':
        return state.lockState ?? null;
      case 'alarmState':
        return state.alarmState ?? null;
      case 'hvacMode':
        return state.hvacMode ?? null;
      case 'hvacAction':
        return state.hvacAction ?? null;
      case 'mediaState':
        return state.mediaState ?? null;
      case 'direction':
        return state.direction ?? null;
      case 'lastEventKind':
        return state.lastEventKind ?? null;
      case 'value':
        if (state.value === null || state.value === undefined) return null;
        if (typeof state.value === 'boolean') return state.value ? 'on' : 'off';
        return String(state.value);
    }
  }

  switch (kind) {
    case 'light':
    case 'switch':
    case 'fan':
    case 'valve':
      return typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null;
    case 'binary':
      if (typeof state.contactOpen === 'boolean') return state.contactOpen ? 'open' : 'closed';
      if (typeof state.on === 'boolean') return state.on ? 'on' : 'off';
      if (typeof state.value === 'boolean') return state.value ? 'on' : 'off';
      return null;
    case 'cover':
      return state.coverState ?? null;
    case 'lock':
      return state.lockState ?? null;
    case 'alarm':
      return state.alarmState ?? null;
    case 'climate':
      return state.hvacMode ?? (typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null);
    case 'media':
      return state.mediaState ?? (typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null);
    case 'energy':
      return state.direction ?? (typeof state.value === 'number' ? String(state.value) : null);
    case 'sensor':
      if (state.value !== null && state.value !== undefined) {
        if (typeof state.value === 'boolean') return state.value ? 'on' : 'off';
        return String(state.value);
      }
      return typeof state.temperature === 'number' ? String(state.temperature) : null;
    default:
      return typeof state.on === 'boolean' ? (state.on ? 'on' : 'off') : null;
  }
}

/** Case-insensitive match of a capability's state against `expected` (handles open/closed & on/off on contacts/valves). */
export function capabilityStateMatches(
  kind: HouseCapabilityKind,
  state: HouseCapabilityState,
  expected: string,
  attribute?: HouseStateAttribute,
): boolean {
  const want = expected.trim().toLowerCase();
  if (!attribute && state.available) {
    if (kind === 'binary') {
      if ((want === 'open' || want === 'closed') && typeof state.contactOpen === 'boolean') {
        return (state.contactOpen ? 'open' : 'closed') === want;
      }
      if ((want === 'on' || want === 'off') && typeof state.on === 'boolean') {
        return (state.on ? 'on' : 'off') === want;
      }
    }
    if (kind === 'valve' && typeof state.on === 'boolean') {
      if (want === 'open' || want === 'on') return state.on;
      if (want === 'closed' || want === 'off') return !state.on;
    }
  }
  const actual = readCapabilityState(kind, state, attribute);
  return actual !== null && actual.trim().toLowerCase() === want;
}

/** Reads a finite numeric value from `HouseCapabilityState` (returns null when unavailable or non-numeric). */
export function readCapabilityNumber(
  kind: HouseCapabilityKind,
  state: HouseCapabilityState,
  attribute?: HouseNumericAttribute,
): number | null {
  if (!state.available) return null;
  const pick = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

  if (attribute) {
    switch (attribute) {
      case 'brightness':
        return pick(state.brightness);
      case 'colorTempK':
        return pick(state.colorTempK);
      case 'position':
        return pick(state.position);
      case 'tilt':
        return pick(state.tilt);
      case 'temperature':
        return pick(state.temperature);
      case 'targetTemp':
        return pick(state.targetTemp);
      case 'powerW':
        return pick(state.powerW);
      case 'energyKwh':
        return pick(state.energyKwh);
      case 'value':
        return pick(state.value);
    }
  }

  switch (kind) {
    case 'sensor':
      return pick(state.temperature) ?? pick(state.value);
    case 'energy':
      return pick(state.powerW) ?? pick(state.energyKwh) ?? pick(state.value);
    case 'climate':
      return pick(state.temperature) ?? pick(state.targetTemp);
    case 'light':
      return pick(state.brightness);
    case 'cover':
      return pick(state.position);
    case 'fan':
      return pick(state.value);
    default:
      return pick(state.value);
  }
}

/** Strict numeric threshold test: `value > above` (when set) and `value < below` (when set). */
export function numericInRange(
  value: number | null,
  above: number | undefined,
  below: number | undefined,
): boolean {
  if (value === null || !Number.isFinite(value)) return false;
  if (above !== undefined && !(value > above)) return false;
  if (below !== undefined && !(value < below)) return false;
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Presence Helpers & Transitions
// ---------------------------------------------------------------------------------------------------------------

export function isAnyoneHome(presence: ReadonlyMap<string, HousePresenceState>): boolean {
  for (const state of presence.values()) {
    if (state === 'home') return true;
  }
  return false;
}

/** True only when at least one person shares presence and every sharing person is confirmed `away`. */
export function isEveryoneAway(presence: ReadonlyMap<string, HousePresenceState>): boolean {
  if (presence.size === 0) return false;
  for (const state of presence.values()) {
    if (state !== 'away') return false;
  }
  return true;
}

export interface HousePresenceTransitions {
  arrived: string[];
  left: string[];
  everyoneAway: boolean;
  firstHome: boolean;
}

/**
 * Computes presence trigger transitions between two snapshots of sharing household members.
 * Unknown transitions never count as arriving or leaving, `everyoneAway` requires someone to have
 * been home before and everyone sharing to now be confirmed away, and `firstHome` requires a
 * confirmed arrival when nobody was home before.
 */
export function detectPresenceTransitions(
  prev: ReadonlyMap<string, HousePresenceState>,
  next: ReadonlyMap<string, HousePresenceState>,
): HousePresenceTransitions {
  const arrived: string[] = [];
  const left: string[] = [];
  for (const [personId, after] of next) {
    const before = prev.get(personId) ?? 'unknown';
    if (before === 'away' && after === 'home') arrived.push(personId);
    else if (before === 'home' && after === 'away') left.push(personId);
  }
  const hadHomeBefore = isAnyoneHome(prev);
  const nowEveryoneAway = isEveryoneAway(next);
  return {
    arrived,
    left,
    everyoneAway: hadHomeBefore && nowEveryoneAway,
    firstHome: !hadHomeBefore && arrived.length > 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Time Condition Evaluation
// ---------------------------------------------------------------------------------------------------------------

function parseClockMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/**
 * Evaluates a local wall-clock time/weekday condition. When `before < after`, the window spans
 * midnight (`[after, 24:00) ∪ [00:00, before)`), and weekday checks use yesterday's weekday during
 * the early-morning tail so "Mon–Fri 22:00–07:00" covers Friday night into Saturday morning.
 */
export function evaluateTimeCondition(
  cond: HouseTimeCondition,
  nowMs: number,
  defaultTimeZone?: string | null,
  getHelperState?: (helperId: HouseHelperId) => HouseHelperState | undefined,
): boolean {
  const tz = cond.timeZone ?? defaultTimeZone;
  if (!tz) return false;

  const p = localParts(nowMs, tz);
  const nowMinutes = p.hour * 60 + p.minute;
  const todayWeekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();

  let afterStr = cond.after;
  if (afterStr === undefined && cond.afterHelperId !== undefined) {
    const hs = getHelperState?.(cond.afterHelperId);
    if (hs?.kind !== 'datetime') return false;
    const hhmm = helperClockTimeHHMM(hs.value);
    if (!hhmm) return false;
    afterStr = hhmm;
  }
  let beforeStr = cond.before;
  if (beforeStr === undefined && cond.beforeHelperId !== undefined) {
    const hs = getHelperState?.(cond.beforeHelperId);
    if (hs?.kind !== 'datetime') return false;
    const hhmm = helperClockTimeHHMM(hs.value);
    if (!hhmm) return false;
    beforeStr = hhmm;
  }

  const afterMin = afterStr !== undefined ? parseClockMinutes(afterStr) : null;
  const beforeMin = beforeStr !== undefined ? parseClockMinutes(beforeStr) : null;

  let effectiveWeekday = todayWeekday;
  let effectiveMonth = p.month;

  if (afterMin !== null && beforeMin !== null) {
    if (afterMin === beforeMin) return false;
    if (afterMin < beforeMin) {
      if (!(nowMinutes >= afterMin && nowMinutes < beforeMin)) return false;
    } else {
      // Overnight window spanning midnight.
      if (!(nowMinutes >= afterMin || nowMinutes < beforeMin)) return false;
      if (nowMinutes < beforeMin) {
        effectiveWeekday = (todayWeekday + 6) % 7;
        effectiveMonth = new Date(Date.UTC(p.year, p.month - 1, p.day - 1)).getUTCMonth() + 1;
      }
    }
  } else if (afterMin !== null) {
    if (nowMinutes < afterMin) return false;
  } else if (beforeMin !== null) {
    if (nowMinutes >= beforeMin) return false;
  }

  if (cond.days && cond.days.length > 0 && !cond.days.includes(effectiveWeekday)) {
    return false;
  }
  if (cond.months && cond.months.length > 0 && !cond.months.includes(effectiveMonth)) {
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Condition Evaluation
// ---------------------------------------------------------------------------------------------------------------

export interface HouseConditionEvalContext {
  nowMs: number;
  spot: HouseAutomationSpot | null;
  /** Fallback IANA time zone when the house has no geographic place set. */
  timeZone?: string | null;
  presence: ReadonlyMap<string, HousePresenceState>;
  getCapabilityState(
    deviceId: string,
    capabilityId: string,
  ): { kind: HouseCapabilityKind; state: HouseCapabilityState } | undefined;
  getHelperState(helperId: HouseHelperId): HouseHelperState | undefined;
  /** Optional helper definition lookup (for live schedule and datetime mode evaluation). */
  getHelperDefinition?(helperId: HouseHelperId): HouseHelperDefinition | undefined;
  /** How the run's latest `wait_for` ended: true when its time ran out, null before any (and outside a run). */
  waitTimedOut?: boolean | null;
  /** The `id` of the trigger that started this run, or null when unnamed / started by hand. */
  triggerId?: string | null;
}

function parseTimestampMs(ts: string | null | undefined): number | null {
  if (!ts) return null;
  const parsed = Date.parse(ts);
  return Number.isFinite(parsed) ? parsed : null;
}

export function evaluateHouseCondition(
  cond: HouseAutomationCondition,
  ctx: HouseConditionEvalContext,
): boolean {
  switch (cond.kind) {
    case 'all':
      return cond.conditions.every((c) => evaluateHouseCondition(c, ctx));
    case 'any':
      return cond.conditions.some((c) => evaluateHouseCondition(c, ctx));
    case 'not':
      return !evaluateHouseCondition(cond.condition, ctx);
    case 'state': {
      const target = ctx.getCapabilityState(cond.deviceId, cond.capabilityId);
      if (!target) return false;
      if (cond.is !== undefined) {
        const list = Array.isArray(cond.is) ? cond.is : [cond.is];
        const matched = list.some((token) =>
          capabilityStateMatches(target.kind, target.state, token, cond.attribute),
        );
        if (!matched) return false;
      }
      if (cond.isNot !== undefined) {
        const list = Array.isArray(cond.isNot) ? cond.isNot : [cond.isNot];
        const matched = list.some((token) =>
          capabilityStateMatches(target.kind, target.state, token, cond.attribute),
        );
        if (matched) return false;
      }
      if (cond.forSeconds !== undefined) {
        const changedMs = parseTimestampMs(target.state.lastChanged);
        if (changedMs === null) return false;
        if (ctx.nowMs - changedMs < cond.forSeconds * 1000) return false;
      }
      return true;
    }
    case 'numeric': {
      const target = ctx.getCapabilityState(cond.deviceId, cond.capabilityId);
      if (!target) return false;
      const num = readCapabilityNumber(target.kind, target.state, cond.attribute);
      return numericInRange(num, cond.above, cond.below);
    }
    case 'presence': {
      switch (cond.match) {
        case 'person_home':
          return cond.personId !== undefined && ctx.presence.get(cond.personId) === 'home';
        case 'person_away':
          return cond.personId !== undefined && ctx.presence.get(cond.personId) === 'away';
        case 'anyone_home':
          return isAnyoneHome(ctx.presence);
        case 'everyone_away':
          return isEveryoneAway(ctx.presence);
      }
      return false;
    }
    case 'time':
      return evaluateTimeCondition(
        cond,
        ctx.nowMs,
        ctx.spot?.timeZone ?? ctx.timeZone ?? null,
        ctx.getHelperState,
      );
    case 'sun':
      return evaluateSunCondition(cond, ctx.nowMs, ctx.spot);
    case 'helper': {
      const hs = ctx.getHelperState(cond.helperId);
      const def = ctx.getHelperDefinition?.(cond.helperId);
      const tz = ctx.spot?.timeZone ?? ctx.timeZone ?? null;
      if (cond.check === 'schedule') {
        if (def?.kind === 'schedule' && tz) {
          return evaluateScheduleHelper(def, ctx.nowMs, tz) === cond.is;
        }
        return hs?.kind === 'schedule' && hs.on === cond.is;
      }
      if (!hs) return false;
      if (cond.check === 'mode') {
        return hs.kind === 'mode' && hs.on === cond.is;
      }
      if (cond.check === 'number') {
        if (hs.kind !== 'number') return false;
        if (cond.equals !== undefined && hs.value !== cond.equals) return false;
        if (cond.above !== undefined && !(hs.value > cond.above)) return false;
        if (cond.below !== undefined && !(hs.value < cond.below)) return false;
        return true;
      }
      if (cond.check === 'select') {
        if (hs.kind !== 'select') return false;
        const actual = hs.option.trim().toLowerCase();
        if (cond.is !== undefined) {
          const list = Array.isArray(cond.is) ? cond.is : [cond.is];
          if (!list.some((v) => v.trim().toLowerCase() === actual)) return false;
        }
        if (cond.isNot !== undefined) {
          const list = Array.isArray(cond.isNot) ? cond.isNot : [cond.isNot];
          if (list.some((v) => v.trim().toLowerCase() === actual)) return false;
        }
        return true;
      }
      if (cond.check === 'text') {
        if (hs.kind !== 'text') return false;
        if (cond.is !== undefined) {
          const list = Array.isArray(cond.is) ? cond.is : [cond.is];
          if (!list.includes(hs.value)) return false;
        }
        if (cond.isNot !== undefined) {
          const list = Array.isArray(cond.isNot) ? cond.isNot : [cond.isNot];
          if (list.includes(hs.value)) return false;
        }
        return true;
      }
      if (cond.check === 'datetime') {
        if (hs.kind !== 'datetime') return false;
        if (cond.is !== undefined && !helperDatetimeEquals(hs.value, cond.is)) return false;
        if (cond.isNot !== undefined && helperDatetimeEquals(hs.value, cond.isNot)) return false;
        if (cond.relation !== undefined) {
          if (!hs.value || !tz) return false;
          const mode =
            def?.kind === 'datetime'
              ? def.mode
              : /^\d{4}-\d{2}-\d{2}$/.test(hs.value)
                ? 'date'
                : /^\d{4}-\d{2}-\d{2}[ T]/.test(hs.value)
                  ? 'datetime'
                  : 'time';
          const cmp = compareNowToDatetimeHelper(mode, hs.value, ctx.nowMs, tz);
          if (cmp === null) return false;
          return cond.relation === 'after' ? cmp >= 0 : cmp < 0;
        }
        return true;
      }
      return hs.kind === 'timer' && hs.status === cond.status;
    }
    case 'wait_timed_out':
      return ctx.waitTimedOut === true;
    case 'trigger':
      return ctx.triggerId != null && cond.ids.includes(ctx.triggerId);
  }
}

export function evaluateHouseConditions(
  conditions: readonly HouseAutomationCondition[],
  ctx: HouseConditionEvalContext,
): boolean {
  return conditions.every((c) => evaluateHouseCondition(c, ctx));
}
