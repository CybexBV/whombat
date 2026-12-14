/**
 * A project's brief and roadmap (docs/decisions/projects.md): what the interview still misses, the roadmap's
 * fingerprint (what the person approves), and the plan's steps as the record says they are. Only this module and the
 * project's commands write a project's plan (`roadmap: 'project'`).
 */
import { createHash } from 'node:crypto';
import { PROJECT_BRIEF_FIELDS, PROJECT_BRIEF_REQUIRED, type ProjectMilestoneInput } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import {
  type MilestoneCheck,
  type MilestoneState,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  plans,
} from '../db/schema/index';
import { movePlanCardMessage } from '../domain/card-move';
import { commandWriter, newStep, type PlanRow, type StoredStep, savePlan } from '../domain/plans';
import { type ServerMessageKey, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { ownModelsKey } from './models';
import { AT_WORK, billingHeld, type MilestonePhase, phaseOf, stageTriesOf } from './record';

/** What the plan card says of a milestone at work, live: the phase it is in. */
const PHASE_LABEL: Record<MilestonePhase, ServerMessageKey> = {
  repo: 'project.step.waitingRepo',
  building: 'project.phase.building',
  fixing: 'project.phase.fixing',
  reviewStart: 'project.phase.reviewStart',
  review: 'project.phase.review',
  checks: 'project.phase.checks',
  capped: 'project.phase.capped',
  gate: 'project.step.gate',
  landing: 'project.step.landing',
  beta: 'project.phase.beta',
};

/** What the interview hasn't filled yet: brief fields, and the T3 Code project the work happens in. Pure. */
export function missingOf(project: Pick<ProjectRow, 'brief' | 't3ProjectId' | 'repo'>): string[] {
  const missing: string[] = PROJECT_BRIEF_REQUIRED.filter((f) => !project.brief[f]?.trim());
  if (!project.t3ProjectId || !project.repo) missing.push('project');
  return missing;
}

/** What the person approves: the milestones, the sensitive list, the brief and the repository. Pure, stable. */
export function roadmapFingerprint(
  milestones: readonly Pick<
    ProjectMilestone,
    | 'stepId'
    | 'stages'
    | 'doneCheck'
    | 'uses'
    | 'sensitive'
    | 'check'
    | 'councils'
    | 'repo'
    | 'byHand'
    | 'parallelWithPrevious'
    | 'needs'
    | 'paths'
  >[],
  titles: ReadonlyMap<string, string>,
  sensitive: readonly string[],
  place: Pick<ProjectRow, 'brief' | 'repo'>,
): string {
  const body = JSON.stringify({
    repo: place.repo,
    brief: PROJECT_BRIEF_FIELDS.map((f) => place.brief[f] ?? ''),
    milestones: milestones.map((m) => ({
      title: titles.get(m.stepId) ?? '',
      stages: m.stages,
      doneCheck: m.doneCheck,
      uses: m.uses,
      ...(m.parallelWithPrevious ? { parallelWithPrevious: true } : {}),
      // Only a roadmap drafted with its order has these, so a roadmap from before keeps its fingerprint.
      ...(m.needs
        ? {
            needs: [...new Set(m.needs.map((id) => milestones.findIndex((x) => x.stepId === id) + 1))].sort(
              (a, b) => a - b,
            ),
          }
        : {}),
      ...(m.paths?.length ? { paths: [...m.paths].sort() } : {}),
      sensitive: [...m.sensitive].sort(),
      check: checkKey(m.check),
      councils: m.councils.map((c) => ({ title: c.title, question: c.question, required: c.required })),
      ...(m.repo ? { repo: m.repo } : {}),
      // Only a milestone that names it has it, so a roadmap from before keeps its fingerprint.
      ...(m.byHand ? { byHand: m.byHand } : {}),
    })),
    sensitive: [...sensitive].sort(),
    // Only a project with its own builders has the key, so a roadmap from before keeps its fingerprint.
    ...(ownModelsKey(place.brief) ? { software: ownModelsKey(place.brief) } : {}),
  });
  return createHash('sha256').update(body).digest('hex').slice(0, 32);
}

/**
 * A milestone's named check in one fixed order: the database keeps an object's keys in an order of its own, so the
 * same check read back must still compare equal. Pure.
 */
export const checkKey = (c: MilestoneCheck | null | undefined) =>
  c ? JSON.stringify([c.name, c.target, c.better]) : null;

/** Whether the person's approval covers the roadmap as it is now. Pure. */
export function roadmapApproved(project: Pick<ProjectRow, 'approval' | 'fingerprint'>): boolean {
  return !!project.approval && !!project.fingerprint && project.approval.fingerprint === project.fingerprint;
}

/**
 * Whether a change to an approved roadmap stays inside what the person approved, so their Go ahead still covers it: the
 * same brief (goal, scope and who builds), the same repository and T3 Code project, every step in a repository the
 * roadmap already worked in, and every required council of a step not finished yet still on the roadmap. The steps, their
 * order, stages, checks and sensitive files are Whombat's to change as the work teaches it; the person hears of it in a
 * line. Pure.
 */
export function keepsApproval(
  before: Pick<
    ProjectRow,
    'approval' | 'fingerprint' | 'brief' | 'repo' | 'connectionId' | 't3ProjectId' | 'milestones'
  >,
  after: Pick<ProjectRow, 'brief' | 'repo' | 'connectionId' | 't3ProjectId' | 'milestones'>,
): boolean {
  if (!roadmapApproved(before)) return false;
  const brief = (p: Pick<ProjectRow, 'brief'>) =>
    JSON.stringify([PROJECT_BRIEF_FIELDS.map((f) => p.brief[f] ?? ''), ownModelsKey(p.brief)]);
  if (
    brief(before) !== brief(after) ||
    before.repo !== after.repo ||
    before.connectionId !== after.connectionId ||
    before.t3ProjectId !== after.t3ProjectId
  )
    return false;
  const repoOf = (m: Pick<ProjectMilestone, 'repo'>) => (m.repo ?? before.repo ?? '').trim().toLowerCase();
  const repos = new Set([(before.repo ?? '').trim().toLowerCase(), ...before.milestones.map(repoOf)]);
  if (after.milestones.some((m) => !repos.has(repoOf(m)))) return false;
  const key = (c: ProjectMilestone['councils'][number]) => JSON.stringify([c.title, c.question]);
  const required = new Set(after.milestones.flatMap((m) => m.councils.filter((c) => c.required).map(key)));
  return before.milestones
    .filter((m) => m.state !== 'done' && m.state !== 'in_beta')
    .every((m) => m.councils.every((c) => !c.required || required.has(key(c))));
}

/**
 * Whether a milestone's work may go on: under the roadmap as approved now, or, while a redraft waits for the person's
 * Go ahead, the milestone already at work under the approval it started with (a started milestone can't change in a
 * redraft, so what was approved for it still holds). Nothing new starts until the Go ahead. Pure.
 */
export function workGoesOn(
  project: Pick<ProjectRow, 'approval' | 'fingerprint'>,
  m: Pick<ProjectMilestone, 'state'> | null | undefined,
): boolean {
  return roadmapApproved(project) || (!!project.approval && !!m && AT_WORK.includes(m.state));
}

/** The order stages run in, whatever order the roadmap named them. Pure. */
const STAGE_ORDER = ['design', 'contract', 'bugfix', 'backend', 'frontend', 'optimisation'] as const;
export function orderedStages(stages: readonly ProjectMilestoneInput['stages'][number][]) {
  return STAGE_ORDER.filter((s) => stages.includes(s));
}

/** What the plan card shows for each milestone state: its step state and the catalog key of its label. */
const STATE_STEP: Record<MilestoneState, { state: StoredStep['state']; label: ServerMessageKey }> = {
  queued: { state: 'queued', label: 'project.step.queued' },
  running: { state: 'active', label: 'project.step.running' },
  gate: { state: 'active', label: 'project.step.gate' },
  landing: { state: 'active', label: 'project.step.landing' },
  landed: { state: 'active', label: 'project.phase.beta' },
  in_beta: { state: 'done', label: 'project.step.inBeta' },
  done: { state: 'done', label: 'project.step.done' },
  failed: { state: 'blocked', label: 'project.step.stopped' },
  stopped: { state: 'blocked', label: 'project.step.stopped' },
};

const STAGE_LABEL: Record<ProjectStage, ServerMessageKey> = {
  design: 'project.stage.design',
  contract: 'project.stage.contract',
  bugfix: 'project.stage.bugfix',
  backend: 'project.stage.backend',
  frontend: 'project.stage.frontend',
  optimisation: 'project.stage.optimisation',
};

const ASK_LABEL: Record<
  NonNullable<ProjectRow['ask']>['kind'],
  { label: ServerMessageKey; note: ServerMessageKey }
> = {
  roadmap: { label: 'project.ask.roadmap.label', note: 'project.ask.roadmap.note' },
  design: { label: 'project.ask.design.label', note: 'project.ask.design.note' },
  contract: { label: 'project.ask.contract.label', note: 'project.ask.contract.note' },
  sensitive: { label: 'project.ask.sensitive.label', note: 'project.ask.sensitive.note' },
};

/**
 * The plan's steps as the record says, in the Whombat's language: each milestone's state (the one at work with the
 * phase it is in, so the card shows how far it is), and the one step that waits for the person. While the project is
 * paused, no step stays `active` (which would show the assistant as working): a brake pause shows as blocked, a pause
 * by the person as queued, both labelled Paused. Pure.
 */
export function stepsFromRecord(
  project: Pick<ProjectRow, 'milestones' | 'ask'> & Partial<Pick<ProjectRow, 'state' | 'pausedWhy'>>,
  steps: readonly StoredStep[],
  locale: string | null = null,
): StoredStep[] {
  const t = (key: ServerMessageKey, vars?: Record<string, string | number>) => tServer(locale, key, vars);
  const paused = project.state === 'paused';
  return steps.map((step) => {
    const m = project.milestones.find((x) => x.stepId === step.id);
    if (!m) return step.state === 'cancelled' ? { ...step, stateLabel: t('project.step.cancelled') } : step;
    if (project.ask?.stepId === step.id) {
      const ask = ASK_LABEL[project.ask.kind];
      return { ...step, state: 'gate', stateLabel: t(ask.label), note: t(ask.note) };
    }
    const shown = STATE_STEP[m.state];
    if (paused && shown.state === 'active') {
      const label = t('project.step.paused');
      const stateLabel = m.state === 'running' && m.stage ? `${t(STAGE_LABEL[m.stage])} · ${label}` : label;
      const state: StoredStep['state'] =
        project.pausedWhy && project.pausedWhy !== 'person' ? 'blocked' : 'queued';
      return { ...step, state, stateLabel, note: null };
    }
    // Waiting for another project's step on the same repository: a queued step, or one at work that went on again.
    if (
      !paused &&
      (m.state === 'queued' || AT_WORK.includes(m.state)) &&
      typeof m.handoffs.waitingForProject === 'string'
    ) {
      return {
        ...step,
        state: 'queued',
        stateLabel: t('project.step.waitingRepo'),
        note: t(
          m.handoffs.waitingForPaused ? 'project.step.waitingRepoPausedNote' : 'project.step.waitingRepoNote',
          {
            project: m.handoffs.waitingForProject,
          },
        ),
      };
    }
    if (billingHeld(m))
      return {
        ...step,
        state: 'blocked',
        stateLabel: t('project.phase.billing'),
        note: t('project.phase.billingHelp'),
      };
    const phase = phaseOf(m);
    if (phase === 'gate' && m.handoffs.councilCappedDay && m.councils.some((c) => !c.councilId))
      return {
        ...step,
        state: shown.state,
        stateLabel: t('project.phase.capped'),
        note: t('project.phase.councilTomorrow'),
      };
    const review = m.councils.find((c) => c.hold) ?? m.councils.find((c) => c.required || c.reviewCommit);
    if (
      review &&
      (phase === 'gate' ||
        (review.hold && (phase === 'fixing' || phase === 'review' || phase === 'reviewStart')))
    ) {
      const fixing = phase === 'fixing';
      return {
        ...step,
        state: shown.state,
        stateLabel: t(fixing ? 'project.phase.fixCouncil' : 'project.phase.verifyCouncil'),
        note: t(fixing ? 'project.phase.fixCouncilNote' : 'project.phase.verifyCouncilNote', {
          condition: (review.hold?.condition ?? review.title).replace(/\s+/g, ' ').slice(0, 170),
        }),
      };
    }
    const retry = m.stage && stageTriesOf(m, m.stage) > 0;
    const label = t(
      phase === 'review' && retry ? 'project.phase.rechecking' : phase ? PHASE_LABEL[phase] : shown.label,
      {
        round: m.stage ? Math.max(1, stageTriesOf(m, m.stage)) : 1,
      },
    );
    const stateLabel = m.state === 'running' && m.stage ? `${t(STAGE_LABEL[m.stage])} · ${label}` : label;
    const note =
      phase === 'fixing'
        ? t(
            m.handoffs.fixWhy === 'review'
              ? 'project.phase.fixReview'
              : m.handoffs.fixWhy === 'ci'
                ? 'project.phase.fixCheck'
                : 'project.phase.fixOther',
          )
        : null;
    return { ...step, state: shown.state, stateLabel, note };
  });
}

/** Writes the plan's steps from the record (and new titles or steps when given), as the project. */
export async function syncPlan(
  ctx: ApplyContext,
  plan: PlanRow,
  project: Pick<ProjectRow, 'milestones' | 'ask'> & Partial<Pick<ProjectRow, 'state' | 'pausedWhy'>>,
  steps: readonly StoredStep[] = plan.steps,
): Promise<void> {
  const locale = await burrowLocale(ctx.services, ctx.burrow.id);
  await savePlan(commandWriter(ctx), plan, {
    steps: stepsFromRecord(project, steps, locale),
    text: null,
    roadmap: 'project',
  });
}

/** Moves a project's buried plan card to the end of its thread and updates `plans.messageId`. */
export async function movePlanToEnd(
  ctx: ApplyContext,
  plan: Pick<PlanRow, 'id' | 'messageId'>,
): Promise<void> {
  if (!plan.messageId) return;
  const moved = await movePlanCardMessage(ctx, plan.id, plan.messageId);
  if (moved && moved !== plan.messageId)
    await ctx.tx.update(plans).set({ messageId: moved }).where(eq(plans.id, plan.id));
}

/** A new plan step for a milestone title. */
export const roadmapStep = (id: string, title: string, at: string) => newStep(id, title, at);
