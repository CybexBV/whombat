/**
 * Failed tries of a milestone (docs/decisions/projects.md): a stage that didn't pass sends the same lead back, a try that
 * ended unfinished starts the stage again with a new lead, and a landing that didn't go through keeps what passed. The
 * third of a kind stops the milestone and pauses the project for the person.
 */
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { attemptOf, clearStage, type LeadReport, MAX_TRIES, stageKey, stageTriesOf } from './record';
import { endLeads, endReviews, pause, saveMilestones, saveOne } from './save';

/** Why a stage didn't pass, as the lead is told. */
export type StageFail =
  | 'order'
  | 'review'
  | 'ci'
  | 'target'
  | 'no_number'
  | 'no_check'
  | 'unknown'
  | 'base'
  /** Told to land, it didn't. */
  | 'landing'
  /** Failed tries whose stage starts again with a new lead: the run ended unfinished, T3 Code refused the launch, or
   * GitHub didn't have the commit to land. */
  | 'unfinished'
  | 'refused'
  | 'gone';

/**
 * A stage that didn't pass (a failed review, red checks, a missed target, a commit GitHub doesn't have, a stage
 * reported out of order): counted as a failed try; its lead, still the same thread, is told what to fix. The third
 * failed try stops the milestone and pauses the project for the person.
 */
export async function failStage(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  why: StageFail,
  detail: string | null,
): Promise<'fix' | 'stopped'> {
  const s = m.stage ?? m.stages[0] ?? 'backend';
  const fails = { ...m.fails, [s]: (m.fails[s] ?? 0) + 1 };
  const tries = stageTriesOf({ fails }, s);
  const stopped = tries >= MAX_TRIES;
  if (stopped) await endLeads(tx, ctx, project.id, m.stepId);
  await endReviews(tx, ctx, project.id, m.stepId, s);
  const next: ProjectMilestone = {
    ...m,
    fails,
    state: stopped ? 'failed' : 'running',
    handoffs: {
      ...clearStage(m, s),
      tell: stopped ? null : `fix:${s}:${tries}`,
      fixWhy: why,
      fixDetail: detail ? detail.slice(0, 2000) : null,
    },
  };
  const saved = await saveOne(tx, ctx, project, next);
  if (stopped) await pause(tx, ctx, saved, 'tries', m.stepId);
  return stopped ? 'stopped' : 'fix';
}

/**
 * A failed try: counted on the stage, whose work starts again with a new lead; the third stops the milestone and pauses
 * the project for the person. Why, and what the lead said, are kept for the turn that tells the person.
 */
export async function failTry(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  why: Extract<StageFail, 'unfinished' | 'refused' | 'gone'>,
  detail: string | null = null,
): Promise<'retry' | 'stopped'> {
  await endLeads(tx, ctx, project.id, m.stepId);
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  const fails = { ...m.fails, [stage]: (m.fails[stage] ?? 0) + 1 };
  const stopped = stageTriesOf({ fails }, stage) >= MAX_TRIES;
  const next: ProjectMilestone = {
    ...m,
    fails,
    state: stopped ? 'failed' : 'running',
    approvedCommit: null,
    handoffs: {
      ...clearStage(m, stage),
      attempt: attemptOf(m) + 1,
      ready: null,
      landTold: null,
      landedReport: null,
      landingOk: null,
      landFails: null,
      tell: null,
      told: null,
      fixWhy: why,
      fixDetail: detail ? detail.slice(0, 2000) : null,
    },
  };
  const saved = await saveMilestones(
    tx,
    ctx,
    project,
    project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
  );
  if (stopped) await pause(tx, ctx, saved, 'tries', m.stepId);
  return stopped ? 'stopped' : 'retry';
}

/**
 * Told to land, the lead's run ended without landing (a landing command the repository isn't set up for, a check it
 * runs that failed). What passed stays: the same lead fixes what blocked the landing on its branch, the last stage's
 * review and checks look at the commit it hands on (one they passed already goes straight on), then the gate and the
 * landing follow again. A stage line in the same run is that commit. The third time stops the milestone.
 */
export async function landingFailed(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  r: LeadReport,
  detail: string | null,
): Promise<'review' | 'fix' | 'stopped'> {
  const s = m.stages.at(-1) ?? m.stage ?? 'backend';
  const n = (typeof m.handoffs.landFails === 'number' ? m.handoffs.landFails : 0) + 1;
  const handoffs = {
    ...m.handoffs,
    landFails: n,
    landTold: null,
    landedReport: null,
    landingOk: null,
    ready: null,
    [stageKey(s, 'Done')]: null,
    fixWhy: 'landing',
    fixDetail: detail ? detail.slice(0, 2000) : null,
  };
  if (n >= MAX_TRIES) {
    await endLeads(tx, ctx, project.id, m.stepId);
    const saved = await saveOne(tx, ctx, project, {
      ...m,
      state: 'failed',
      stage: s,
      approvedCommit: null,
      handoffs: {
        ...clearStage({ ...m, handoffs }, s),
        attempt: attemptOf(m) + 1,
        landFails: null,
        tell: null,
        told: null,
      },
    });
    await pause(tx, ctx, saved, 'tries', m.stepId);
    return 'stopped';
  }
  const fixed = r.kind === 'stage' && r.stage === s ? r.commit.toLowerCase() : null;
  const round = Number(m.handoffs[stageKey(s, 'Round')] ?? 1) + 1;
  await saveOne(tx, ctx, project, {
    ...m,
    state: 'running',
    stage: s,
    approvedCommit: null,
    handoffs: fixed
      ? {
          ...handoffs,
          [stageKey(s, 'Commit')]: fixed,
          [stageKey(s, 'Round')]: round,
          [stageKey(s, 'At')]: ctx.at,
          tell: null,
        }
      : { ...handoffs, [stageKey(s, 'Commit')]: null, tell: `fix:${s}:landing-${n}` },
  });
  return fixed ? 'review' : 'fix';
}
