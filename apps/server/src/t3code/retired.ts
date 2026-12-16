/**
 * Watches of T3 Code threads that work Whombat no longer has started: a council's members, a checklist's tasks, threads
 * handed over in the Projects place, threads of a project chat. The update that removed that work deleted them, and
 * every start of this release deletes what a box rolled back to the release before made meanwhile
 * (`db/retired-work.ts`); until then a wake only they asked for never runs.
 */
import { sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { retiredWatch } from '../db/retired-work';

const w = sql.raw('w');

/**
 * A condition for a read of `t3_watches` under its own name: the watch is no retired work's. What a turn reads of its
 * watches leaves the others out with it, so a wake that came before the start's clean-up and that a kept watch also
 * asked for tells the agent nothing of a council's or a checklist's thread.
 */
export const keptWatch = sql`not ${retiredWatch(sql.raw('t3_watches'))}`;

/**
 * Whether the watches that asked for these `t3_thread` turns (a wake, and the turns it carried on as) are all retired
 * work's; null when none is left.
 */
export async function watchesOnlyRetired(
  db: Db | Tx,
  dispatchIds: readonly string[],
): Promise<boolean | null> {
  if (!dispatchIds.length) return null;
  const ids = sql.join(
    dispatchIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = await db.execute<{ retired: boolean }>(sql`
    select ${retiredWatch(w)} as retired from t3_watches w where w.dispatch_id in (${ids})`);
  const list = [...rows];
  return list.length ? list.every((r) => r.retired) : null;
}
