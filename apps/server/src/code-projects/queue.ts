/** A queue is permission to give Go ahead to specific offers in order. The ordinary project watcher runs the work. */
import { CodeProjectId, codeProjectRoomKey, projectsOn } from '@whombat/core';
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { burrows, catalogConnections, codeProjects, conversations } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { conflict } from '../lib/errors';
import { ROADMAP_CHANGED, startQueuedRoadmap } from '../projects/approvals';
import { finishedDependencyIds } from '../projects/dependencies';
import { lockedOffer, queueHours, queueSlots } from '../projects/queued';
import { asWhombat } from '../projects/save';
import type { Services } from '../services';

/** A project and its own private chat, still available to the same owner on this box. */
async function queueRow(tx: Tx, burrowId: string, match: SQL) {
  const [row] = await tx
    .select({
      id: codeProjects.id,
      management: codeProjects.management,
      repo: codeProjects.repo,
      connectionId: codeProjects.connectionId,
      t3ProjectId: codeProjects.t3ProjectId,
      conversationId: conversations.id,
      agentId: conversations.dmAgentId,
      personId: conversations.dmPersonId,
      taskKey: conversations.taskKey,
    })
    .from(codeProjects)
    .innerJoin(conversations, eq(conversations.id, codeProjects.chatConversationId))
    .innerJoin(catalogConnections, eq(catalogConnections.id, codeProjects.connectionId))
    .innerJoin(burrows, eq(burrows.id, codeProjects.burrowId))
    .where(
      and(
        match,
        eq(codeProjects.burrowId, burrowId),
        isNull(codeProjects.hiddenAt),
        eq(burrows.software, true),
        eq(conversations.burrowId, burrowId),
        eq(conversations.kind, 'dm'),
        eq(catalogConnections.burrowId, burrowId),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
        eq(catalogConnections.access, 'manage'),
      ),
    )
    .for('update', { of: codeProjects });
  if (!row?.agentId || row.taskKey !== codeProjectRoomKey(row.id)) return null;
  const person = await thePerson(tx, burrowId);
  if (!person || person.memberAccess !== null || person.revokedAt || person.id !== row.personId) return null;
  const scope = {
    burrowId,
    conversationId: row.conversationId,
    agentId: row.agentId,
    personId: person.id,
    connectionId: row.connectionId,
    t3ProjectId: row.t3ProjectId,
    repo: row.repo,
  };
  return { scope, management: row.management };
}

/** Called only inside the owner's enqueue commit. The app supplies ids and the time it saw, never the fingerprint. */
export async function queueApproval(
  tx: Tx,
  burrowId: string,
  conversationId: string,
  personId: string,
  projectId: string,
  planId: string,
  stepId: string,
  expectedAt: string,
) {
  const row = await queueRow(tx, burrowId, eq(codeProjects.chatConversationId, conversationId));
  if (!row || row.scope.personId !== personId) throw conflict(ROADMAP_CHANGED);
  const offer = await lockedOffer(tx, row.scope, projectId, planId, stepId);
  if (!offer || offer.at !== expectedAt) throw conflict(ROADMAP_CHANGED);
  return { planId, stepId, personId, fingerprint: offer.fingerprint };
}

/** Nothing from the watcher's initial read authorizes a start. Read order, limits and consent together under lock. */
const startQueued = defineCommand({
  name: 'code_project.start_queued',
  schema: z.object({ codeProjectId: CodeProjectId }),
  async apply(tx, ctx, input) {
    asWhombat(ctx);
    if (!projectsOn(ctx.burrow)) return;
    const row = await queueRow(tx, ctx.burrow.id, eq(codeProjects.id, input.codeProjectId));
    if (!row?.management || row.scope.agentId !== ctx.actor.id) return;
    const { queue, items } = row.management;
    if (!queueHours(queue, ctx.now, ctx.burrow.timeZone)) return;
    let slots = await queueSlots(tx, row.scope, queue.limit, queue.stopOnDecision, ctx.now);
    if (!slots) return;
    const candidates = items.filter((item) => item.lane === 'next' && item.approval);
    const depIds = [...new Set(candidates.flatMap((item) => item.dependsOn ?? []))];
    const finished = await finishedDependencyIds(tx, row.scope, depIds);
    for (const item of candidates) {
      if (!slots) break;
      if (!item.approval) continue;
      // Skip blocked items without spending their approval so eligible work behind them can still start.
      if (item.dependsOn?.some((depId) => !finished.has(depId))) continue;
      if (await startQueuedRoadmap(ctx, row.scope, item.projectId, item.approval, queue)) slots--;
    }
  },
});

/** One commit per enabled queue with work waiting. A failed queue waits for the next pass. */
export async function projectQueuesPass(services: Services, on: ReadonlySet<string>): Promise<void> {
  if (!on.size) return;
  const rows = await services.db
    .select({
      codeProjectId: codeProjects.id,
      burrowId: codeProjects.burrowId,
      agentId: conversations.dmAgentId,
    })
    .from(codeProjects)
    .innerJoin(conversations, eq(conversations.id, codeProjects.chatConversationId))
    .where(
      and(
        inArray(codeProjects.burrowId, [...on]),
        isNull(codeProjects.hiddenAt),
        sql`${codeProjects.management} @> '{"queue":{"enabled":true},"items":[{"lane":"next","approval":{}}]}'::jsonb`,
      ),
    );
  for (const { codeProjectId, burrowId, agentId } of rows) {
    if (!agentId) continue;
    await services.pipeline
      .commit(startQueued, { codeProjectId }, { burrowId, actorId: agentId })
      .catch((err: unknown) =>
        services.log.warn(
          { codeProjectId, err: err instanceof Error ? err.name : 'error' },
          'project: queue could not start work',
        ),
      );
  }
}
