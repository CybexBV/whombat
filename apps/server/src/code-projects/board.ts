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
import { isThePerson, thePerson } from '../domain/the-person';
import { badRequest, forbidden } from '../lib/errors';
import { iso } from '../lib/time';
import {
  isLiveManagementProject,
  isOpenDependencyTarget,
  loadBoardDependencies,
  loadManageDependencyProjects,
  resolveDependency,
} from '../projects/dependencies';
import { roadmapFingerprints } from '../projects/queued';
import { type OpenProjectBrief, openProjectsWhere } from '../projects/reads';
import {
  assertValidDependencyEdit,
  DUPLICATE_DEPENDENCY,
  SELF_DEPENDENCY,
  sameDependsOn,
} from './dependencies';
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
  const goal = row.management?.goal ?? null;
  const conversationId = row.chatConversationId;
  const visible = conversationId ? ideas.filter((i) => i.conversationId === conversationId) : [];
  const ordered = orderedIdeas(items, visible).slice(0, 40);
  const ideaById = new Map(visible.map((i) => [i.projectId, i]));
  // A redraft can keep both ids. A changed fingerprint needs a new, explicit yes.
  const approved = ordered.filter((i) => i.approval).map((i) => i.projectId);
  const depIds = [...new Set(ordered.flatMap((i) => i.dependsOn ?? []))];
  const [fingerprints, owner] = await Promise.all([
    roadmapFingerprints(db, row.burrowId, approved),
    conversationId ? thePerson(db, row.burrowId) : Promise.resolve(null),
  ]);
  const { dependencyOptions, resolvedById } =
    conversationId && owner
      ? await loadBoardDependencies(
          db,
          { burrowId: row.burrowId, conversationId, personId: owner.id },
          ordered.map((i) => i.projectId),
          depIds,
        )
      : { dependencyOptions: [], resolvedById: new Map() };
  return {
    revision,
    memory,
    goal,
    queue: effectiveQueue(queue, now),
    items: ordered.map(({ projectId, lane, approval, dependsOn }) => {
      const idea = ideaById.get(projectId);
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
        dependencies: (dependsOn ?? [])
          .slice(0, 10)
          .map((depId) => resolveDependency(depId, resolvedById.get(depId))),
      };
    }),
    dependencyOptions,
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
      if (body.action === 'goal') {
        await write(tx, ctx, id, { ...current, goal: body.goal }, body.action);
      } else if (body.action === 'queue') {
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
        const scope = { burrowId: ctx.burrow.id, conversationId, personId: ctx.actor.id };
        const ideas = await visibleIdeas(tx, row);
        const visibleItems = orderedIdeas(current.items, ideas);
        const visibleIds = new Set(visibleItems.map((i) => i.projectId));
        const missing = current.items.filter((i) => !visibleIds.has(i.projectId));
        const lookupIds =
          body.action === 'dependencies'
            ? [body.projectId, ...body.dependsOn, ...missing.map((i) => i.projectId)]
            : missing.map((i) => i.projectId);
        const lookup = await loadManageDependencyProjects(tx, scope, lookupIds);
        // Preserve off-page open ideas and paused projects so truncated reads never prune live dependencies.
        const preserved = missing.filter((i) => {
          const project = lookup.get(i.projectId);
          return !!project && isLiveManagementProject(project);
        });
        let updated: Item[];
        if (body.action === 'dependencies') {
          if (new Set(body.dependsOn).size !== body.dependsOn.length) throw badRequest(DUPLICATE_DEPENDENCY);
          if (body.dependsOn.includes(body.projectId)) throw badRequest(SELF_DEPENDENCY);
          const target = lookup.get(body.projectId);
          if (
            !target ||
            target.endedAt !== null ||
            (target.state !== 'interview' && target.state !== 'roadmap')
          )
            return stale(ctx);
          const existing =
            visibleItems.find((i) => i.projectId === body.projectId) ??
            preserved.find((i) => i.projectId === body.projectId);
          const existingDeps = new Set(existing?.dependsOn ?? []);
          for (const depId of body.dependsOn) {
            const dep = lookup.get(depId);
            if (!dep) return stale(ctx);
            if (!isOpenDependencyTarget(dep) && !existingDeps.has(depId)) return stale(ctx);
          }
          const liveItems = [...visibleItems, ...preserved];
          assertValidDependencyEdit(liveItems, body.projectId, body.dependsOn);
          const changed = !sameDependsOn(existing?.dependsOn, body.dependsOn);
          const nextItem: Item = existing
            ? (() => {
                const { dependsOn: _prev, ...rest } = existing;
                return {
                  ...rest,
                  approval: changed ? null : existing.approval,
                  ...(body.dependsOn.length ? { dependsOn: [...body.dependsOn] } : {}),
                };
              })()
            : {
                projectId: body.projectId,
                lane:
                  target.state === 'roadmap' && target.planId && target.ask?.kind === 'roadmap'
                    ? 'next'
                    : 'later',
                approval: null,
                ...(body.dependsOn.length ? { dependsOn: [...body.dependsOn] } : {}),
              };
          updated = existing
            ? liveItems.map((i) => (i === existing ? nextItem : i))
            : [...liveItems, nextItem];
        } else if (body.action === 'move') {
          const item = visibleItems.find((i) => i.projectId === body.projectId);
          if (!item) return stale(ctx);
          updated = [...moveIdea(visibleItems, item, body.lane, body.index), ...preserved];
        } else if (body.action === 'enqueue') {
          const item = visibleItems.find((i) => i.projectId === body.projectId);
          if (!item) return stale(ctx);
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
          const nextVisible =
            item.lane === 'next'
              ? visibleItems.map((i) => (i === item ? { ...item, approval } : i))
              : moveIdea(visibleItems, { ...item, approval }, 'next', visibleItems.length);
          updated = [...nextVisible, ...preserved];
        } else {
          const liveItems = [...visibleItems, ...preserved];
          const item = liveItems.find((i) => i.projectId === body.projectId);
          if (!item) return stale(ctx);
          updated = liveItems.map((i) => (i === item ? { ...item, approval: null } : i));
        }
        await write(tx, ctx, id, { ...current, items: updated }, body.action, body.projectId);
      }
    }
    return { ok: true as const };
  },
});
