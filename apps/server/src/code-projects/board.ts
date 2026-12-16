import {
  CodeProjectId,
  type CodeProjectIdea,
  type CodeProjectManagement,
  ManageProjectBody,
  type ProjectBoard,
} from '@whombat/core';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import type { Db } from '../db/client';
import type { CodeProjectRow } from '../db/schema/index';
import { isThePerson } from '../domain/the-person';
import { forbidden } from '../lib/errors';
import { iso } from '../lib/time';
import { roadmapFingerprints } from '../projects/queued';
import { type OpenProjectBrief, openProjectsWhere } from '../projects/reads';
import { changeProjectMemory, effectiveQueue, emptyManagement, locked, stale, write } from './management';
import { queueApproval } from './queue';

type Item = CodeProjectManagement['items'][number];

/** An open project of the project chat as its Ideas list shows it, or null when it is past being an idea. */
export function ideaOf(p: OpenProjectBrief): CodeProjectIdea | null {
  if (p.state !== 'interview' && p.state !== 'roadmap') return null;
  // Go is the roadmap's own Go ahead: there is one to give only while the drafted roadmap waits for it.
  const waits = p.state === 'roadmap' && p.planId && p.ask?.kind === 'roadmap' ? p.ask : null;
  return {
    projectId: p.id,
    title: p.title.slice(0, 200),
    state: p.state,
    drafted: waits !== null,
    planId: p.planId,
    stepId: waits?.stepId ?? null,
    approvalNumber: null,
    conversationId: p.conversationId,
    rootId: p.threadRootId,
    at: iso(p.updatedAt),
  };
}

export async function visibleIdeas(db: Db, row: CodeProjectRow) {
  if (!row.chatConversationId) return [];
  const queuedFirst = row.management?.items.filter((i) => i.approval).map((i) => i.projectId) ?? [];
  const open = await openProjectsWhere(db, row.burrowId, {
    conversationId: row.chatConversationId,
    queuedFirst,
  });
  return open.flatMap((p) => ideaOf(p) ?? []);
}

/** A new idea is only a discussion. Keep manual order, and let work leave the list as soon as it starts. */
export function orderedIdeas(items: readonly Item[], ideas: readonly CodeProjectIdea[]): Item[] {
  const available = new Map(ideas.map((i) => [i.projectId, i]));
  const kept = items.filter((item) => available.delete(item.projectId));
  return [
    ...kept,
    ...Array.from(
      available.values(),
      (i): Item => ({
        projectId: i.projectId,
        lane: i.drafted ? 'next' : 'later',
        approval: null,
      }),
    ),
  ];
}

/** Moving a plan out of Next always revokes consent. Putting it back never grants consent. */
export function moveIdea(items: readonly Item[], item: Item, lane: Item['lane'], index: number): Item[] {
  const rest = items.filter((i) => i.projectId !== item.projectId);
  const position = rest.findIndex((i) => i.lane === lane && index-- === 0);
  rest.splice(position === -1 ? rest.length : position, 0, {
    ...item,
    lane,
    approval: lane === 'next' ? item.approval : null,
  });
  return rest;
}

export async function boardOf(
  db: Db,
  row: CodeProjectRow,
  ideas: CodeProjectIdea[],
  now: Date,
): Promise<Omit<ProjectBoard, 'signals' | 'history'>> {
  const { revision, memory, queue, items } = row.management ?? emptyManagement();
  const ordered = orderedIdeas(items, ideas);
  // A redraft can keep both ids. A changed fingerprint needs a new, explicit yes.
  const approved = ordered.filter((i) => i.approval).map((i) => i.projectId);
  const fingerprints = await roadmapFingerprints(db, row.burrowId, approved);
  return {
    revision,
    memory,
    queue: effectiveQueue(queue, now),
    items: ordered.map(({ projectId, lane, approval }) => {
      const idea = ideas.find((i) => i.projectId === projectId);
      return {
        projectId,
        lane,
        queued:
          !!approval &&
          lane === 'next' &&
          !!idea?.drafted &&
          idea.planId === approval.planId &&
          idea.stepId === approval.stepId &&
          fingerprints.get(projectId) === approval.fingerprint,
      };
    }),
  };
}

export const manageProject = defineCommand({
  name: 'code_project.manage',
  schema: z.strictObject({ codeProjectId: CodeProjectId, body: ManageProjectBody }),
  async apply(tx, ctx, { codeProjectId: id, body }) {
    if (ctx.actor.kind !== 'person' || !(await isThePerson(tx, ctx.burrow.id, ctx.actor.id)))
      throw forbidden();
    if (body.action === 'memory') {
      await changeProjectMemory(tx, ctx, id, body.revision, body.memory);
    } else {
      const { row, current } = await locked(tx, ctx, id, body.revision);
      if (body.action === 'queue') {
        if (
          body.queue.enabled &&
          body.queue.expiresAt &&
          Date.parse(body.queue.expiresAt) <= ctx.now.getTime()
        )
          return stale(ctx);
        await write(tx, ctx, id, { ...current, queue: body.queue }, body.action);
      } else {
        const conversationId = row.chatConversationId;
        if (!conversationId) return stale(ctx);
        const ideas = await visibleIdeas(tx, row);
        const items = orderedIdeas(current.items, ideas);
        const item = items.find((i) => i.projectId === body.projectId);
        if (!item) return stale(ctx);
        let updated: Item[];
        if (body.action === 'move') {
          updated = moveIdea(items, item, body.lane, body.index);
        } else if (body.action === 'enqueue') {
          const approval = await queueApproval(
            tx,
            ctx.burrow.id,
            conversationId,
            ctx.actor.id,
            body.projectId,
            body.planId,
            body.stepId,
            body.expectedAt,
          );
          updated =
            item.lane === 'next'
              ? items.map((i) => (i === item ? { ...item, approval } : i))
              : moveIdea(items, { ...item, approval }, 'next', items.length);
        } else {
          updated = items.map((i) => (i === item ? { ...item, approval: null } : i));
        }
        await write(tx, ctx, id, { ...current, items: updated }, body.action, body.projectId);
      }
    }
    return { ok: true as const };
  },
});
