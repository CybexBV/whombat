/**
 * A project's line about who builds a stage when it isn't the one Settings names (docs/decisions/software-development.md):
 * its builder can't run and the fallback builds, or its model is gone from T3 Code and T3 Code's own choice builds.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { PROJECT_STAGES, projects } from '../db/schema/index';
import { asWhombat, lockProject } from './commands';
import { tellProject } from './tell';

/**
 * Says once per try of a milestone, in the project's thread, that its stage's builder can't run now and its fallback
 * builds, or that its model is gone from T3 Code and T3 Code's own choice builds.
 */
export const modelNoted = defineCommand({
  name: 'project.model_noted',
  schema: z.object({
    projectId: z.string().min(1).max(64),
    stepId: z.string().min(1).max(64),
    stage: z.enum(PROJECT_STAGES),
    notice: z.enum(['project.model.fellBack', 'project.model.gone']),
    builder: z.string().min(1).max(120),
    fallback: z.string().max(120).default(''),
  }),
  async apply(tx, ctx, input): Promise<{ told: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = project.milestones.find((x) => x.stepId === input.stepId);
    if (!m) return { told: false };
    const key = `${input.stage}:${m.handoffs.attempt ?? 1}`;
    if (m.handoffs.modelTold === key) return { told: false };
    const next = { ...m, handoffs: { ...m.handoffs, modelTold: key } };
    await tx
      .update(projects)
      .set({
        milestones: project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
        updatedAt: ctx.now,
      })
      .where(eq(projects.id, project.id));
    await tellProject(ctx, project, input.notice, m.stepId, {
      builder: input.builder,
      fallback: input.fallback,
    });
    return { told: true };
  },
});
