/** An owner's choice for future reviews that would otherwise use T3 Code's default. */
import { ProjectId, SoftwareModel } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { burrowWhere } from '../commands/burrows';
import { defineCommand } from '../commit/types';
import { projects } from '../db/schema/index';
import { conflict, forbidden } from '../lib/errors';
import { stageSetup } from './models';
import { LANDED, stageDone } from './record';
import { roadmapApproved } from './roadmap';
import { isEnded, lockProject } from './save';

export const setDefaultReviewer = defineCommand({
  name: 'project.default_reviewer',
  schema: z.object({ projectId: ProjectId, reviewer: SoftwareModel }),
  requiredKey: () => ({ keyId: 'burrow.manage', attempt: 'choose a reviewer for this project', where: null }),
  async apply(tx, ctx, input) {
    const project = await lockProject(tx, ctx, input.projectId);
    if (ctx.actor.kind !== 'person' || ctx.actor.id !== project.personId)
      throw forbidden('Only the project owner can choose a reviewer.');
    if (isEnded(project) || !roadmapApproved(project))
      throw conflict('This project needs an open, approved roadmap.');

    let changed = 0;
    const milestones = project.milestones.map((m) => {
      if (LANDED.includes(m.state)) return m;
      const software = { ...m.software };
      for (const stage of m.stages) {
        const setup = stageSetup(m, stage);
        if (stageDone(m, stage) || setup.reviewers.length) continue;
        software[stage] = { ...setup, reviewers: [input.reviewer] };
        changed++;
      }
      return { ...m, software };
    });
    if (changed) {
      // Changing who reviews is not progress on a step. Keep its idle clock and any launch already sent.
      await tx.update(projects).set({ milestones, updatedAt: ctx.now }).where(eq(projects.id, project.id));
      await ctx.emit({
        type: 'burrow.software_setup_changed',
        kind: 'System',
        text: 'Chose a reviewer for a project',
        where: burrowWhere(ctx.services, ctx.burrow.slug),
        payload: { projectId: project.id, stages: changed, reviewer: input.reviewer.model },
      });
    }
    return { changed };
  },
});
