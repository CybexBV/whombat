/** Past reports and threads still visible in the owner's Chat. Never read a plan's private steps. */
import { and, desc, eq, gt, gte, inArray, isNull, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { conversations, lookResearches, messages } from '../db/schema/index';

export async function problemHistory(
  db: Db,
  burrowId: string,
  personId: string,
  things: string[],
  from: Date,
) {
  return db
    .select({
      lookKey: lookResearches.lookKey,
      checkId: lookResearches.checkId,
      subject: lookResearches.subject,
      rank: lookResearches.rank,
      state: lookResearches.state,
      startedAt: lookResearches.startedAt,
      reportedAt: lookResearches.reportedAt,
      title: lookResearches.title,
      summary: lookResearches.summary,
      threadRootId: messages.id,
    })
    .from(lookResearches)
    .innerJoin(conversations, eq(conversations.id, lookResearches.conversationId))
    .innerJoin(messages, eq(messages.id, lookResearches.threadRootId))
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        eq(lookResearches.personId, personId),
        inArray(lookResearches.lookKey, things),
        or(gte(lookResearches.startedAt, from), gte(lookResearches.reportedAt, from)),
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'dm'),
        eq(conversations.dmPersonId, personId),
        eq(conversations.dmAgentId, lookResearches.agentId),
        isNull(conversations.taskKey),
        eq(messages.burrowId, burrowId),
        eq(messages.conversationId, conversations.id),
        isNull(messages.threadRootId),
        isNull(messages.deletedAt),
        or(isNull(conversations.roomClearedAt), gt(messages.createdAt, conversations.roomClearedAt)),
      ),
    )
    .orderBy(desc(lookResearches.startedAt), desc(lookResearches.id))
    .limit(500);
}

export type ProblemReport = Awaited<ReturnType<typeof problemHistory>>[number];
