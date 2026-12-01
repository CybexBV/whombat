/**
 * How the help desk poller is doing for a Freshdesk or Freshservice connection a live automation listens to
 * (docs/decisions/freshworks.md; `ConnectionView.poller`), for the connection's page: its last read, its last read that
 * worked, and what is in the way of its automations (an answer too slow to tell the time by, tickets it may have passed
 * by). A refused key isn't repeated here: the connection's own status says so.
 */
import type { ConnectionView } from '@whombat/core';
import { inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { helpdeskCursors } from '../db/schema/index';
import { iso } from '../lib/time';

/** `ConnectionView.poller` of these help desk connections, by id (absent: nothing listens, so there is no cursor). */
export async function helpdeskPollerViews(
  db: Db | Tx,
  connectionIds: readonly string[],
): Promise<Map<string, ConnectionView['poller']>> {
  const out = new Map<string, ConnectionView['poller']>();
  if (!connectionIds.length) return out;
  const rows = await db
    .select()
    .from(helpdeskCursors)
    .where(inArray(helpdeskCursors.connectionId, [...connectionIds]));
  for (const r of rows)
    out.set(r.connectionId, {
      checkedAt: r.checkedAt ? iso(r.checkedAt) : null,
      succeededAt: r.succeededAt ? iso(r.succeededAt) : null,
      problem: r.problem && r.problemCode !== 'refused' ? r.problem.slice(0, 500) : null,
      environment: null,
      version: null,
    });
  return out;
}
