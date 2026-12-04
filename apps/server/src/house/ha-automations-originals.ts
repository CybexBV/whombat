/**
 * Home Assistant's own copies of brought-over automations, followed live: the pure part. What a `subscribe_entities`
 * event says about them (on or off, and which Home Assistant user, if any, made the change), what Home Assistant's
 * logbook adds when the event can't tell, what a fresh read would write in the brought-over record, and what Whombat
 * does when Home Assistant turns one back on while Whombat's copy runs (docs/decisions/house-ha-automations.md, “Home
 * Assistant turns one back on”).
 */

/** Whombat stops switching an original off again when a live change brings it back this soon after Whombat did. */
export const SWITCH_BACK_GUARD_MS = 10 * 60_000;

/** How far around a change the logbook is read for the entry that made it. */
export const LOGBOOK_CHANGE_PAD_MS = 5_000;

/**
 * Home Assistant gives its automations their state while it starts, before it says it started: a start this long
 * before or after an original's change made that change.
 */
export const START_BEFORE_MS = 2 * 60_000;
export const START_AFTER_MS = 10 * 60_000;

/** What the follower keeps of one original: its state and the Home Assistant context of its last update. */
export interface HaOriginalLive {
  state: string;
  contextId: string | null;
  userId: string | null;
  parentId: string | null;
}

/** One original seen on or off. */
export interface HaOriginalSeen {
  entityId: string;
  on: boolean;
  /**
   * A fresh look: the subscription's first states (after every connect, so also after a Home Assistant restart) or the
   * entity coming back (a reload of Home Assistant's automations).
   */
  fresh: boolean;
  /**
   * The Home Assistant user whose action made the change; null when nobody's did (a restart, another automation) or
   * when that isn't known.
   */
  userId: string | null;
  /**
   * Whether the context says who made the change. On a fresh look it belongs to the last update, which is a later run
   * of the automation when it ran since it was turned on: then it says nothing about who turned it on.
   */
  userKnown: boolean;
  /** When it changed, on Home Assistant's clock (its `last_changed`, ms), when the event says. */
  changedAtMs: number | null;
}

type RawContext = { id: string | null; userId: string | null; parentId: string | null };

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Home Assistant's compressed context: a bare id when it has no user and no parent, else `{ id, user_id, parent_id }`. */
function fullContext(c: unknown): RawContext {
  if (typeof c === 'string') return { id: c, userId: null, parentId: null };
  if (!c || typeof c !== 'object') return { id: null, userId: null, parentId: null };
  const rec = c as Record<string, unknown>;
  return { id: str(rec.id), userId: str(rec.user_id), parentId: str(rec.parent_id) };
}

/**
 * A context in a change carries only what differs from the previous one: a bare id when only the id did, else the keys
 * that changed (`user_id: null` when the new context has no user).
 */
function mergedContext(prev: RawContext, c: unknown): RawContext {
  if (typeof c === 'string') return { ...prev, id: c };
  if (!c || typeof c !== 'object') return prev;
  const rec = c as Record<string, unknown>;
  return {
    id: 'id' in rec ? str(rec.id) : prev.id,
    userId: 'user_id' in rec ? str(rec.user_id) : prev.userId,
    parentId: 'parent_id' in rec ? str(rec.parent_id) : prev.parentId,
  };
}

const onOff = (state: string): boolean | null => (state === 'on' ? true : state === 'off' ? false : null);

/**
 * Applies one `subscribe_entities` event (`a` added with full states, `c` changes, `r` removed) to what the follower
 * keeps, and returns every original seen on or off: all of them on a fresh look, and on a change only those whose
 * state changed. Unavailable or unknown states are kept but not returned.
 */
export function applyHaOriginalsEvent(states: Map<string, HaOriginalLive>, event: unknown): HaOriginalSeen[] {
  const e = (event ?? {}) as Record<string, unknown>;
  const seen: HaOriginalSeen[] = [];

  if (e.a && typeof e.a === 'object') {
    for (const [entityId, raw] of Object.entries(e.a as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const state = typeof r.s === 'string' ? r.s : 'unknown';
      const lc = typeof r.lc === 'number' ? r.lc : null;
      const lu = typeof r.lu === 'number' ? r.lu : null;
      const ctx = fullContext(r.c);
      // Home Assistant leaves `lu` out when the last update was the change of state itself.
      const contextIsChange = lu === null || lc === null || Math.abs(lu - lc) <= 0.001;
      states.set(entityId, { state, contextId: ctx.id, userId: ctx.userId, parentId: ctx.parentId });
      const on = onOff(state);
      // A context of a later update (the automation ran since) says nothing about who turned it on.
      if (on !== null)
        seen.push({
          entityId,
          on,
          fresh: true,
          userId: contextIsChange ? ctx.userId : null,
          userKnown: contextIsChange,
          changedAtMs: lc !== null ? Math.round(lc * 1000) : null,
        });
    }
  }

  if (e.c && typeof e.c === 'object') {
    for (const [entityId, raw] of Object.entries(e.c as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue;
      const plus = (raw as Record<string, unknown>)['+'];
      if (!plus || typeof plus !== 'object') continue;
      const p = plus as Record<string, unknown>;
      const prev = states.get(entityId);
      const prevCtx: RawContext = prev
        ? { id: prev.contextId, userId: prev.userId, parentId: prev.parentId }
        : { id: null, userId: null, parentId: null };
      const ctx = 'c' in p ? mergedContext(prevCtx, p.c) : prevCtx;
      const state = typeof p.s === 'string' ? p.s : (prev?.state ?? 'unknown');
      const changed = typeof p.s === 'string' && p.s !== prev?.state;
      states.set(entityId, { state, contextId: ctx.id, userId: ctx.userId, parentId: ctx.parentId });
      const on = onOff(state);
      const lc = typeof p.lc === 'number' ? Math.round(p.lc * 1000) : null;
      if (changed && on !== null)
        seen.push({ entityId, on, fresh: false, userId: ctx.userId, userKnown: true, changedAtMs: lc });
    }
  }

  if (Array.isArray(e.r)) {
    for (const entityId of e.r) if (typeof entityId === 'string') states.delete(entityId);
  }

  return seen;
}

/** What the brought-over record says about one automation, as far as its original goes. */
export interface OriginalRecord {
  /** Whombat's copy is on. */
  enabled: boolean;
  haEnabledLastSeen: boolean;
  haSwitchedOffAt: Date | null;
  bothOnSince: Date | null;
}

export interface OriginalRecordUpdate {
  haEnabledLastSeen: boolean;
  haSwitchedOffAt: Date | null;
  bothOnSince: Date | null;
}

/**
 * The record after Home Assistant's original was seen on or off, as a fresh read leaves it: on clears the switched-off
 * mark and starts the both-on time while Whombat's copy is on; off ends it. Null when nothing changes.
 */
export function recordAfterSeen(row: OriginalRecord, on: boolean, now: Date): OriginalRecordUpdate | null {
  const haSwitchedOffAt = on ? null : row.haSwitchedOffAt;
  const bothOnSince = row.enabled && on ? (row.bothOnSince ?? now) : null;
  if (
    on === row.haEnabledLastSeen &&
    haSwitchedOffAt === row.haSwitchedOffAt &&
    (bothOnSince?.getTime() ?? null) === (row.bothOnSince?.getTime() ?? null)
  ) {
    return null;
  }
  return { haEnabledLastSeen: on, haSwitchedOffAt, bothOnSince };
}

/** Whether the record knows Home Assistant's original to be on. */
export function haOriginalOn(row: OriginalRecord): boolean {
  return row.haEnabledLastSeen && row.haSwitchedOffAt === null;
}

/**
 * Whether seeing it matters beyond the record: Home Assistant's original is on again while Whombat's copy runs and the
 * record knew it off. Only then does who turned it on decide anything.
 */
export function originalBackOn(row: OriginalRecord, seen: Pick<HaOriginalSeen, 'on'>): boolean {
  return seen.on && row.enabled && !haOriginalOn(row);
}

/** Who turned an original on: a person, nobody (Home Assistant itself, another automation), or nobody can tell. */
export type TurnedOnBy = 'person' | 'nobody' | 'unknown';

/** Why Whombat switches an original off again by itself: Home Assistant started, or anything else it did. */
export type SwitchBackWhy = 'restart' | 'itself';
/** Why an original runs beside Whombat's copy now. */
export type RunsTwiceWhy = 'person' | 'keeps_coming_back' | 'unreachable' | 'refused' | 'unknown';

export type OriginalStep =
  /** The record already says so. */
  | { kind: 'none' }
  /** Only the record changes, as a fresh read would change it. */
  | { kind: 'record' }
  /** Home Assistant turned it back on by itself while Whombat's copy is on: Whombat switches it off there again. */
  | { kind: 'switch_off'; why: SwitchBackWhy }
  /** A person turned it on there, nobody can tell who did, or it keeps coming back: both run, and the owner hears. */
  | { kind: 'runs_twice'; why: RunsTwiceWhy };

/** What decides an original seen on: who turned it on; and, for the words only, whether Home Assistant had just started. */
export interface OriginalSeenFacts {
  on: boolean;
  fresh: boolean;
  by: TurnedOnBy;
  /**
   * The state came with Home Assistant's start: the logbook has no line for the change and says it started then. Only
   * the words use it (“after a restart”); it never decides who turned it on.
   */
  started: boolean;
}

/**
 * What Whombat does when Home Assistant's original is seen on or off. Only turning on matters, and only while Whombat's
 * copy is on and the record knew the original off (`originalBackOn`): a person's turn-on is theirs and one nobody can
 * place is left alone too (both run); one by Home Assistant itself is switched off again. A live change that brings it
 * back less than `SWITCH_BACK_GUARD_MS` after Whombat switched it off keeps coming back, so Whombat stops; a fresh look
 * after a (re)connect never counts as that, since it is one call per connect.
 */
export function originalStep(
  row: OriginalRecord,
  seen: OriginalSeenFacts,
  nowMs: number,
  switchedBackAtMs: number | null,
): OriginalStep {
  const update = recordAfterSeen(row, seen.on, new Date(nowMs));
  if (!originalBackOn(row, seen)) return update ? { kind: 'record' } : { kind: 'none' };
  if (seen.by === 'person') return { kind: 'runs_twice', why: 'person' };
  if (seen.by === 'unknown') return { kind: 'runs_twice', why: 'unknown' };
  if (!seen.fresh && switchedBackAtMs !== null && nowMs - switchedBackAtMs < SWITCH_BACK_GUARD_MS) {
    return { kind: 'runs_twice', why: 'keeps_coming_back' };
  }
  return { kind: 'switch_off', why: seen.fresh && seen.started ? 'restart' : 'itself' };
}

/* Home Assistant's logbook (`logbook/get_events`) ---------------------------------------------------------------- */

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
const whenMs = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1000) : null;

/** When Home Assistant started, by its logbook's “Home Assistant started” lines (ms, its own clock). */
export function haStartsIn(lines: readonly unknown[]): number[] {
  const out: number[] = [];
  for (const raw of lines) {
    const line = rec(raw);
    if (line.entity_id !== undefined && line.entity_id !== null) continue;
    if (line.domain !== 'homeassistant' || line.message !== 'started') continue;
    const at = whenMs(line.when);
    if (at !== null) out.push(at);
  }
  return out;
}

/** Whether Home Assistant started around a change it made at `changedAtMs` (its automations get their state first). */
export function startedAround(starts: readonly number[], changedAtMs: number | null): boolean {
  if (changedAtMs === null) return false;
  return starts.some((at) => at >= changedAtMs - START_BEFORE_MS && at <= changedAtMs + START_AFTER_MS);
}

/** What the logbook says about one change: who made it, that it has no line for it, or nothing (not read). */
export type InLogbook = 'person' | 'nobody' | 'no_line' | null;

/**
 * Who turned `entityId` on at `changedAtMs`, by the logbook's line for that change: its `context_user_id` is a person,
 * a line without one is nobody's. `no_line` when the logbook has none: Home Assistant leaves out a state an entity gets
 * as it starts or is reloaded. Null when the lines weren't read, or the change's time isn't known.
 */
export function turnedOnByInLogbook(
  lines: readonly unknown[] | null,
  entityId: string,
  changedAtMs: number | null,
): InLogbook {
  if (lines === null || changedAtMs === null) return null;
  let found: InLogbook = 'no_line';
  for (const raw of lines) {
    const line = rec(raw);
    if (typeof line.entity_id !== 'string' || line.entity_id.toLowerCase() !== entityId.toLowerCase())
      continue;
    if (line.state !== 'on') continue;
    const at = whenMs(line.when);
    if (at === null || Math.abs(at - changedAtMs) > LOGBOOK_CHANGE_PAD_MS) continue;
    if (typeof line.context_user_id === 'string' && line.context_user_id) return 'person';
    found = 'nobody';
  }
  return found;
}

/**
 * Who turned an original on, judged by the change itself; Home Assistant's start decides nothing. A user in the change's
 * own context is a person, and a live change without one is nobody's. On a fresh look the change happened while Whombat
 * wasn't watching, so the logbook's line for it decides: its user, or nobody. With no line, the state came as Home
 * Assistant started or reloaded, which turns an automation on only with `initial_state: true` (`turnsBackOn`); any other
 * was on before, so someone turned it on. Anything unclear (the logbook unread) stays unknown, never “by itself”.
 */
export function turnedOnBy(
  seen: Pick<HaOriginalSeen, 'fresh' | 'userId' | 'userKnown'>,
  inLogbook: InLogbook,
  turnsBackOn: boolean,
): TurnedOnBy {
  if (seen.userKnown && seen.userId !== null) return 'person';
  if (!seen.fresh) return 'nobody';
  if (inLogbook === 'person' || inLogbook === 'nobody') return inLogbook;
  if (inLogbook === 'no_line') return turnsBackOn ? 'nobody' : 'unknown';
  return 'unknown';
}

/* What the owner is told ---------------------------------------------------------------------------------------- */

/**
 * The three things the owner can be told: Whombat switched them off again, both copies run now, or nothing runs them
 * (Whombat's copy was turned off just as Whombat switched Home Assistant's off). Each automation is named at most once a
 * day in each.
 */
export type OriginalNoticeKind = 'switched_back' | 'runs_twice' | 'nothing_runs';

/** The day a notice belongs to, in the box's time zone (`YYYY-MM-DD`). */
export function noticeDay(at: Date, timeZone: string | null): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone ?? 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * Which of a check's automations a notice names: those not named in a notice of the same kind about the same source
 * today. `told` holds `kind:whombatId` for today's.
 */
export function stillToTell<T extends { whombatId: string }>(
  kind: OriginalNoticeKind,
  items: readonly T[],
  told: ReadonlySet<string>,
): T[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const key = `${kind}:${i.whombatId}`;
    if (told.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** How many names a notice spells out; the rest are “and 13 more”. */
export const NOTICE_NAMES_MAX = 5;

/** The names a notice spells out, and how many more it only counts. */
export function namesToShow(names: readonly string[]): { shown: string[]; more: number } {
  if (names.length <= NOTICE_NAMES_MAX) return { shown: [...names], more: 0 };
  return { shown: names.slice(0, NOTICE_NAMES_MAX), more: names.length - NOTICE_NAMES_MAX };
}
