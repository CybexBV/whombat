/**
 * What the update that removed Projects, Whombat's council and checklists ended once (migration
 * `0141_retire_projects`), ended again whenever this release starts: a box rolled back to the release before makes new
 * such work while it runs it, and after it updates again none of that may run or show. Data only, like the migration,
 * and next to it, since it reads the tables of parts whose code is gone (`projects`). Small and idempotent: with nothing
 * left over it changes nothing.
 *
 * The columns that marked such watches are leftovers this release reads nowhere else, and a later release drops them.
 * So they are read only as keys of the whole row (`to_jsonb`), which a dropped column simply leaves out: nothing here
 * breaks when they are gone, and then no such watch is left to find.
 */
import { type SQL, sql } from 'drizzle-orm';
import type { Services } from '../services';
import { type BackfillBatch, retiredCardSearch } from './backfills';
import { dbWrite } from './writes';

/**
 * Whether the watch row `w` (`t3_watches` under that name) came from retired work: a council's member, a checklist's
 * task, a thread handed over in the Projects place, a thread of a project's chat. Always true or false, never null: a
 * null would read as “maybe” and turn a `not` around it into null too, which would end a kept watch's wake.
 */
export const retiredWatch = (w: SQL) => sql`(
  (to_jsonb(${w}) ->> 'council_id') is not null
  or (to_jsonb(${w}) ->> 'delegation_task_id') is not null
  or coalesce((to_jsonb(${w}) ->> 'handed') = 'true', false)
  or exists (select 1 from conversations c where c.id = ${w}.conversation_id and c.task_key like 'code-project:%'))`;

/** The aliases the statements below give `t3_watches`. */
const watchRow = sql.raw('w');
const keptRow = sql.raw('k');

/** How far back a chain of retries is followed to the turn that was asked for. */
export const RETRIES_MAX = 20;

/**
 * Whether the turn `d` (`dispatches` under that name), or the turn its Try again or its carrying on after a usage limit
 * goes back to, only told of retired work: the watches that asked for any turn of that chain are all retired ones, or,
 * with none left, the chain began as a wake and a turn of it was marked as retired work's when they went. The mark
 * counts only there, where it is written: another turn's error may read the same.
 */
const retiredChain = sql`exists (
  with recursive chain (id, retry_of_id, trigger, error, depth) as (
    select d.id, d.retry_of_id, d.trigger, d.error, 0
    union all
    select p.id, p.retry_of_id, p.trigger, p.error, chain.depth + 1
    from dispatches p join chain on p.id = chain.retry_of_id
    where chain.depth < ${RETRIES_MAX}
  )
  select 1 where case
    when exists (select 1 from t3_watches w join chain on w.dispatch_id = chain.id)
      then not exists (select 1 from t3_watches w join chain on w.dispatch_id = chain.id where not ${retiredWatch(watchRow)})
    else (select chain.trigger from chain order by chain.depth desc limit 1) = 't3_thread'
      and exists (select 1 from chain where chain.error = 'retired')
  end)`;

/**
 * Ends what retired work left, in one transaction:
 * - a failed turn only retired watches asked for is marked (`error` `retired`), so once its watches are gone a Try
 *   again still knows it as retired work's (`runtime/retired.ts`);
 * - turns queued, claimed or running for retired work only end, Try agains and carried-on turns of such a turn
 *   included, with their lease, so the next turn there may start;
 * - the watches of retired work go;
 * - a project's roadmap shows as a closed plan: its open steps are cancelled.
 */
export async function endRetiredWork(services: Pick<Services, 'db'>): Promise<void> {
  await dbWrite(services.db, (w) =>
    w.transaction(async (tx) => {
      await tx.execute(sql`
        update dispatches d set error = 'retired'
         where d.id in (select w.dispatch_id from t3_watches w where ${retiredWatch(watchRow)})
           and d.state = 'failed' and d.error is distinct from 'retired'
           and not exists (select 1 from t3_watches k where k.dispatch_id = d.id and not ${retiredWatch(keptRow)})`);
      await tx.execute(sql`
        update dispatches d
           set state = 'cancelled', cancel_reason = 'cancelled', error = 'retired', finished_at = now(),
               lease_expires_at = null
         where d.state in ('queued', 'claimed', 'running') and ${retiredChain}`);
      await tx.execute(sql`delete from t3_watches w where ${retiredWatch(watchRow)}`);
      // A later release drops the projects' table: then no roadmap is left to close.
      const [projects] = await tx.execute<{ there: boolean }>(
        sql`select to_regclass('projects') is not null as there`,
      );
      if (!projects?.there) return;
      await tx.execute(sql`
        update plans p
           set steps = (
                 select coalesce(jsonb_agg(
                   case when s ->> 'state' in ('done', 'cancelled') then s
                        else jsonb_set(jsonb_set(s, '{state}', '"cancelled"'), '{stateLabel}', '"Cancelled"')
                   end order by i), '[]'::jsonb)
                 from jsonb_array_elements(p.steps) with ordinality as t(s, i)),
               updated_at = now()
         where p.id in (select plan_id from projects where plan_id is not null)
           and exists (select 1 from jsonb_array_elements(p.steps) s where s ->> 'state' not in ('done', 'cancelled'))`);
    }),
  );
}

/**
 * Writes the search entries of messages with a council's or a checklist's card again from their own words: the backfill
 * of the update (`retired_card_search`, `db/backfills.ts`) once more over every message, for what a box rolled back to
 * the release before indexed meanwhile. Batch after batch, each in a transaction of its own that waits for a backup's
 * hold like every write outside the pipeline. Only entries that differ are written, so with nothing left over it
 * changes nothing. Run once when this release starts, after `endRetiredWork`. Returns how many entries changed.
 */
export async function writeRetiredCardsAgain(services: Pick<Services, 'db' | 'sql'>): Promise<number> {
  let cursor: string | null = null;
  let processed = 0;
  for (;;) {
    const after: string | null = cursor;
    const batch: BackfillBatch = await dbWrite(services.db, () =>
      services.sql.begin((tx) => retiredCardSearch.batch(tx, after)),
    );
    processed += batch.processed;
    if (batch.done) return processed;
    cursor = batch.cursor;
  }
}
