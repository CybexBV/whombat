/**
 * What Whombat read of a stage's checks on GitHub, kept on the project's record: passed or why not, and the checks it
 * asked GitHub to run once more.
 */
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { PROJECT_STAGES, type ProjectMilestone, type ProjectStage } from '../db/schema/index';
import { milestoneOf, rerunsOf, stageKey, stageWaits } from './record';
import { asWhombat, lockProject, saveOne } from './save';
import { failStage } from './tries';

const Id = z.string().min(1).max(64);
const Stage = z.enum(PROJECT_STAGES);
const Commit = z.string().regex(/^[0-9a-f]{7,64}$/i);

/** Whether a result is for the stage at work, on the commit its lead handed on. */
export function current(
  m: ProjectMilestone | null,
  stage: ProjectStage,
  commit: string,
): m is ProjectMilestone {
  return (
    m?.state === 'running' &&
    m.stage === stage &&
    m.handoffs[stageKey(stage, 'Commit')] === commit.toLowerCase()
  );
}

/**
 * The repository's checks on a stage's commit, as Whombat read them on GitHub: passed, or why not. An optimisation
 * stage keeps the named check's number before and after.
 */
export const stageChecked = defineCommand({
  name: 'project.stage_check',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    commit: Commit,
    ok: z.boolean(),
    why: z
      .enum(['ci', 'conflict', 'target', 'no_number', 'no_check', 'stopped', 'unknown', 'base'])
      .optional(),
    detail: z.string().max(1000).optional(),
    before: z.number().nullable().optional(),
    after: z.number().nullable().optional(),
    /** The commit the optimisation's number before was read on, kept so a new round reads the same one. */
    base: Commit.optional(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'passed' | 'fix' | 'retry' | 'stopped' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running' || !current(m, input.stage, input.commit)) return { next: 'stale' };
    const numbers = {
      ...(input.after !== undefined
        ? { [`${input.stage}Before`]: input.before ?? null, [`${input.stage}After`]: input.after ?? null }
        : {}),
      ...(input.base ? { [`${input.stage}Base`]: input.base.toLowerCase() } : {}),
    };
    if (!input.ok) {
      const kept = { ...m, handoffs: { ...m.handoffs, ...numbers } };
      return { next: await failStage(tx, ctx, project, kept, input.why ?? 'ci', input.detail ?? null) };
    }
    // The checks may finish before the review does: both are kept on the commit.
    if (!['review', 'checks'].includes(stageWaits(m))) return { next: 'stale' };
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: { ...m.handoffs, ...numbers, [stageKey(input.stage, 'Checked')]: input.commit.toLowerCase() },
    });
    return { next: 'passed' };
  },
});

/**
 * Whombat asks GitHub to run checks its side stopped (cancelled, timed out) on a stage's commit once more: kept on the
 * record first, once per commit and check, so a restart never asks twice. Returns the checks this call may ask for.
 */
export const checksRerun = defineCommand({
  name: 'project.checks_rerun',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    commit: Commit,
    runs: z
      .array(z.object({ name: z.string().min(1).max(500), id: z.number().int().nonnegative() }))
      .min(1)
      .max(100),
  }),
  async apply(tx, ctx, input): Promise<{ ask: string[] }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running' || !current(m, input.stage, input.commit)) return { ask: [] };
    const commit = input.commit.toLowerCase();
    const kept = rerunsOf(m, commit);
    const fresh = input.runs.filter((r) => !kept[r.name]);
    if (!fresh.length) return { ask: [] };
    const runs = { ...kept, ...Object.fromEntries(fresh.map((r) => [r.name, { id: r.id, at: ctx.at }])) };
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: { ...m.handoffs, checkReruns: JSON.stringify({ commit, runs }) },
    });
    return { ask: fresh.map((r) => r.name) };
  },
});
