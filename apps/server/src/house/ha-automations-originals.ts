/**
 * Home Assistant's own copies of brought-over automations, followed live: the pure part. What a `subscribe_entities`
 * event says about them (on or off, and which Home Assistant user, if any, made the change), what a fresh read would
 * write in the brought-over record, and what Whombat does when Home Assistant turns one back on while Whombat's copy
 * runs (docs/decisions/house-ha-automations.md, “Home Assistant turns one back on”).
 */

/** Whombat stops switching an original off again when it is back on this soon after Whombat did. */
export const SWITCH_BACK_GUARD_MS = 10 * 60_000;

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
  /** The Home Assistant user whose action made the change; null when nobody's did (a restart, another automation). */
  userId: string | null;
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
      if (on !== null) seen.push({ entityId, on, fresh: true, userId: contextIsChange ? ctx.userId : null });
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
      if (changed && on !== null) seen.push({ entityId, on, fresh: false, userId: ctx.userId });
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

/** Why Whombat switches an original off again by itself. */
export type SwitchBackWhy = 'restart' | 'itself';
/** Why an original runs beside Whombat's copy now. */
export type RunsTwiceWhy = 'person' | 'keeps_coming_back' | 'unreachable' | 'refused';

export type OriginalStep =
  /** The record already says so. */
  | { kind: 'none' }
  /** Only the record changes, as a fresh read would change it. */
  | { kind: 'record' }
  /** Home Assistant turned it back on by itself while Whombat's copy is on: Whombat switches it off there again. */
  | { kind: 'switch_off'; why: SwitchBackWhy }
  /** A person turned it on there, or it keeps coming back: both run now, and the owner hears so. */
  | { kind: 'runs_twice'; why: RunsTwiceWhy };

/**
 * What Whombat does when Home Assistant's original is seen on or off. Only turning on matters, and only while Whombat's
 * copy is on and the record knew the original off: a person's turn-on is theirs (both run), one by Home Assistant
 * itself is switched off again, unless Whombat switched it off less than `SWITCH_BACK_GUARD_MS` ago (it keeps coming
 * back, so Whombat stops).
 */
export function originalStep(
  row: OriginalRecord,
  seen: Pick<HaOriginalSeen, 'on' | 'fresh' | 'userId'>,
  nowMs: number,
  switchedBackAtMs: number | null,
): OriginalStep {
  const update = recordAfterSeen(row, seen.on, new Date(nowMs));
  if (!seen.on || !row.enabled || haOriginalOn(row)) return update ? { kind: 'record' } : { kind: 'none' };
  if (seen.userId !== null) return { kind: 'runs_twice', why: 'person' };
  if (switchedBackAtMs !== null && nowMs - switchedBackAtMs < SWITCH_BACK_GUARD_MS) {
    return { kind: 'runs_twice', why: 'keeps_coming_back' };
  }
  return { kind: 'switch_off', why: seen.fresh ? 'restart' : 'itself' };
}

/** The two kinds of notice: Whombat handled it, or both copies run now. Each goes out at most once a day. */
export type OriginalNoticeKind = 'switched_back' | 'runs_twice';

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
 * The notice's key: the message's own client id, so a second notice of the same kind about the same automation on the
 * same day is the first one again. At most 64 characters, as a message's client id is.
 */
export function noticeKey(kind: OriginalNoticeKind, whombatId: string, day: string): string {
  return `ha-back-on:${kind === 'switched_back' ? 'off' : 'twice'}:${day}:${whombatId}`.slice(0, 64);
}
