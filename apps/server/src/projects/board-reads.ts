import { and, desc, eq, gt, inArray, lte, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { projects } from '../db/schema/index';

/** A voluntary pause, a sign-in or the software switch going off is not a failure. */
export function briefingJobs(db: Db, burrowId: string, personId: string, since: Date, now: Date) {
  return db
    .select({
      title: projects.title,
      state: projects.state,
      connection: projects.connectionId,
      t3: projects.t3ProjectId,
      chat: projects.conversationId,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        eq(projects.personId, personId),
        or(
          and(eq(projects.state, 'finished'), gt(projects.endedAt, since), lte(projects.endedAt, now)),
          and(
            eq(projects.state, 'paused'),
            inArray(projects.pausedWhy, [
              'stalled',
              'tries',
              'missing_check',
              'launch_lost',
              'refused',
              'landed_differs',
            ]),
            gt(projects.pausedAt, since),
            lte(projects.pausedAt, now),
          ),
        ),
      ),
    )
    .orderBy(desc(projects.updatedAt));
}
