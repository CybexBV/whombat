/**
 * A charging station's sessions, made from what the health pass reads every 5 minutes (docs/decisions/victron.md
 * VIC-20). The station says only its last session: the energy and charging time it counts, which start again from 0 when
 * a car is plugged in, and whether a car is connected. A session goes on while those counters only rise; it ends at the
 * first read with the car gone; counters that went back, or that changed after the car left, are a new one. A car
 * plugged in and out between two reads is missed, and a start is “about”: the first read less the charging time, which
 * stops while charging pauses.
 */
import { VICTRON_EVCS_DISCONNECTED_CODE } from '@whombat/core/devices/victron';
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows, catalogConnections, type EvcsSessionRow, evcsSessions } from '../db/schema/index';

/** What a read says of the session. */
export interface SessionSeen {
  status: number;
  /** s. */
  sessionTime: number;
  /** kWh. */
  sessionEnergy: number;
}

export type StoredSession = Omit<EvcsSessionRow, 'connectionId'>;

export type SessionStep =
  | { kind: 'none' }
  | { kind: 'update'; startedAt: Date; set: Partial<Omit<StoredSession, 'startedAt'>> }
  | { kind: 'insert'; row: StoredSession; closeLast?: Date };

/** The station's status with no car. */
const DISCONNECTED = VICTRON_EVCS_DISCONNECTED_CODE;
/** The station says energy in 0.01 kWh. */
const KWH_EPSILON = 0.005;
/** How long sessions are kept: a year of months and a little. */
export const SESSIONS_KEEP_MS = 400 * 86_400_000;

/** What this read does to the sessions kept, given the newest one (pure). */
export function sessionStep(last: StoredSession | null, r: SessionSeen, at: Date): SessionStep {
  const connected = r.status !== DISCONNECTED;
  const energy = Math.max(0, Math.round(r.sessionEnergy * 100) / 100);
  const time = Math.max(0, Math.round(r.sessionTime));
  if (energy <= 0 && time <= 0)
    // Nothing counted yet: a car just plugged in, or none since the station started. The one before ends with the car.
    return last && !last.endedAt && !connected
      ? { kind: 'update', startedAt: last.startedAt, set: { endedAt: at } }
      : { kind: 'none' };
  if (last) {
    if (last.endedAt) {
      // The station keeps showing a session after the car left.
      if (Math.abs(energy - last.energyKwh) < KWH_EPSILON && time === last.chargingS) return { kind: 'none' };
    } else if (energy >= last.energyKwh - KWH_EPSILON && time >= last.chargingS) {
      return {
        kind: 'update',
        startedAt: last.startedAt,
        set: { seenAt: at, energyKwh: energy, chargingS: time, ...(connected ? {} : { endedAt: at }) },
      };
    }
  }
  // A new one starts after the last read that saw the one before.
  const after = last ? last.seenAt.getTime() + 1000 : Number.NEGATIVE_INFINITY;
  const startedAt = new Date(Math.min(at.getTime(), Math.max(at.getTime() - time * 1000, after)));
  return {
    kind: 'insert',
    row: { startedAt, seenAt: at, endedAt: connected ? null : at, energyKwh: energy, chargingS: time },
    ...(last && !last.endedAt ? { closeLast: last.seenAt } : {}),
  };
}

/** Keeps what this read says of the station's session (inside the health pass's transaction). */
export async function keepEvcsSession(tx: Tx, connectionId: string, r: SessionSeen, at: Date): Promise<void> {
  const [last] = await tx
    .select()
    .from(evcsSessions)
    .where(eq(evcsSessions.connectionId, connectionId))
    .orderBy(desc(evcsSessions.startedAt))
    .limit(1);
  const step = sessionStep(last ?? null, r, at);
  if (step.kind === 'none') return;
  if (step.kind === 'update') {
    await tx
      .update(evcsSessions)
      .set(step.set)
      .where(and(eq(evcsSessions.connectionId, connectionId), eq(evcsSessions.startedAt, step.startedAt)));
    return;
  }
  if (last && step.closeLast)
    await tx
      .update(evcsSessions)
      .set({ endedAt: step.closeLast })
      .where(and(eq(evcsSessions.connectionId, connectionId), eq(evcsSessions.startedAt, last.startedAt)));
  await tx
    .insert(evcsSessions)
    .values({ connectionId, ...step.row })
    .onConflictDoNothing();
  await tx
    .delete(evcsSessions)
    .where(
      and(
        eq(evcsSessions.connectionId, connectionId),
        lt(evcsSessions.startedAt, new Date(at.getTime() - SESSIONS_KEEP_MS)),
      ),
    );
}

/** The sessions that started since `since`, newest first. */
export async function readEvcsSessions(db: Db, connectionId: string, since: Date): Promise<StoredSession[]> {
  return db
    .select({
      startedAt: evcsSessions.startedAt,
      seenAt: evcsSessions.seenAt,
      endedAt: evcsSessions.endedAt,
      energyKwh: evcsSessions.energyKwh,
      chargingS: evcsSessions.chargingS,
    })
    .from(evcsSessions)
    .where(and(eq(evcsSessions.connectionId, connectionId), gte(evcsSessions.startedAt, since)))
    .orderBy(desc(evcsSessions.startedAt))
    .limit(1000);
}

/** The time zone of the burrow a connection is in, for its months (UTC when it can't be told). */
export async function connectionZone(db: Db, connectionId: string): Promise<string> {
  const [b] = await db
    .select({ timeZone: burrows.timeZone })
    .from(catalogConnections)
    .innerJoin(burrows, eq(burrows.id, catalogConnections.burrowId))
    .where(eq(catalogConnections.id, connectionId));
  return b?.timeZone ?? 'UTC';
}

/** The calendar month a moment falls in, in the burrow's zone (`2026-12`). */
const monthKey = (at: Date, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).format(at).slice(0, 7);

export interface SessionMonth {
  /** `2026-12`. */
  key: string;
  /** The month's first day, at noon UTC (a chart's timestamp). */
  at: Date;
  /** “Dec”. */
  label: string;
  kwh: number;
  sessions: number;
}

/** The last `n` months, this one last, with the energy and number of sessions that started in each. */
export function sessionMonths(
  sessions: readonly Pick<StoredSession, 'startedAt' | 'energyKwh'>[],
  now: Date,
  timeZone: string,
  n = 12,
): SessionMonth[] {
  const [year = 1970, month = 1] = monthKey(now, timeZone).split('-').map(Number);
  const months: SessionMonth[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const at = new Date(Date.UTC(year, month - 1 - i, 1, 12));
    const key = `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}`;
    const label = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(at);
    months.push({ key, at, label, kwh: 0, sessions: 0 });
  }
  const byKey = new Map(months.map((m) => [m.key, m]));
  for (const s of sessions) {
    const m = byKey.get(monthKey(s.startedAt, timeZone));
    if (!m) continue;
    m.kwh += s.energyKwh;
    m.sessions += 1;
  }
  for (const m of months) m.kwh = Math.round(m.kwh * 100) / 100;
  return months;
}
