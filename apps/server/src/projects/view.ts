/**
 * The project a plan is the roadmap of, as the plan's card and pane show it (`Plan.project`, docs/decisions/projects.md):
 * what it is for, where it works, each step with who builds and reviews it and what came out of it, and what happened
 * when, all read from the project's own record. What is being done right now travels apart, on the project's live card
 * (`card.ts`). Pure: no reads, no words (the apps say it in the person's language).
 */
import {
  MessageId,
  PLAN_PROJECT_HISTORY_MAX,
  PlanProject,
  type PlanProjectEvent,
  type PlanProjectMeasure,
  type PlanProjectStep,
  type PlanProjectStepState,
  RepoFullName,
  StepId,
} from '@whombat/core';
import type { MilestoneState, ProjectMilestone, ProjectRow } from '../db/schema/index';

/** The parts of a project its plan shows. */
export type ViewProject = Pick<
  ProjectRow,
  | 'id'
  | 'state'
  | 'repo'
  | 'brief'
  | 'approval'
  | 'milestones'
  | 'decisions'
  | 'pausedAt'
  | 'createdAt'
  | 'endedAt'
>;

const STEP_STATE: Record<MilestoneState, PlanProjectStepState> = {
  queued: 'queued',
  running: 'working',
  gate: 'working',
  landing: 'working',
  landed: 'landed',
  in_beta: 'inBeta',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

/** A goal longer than this is cut at a word, with an ellipsis. */
const GOAL_MAX = 300;

const isoOf = (v: unknown): string | null => {
  if (typeof v !== 'string' && !(v instanceof Date)) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

const numberOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const repoOf = (v: string | null | undefined): string | null =>
  v && RepoFullName.safeParse(v).success ? v : null;

/** Text as one paragraph, at most `max` characters, cut at a word. Pure. */
export function shortText(text: string, max: number): string {
  const one = text.replace(/\s+/g, ' ').trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:.–-]+$/, '')}…`;
}

/** What the project is for: what counts as done when the brief says it, else the start of the request. Pure. */
export function projectGoal(brief: ViewProject['brief']): string | null {
  const success = brief.success?.trim();
  if (success) return shortText(success, GOAL_MAX);
  const goal = brief.goal?.trim();
  return goal ? shortText(goal, GOAL_MAX) : null;
}

const modelName = (m: { modelLabel?: string | null; model: string } | null | undefined): string | null =>
  m ? (m.modelLabel?.trim() || m.model).slice(0, 80) : null;

/** The number an optimisation step improves, before and after; null without one. Pure. */
function measureOf(m: ProjectMilestone): PlanProjectMeasure | null {
  if (!m.check) return null;
  return {
    name: m.check.name.slice(0, 200) || 'Measure',
    before: numberOf(m.handoffs.optimisationBefore),
    after: numberOf(m.handoffs.optimisationAfter),
    target: m.check.target,
    better: m.check.better,
  };
}

/** One step of the project, as its plan shows it. Pure. */
export function projectStepOf(m: ProjectMilestone, projectRepo: string | null): PlanProjectStep {
  const stage = m.stage ?? m.stages[0] ?? null;
  const setup = stage ? m.software?.[stage] : undefined;
  const repo = repoOf(m.repo) ?? projectRepo;
  const commit = m.landedCommit?.toLowerCase() ?? null;
  const summary = typeof m.handoffs.leadSaid === 'string' ? m.handoffs.leadSaid.trim() : '';
  return {
    stepId: m.stepId,
    state: STEP_STATE[m.state] ?? 'queued',
    kinds: [...m.stages],
    builder: modelName(setup?.builder),
    reviewers: (setup?.reviewers ?? []).flatMap((r) => modelName(r) ?? []).slice(0, 6),
    council: m.councils.some((c) => c.required),
    repo: m.repo && repoOf(m.repo) !== projectRepo ? repoOf(m.repo) : null,
    landedAt: isoOf(m.landedAt),
    inBetaAt: isoOf(m.inBetaAt),
    summary: summary ? shortText(summary, 600) : null,
    measure: measureOf(m),
    change:
      repo && commit && /^[0-9a-f]{7,64}$/.test(commit)
        ? `https://github.com/${repo}/commit/${commit}`
        : null,
    byHand: m.byHand?.trim() ? shortText(m.byHand, 400) : null,
  };
}

/**
 * What happened, the newest first: made, the person's Go ahead, each step's start, landing and Beta, the decisions a
 * council or the person took, a pause, the end. `order`: the plan's step ids, for the steps' numbers. Pure.
 */
export function projectHistory(project: ViewProject, order: readonly string[]): PlanProjectEvent[] {
  const out: PlanProjectEvent[] = [];
  const add = (
    at: unknown,
    kind: PlanProjectEvent['kind'],
    n: number | null = null,
    text: string | null = null,
  ) => {
    const when = isoOf(at);
    if (when) out.push({ at: when, kind, n, text });
  };
  add(project.createdAt, 'made');
  add(project.approval?.at, 'approved');
  project.milestones.forEach((m, i) => {
    const at = order.indexOf(m.stepId);
    const n = (at >= 0 ? at : i) + 1;
    if (m.state !== 'queued') add(m.handoffs.buildAt, 'started', n);
    add(m.landedAt, 'landed', n);
    add(m.inBetaAt, 'inBeta', n);
  });
  for (const d of project.decisions)
    if (d.level !== 'small') add(d.at, 'decided', null, shortText(d.title, 200) || null);
  if (project.state === 'paused') add(project.pausedAt, 'paused');
  if (project.state === 'finished' || project.state === 'withdrawn') add(project.endedAt, project.state);
  // Newest first; at the same moment the later one in the project's life first (Go ahead after made).
  return out
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.at < b.e.at ? 1 : a.e.at > b.e.at ? -1 : b.i - a.i))
    .slice(0, PLAN_PROJECT_HISTORY_MAX)
    .map(({ e }) => e);
}

/**
 * The project of a plan, as the plan carries it; null when its record doesn't fit what the apps read, so an odd record
 * never keeps the plan itself from being saved or sent. `order`: the plan's step ids in its order. Pure.
 */
export function planProjectOf(project: ViewProject, order: readonly string[]): PlanProject | null {
  const repo = repoOf(project.repo);
  const steps = project.milestones.filter((m) => StepId.safeParse(m.stepId).success);
  const byStep = new Map(steps.map((m) => [m.stepId, m]));
  // The plan's order; a milestone the plan lost still shows, after the rest.
  const ordered = [
    ...order.flatMap((id) => byStep.get(id) ?? []),
    ...steps.filter((m) => !order.includes(m.stepId)),
  ];
  const view = PlanProject.safeParse({
    id: project.id,
    state: project.state,
    repo,
    goal: projectGoal(project.brief),
    request: MessageId.safeParse(project.brief.fromPrompt).success
      ? (project.brief.fromPrompt ?? null)
      : null,
    startedAt: isoOf(project.approval?.at),
    endedAt: isoOf(project.endedAt),
    steps: ordered.slice(0, 30).map((m) => projectStepOf(m, repo)),
    history: projectHistory(project, order),
  });
  return view.success ? view.data : null;
}
