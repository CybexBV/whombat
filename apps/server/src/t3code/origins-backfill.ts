/**
 * The threads Whombat started before it kept a record of who started each thread (docs/decisions/t3code.md), recorded
 * at the start: kept apart from `origins.ts`, which every launch loads, so that one stays small.
 */

import { codeProjectThreads } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { t3ThreadsStarted } from './reads';

const MAX_ID = 300;
const MAX_TITLE = 160;

/** Rows written in one statement at most. */
const BACKFILL_BATCH = 500;

/**
 * Records every thread Whombat knows it started before the record existed: its launches T3 Code answered. A thread it
 * only sent to or answered stays unrecorded, so it counts as the person's. Only threads with no record yet: a recorded
 * thread keeps whose it is. Returns how many it recorded.
 */
export async function backfillThreadOrigins(services: Pick<Services, 'db' | 'clock'>): Promise<number> {
  const { db } = services;
  const at = services.clock();
  const t3 = await t3ThreadsStarted(db);
  const rows = new Map<
    string,
    {
      burrowId: string;
      connectionId: string;
      threadId: string;
      title: string | null;
      t3ProjectId: string | null;
    }
  >();
  const add = (r: {
    burrowId: string;
    connectionId: string;
    threadId: string;
    title?: string | null;
    t3ProjectId?: string | null;
  }) => {
    if (r.threadId.length > MAX_ID) return;
    const key = `${r.connectionId}\0${r.threadId}`;
    const was = rows.get(key);
    rows.set(key, {
      burrowId: r.burrowId,
      connectionId: r.connectionId,
      threadId: r.threadId,
      title: was?.title ?? r.title?.slice(0, MAX_TITLE) ?? null,
      t3ProjectId: was?.t3ProjectId ?? r.t3ProjectId ?? null,
    });
  };
  for (const r of t3) add(r);
  const all = [...rows.values()];
  let written = 0;
  for (let i = 0; i < all.length; i += BACKFILL_BATCH) {
    const batch = all.slice(i, i + BACKFILL_BATCH).map((r) => ({
      ...r,
      origin: 'whombat' as const,
      firstSeenAt: at,
      updatedAt: at,
    }));
    const done = await dbWrite(db, (w) =>
      w
        .insert(codeProjectThreads)
        .values(batch)
        .onConflictDoNothing()
        .returning({ threadId: codeProjectThreads.threadId }),
    );
    written += done.length;
  }
  return written;
}
