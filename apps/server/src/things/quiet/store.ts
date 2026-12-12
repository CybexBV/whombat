/**
 * The quiet rows, the checks not watched, the checks that start off and someone turned on, and the health pass's states
 * (quiet-notices.md QN-11…QN-15; QN-S01, QN-S02; watch-defaults.md): reads by owner (one read for a whole Home) or by
 * thing, and what a health pass writes back (rows that ended, passes without the line, the states). People's changes
 * are the commands in `commands.ts`; which checks start off, and whether a line is quiet by its rows alone, are
 * `defaults.ts`'s.
 */
import { FEEDBACK_THING_ID, GITHUB_THING_ID } from '@whombat/core';
import { and, asc, eq, gt, gte, inArray, isNull, like, lte, or, sql } from 'drizzle-orm';
import type { Database, Db, Tx } from '../../db/client';
import {
  type NoticeQuietRow,
  type NoticeStateRow,
  noticeQuiets,
  noticeStates,
  type QuietWindowRow,
  quietWindows,
  type ThingCauseRow,
  thingCauses,
  type WatchOffRow,
  type WatchOnRow,
  watchOffs,
  watchOns,
} from '../../db/schema/index';
import { dbWrite } from '../../db/writes';
import type { ApplyLine, ApplyResult, StateRow } from './apply';
import { CAUSE_FRESH_MS } from './windows';

/** One thing's quiet rows, offs, and the checks that start off someone turned on. */
export interface ThingQuiet {
  quiets: NoticeQuietRow[];
  offs: WatchOffRow[];
  ons: WatchOnRow[];
  /** Its quiet windows not ended early: `applyQuiet` asks which holds at its time. */
  windows?: QuietWindowRow[];
  /** What it is down because of, as the causes job last found it. */
  cause?: ThingCauseRow | null;
}

/** Windows not ended early and causes of some owners (and things): the reads every quiet read adds. */
async function holds(
  db: Db | Tx,
  owners: readonly string[],
  things?: readonly string[],
): Promise<[QuietWindowRow[], ThingCauseRow[]]> {
  return Promise.all([
    db
      .select()
      .from(quietWindows)
      .where(
        and(
          inArray(quietWindows.ownerId, [...owners]),
          isNull(quietWindows.endedAt),
          ...(things ? [inArray(quietWindows.thingId, [...things])] : []),
        ),
      ),
    db
      .select()
      .from(thingCauses)
      .where(
        and(
          inArray(thingCauses.ownerId, [...owners]),
          ...(things ? [inArray(thingCauses.thingId, [...things])] : []),
        ),
      ),
  ]);
}

export const NO_QUIET: ThingQuiet = { quiets: [], offs: [], ons: [] };

/** Every quiet row and off of some owners, by thing (one read for a Home, a desk glance, a Watch list). */
export interface QuietBook {
  of(thingId: string): ThingQuiet;
}

export async function quietBook(
  db: Db | Tx,
  owners: readonly (string | null | undefined)[],
): Promise<QuietBook> {
  const ids = [...new Set(owners.filter((o): o is string => !!o))];
  if (!ids.length) return { of: () => NO_QUIET };
  const [quiets, offs, ons, [windows, causes]] = await Promise.all([
    db.select().from(noticeQuiets).where(inArray(noticeQuiets.ownerId, ids)),
    db.select().from(watchOffs).where(inArray(watchOffs.ownerId, ids)),
    db.select().from(watchOns).where(inArray(watchOns.ownerId, ids)),
    holds(db, ids),
  ]);
  const by = new Map<string, ThingQuiet>();
  const at = (thing: string) => {
    const found = by.get(thing);
    if (found) return found;
    const made: ThingQuiet = { quiets: [], offs: [], ons: [] };
    by.set(thing, made);
    return made;
  };
  for (const q of quiets) at(q.thingId).quiets.push(q);
  for (const o of offs) at(o.thingId).offs.push(o);
  for (const o of ons) at(o.thingId).ons.push(o);
  addHolds(at, windows, causes);
  return { of: (thing) => by.get(thing) ?? NO_QUIET };
}

/** Puts each window and cause with its thing. */
function addHolds(
  at: (thing: string) => ThingQuiet,
  windows: readonly QuietWindowRow[],
  causes: readonly ThingCauseRow[],
): void {
  for (const w of windows) {
    const q = at(w.thingId);
    q.windows = [...(q.windows ?? []), w];
  }
  for (const c of causes) at(c.thingId).cause = c;
}

/** One thing's quiet rows, offs and ons (also inside a pipeline transaction: `thingQuiet(session.tx, …)`). */
export async function thingQuiet(db: Db | Tx, owner: string, thingId: string): Promise<ThingQuiet> {
  const [quiets, offs, ons, [windows, causes]] = await Promise.all([
    db
      .select()
      .from(noticeQuiets)
      .where(and(eq(noticeQuiets.ownerId, owner), eq(noticeQuiets.thingId, thingId))),
    db
      .select()
      .from(watchOffs)
      .where(and(eq(watchOffs.ownerId, owner), eq(watchOffs.thingId, thingId))),
    db
      .select()
      .from(watchOns)
      .where(and(eq(watchOns.ownerId, owner), eq(watchOns.thingId, thingId))),
    holds(db, [owner], [thingId]),
  ]);
  return { quiets, offs, ons, windows, cause: causes[0] ?? null };
}

export async function thingStates(db: Db | Tx, thingId: string): Promise<NoticeStateRow[]> {
  return db.select().from(noticeStates).where(eq(noticeStates.thingId, thingId));
}

/** Many things' quiet rows and line states, each thing with its owner (`passQuiet`). */
export interface PassQuiet {
  /** One thing's quiet rows, offs and ons, as `thingQuiet` reads them. */
  of(owner: string, thingId: string): ThingQuiet;
  /** One thing's line states, as `thingStates` reads them. */
  states(thingId: string): NoticeStateRow[];
}

/**
 * The quiet rows, offs, ons and line states of many things, one read of each table for them all (a health pass's
 * connections) instead of four per thing.
 */
export async function passQuiet(
  db: Db | Tx,
  things: readonly { owner: string; thingId: string }[],
): Promise<PassQuiet> {
  const owners = [...new Set(things.map((t) => t.owner))];
  const ids = [...new Set(things.map((t) => t.thingId))];
  if (!ids.length) return { of: () => NO_QUIET, states: () => [] };
  const [quiets, offs, ons, states, [windows, causes]] = await Promise.all([
    db
      .select()
      .from(noticeQuiets)
      .where(and(inArray(noticeQuiets.ownerId, owners), inArray(noticeQuiets.thingId, ids))),
    db
      .select()
      .from(watchOffs)
      .where(and(inArray(watchOffs.ownerId, owners), inArray(watchOffs.thingId, ids))),
    db
      .select()
      .from(watchOns)
      .where(and(inArray(watchOns.ownerId, owners), inArray(watchOns.thingId, ids))),
    db.select().from(noticeStates).where(inArray(noticeStates.thingId, ids)),
    holds(db, owners, ids),
  ]);
  const key = (owner: string, thingId: string) => `${owner}\u0000${thingId}`;
  const by = new Map<string, ThingQuiet>();
  const at = (owner: string, thingId: string) => {
    const k = key(owner, thingId);
    const found = by.get(k);
    if (found) return found;
    const made: ThingQuiet = { quiets: [], offs: [], ons: [] };
    by.set(k, made);
    return made;
  };
  for (const q of quiets) at(q.ownerId, q.thingId).quiets.push(q);
  for (const o of offs) at(o.ownerId, o.thingId).offs.push(o);
  for (const o of ons) at(o.ownerId, o.thingId).ons.push(o);
  for (const w of windows) {
    const q = at(w.ownerId, w.thingId);
    q.windows = [...(q.windows ?? []), w];
  }
  for (const c of causes) at(c.ownerId, c.thingId).cause = c;
  const stateBy = new Map<string, NoticeStateRow[]>();
  for (const st of states) {
    const list = stateBy.get(st.thingId);
    if (list) list.push(st);
    else stateBy.set(st.thingId, [st]);
  }
  return {
    of: (owner, thingId) => by.get(key(owner, thingId)) ?? { quiets: [], offs: [], ons: [] },
    states: (thingId) => stateBy.get(thingId) ?? [],
  };
}

const rowKey = (owner: string, thingId: string, r: { checkId: string; subject: string }) =>
  and(
    eq(noticeQuiets.ownerId, owner),
    eq(noticeQuiets.thingId, thingId),
    eq(noticeQuiets.checkId, r.checkId),
    eq(noticeQuiets.subject, r.subject),
  );

/** A quiet row as written (`clearPasses` starts at 0). */
export type QuietInsert = Omit<NoticeQuietRow, 'clearPasses'> & { clearPasses?: number };

/** Writes (or replaces) one quiet row, inside the caller's transaction (a command's `tx`). */
export async function putQuiet(tx: Tx, row: QuietInsert): Promise<NoticeQuietRow> {
  const values = { ...row, clearPasses: row.clearPasses ?? 0 };
  const [written] = await tx
    .insert(noticeQuiets)
    .values(values)
    .onConflictDoUpdate({
      target: [noticeQuiets.ownerId, noticeQuiets.thingId, noticeQuiets.checkId, noticeQuiets.subject],
      set: values,
    })
    .returning();
  return written as NoticeQuietRow;
}

/** Deletes one quiet row; returns it, or null when there was none. */
export async function dropQuiet(
  tx: Tx,
  key: { ownerId: string; thingId: string; checkId: string; subject: string },
): Promise<NoticeQuietRow | null> {
  const [gone] = await tx
    .delete(noticeQuiets)
    .where(rowKey(key.ownerId, key.thingId, key))
    .returning();
  return gone ?? null;
}

/** Writes an off (a check, or one item of it, not watched); false when it was off already. */
export async function putOff(tx: Tx, row: WatchOffRow): Promise<boolean> {
  const written = await tx.insert(watchOffs).values(row).onConflictDoNothing().returning();
  return written.length > 0;
}

/** Writes an on (a check that starts off, turned on); false when it was on already. */
export async function putOn(tx: Tx, row: WatchOnRow): Promise<boolean> {
  const written = await tx.insert(watchOns).values(row).onConflictDoNothing().returning();
  return written.length > 0;
}

/** Deletes an on; false when there was none. */
export async function dropOn(
  tx: Tx,
  key: { ownerId: string; thingId: string; checkId: string },
): Promise<boolean> {
  const gone = await tx
    .delete(watchOns)
    .where(
      and(
        eq(watchOns.ownerId, key.ownerId),
        eq(watchOns.thingId, key.thingId),
        eq(watchOns.checkId, key.checkId),
      ),
    )
    .returning();
  return gone.length > 0;
}

/** Deletes an off; false when there was none. */
export async function dropOff(
  tx: Tx,
  key: { ownerId: string; thingId: string; checkId: string; subject: string },
): Promise<boolean> {
  const gone = await tx
    .delete(watchOffs)
    .where(
      and(
        eq(watchOffs.ownerId, key.ownerId),
        eq(watchOffs.thingId, key.thingId),
        eq(watchOffs.checkId, key.checkId),
        eq(watchOffs.subject, key.subject),
      ),
    )
    .returning();
  return gone.length > 0;
}

/**
 * What a health pass learned (operational, like the glance; QN-17: an Ignore ending by itself isn't recorded): the
 * rows that end, the passes without their line, the states of the lines it saw and of those that went.
 */
export async function writePass(
  tx: Tx,
  owner: string,
  thingId: string,
  result: Pick<ApplyResult<ApplyLine, NoticeQuietRow>, 'lift' | 'cleared' | 'states' | 'gone'>,
): Promise<void> {
  for (const r of result.lift) await tx.delete(noticeQuiets).where(rowKey(owner, thingId, r));
  for (const r of result.cleared)
    await tx
      .update(noticeQuiets)
      .set({ clearPasses: r.clearPasses })
      .where(rowKey(owner, thingId, r));
  for (const s of result.gone)
    await tx
      .delete(noticeStates)
      .where(
        and(
          eq(noticeStates.thingId, thingId),
          eq(noticeStates.checkId, s.checkId),
          eq(noticeStates.subject, s.subject),
        ),
      );
  if (result.states.length)
    await tx
      .insert(noticeStates)
      .values(result.states.map((s: StateRow) => ({ ...s, thingId })))
      .onConflictDoUpdate({
        target: [noticeStates.thingId, noticeStates.checkId, noticeStates.subject],
        set: {
          lastSeen: sqlExcluded('last_seen'),
          seenPasses: sqlExcluded('seen_passes'),
          tone: sqlExcluded('tone'),
        },
      });
}

/**
 * Rows of connections and devices that are gone (removed, or gone with their account or burrow: the rows have no foreign
 * key, a thing id names several kinds of row). Servers are the servers' part's. GitHub and Website feedback have no
 * connection row: theirs stay while that Whombat is connected to GitHub or has a feedback site (the health states,
 * which have no owner, while any Whombat does). Whombat House is gone, so every row of a house (`house:…`) goes too.
 */
export async function pruneGoneThings(db: Database): Promise<void> {
  const gone = (table: string, owned = true) => {
    const mine = owned ? 'o.burrow_id = t.owner_id' : 'true';
    return sql.raw(`delete from ${table} t
      where ((t.thing_id like 'connection:%' or t.thing_id like 'device:%')
        and not exists (select 1 from catalog_connections c where c.id = split_part(t.thing_id, ':', 2))
        and not exists (select 1 from connections c where c.id = split_part(t.thing_id, ':', 2))
        and not (t.thing_id = '${GITHUB_THING_ID}'
          and exists (select 1 from github_connections o where ${mine}))
        and not (t.thing_id = '${FEEDBACK_THING_ID}'
          and exists (select 1 from feedback_integrations o where ${mine})))
        or t.thing_id like 'house:%'`);
  };
  // A sweep on the pool, outside the commit pipeline: it waits at the write barrier like every other write.
  await dbWrite(db, async (w) => {
    await w.execute(gone('notice_quiets'));
    await w.execute(gone('watch_offs'));
    await w.execute(gone('watch_ons'));
    await w.execute(gone('notice_states', false));
    await w.execute(gone('quiet_windows'));
    await w.execute(gone('thing_causes'));
  });
}

function sqlExcluded(column: string) {
  return sql.raw(`excluded.${column}`);
}

/** Reads one quiet row's stored subject name, or null when no matching quiet row exists. */
export async function noticeQuietSubjectName(
  db: Db | Tx,
  ownerId: string,
  thingId: string,
  checkId: string,
  subject: string,
): Promise<{ subjectName: string | null } | null> {
  const [row] = await db
    .select({ subjectName: noticeQuiets.subjectName })
    .from(noticeQuiets)
    .where(
      and(
        eq(noticeQuiets.ownerId, ownerId),
        eq(noticeQuiets.thingId, thingId),
        eq(noticeQuiets.checkId, checkId),
        eq(noticeQuiets.subject, subject),
      ),
    );
  return row ?? null;
}

/** Distinct thing ids starting with `prefix` kept across quiet rows, watch overrides, windows, causes or states. */
export async function quietThingIdsByPrefix(db: Db | Tx, ownerId: string, prefix: string): Promise<string[]> {
  const pattern = `${prefix}%`;
  const [q, o, n, w, c, s] = await Promise.all([
    db
      .selectDistinct({ thing: noticeQuiets.thingId })
      .from(noticeQuiets)
      .where(and(eq(noticeQuiets.ownerId, ownerId), like(noticeQuiets.thingId, pattern))),
    db
      .selectDistinct({ thing: watchOffs.thingId })
      .from(watchOffs)
      .where(and(eq(watchOffs.ownerId, ownerId), like(watchOffs.thingId, pattern))),
    db
      .selectDistinct({ thing: watchOns.thingId })
      .from(watchOns)
      .where(and(eq(watchOns.ownerId, ownerId), like(watchOns.thingId, pattern))),
    db
      .selectDistinct({ thing: quietWindows.thingId })
      .from(quietWindows)
      .where(and(eq(quietWindows.ownerId, ownerId), like(quietWindows.thingId, pattern))),
    db
      .selectDistinct({ thing: thingCauses.thingId })
      .from(thingCauses)
      .where(and(eq(thingCauses.ownerId, ownerId), like(thingCauses.thingId, pattern))),
    db
      .selectDistinct({ thing: noticeStates.thingId })
      .from(noticeStates)
      .where(like(noticeStates.thingId, pattern)),
  ]);
  return [...new Set([...q, ...o, ...n, ...w, ...c, ...s].map((r) => r.thing))];
}

/** Removes all quiet rows, watch overrides, windows, causes and notice states for a removed thing in `tx`. */
export async function forgetThingQuietData(tx: Tx, ownerId: string, thingId: string): Promise<void> {
  await tx
    .delete(noticeQuiets)
    .where(and(eq(noticeQuiets.ownerId, ownerId), eq(noticeQuiets.thingId, thingId)));
  await tx.delete(watchOffs).where(and(eq(watchOffs.ownerId, ownerId), eq(watchOffs.thingId, thingId)));
  await tx.delete(watchOns).where(and(eq(watchOns.ownerId, ownerId), eq(watchOns.thingId, thingId)));
  await tx
    .delete(quietWindows)
    .where(and(eq(quietWindows.ownerId, ownerId), eq(quietWindows.thingId, thingId)));
  await tx.delete(thingCauses).where(and(eq(thingCauses.ownerId, ownerId), eq(thingCauses.thingId, thingId)));
  await tx.delete(noticeStates).where(eq(noticeStates.thingId, thingId));
}

/** Clears confirmation states and stored cause rows when a check's target changes, inside `tx`. */
export async function resetThingWatchState(tx: Tx, ownerId: string, thingId: string): Promise<void> {
  await tx.delete(noticeStates).where(eq(noticeStates.thingId, thingId));
  await tx.delete(thingCauses).where(and(eq(thingCauses.ownerId, ownerId), eq(thingCauses.thingId, thingId)));
}

/** Removes quiet rows, watch overrides and notice states for `things` inside `tx`. */
export async function forgetWatchedThings(tx: Tx, ownerId: string, things: readonly string[]): Promise<void> {
  if (!things.length) return;
  const ids = [...things];
  await tx
    .delete(noticeQuiets)
    .where(and(eq(noticeQuiets.ownerId, ownerId), inArray(noticeQuiets.thingId, ids)));
  await tx.delete(watchOffs).where(and(eq(watchOffs.ownerId, ownerId), inArray(watchOffs.thingId, ids)));
  await tx.delete(watchOns).where(and(eq(watchOns.ownerId, ownerId), inArray(watchOns.thingId, ids)));
  await tx.delete(noticeStates).where(inArray(noticeStates.thingId, ids));
}

/** Clears a `'down'` cause row when a connection answered (even with an error), inside `tx`. */
export async function clearDownCause(tx: Tx, ownerId: string, thingId: string): Promise<void> {
  await tx
    .delete(thingCauses)
    .where(
      and(eq(thingCauses.ownerId, ownerId), eq(thingCauses.thingId, thingId), eq(thingCauses.kind, 'down')),
    );
}

/** Which of `thingIds` are held by a whole-thing quiet window or a fresh cause at `at` (from `since`). */
export async function heldThingIds(
  db: Db | Tx,
  ownerId: string,
  thingIds: readonly string[],
  at: Date,
  since = at,
): Promise<Set<string>> {
  const unique = [...new Set(thingIds)];
  if (!unique.length) return new Set();
  const [windows, causes] = await Promise.all([
    db
      .selectDistinct({ thingId: quietWindows.thingId })
      .from(quietWindows)
      .where(
        and(
          eq(quietWindows.ownerId, ownerId),
          inArray(quietWindows.thingId, unique),
          isNull(quietWindows.guestId),
          lte(quietWindows.startsAt, at),
          gt(quietWindows.endsAt, since),
          or(isNull(quietWindows.endedAt), gt(quietWindows.endedAt, since)),
        ),
      ),
    db
      .selectDistinct({ thingId: thingCauses.thingId })
      .from(thingCauses)
      .where(
        and(
          eq(thingCauses.ownerId, ownerId),
          inArray(thingCauses.thingId, unique),
          gte(thingCauses.checkedAt, new Date(at.getTime() - CAUSE_FRESH_MS)),
        ),
      ),
  ]);
  const out = new Set<string>();
  for (const w of windows) out.add(w.thingId);
  for (const c of causes) out.add(c.thingId);
  return out;
}

/** Whether `thingId` is held by a whole-thing quiet window or a fresh cause at `at` (from `since`). */
export async function isThingHeld(
  db: Db | Tx,
  ownerId: string,
  thingId: string,
  at: Date,
  since = at,
): Promise<boolean> {
  const [window] = await db
    .select({ id: quietWindows.id })
    .from(quietWindows)
    .where(
      and(
        eq(quietWindows.ownerId, ownerId),
        eq(quietWindows.thingId, thingId),
        isNull(quietWindows.guestId),
        lte(quietWindows.startsAt, at),
        gt(quietWindows.endsAt, since),
        or(isNull(quietWindows.endedAt), gt(quietWindows.endedAt, since)),
      ),
    )
    .limit(1);
  if (window) return true;
  const [cause] = await db
    .select({ id: thingCauses.thingId })
    .from(thingCauses)
    .where(
      and(
        eq(thingCauses.ownerId, ownerId),
        eq(thingCauses.thingId, thingId),
        gte(thingCauses.checkedAt, new Date(at.getTime() - CAUSE_FRESH_MS)),
      ),
    )
    .limit(1);
  return !!cause;
}

/** Active whole-thing quiet windows for `ownerId` at `now`, ordered by soonest end. */
export async function activeThingQuietWindows(db: Db | Tx, ownerId: string, now: Date) {
  return db
    .select()
    .from(quietWindows)
    .where(
      and(
        eq(quietWindows.ownerId, ownerId),
        isNull(quietWindows.guestId),
        isNull(quietWindows.endedAt),
        lte(quietWindows.startsAt, now),
        gt(quietWindows.endsAt, now),
      ),
    )
    .orderBy(asc(quietWindows.endsAt));
}

/** Last-seen timestamps for `(thingId, checkId)` notice state rows. */
export async function noticeStateLastSeen(
  db: Db | Tx,
  thingIds: readonly string[],
  checkIds: readonly string[],
): Promise<{ thing: string; checkId: string; lastSeen: Date }[]> {
  if (!thingIds.length || !checkIds.length) return [];
  return db
    .select({
      thing: noticeStates.thingId,
      checkId: noticeStates.checkId,
      lastSeen: noticeStates.lastSeen,
    })
    .from(noticeStates)
    .where(and(inArray(noticeStates.thingId, [...thingIds]), inArray(noticeStates.checkId, [...checkIds])));
}

/** Whole-thing quiet windows that started by `now` and ended no earlier than `now - lookbackMs`. */
export async function recentThingQuietWindows(
  db: Db | Tx,
  ownerId: string,
  thingIds: readonly string[],
  now: Date,
  lookbackMs: number,
) {
  if (!thingIds.length) return [];
  return db
    .select({
      thing: quietWindows.thingId,
      startsAt: quietWindows.startsAt,
      endsAt: quietWindows.endsAt,
      endedAt: quietWindows.endedAt,
    })
    .from(quietWindows)
    .where(
      and(
        eq(quietWindows.ownerId, ownerId),
        inArray(quietWindows.thingId, [...thingIds]),
        isNull(quietWindows.guestId),
        lte(quietWindows.startsAt, now),
        gte(quietWindows.endsAt, new Date(now.getTime() - lookbackMs)),
      ),
    );
}

/** Things among `thingIds` with a fresh stored cause at `now`. */
export async function freshThingCauses(
  db: Db | Tx,
  ownerId: string,
  thingIds: readonly string[],
  now: Date,
): Promise<{ thing: string }[]> {
  if (!thingIds.length) return [];
  return db
    .select({ thing: thingCauses.thingId })
    .from(thingCauses)
    .where(
      and(
        eq(thingCauses.ownerId, ownerId),
        inArray(thingCauses.thingId, [...thingIds]),
        gte(thingCauses.checkedAt, new Date(now.getTime() - CAUSE_FRESH_MS)),
      ),
    );
}
