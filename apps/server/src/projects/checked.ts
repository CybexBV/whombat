/**
 * What Whombat read of a stage's checks on GitHub, kept on the project's record: passed or why not, and the checks it
 * asked GitHub to run once more.
 */
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { PROJECT_STAGES, type ProjectMilestone, type ProjectStage } from '../db/schema/index';
import { handedAtOf, milestoneOf, rerunsOf, stageKey, stageWaits } from './record';
import { asWhombat, lockProject, saveOne } from './save';
import { tellProject } from './tell';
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
 * Whether a result is for the last stage's commit waiting to land and not told to yet: at the gate, or approved with
 * its order to land still to go out (T3 Code missed it). It is read once more before every order.
 */
function beforeLanding(
  m: ProjectMilestone | null,
  stage: ProjectStage,
  commit: string,
): m is ProjectMilestone {
  const c = commit.toLowerCase();
  if (m?.stage !== stage) return false;
  if (m.state === 'gate') return m.handoffs.ready === c;
  return m.state === 'landing' && m.approvedCommit === c && m.handoffs.landTold !== c;
}

/**
 * The repository's checks on a stage's commit, as Whombat read them on GitHub: passed, or why not. A pass that came
 * only because the half hour was over is kept as provisional, and the checks are read again before the stage moves on
 * and before it lands: then a red check sends it back to the builder, also from the gate. An optimisation stage keeps
 * the named check's number before and after.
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
    /** It passed only because the half hour was over: read again before it moves on. */
    provisional: z.boolean().optional(),
  }),
  async apply(tx, ctx, input): Promise<{ next: 'stale' | 'passed' | 'fix' | 'retry' | 'stopped' }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const found = milestoneOf(project, input.stepId);
    if (project.state !== 'running') return { next: 'stale' };
    // Before its order to land the last stage's commit waits for it: a failure sends it back to its builder.
    const gate = beforeLanding(found, input.stage, input.commit);
    if (!found || (!gate && !current(found, input.stage, input.commit))) return { next: 'stale' };
    const m: ProjectMilestone = gate
      ? {
          ...found,
          state: 'running',
          approvedCommit: null,
          handoffs: { ...found.handoffs, ready: null, landTold: null, landingChecks: null },
        }
      : found;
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
    // The checks may finish before the review does: both are kept on the commit. Read again, a provisional pass
    // stands or becomes final.
    if (!['review', 'checks', 'passed'].includes(stageWaits(m))) return { next: 'stale' };
    const commit = input.commit.toLowerCase();
    await saveOne(tx, ctx, project, {
      ...found,
      handoffs: {
        ...found.handoffs,
        ...numbers,
        [stageKey(input.stage, 'Checked')]: commit,
        [stageKey(input.stage, 'Provisional')]: input.provisional ? commit : null,
        // The note of the late check it waited for is over: the card shows the landing's own news.
        ...(gate ? { landingChecks: null, activity: null } : {}),
      },
    });
    return { next: 'passed' };
  },
});

/**
 * The read before an order to land waits on a check that started since (or on GitHub's answer): kept, so the step shows
 * its checks running and the 90-minute stall sends it back to its builder, rather than waiting at the gate for ever.
 */
export const landingChecksWait = defineCommand({
  name: 'project.landing_checks_wait',
  schema: z.object({ projectId: Id, stepId: Id, stage: Stage, commit: Commit }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    const commit = input.commit.toLowerCase();
    if (
      project.state !== 'running' ||
      !beforeLanding(m, input.stage, commit) ||
      m.handoffs.landingChecks === commit
    )
      return { noted: false };
    await saveOne(tx, ctx, project, { ...m, handoffs: { ...m.handoffs, landingChecks: commit } });
    return { noted: true };
  },
});

/**
 * Whombat asks GitHub to run checks its side stopped (cancelled, timed out) on a stage's commit once more: kept on the
 * record first, once per hand-on of the commit and check, so a restart never asks twice. Returns the checks this call
 * may ask for.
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
    if (project.state !== 'running') return { ask: [] };
    if (!current(m, input.stage, input.commit) && !beforeLanding(m, input.stage, input.commit))
      return { ask: [] };
    const commit = input.commit.toLowerCase();
    const kept = rerunsOf(m, input.stage, commit);
    const fresh = input.runs.filter((r) => !kept[r.name] || kept[r.name]?.again);
    if (!fresh.length) return { ask: [] };
    // An ask GitHub didn't answer keeps its first time: the half hour to show a run counts from there.
    const runs = {
      ...kept,
      ...Object.fromEntries(fresh.map((r) => [r.name, { id: r.id, at: kept[r.name]?.at ?? ctx.at }])),
    };
    const handedAt = handedAtOf(m, input.stage);
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: { ...m.handoffs, checkReruns: JSON.stringify({ commit, handedAt, runs }) },
    });
    return { ask: fresh.map((r) => r.name) };
  },
});

/**
 * GitHub refused to run checks Whombat asked for once more: kept on their ask, so they count as refused (the builder is
 * told so once a review under way gave its verdict) rather than as waiting for a run that never comes. When GitHub
 * didn't answer the ask (`forget`), the next pass asks again, until half an hour after the first ask.
 */
export const checksRefused = defineCommand({
  name: 'project.checks_refused',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    commit: Commit,
    names: z.array(z.string().min(1).max(500)).min(1).max(100),
    forget: z.boolean().optional(),
  }),
  async apply(tx, ctx, input): Promise<{ noted: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (project.state !== 'running') return { noted: false };
    if (!current(m, input.stage, input.commit) && !beforeLanding(m, input.stage, input.commit))
      return { noted: false };
    const commit = input.commit.toLowerCase();
    const kept = rerunsOf(m, input.stage, commit);
    const names = input.names.filter((n) => kept[n] && !kept[n].refused);
    if (!names.length) return { noted: false };
    const runs = Object.fromEntries(
      Object.entries(kept).map(([n, r]) =>
        names.includes(n) ? [n, input.forget ? { ...r, again: true } : { ...r, refused: true }] : [n, r],
      ),
    );
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: {
        ...m.handoffs,
        checkReruns: JSON.stringify({ commit, handedAt: handedAtOf(m, input.stage), runs }),
      },
    });
    return { noted: true };
  },
});

/** Billing stopped the job before a single step ran. Hold this revision without spending builder attempts. */
export const checkBilling = defineCommand({
  name: 'project.check_billing',
  schema: z.object({
    projectId: Id,
    stepId: Id,
    stage: Stage,
    commit: Commit,
    blocked: z.object({ name: z.string().min(1).max(500), id: z.number().int().nonnegative() }).nullable(),
  }),
  async apply(tx, ctx, input) {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    const m = milestoneOf(project, input.stepId);
    if (
      !m ||
      project.state !== 'running' ||
      (!current(m, input.stage, input.commit) && !beforeLanding(m, input.stage, input.commit))
    )
      return { noted: false };
    const h = m.handoffs;
    const commit = input.blocked ? input.commit : null;
    if ((h.billingCommit ?? null) === commit && (h.billingJob ?? null) === (input.blocked?.id ?? null))
      return { noted: false };
    await saveOne(tx, ctx, project, {
      ...m,
      handoffs: {
        ...h,
        billingCommit: commit,
        billingJob: input.blocked?.id ?? null,
        billingName: input.blocked?.name ?? null,
        eventAt: ctx.at,
      },
    });
    if (commit && !h.billingCommit) await tellProject(ctx, project, 'project.checks.billing', m.stepId);
    return { noted: true };
  },
});
