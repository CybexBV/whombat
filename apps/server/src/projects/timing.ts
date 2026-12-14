/**
 * How long each part of a project's step took, in the server log (docs/decisions/projects.md), like a job's timing
 * (`t3code/timing.ts`): a step's build, its review, its checks, its gate, its landing and its way to Beta, each with
 * its stage, its review round and how it ended, so the effect of a change to the flow can be read from the log. Ids,
 * states and durations only: never a project's words. Each save of a project's milestones passes here, and so do a
 * resume, a Cancel and a Go ahead (`timedMilestones`), which keeps on each milestone when the phases with no time of
 * their own on the record began.
 */
import type { ProjectMilestone, ProjectStage } from '../db/schema/index';
import { LANDED, needsChecks, stageKey, stageWaits } from './record';

export type TimedPhase = 'build' | 'review' | 'checks' | 'gate' | 'landing' | 'beta';

/** One phase of a step that ended. */
export interface PhaseEnd {
  stepId: string;
  phase: TimedPhase;
  stage: ProjectStage | null;
  /** The stage's review round the phase was in (1 for its first hand-on); null outside a stage's rounds. */
  round: number | null;
  /** `passed`: the step moved on; `failed`: back to its builder, or stopped. */
  outcome: 'passed' | 'failed';
  /** Null when its start wasn't kept (a record from before) or the clocks disagree. */
  ms: number | null;
}

/** When the builder was given the stage's work (its first build or a fix), the gate began and the landing began. */
const BUILD_AT = 'buildAt';
const GATE_AT = 'gateAt';
const LANDING_AT = 'landingAt';

/** A review or check failure sends the stage back for these reasons. */
const CHECK_FAILS: ReadonlySet<string> = new Set([
  'ci',
  'conflict',
  'target',
  'no_number',
  'no_check',
  'stopped',
]);

/** Milliseconds from `from` to `to` (ISO times), or null when `from` wasn't kept or comes after `to`. Pure. */
export function spanMs(from: unknown, to: string | null | undefined): number | null {
  if (typeof from !== 'string' || typeof to !== 'string') return null;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

const roundOf = (m: ProjectMilestone, s: ProjectStage | null): number | null => {
  const r = s ? m.handoffs[stageKey(s, 'Round')] : null;
  return typeof r === 'number' ? r : null;
};

const commitOf = (m: ProjectMilestone, s: ProjectStage) => {
  const c = m.handoffs[stageKey(s, 'Commit')];
  return typeof c === 'string' ? c : null;
};

/** States after which a build didn't fail: still at work (a new builder may take over), or landed. */
const AT_WORK_OR_DONE: ReadonlySet<string> = new Set([
  'running',
  'gate',
  'landing',
  'landed',
  'in_beta',
  'done',
]);

/** The builder works on the stage: nothing handed on yet. */
const building = (m: ProjectMilestone) => m.state === 'running' && stageWaits(m) === 'work';

/** The stage's commit went back to its builder (or the step stopped) for `why`. */
const sentBack = (
  before: ProjectMilestone,
  after: ProjectMilestone,
  s: ProjectStage,
  why: (w: string) => boolean,
) =>
  (after.stage !== s || commitOf(after, s) !== commitOf(before, s)) &&
  typeof after.handoffs.fixWhy === 'string' &&
  why(after.handoffs.fixWhy);

/**
 * The phases of one milestone that ended between how it was and how it is saved now, and the milestone with the start
 * of a phase it entered kept on it. Pure.
 */
export function timePhases(
  before: ProjectMilestone | undefined,
  after: ProjectMilestone,
  at: string,
): { milestone: ProjectMilestone; ended: PhaseEnd[] } {
  const ended: PhaseEnd[] = [];
  const end = (
    phase: TimedPhase,
    stage: ProjectStage | null,
    round: number | null,
    outcome: PhaseEnd['outcome'],
    ms: number | null,
  ) => ended.push({ stepId: after.stepId, phase, stage, round, outcome, ms });
  const stamps: Record<string, string> = {};
  if (before) {
    const s = before.stage;
    // The builder handed the stage's commit on, or the step stopped while it built.
    if (s && building(before)) {
      if (after.state === 'running' && after.stage === s && stageWaits(after) !== 'work')
        end('build', s, roundOf(after, s), 'passed', spanMs(before.handoffs[BUILD_AT], at));
      else if (!AT_WORK_OR_DONE.has(after.state))
        end('build', s, roundOf(before, s), 'failed', spanMs(before.handoffs[BUILD_AT], at));
    }
    // Review and checks start together when the commit is handed on, and each ends on its own.
    const commit = s && before.state === 'running' ? commitOf(before, s) : null;
    if (s && commit) {
      const handed = before.handoffs[stageKey(s, 'At')];
      const round = roundOf(before, s);
      if (before.handoffs[stageKey(s, 'Reviewed')] !== commit) {
        if (after.stage === s && after.handoffs[stageKey(s, 'Reviewed')] === commit)
          end('review', s, round, 'passed', spanMs(handed, at));
        else if (sentBack(before, after, s, (w) => w === 'review'))
          end('review', s, round, 'failed', spanMs(handed, at));
      }
      if (needsChecks(s) && before.handoffs[stageKey(s, 'Checked')] !== commit) {
        if (after.stage === s && after.handoffs[stageKey(s, 'Checked')] === commit)
          end('checks', s, round, 'passed', spanMs(handed, at));
        else if (sentBack(before, after, s, (w) => CHECK_FAILS.has(w)))
          end('checks', s, round, 'failed', spanMs(handed, at));
      }
    }
    if (before.state === 'gate' && after.state !== 'gate')
      end(
        'gate',
        s,
        roundOf(before, s),
        after.state === 'landing' ? 'passed' : 'failed',
        spanMs(before.handoffs[GATE_AT], at),
      );
    if (before.state === 'landing' && after.state !== 'landing')
      end(
        'landing',
        s,
        roundOf(before, s),
        LANDED.includes(after.state) ? 'passed' : 'failed',
        spanMs(before.handoffs[LANDING_AT], at),
      );
    if (before.state === 'landed' && after.state === 'in_beta')
      end('beta', null, null, 'passed', spanMs(after.landedAt, after.inBetaAt ?? at));
  }
  // The start of a phase it entered: a stage's build (the first, the next stage's or a fix; a new builder taking over
  // within one round goes on with that round's), the gate, the landing.
  if (building(after) && (!before || !building(before) || before.stage !== after.stage))
    stamps[BUILD_AT] = at;
  if (after.state === 'gate' && before?.state !== 'gate') stamps[GATE_AT] = at;
  if (after.state === 'landing' && before?.state !== 'landing') stamps[LANDING_AT] = at;
  return {
    milestone: Object.keys(stamps).length ? { ...after, handoffs: { ...after.handoffs, ...stamps } } : after,
    ended,
  };
}

/** Every milestone of a save timed: the milestones to save and the phases that ended. Pure. */
export function timeSteps(
  before: readonly ProjectMilestone[],
  after: readonly ProjectMilestone[],
  at: string,
): { milestones: ProjectMilestone[]; ended: PhaseEnd[] } {
  const was = new Map(before.map((m) => [m.stepId, m]));
  const ended: PhaseEnd[] = [];
  const milestones = after.map((m) => {
    const timed = timePhases(was.get(m.stepId), m, at);
    ended.push(...timed.ended);
    return timed.milestone;
  });
  return { milestones, ended };
}

/** One log line per phase that ended, ids and numbers only. */
export function logPhaseEnds(
  log: { info(obj: object, msg?: string): void },
  projectId: string,
  ended: readonly PhaseEnd[],
): void {
  for (const e of ended) log.info({ projectId, ...e }, 'project phase ended');
}
