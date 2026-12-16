/** The project records behind one code project's queue. */
import { canonicalJson, type ProjectQueue, sha256Hex, zonedParts } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { type ThreadRoom, waitingThreads } from '../chats/thread-state';
import { effectiveQueue } from '../code-projects/management';
import type { Db, Tx } from '../db/client';
import { type ProjectRow, plans, projects } from '../db/schema/index';
import { lockPlanRow, type PlanRow } from '../domain/plans';
import { iso } from '../lib/time';
import { billingHeld, projectOfPlan } from './record';
import { roadmapApproved } from './roadmap';

export interface QueueScope extends ThreadRoom {
  connectionId: string;
  t3ProjectId: string;
  repo: string | null;
}

/**
 * Lock in the order of Go ahead. A queued yes covers one offer, even when a redraft keeps the same plan and
 * step ids, or Cancel brings back exactly the same roadmap. Bind the actual steps and destinations as well.
 */
export async function lockedOffer(
  tx: Tx,
  scope: QueueScope,
  projectId: string,
  planId: string,
  stepId: string,
) {
  const plan = await lockPlanRow(tx, scope.burrowId, planId);
  if (
    !plan ||
    plan.conversationId !== scope.conversationId ||
    !plan.steps.some((s) => s.id === stepId && s.state === 'gate')
  )
    return null;
  const project = await projectOfPlan(tx, planId, true);
  if (
    !project ||
    project.id !== projectId ||
    project.burrowId !== scope.burrowId ||
    project.conversationId !== scope.conversationId ||
    project.threadRootId !== plan.sourceThreadRootId ||
    project.personId !== scope.personId ||
    project.agentId !== scope.agentId ||
    project.connectionId !== scope.connectionId ||
    project.t3ProjectId !== scope.t3ProjectId ||
    !project.repo ||
    project.repo.toLowerCase() !== scope.repo?.toLowerCase() ||
    project.endedAt ||
    project.state !== 'roadmap' ||
    roadmapApproved(project) ||
    project.ask?.kind !== 'roadmap' ||
    project.ask.stepId !== stepId ||
    !project.fingerprint ||
    project.ask.fingerprint !== project.fingerprint ||
    !project.milestones.some((m) => m.stepId === stepId)
  )
    return null;
  return { project, plan, at: iso(project.updatedAt), fingerprint: offerFingerprint(project, plan) };
}

function offerFingerprint(project: ProjectRow, plan: PlanRow) {
  return sha256Hex(
    canonicalJson({
      id: project.id,
      burrow: project.burrowId,
      chat: project.conversationId,
      root: project.threadRootId,
      owner: project.personId,
      agent: project.agentId,
      connection: project.connectionId,
      t3: project.t3ProjectId,
      repo: project.repo,
      at: iso(project.updatedAt),
      offer: project.ask,
      fingerprint: project.fingerprint,
      brief: project.brief,
      sensitive: project.sensitive,
      milestones: project.milestones,
      plan: { id: plan.id, title: plan.title, steps: plan.steps, at: iso(plan.updatedAt) },
    }),
  );
}

/** The board checks the same snapshot in one read. Only lockedOffer authorizes a start. */
export async function roadmapFingerprints(db: Db, burrowId: string, ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const entries = await db
    .select({ project: projects, plan: plans })
    .from(projects)
    .innerJoin(plans, eq(plans.id, projects.planId))
    .where(
      and(
        eq(projects.burrowId, burrowId),
        eq(plans.burrowId, burrowId),
        inArray(projects.id, ids),
        eq(projects.state, 'roadmap'),
        isNull(projects.endedAt),
      ),
    );
  return new Map(entries.map(({ project, plan }) => [project.id, offerFingerprint(project, plan)]));
}

/** The hour window repeats in local time. A one-time schedule also has an absolute end. */
export function queueHours(queue: ProjectQueue, now: Date, timeZone: string): boolean {
  const { startHour, endHour, enabled } = effectiveQueue(queue, now);
  if (!enabled) return false;
  if (startHour === endHour) return true;
  const { hour } = zonedParts(now, timeZone);
  return startHour < endHour ? hour >= startHour && hour < endHour : hour >= startHour || hour < endHour;
}

/** Count work started from Chat too. Waiting ideas in the backlog aren't decisions on work in progress. */
export async function queueSlots(
  tx: Tx,
  scope: QueueScope,
  limit: number,
  stopOnDecision: boolean,
  now: Date,
): Promise<number> {
  const work = await tx
    .select({
      state: projects.state,
      ask: projects.ask,
      pausedWhy: projects.pausedWhy,
      questions: projects.questions,
      milestones: projects.milestones,
      conversationId: projects.conversationId,
      root: projects.threadRootId,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, scope.burrowId),
        eq(projects.connectionId, scope.connectionId),
        eq(projects.t3ProjectId, scope.t3ProjectId),
        isNull(projects.endedAt),
        inArray(projects.state, ['running', 'paused']),
      ),
    );
  const slots = limit - work.filter((p) => p.state === 'running').length;
  if (slots <= 0 || !stopOnDecision) return Math.max(0, slots);
  if (
    work.some(
      (p) =>
        p.ask ||
        p.questions.some((q) => q.answer === null) ||
        (p.state === 'paused' && p.pausedWhy !== 'person' && p.pausedWhy !== 'missing_check') ||
        p.milestones.some(billingHeld),
    )
  )
    return 0;
  if ((await waitingThreads(tx, scope, null, now)).size) return 0;
  const elsewhere = new Map<string, string[]>();
  for (const { conversationId, root } of work) {
    if (conversationId === scope.conversationId || !root) continue;
    const roots = elsewhere.get(conversationId) ?? [];
    roots.push(root);
    elsewhere.set(conversationId, roots);
  }
  for (const [conversationId, roots] of elsewhere)
    if ((await waitingThreads(tx, { ...scope, conversationId }, roots, now)).size) return 0;
  return slots;
}
