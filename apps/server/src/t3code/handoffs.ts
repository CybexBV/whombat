/**
 * A conversation's hand-overs to T3 Code (docs/decisions/t3code.md T3-24, T3-25): read for `conversations.handoffs`
 * and sent as the `conversation.handoffs` frame whenever what the person sees of one changed; and the hand-overs of one
 * thread as a turn working there reads them (`t3HandoffsOf`).
 */
import {
  type DispatchContext,
  HANDOFFS_MAX,
  type Handoff,
  type ProjectWork,
  T3_HANDOFFS_MAX,
  topics,
} from '@whombat/core';
import type { ConversationHandoffs } from '@whombat/core/contracts';
import { and, desc, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { catalogConnections, t3WatchColumns, t3Watches } from '../db/schema/index';
import { iso } from '../lib/time';
import { conversationProjects } from '../projects/card';
import type { Services } from '../services';
import { FINISHED, type T3Status } from '../things/kinds/business/t3code';
import { HANDOFF_RECEIPT_SHOWN_MS, handoffOf } from './handoff';
import { reportThreads } from './reads';

/** The conversation's hand-overs that show now, the oldest hand-over first. */
export async function conversationHandoffs(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
  now: Date,
): Promise<Handoff[]> {
  const rows = await db
    .select(t3WatchColumns)
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, burrowId),
        eq(t3Watches.conversationId, conversationId),
        // A council's threads show on its own card (council.md CNL-S02), a delegation's on its (delegate.md).
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
        or(
          eq(t3Watches.state, 'watching'),
          // Ended work: a while, or for days with its receipt (`handoffOf` decides).
          gt(t3Watches.runEndedAt, new Date(now.getTime() - HANDOFF_RECEIPT_SHOWN_MS)),
        ),
      ),
    )
    // The latest hand-overs: Chat is one conversation, and receipts stay listed for days.
    .orderBy(desc(t3Watches.armedAt))
    .limit(HANDOFFS_MAX * 2);
  return rows
    .reverse()
    .map((r) => handoffOf(r, now))
    .filter((h): h is Handoff => h !== null)
    .slice(-HANDOFFS_MAX)
    .map(listed);
}

/**
 * The hand-overs of these threads of a connection that show now, the newest hand-over first: the Projects place shows
 * Chat's jobs under the code project they work on. Never a council's or a delegation's threads, which their own cards
 * lead.
 */
export async function threadHandoffs(
  db: Db | Tx,
  burrowId: string,
  connectionId: string,
  threadIds: readonly string[],
  now: Date,
): Promise<Handoff[]> {
  if (!threadIds.length) return [];
  const rows = await db
    .select(t3WatchColumns)
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, burrowId),
        eq(t3Watches.connectionId, connectionId),
        inArray(t3Watches.threadId, [...threadIds]),
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
        or(
          eq(t3Watches.state, 'watching'),
          gt(t3Watches.runEndedAt, new Date(now.getTime() - HANDOFF_RECEIPT_SHOWN_MS)),
        ),
      ),
    )
    .orderBy(desc(t3Watches.armedAt))
    .limit(HANDOFFS_MAX);
  return rows.map((r) => handoffOf(r, now)).filter((h): h is Handoff => h !== null);
}

/**
 * A job whose result is a message in the thread is listed without what that message says for it (its answer, plan,
 * changes, checks, pull request and receipt): the apps draw none of it, and twenty full answers made the list too large
 * to send, so every update reloaded the whole conversation.
 */
function listed(h: Handoff): Handoff {
  if (h.state !== 'ended' || !h.resultMessageId) return h;
  return {
    ...h,
    answer: null,
    plan: [],
    changes: null,
    checks: null,
    pullRequest: null,
    receipt: null,
    said: null,
    helpers: [],
    touchedFiles: [],
    queued: [],
    questions: [],
    previews: [],
  };
}

/** Whether a watch's thread is at work or its work ended, as a turn's list of its thread's hand-overs says it. */
export function handoffStateOf(row: { state: string; status: string | null }): 'working' | 'ended' {
  const status = row.status as T3Status | null;
  const over = row.state !== 'watching' || (!!status && (FINISHED.includes(status) || status === 'idle'));
  return over ? 'ended' : 'working';
}

/**
 * `DispatchContext.t3Handoffs`: the T3 Code threads the agent handed work to from the thread a turn works in, newest
 * first, at most `T3_HANDOFFS_MAX`, so a follow-up finds its thread without listing all of T3 Code. Only on connections
 * that manage and can be reached; never a council's or a checklist's threads, which their own cards lead, nor a thread
 * the person handed over, which stays theirs (`project_thread_say` writes to it). A turn on a
 * customer's report reads only that report's own threads (`reportThreads`). Null when there are none.
 */
export async function t3HandoffsOf(
  db: Db | Tx,
  row: { burrowId: string; agentId: string; conversationId: string; threadRootId: string | null },
  reportTurn: boolean,
): Promise<DispatchContext['t3Handoffs']> {
  const rows = await db
    .select({
      connection: catalogConnections.handle,
      threadId: t3Watches.threadId,
      title: t3Watches.title,
      state: t3Watches.state,
      status: t3Watches.status,
    })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.burrowId, row.burrowId),
        reportTurn
          ? reportThreads(row)
          : and(
              eq(t3Watches.agentId, row.agentId),
              eq(t3Watches.conversationId, row.conversationId),
              row.threadRootId
                ? eq(t3Watches.threadRootId, row.threadRootId)
                : isNull(t3Watches.threadRootId),
              isNull(t3Watches.councilId),
              isNull(t3Watches.delegationTaskId),
              // A thread the person handed over is theirs: no follow-up goes to it with `t3_thread_send`.
              eq(t3Watches.handed, false),
            ),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
        ne(catalogConnections.access, 'read'),
      ),
    )
    .orderBy(desc(t3Watches.armedAt))
    .limit(T3_HANDOFFS_MAX);
  const handoffs = rows.map((r) => ({
    connection: r.connection,
    threadId: r.threadId,
    title: r.title.slice(0, 160) || 'A T3 Code thread',
    state: handoffStateOf(r),
  }));
  return handoffs.length ? handoffs : null;
}

/**
 * The projects at work from the conversation, each one's live card (projects/card.ts); undefined when they can't be read
 * now. An unread list is never an empty one: that would take the cards away until the next change.
 */
async function projectsOf(
  services: Services,
  burrowId: string,
  conversationId: string,
): Promise<ProjectWork[] | undefined> {
  try {
    return await conversationProjects(services, burrowId, conversationId);
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'project cards could not be read',
    );
    return undefined;
  }
}

/**
 * `conversations.handoffs`: the conversation's hand-overs and the projects at work from it; without `projects` when they
 * couldn't be read.
 */
export async function conversationWork(
  services: Services,
  burrowId: string,
  conversationId: string,
): Promise<ConversationHandoffs> {
  const projects = await projectsOf(services, burrowId, conversationId);
  return {
    conversationId,
    handoffs: await conversationHandoffs(services.db, burrowId, conversationId, services.clock()),
    ...(projects ? { projects } : {}),
  };
}

/**
 * Sends the conversation's hand-overs to whoever has it open. Never throws: the next read shows them anyway. When its
 * projects' cards can't be read, the frame goes without them, so the apps keep the cards they show; false then, and when
 * nothing was sent, so the project pass sends them again.
 */
export async function publishHandoffs(
  services: Services,
  burrowId: string,
  conversationId: string,
): Promise<boolean> {
  try {
    const now = services.clock();
    const handoffs = await conversationHandoffs(services.db, burrowId, conversationId, now);
    const projects = await projectsOf(services, burrowId, conversationId);
    services.bus.publish({
      topic: topics.conversation(conversationId),
      event: { type: 'conversation.handoffs', conversationId, handoffs, ...(projects ? { projects } : {}) },
      eventId: null,
      at: iso(now),
    });
    return projects !== undefined;
  } catch (err) {
    services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      't3 hand-overs could not be sent',
    );
    return false;
  }
}
