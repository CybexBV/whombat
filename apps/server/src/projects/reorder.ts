/**
 * Setting a roadmap's order by itself: which earlier steps each step needs and the folders it works in, the rest of the
 * roadmap as approved. A roadmap from before named no order and runs its steps one after another; its agent sets one
 * when some steps don't need the ones before them (`project_order`), and the person's Go ahead approves it.
 */
import { ProjectOrderInput } from '@whombat/core';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { lockPlanRow } from '../domain/plans';
import { ApiError, conflict } from '../lib/errors';
import { isEnded, KEPT_STATES, settleRoadmap } from './commands';
import { checkOrder, reordered } from './order';
import { syncPlan } from './roadmap';
import { asWhombat, lockProject } from './save';

export const reorderRoadmap = defineCommand({
  name: 'project.reorder',
  schema: z.object({ projectId: z.string().min(1).max(64), steps: ProjectOrderInput.shape.steps }),
  async apply(tx, ctx, input): Promise<{ changed: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (isEnded(project)) throw conflict('This project has ended.');
    const plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
    if (!plan || !project.milestones.length) throw new ApiError('conflict', 'no_roadmap');
    const { milestones, input: order } = reordered(project, input.steps, (m) => KEPT_STATES.has(m.state));
    checkOrder({ ...project, milestones }, order);
    // A new order is a change to the roadmap: it waits for the person's Go ahead, the step at work going on meanwhile.
    const next = await settleRoadmap(tx, ctx, project, { milestones }, plan.steps);
    await syncPlan(ctx, plan, next);
    return { changed: next.fingerprint !== project.fingerprint };
  },
});
