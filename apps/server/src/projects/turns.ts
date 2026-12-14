/**
 * A step's turn in its repository while another project's step works or lands there (`repo-lock.ts`): each command
 * reads the other projects again under the repository's lock, so two projects never both take the same turn.
 */
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { AT_WORK, milestoneOf, waitsToLand } from './record';
import { clearRepoWait, findLandingHolder, findRepoHolder, noteRepoWait } from './repo-lock';
import { asWhombat, lockProject, saveOne } from './save';

const Id = z.string().min(1).max(64);

/**
 * A step at work that went on again while another project's step held its folders: it goes on once no other
 * project's step works there, and waits its turn meanwhile, as a queued step does. Returns whether it still waits.
 */
export const repoTurn = defineCommand({
  name: 'project.repo_turn',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ waiting: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running') return { waiting: true };
    if (!m || !AT_WORK.includes(m.state) || typeof m.handoffs.waitingForProject !== 'string')
      return { waiting: false };
    const holder = await findRepoHolder(tx, ctx, project, m);
    if (holder) {
      await noteRepoWait(tx, ctx, project, m, holder);
      return { waiting: true };
    }
    // Its turn: saved as a change, so the stall clock counts from now.
    await saveOne(tx, ctx, project, { ...m, handoffs: clearRepoWait(m.handoffs) });
    return { waiting: false };
  },
});

/**
 * Whether another project's step lands in this step's repository now. Who it is stays on the step (`landingHeldBy`,
 * so waiting for it is no stall and the step says so: `landingBeside`), saved only when that changed, which starts
 * the stall clock again.
 */
export async function heldForLanding(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<boolean> {
  const heldBy = (await findLandingHolder(tx, ctx, project, m))?.title ?? null;
  if ((m.handoffs.landingHeldBy ?? null) !== heldBy)
    await saveOne(tx, ctx, project, { ...m, handoffs: { ...m.handoffs, landingHeldBy: heldBy } });
  return heldBy !== null;
}

/**
 * A step waiting to land while another project's step lands in its repository: landings go one at a time per
 * repository, so one at the gate waits there and goes through it once that one is done, and one let through the gate
 * whose order to land hasn't gone out yet (its project went on again after a pause) gets it only then. Returns whether
 * it still waits.
 */
export const landingTurn = defineCommand({
  name: 'project.landing_turn',
  schema: z.object({ projectId: Id, stepId: Id }),
  async apply(tx, ctx, input): Promise<{ waiting: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running' || !m || !waitsToLand(m)) return { waiting: false };
    return { waiting: await heldForLanding(tx, ctx, project, m) };
  },
});
