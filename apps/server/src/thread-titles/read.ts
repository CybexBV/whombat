/** Reading threads' titles (docs/decisions/thread-titles.md). */
import type { ThreadTitle } from '@whombat/core';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { threadTitles } from '../db/schema/index';

/** The titles these threads have (by first message); a thread without one is left out. */
export async function threadTitlesOf(
  db: Db | Tx,
  rootIds: readonly string[],
): Promise<Map<string, ThreadTitle>> {
  if (!rootIds.length) return new Map();
  const rows = await db
    .select({ rootId: threadTitles.rootId, title: threadTitles.title, by: threadTitles.titleBy })
    .from(threadTitles)
    .where(and(inArray(threadTitles.rootId, [...rootIds]), isNotNull(threadTitles.title)));
  return new Map(
    rows.flatMap((r) => (r.title && r.by ? [[r.rootId, { text: r.title, by: r.by }] as const] : [])),
  );
}

/** A thread's title row as a refresh reads it after its turn: the title and where the turn stands. */
export async function titleStateOf(db: Db, rootId: string) {
  const [row] = await db
    .select({ title: threadTitles.title, state: threadTitles.state })
    .from(threadTitles)
    .where(eq(threadTitles.rootId, rootId));
  return row ?? null;
}
