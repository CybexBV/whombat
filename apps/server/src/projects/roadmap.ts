/**
 * A project's brief and roadmap (docs/decisions/projects.md): what the interview still misses, the roadmap's
 * fingerprint (what the person approves), and the plan's steps as the record says they are. Only this module and the
 * project's commands write a project's plan (`roadmap: 'project'`).
 */
import { createHash } from 'node:crypto';
import { PROJECT_BRIEF_FIELDS, type ProjectMilestoneInput } from '@whombat/core';
import type { ApplyContext } from '../commit/types';
import type { MilestoneState, ProjectMilestone, ProjectRow } from '../db/schema/index';
import { commandWriter, newStep, type PlanRow, type StoredStep, savePlan } from '../domain/plans';

/** What the interview hasn't filled yet: brief fields, and the T3 Code project the work happens in. Pure. */
export function missingOf(project: Pick<ProjectRow, 'brief' | 't3ProjectId' | 'repo'>): string[] {
  const missing: string[] = PROJECT_BRIEF_FIELDS.filter((f) => !project.brief[f]?.trim());
  if (!project.t3ProjectId || !project.repo) missing.push('project');
  return missing;
}

/** What the person approves: the milestones as drafted and the sensitive list. Pure and stable. */
export function roadmapFingerprint(
  milestones: readonly Pick<
    ProjectMilestone,
    'stepId' | 'stages' | 'doneCheck' | 'uses' | 'sensitive' | 'check' | 'councils'
  >[],
  titles: ReadonlyMap<string, string>,
  sensitive: readonly string[],
): string {
  const body = JSON.stringify({
    milestones: milestones.map((m) => ({
      title: titles.get(m.stepId) ?? '',
      stages: m.stages,
      doneCheck: m.doneCheck,
      uses: m.uses,
      sensitive: [...m.sensitive].sort(),
      check: m.check,
      councils: m.councils.map((c) => ({ title: c.title, question: c.question })),
    })),
    sensitive: [...sensitive].sort(),
  });
  return createHash('sha256').update(body).digest('hex').slice(0, 32);
}

/** Whether the person's approval covers the roadmap as it is now. Pure. */
export function roadmapApproved(project: Pick<ProjectRow, 'approval' | 'fingerprint'>): boolean {
  return !!project.approval && !!project.fingerprint && project.approval.fingerprint === project.fingerprint;
}

/** The order stages run in, whatever order the roadmap named them. Pure. */
const STAGE_ORDER = ['design', 'contract', 'backend', 'frontend', 'optimisation'] as const;
export function orderedStages(stages: readonly ProjectMilestoneInput['stages'][number][]) {
  return STAGE_ORDER.filter((s) => stages.includes(s));
}

const STATE_STEP: Record<MilestoneState, { state: StoredStep['state']; label: string }> = {
  queued: { state: 'queued', label: 'Queued' },
  running: { state: 'active', label: 'In progress' },
  gate: { state: 'active', label: 'Checking' },
  landing: { state: 'active', label: 'Landing' },
  landed: { state: 'active', label: 'Landed' },
  in_beta: { state: 'done', label: 'In Beta' },
  done: { state: 'done', label: 'Done' },
  failed: { state: 'blocked', label: 'Stopped' },
  stopped: { state: 'blocked', label: 'Stopped' },
};

const ASK_LABEL: Record<NonNullable<ProjectRow['ask']>['kind'], { label: string; note: string }> = {
  roadmap: { label: 'Needs your go-ahead', note: 'Go ahead approves the whole roadmap.' },
  design: { label: 'Approve the design', note: 'Go ahead approves the design as committed.' },
  contract: { label: 'Approve the contract', note: 'Go ahead approves the contract as committed.' },
  sensitive: { label: 'Needs your yes', note: 'It changes sensitive files. Go ahead lets it land.' },
};

/** The plan's steps as the record says: each milestone's state, and the one step that waits for the person. Pure. */
export function stepsFromRecord(
  project: Pick<ProjectRow, 'milestones' | 'ask'>,
  steps: readonly StoredStep[],
): StoredStep[] {
  return steps.map((step) => {
    const m = project.milestones.find((x) => x.stepId === step.id);
    if (!m) return step;
    if (project.ask?.stepId === step.id) {
      const ask = ASK_LABEL[project.ask.kind];
      return { ...step, state: 'gate', stateLabel: ask.label, note: ask.note };
    }
    const shown = STATE_STEP[m.state];
    const label = m.state === 'running' && m.stage ? stageLabel(m.stage) : shown.label;
    return { ...step, state: shown.state, stateLabel: label, note: null };
  });
}

const stageLabel = (stage: string) => `${stage[0]?.toUpperCase() ?? ''}${stage.slice(1)}`;

/** Writes the plan's steps from the record (and new titles or steps when given), as the project. */
export async function syncPlan(
  ctx: ApplyContext,
  plan: PlanRow,
  project: Pick<ProjectRow, 'milestones' | 'ask'>,
  steps: readonly StoredStep[] = plan.steps,
): Promise<void> {
  await savePlan(commandWriter(ctx), plan, {
    steps: stepsFromRecord(project, steps),
    text: null,
    roadmap: 'project',
  });
}

/** A new plan step for a milestone title. */
export const roadmapStep = (id: string, title: string, at: string) => newStep(id, title, at);
