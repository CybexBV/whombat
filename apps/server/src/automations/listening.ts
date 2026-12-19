/**
 * Each rule keeps the last signed event from before it began listening. The shared cursor can
 * still be behind it when other rules have work to do. Mail and help desks keep their own times.
 */
import { type AutomationTrigger, canonicalJson } from '@whombat/core';
import { and, eq, isNull, max, ne, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import {
  automationCursors,
  automations,
  automationVersions,
  automationWaits,
  events,
} from '../db/schema/index';
import { deleteWaitingIncidentTriggers } from '../incidents/triggers';
import { listensToEvents, readsEvents } from './store';

/** Whether a trigger kind listens from its automation's own event (mail and help desks keep their own times). */
export const listensFromEvent = (kind: string) => kind !== 'mail' && kind !== 'helpdesk';

const fromEvent = (triggers: readonly AutomationTrigger[]) =>
  triggers.filter((t) => readsEvents(t) && listensFromEvent(t.kind));

/**
 * Starts the burrow's trigger cursor at `seq`, its latest event, so publishing (or switching on) never replays history.
 * The engine moves a cursor only while some live automation of the burrow reads events: when no other one does, the
 * cursor waited where it was and moves to the latest event now.
 */
async function ensureCursor(tx: Tx, burrowId: string, now: Date, automationId: string, seq: number) {
  const [other] = await tx
    .select({ id: automations.id })
    .from(automations)
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(
      and(
        eq(automations.burrowId, burrowId),
        eq(automations.status, 'published'),
        isNull(automations.deletedAt),
        ne(automations.id, automationId),
        listensToEvents(automationVersions.definition),
      ),
    )
    .limit(1);
  const insert = tx.insert(automationCursors).values({ burrowId, seq, updatedAt: now });
  if (other) await insert.onConflictDoNothing();
  else
    await insert.onConflictDoUpdate({
      target: automationCursors.burrowId,
      set: { seq: sql`greatest(${automationCursors.seq}, excluded.seq)`, updatedAt: now },
    });
}

/** Update the starting point and clear delayed starts that belong to an earlier activation. */
export async function listenFrom(
  ctx: ApplyContext,
  automationId: string,
  prev: readonly AutomationTrigger[],
  next: readonly AutomationTrigger[],
  enable: boolean,
  was: { status: string } | undefined,
): Promise<void> {
  const tx = ctx.tx;
  const listening = enable && was?.status === 'published' && prev.some(readsEvents);
  const keep = listening && canonicalJson(fromEvent(prev)) === canonicalJson(fromEvent(next));
  // The only listener can have unread events of its own. A change to its triggers limits what it
  // reads by sequence below. Moving the shared cursor would also skip unchanged mail or help desk work.
  if (keep) return;
  const [head] = enable
    ? await tx
        .select({ seq: max(events.seq) })
        .from(events)
        .where(eq(events.burrowId, ctx.burrow.id))
    : [];
  const latest = head?.seq ?? 0;
  const from = enable && fromEvent(next).length ? latest : null;
  await tx.update(automations).set({ eventsFromSeq: from }).where(eq(automations.id, automationId));
  await tx.delete(automationWaits).where(eq(automationWaits.automationId, automationId));
  await deleteWaitingIncidentTriggers(tx, automationId);
  if (enable && !listening) await ensureCursor(tx, ctx.burrow.id, ctx.now, automationId, latest);
}
