/**
 * How the help desk poller is doing for a Freshdesk or Freshservice connection a live automation listens to
 * (docs/decisions/freshworks.md; `ConnectionView.poller`), for the connection's page: its last read, its last read that
 * worked, and what is in the way of its automations (an answer too slow to tell the time by, tickets it may have passed
 * by, tickets, groups or a list the key isn't let see), with its code so the app says it in its own words. A key
 * refused while the connection already asks for a new one isn't repeated: the connection's own status says so.
 */
import type { ConnectionView } from '@whombat/core';
import { inArray } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db, Tx } from '../db/client';
import { helpdeskCursors } from '../db/schema/index';
import { iso } from '../lib/time';
import type { HelpdeskCursor } from './store';

/**
 * One cursor's `ConnectionView.poller`, for a connection of this status; pure. What is in the way now (a failed read,
 * a clock it can't tell) comes first; else what a cycle passed by in the last day (its notice, until `notice_until`).
 */
export function helpdeskPollerView(
  r: Pick<
    HelpdeskCursor,
    'checkedAt' | 'succeededAt' | 'problem' | 'problemCode' | 'notice' | 'noticeCode' | 'noticeUntil'
  >,
  status: string | undefined,
  now: Date,
): NonNullable<ConnectionView['poller']> {
  const problem =
    r.problem && r.problemCode && !(r.problemCode === 'refused' && status !== 'active')
      ? { code: r.problemCode, text: r.problem }
      : null;
  const notice =
    r.notice && r.noticeCode && r.noticeUntil && r.noticeUntil > now
      ? { code: r.noticeCode, text: r.notice }
      : null;
  const shown = problem ?? notice;
  return {
    checkedAt: r.checkedAt ? iso(r.checkedAt) : null,
    succeededAt: r.succeededAt ? iso(r.succeededAt) : null,
    problem: shown ? shown.text.slice(0, 500) : null,
    code: shown?.code ?? null,
    environment: null,
    version: null,
  };
}

/** `ConnectionView.poller` of these help desk connections, by id (absent: nothing listens, so there is no cursor). */
export async function helpdeskPollerViews(
  db: Db | Tx,
  rows: readonly Pick<CatalogConnectionRow, 'id' | 'status'>[],
  now: Date,
): Promise<Map<string, ConnectionView['poller']>> {
  const out = new Map<string, ConnectionView['poller']>();
  if (!rows.length) return out;
  const status = new Map(rows.map((r) => [r.id, r.status]));
  const cursors = await db
    .select()
    .from(helpdeskCursors)
    .where(inArray(helpdeskCursors.connectionId, [...status.keys()]));
  for (const r of cursors) out.set(r.connectionId, helpdeskPollerView(r, status.get(r.connectionId), now));
  return out;
}
