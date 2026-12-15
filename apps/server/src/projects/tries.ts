/**
 * Failed tries of a milestone (docs/decisions/projects.md): a stage that didn't pass sends the same lead back up to
 * `MAX_FIX_TRIES`, then hands over automatically once to a fresh lead from the last pushed commit for `HANDOVER_TRIES`
 * more rounds before pausing; a try that ended unfinished or stopped moving starts the stage again with a new lead
 * (three hard tries, counted apart from the review and check rounds); a landing that didn't go through keeps what
 * passed (three strikes).
 */
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import {
  attemptOf,
  clearStage,
  hardTriesOf,
  type LeadReport,
  MAX_FIX_TRIES,
  MAX_STAGE_FIXES,
  MAX_TRIES,
  stageKey,
  stageTriesOf,
} from './record';
import { endLeads, endReviews, pause, saveMilestones, saveOne } from './save';
import { addFindings } from './verification';

/** Why a stage didn't pass, as the lead is told. */
export type StageFail =
  | 'order'
  | 'review'
  | 'council'
  | 'ci'
  | 'conflict'
  | 'target'
  | 'no_number'
  | 'no_check'
  /** GitHub's side stopped a check (cancelled, timed out) again after Whombat ran it once more. */
  | 'stopped'
  | 'unknown'
  | 'base'
  /** Told to land, it didn't. */
  | 'landing'
  /** Hard tries, whose stage starts again with a new lead: the run ended unfinished, T3 Code refused the launch,
   * GitHub didn't have the commit to land, or the work reached its idle limit. */
  | 'unfinished'
  | 'refused'
  | 'gone'
  | 'stalled';

/**
 * A stage that didn't pass (a failed review, red checks, a missed target, a commit GitHub doesn't have, a stage
 * reported out of order): sends the same lead back up to `MAX_FIX_TRIES`, then hands over automatically once to a
 * fresh lead starting from the last pushed commit before ever pausing the project for the person. A review that passed
 * stays with its commit: handed on again unchanged (its checks run again), that commit goes straight to the checks.
 */
export async function failStage(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  why: StageFail,
  detail: string | null,
): Promise<'fix' | 'retry' | 'stopped'> {
  const s = m.stage ?? m.stages[0] ?? 'backend';
  const fails = { ...m.fails, [s]: (m.fails[s] ?? 0) + 1 };
  const tries = stageTriesOf({ fails }, s);
  const lastCommit =
    typeof m.handoffs[stageKey(s, 'Commit')] === 'string'
      ? (m.handoffs[stageKey(s, 'Commit')] as string)
      : null;
  const prevResume =
    typeof m.handoffs[stageKey(s, 'ResumeCommit')] === 'string'
      ? (m.handoffs[stageKey(s, 'ResumeCommit')] as string)
      : null;
  // Keep the last valid commit on GitHub so a fresh lead continues from it instead of starting over from main.
  const keepCommit = lastCommit && why !== 'unknown' && why !== 'base' ? lastCommit : prevResume;
  const handovers =
    typeof m.handoffs[stageKey(s, 'Handover')] === 'number' ? Number(m.handoffs[stageKey(s, 'Handover')]) : 0;
  const stopped = tries >= MAX_STAGE_FIXES;
  const handover = !stopped && tries >= MAX_FIX_TRIES && handovers < 1;
  if (stopped || handover) await endLeads(tx, ctx, project.id, m.stepId);
  await endReviews(tx, ctx, project.id, m.stepId, s);
  const next: ProjectMilestone = {
    ...m,
    fails,
    state: stopped ? 'failed' : 'running',
    handoffs: {
      ...clearStage(m, s),
      ...(why === 'review' && detail && lastCommit
        ? { [stageKey(s, 'Findings')]: addFindings(m, s, lastCommit, detail) }
        : {}),
      [stageKey(s, 'Reviewed')]: m.handoffs[stageKey(s, 'Reviewed')] ?? null,
      [stageKey(s, 'ResumeCommit')]: keepCommit,
      ...(handover ? { [stageKey(s, 'Handover')]: handovers + 1, attempt: attemptOf(m) + 1 } : {}),
      tell: stopped || handover ? null : `fix:${s}:${tries}`,
      ...(stopped || handover ? { told: null } : {}),
      activity: null,
      silentEnd: null,
      silentEndSince: null,
      fixWhy: why,
      fixDetail: detail ? detail.slice(0, 4000) : null,
    },
  };
  const saved = await saveOne(tx, ctx, project, next);
  if (stopped) await pause(tx, ctx, saved, 'stage_tries', m.stepId);
  return stopped ? 'stopped' : handover ? 'retry' : 'fix';
}

/**
 * A hard try: counted on the stage apart from its review and check rounds, whose work starts again with a new lead;
 * the third stops the milestone and pauses the project for the person, and so does T3 Code refusing the launch twice
 * in a row for the same reason. Why, and what the lead or T3 Code said, are kept for the turn that tells the person.
 */
export async function failTry(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  why: Extract<StageFail, 'unfinished' | 'refused' | 'gone' | 'stalled'>,
  detail: string | null = null,
): Promise<'retry' | 'stopped'> {
  await endLeads(tx, ctx, project.id, m.stepId);
  const stage = m.stage ?? m.stages[0] ?? 'backend';
  const hard = hardTriesOf(m, stage) + 1;
  const kept = detail ? detail.slice(0, 2000) : null;
  // T3 Code refusing a second time in a row for the same reason won't change by itself: stop now and say why, rather
  // than spend the third try seconds later (also the first try after the person let it go on unchanged).
  const sameRefusal =
    why === 'refused' && !!kept && m.handoffs.fixWhy === 'refused' && m.handoffs.fixDetail === kept;
  const stopped = hard >= MAX_TRIES || sameRefusal;
  const next: ProjectMilestone = {
    ...m,
    state: stopped ? 'failed' : 'running',
    approvedCommit: null,
    handoffs: {
      ...clearStage(m, stage),
      [stageKey(stage, 'Hard')]: hard,
      // If T3 Code refused to check out a saved resume commit, drop it so the next try starts cleanly from previousDone/main.
      ...(why === 'refused' ? { [stageKey(stage, 'ResumeCommit')]: null } : {}),
      attempt: attemptOf(m) + 1,
      ready: null,
      landTold: null,
      landedReport: null,
      landingOk: null,
      landFails: null,
      tell: null,
      told: null,
      activity: null,
      silentEnd: null,
      silentEndSince: null,
      fixWhy: why,
      fixDetail: kept,
    },
  };
  const saved = await saveMilestones(
    tx,
    ctx,
    project,
    project.milestones.map((x) => (x.stepId === m.stepId ? next : x)),
  );
  if (stopped) await pause(tx, ctx, saved, sameRefusal ? 'refused' : 'tries', m.stepId);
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
    activity: null,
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
        // Once the person lets it go on, the new lead starts from the work that passed, not from scratch.
        ...(m.approvedCommit ? { [stageKey(s, 'ResumeCommit')]: m.approvedCommit } : {}),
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
          [stageKey(s, 'ReviewSent')]: null,
          tell: null,
        }
      : { ...handoffs, [stageKey(s, 'Commit')]: null, tell: `fix:${s}:landing-${n}` },
  });
  return fixed ? 'review' : 'fix';
}
