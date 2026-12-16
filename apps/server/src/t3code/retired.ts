/**
 * Watches of T3 Code threads that work Whombat no longer has started: a council's members, a checklist's tasks,
 * threads handed over in the Projects place, threads of a project chat. The update that removed that work deleted them
 * once, but a box rolled back to the release before makes new ones while it runs it, so this release forgets them
 * again by itself whenever its watcher starts, and never runs a wake that only they asked for.
 *
 * The columns that marked them are leftovers this release reads nowhere else, and a later release drops them. So they
 * are read here only as keys of the whole row (`to_jsonb`), which a dropped column simply leaves out: nothing here
 * breaks when they are gone, and then no such watch is left to find.
 */
import { type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';

/** Whether the watch row `w` (`t3_watches` under that name) came from retired work. */
const retiredWatch = (w: SQL) => sql`(
  (to_jsonb(${w}) ->> 'council_id') is not null
  or (to_jsonb(${w}) ->> 'delegation_task_id') is not null
  or (to_jsonb(${w}) ->> 'handed') = 'true'
  or exists (select 1 from conversations c where c.id = ${w}.conversation_id and c.task_key like 'code-project:%'))`;

const w = sql.raw('w');

/**
 * Cancels the agent's queued wakes that only retired watches asked for, then forgets those watches. Small and
 * idempotent: with nothing left over it changes nothing. Run when the watcher starts, before anyone has the turns open.
 */
export async function forgetRetiredWatches(services: Pick<Services, 'db'>): Promise<void> {
  const { db } = services;
  await dbWrite(db, (x) =>
    x.execute(sql`
      update dispatches d
         set state = 'cancelled', cancel_reason = 'cancelled', error = 'retired', finished_at = now()
       where d.state = 'queued' and d.trigger = 't3_thread'
         and exists (select 1 from t3_watches w where w.dispatch_id = d.id)
         and not exists (select 1 from t3_watches w where w.dispatch_id = d.id and not ${retiredWatch(w)})`),
  );
  await dbWrite(db, (x) => x.execute(sql`delete from t3_watches w where ${retiredWatch(w)}`));
}

/** Whether a `t3_thread` wake was asked for only by watches of retired work (it then has nothing to tell). */
export async function wakesOnlyRetiredWork(db: Db | Tx, dispatchId: string): Promise<boolean> {
  const rows = await db.execute<{ retired: boolean }>(sql`
    select ${retiredWatch(w)} as retired from t3_watches w where w.dispatch_id = ${dispatchId}`);
  const list = [...rows];
  return list.length > 0 && list.every((r) => r.retired);
}
