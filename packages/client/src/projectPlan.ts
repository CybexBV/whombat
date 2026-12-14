/**
 * A software project's plan (Whombat docs/decisions/projects.md) as the apps show it: its card in the chat, which marks
 * the project's start and end and never repeats the live status (the strip on top of the thread says what is being done
 * now), and the project's own pane or sheet, which shows the whole project: what it is for, its steps with who builds
 * and reviews them, what came out of them, and what happened when. Pure, in words the web and the phone draw alike.
 */
import {
  formatClock,
  type Plan,
  type PlanProject,
  type PlanProjectEvent,
  type PlanProjectStep,
  type ProjectWork,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { WORK_AREA_WORDS } from './i18n/messages/chatWork/work';
import { relativeDay } from './managed/backup-options';
import { type ProjectCardView, type ProjectTone, projectCard } from './projectWork';

const words = (locale?: string | null) => clientTree(locale, WORK_AREA_WORDS).projectPlan;

/** The project plan's own words in a locale, for the apps' buttons and headings. */
export const projectPlanWords = words;

/** A plan that is a project's roadmap: the plan with its project. */
export type ProjectPlan = Plan & { project: PlanProject };

/** Whether a plan is a project's roadmap (from a Whombat that sends its project). Pure. */
export const isProjectPlan = (plan: Plan): plan is ProjectPlan => !!plan.project;

/** “14:21” today, else “yesterday 14:21”, “Monday 09:10”, or the date and time. Pure. */
export function projectWhen(at: string, now: Date, timeZone: string, locale?: string | null): string {
  const clock = formatClock(at, timeZone);
  const day = relativeDay(at, now, locale);
  const today = relativeDay(now.toISOString(), now, locale);
  return day === today ? clock : `${day} ${clock}`;
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** How a project's state reads as a dot: at work, waiting for the person, or calm. */
export function projectPlanTone(project: Pick<PlanProject, 'state'>, work: ProjectWork | null): ProjectTone {
  if (work) return work.needsYou ? 'warn' : work.state === 'running' && work.live ? 'live' : 'calm';
  if (project.state === 'roadmap') return 'warn';
  return project.state === 'running' ? 'live' : 'calm';
}

/** “Gemini 4 Neon builds · Opus 5.5 reviews · a council must agree”, for a step. Pure. */
export function projectStepWho(step: PlanProjectStep, locale?: string | null): string {
  const w = words(locale);
  return [
    step.builder ? interpolate(w.builds, { who: step.builder }) : null,
    step.reviewers.length ? interpolate(w.reviews, { who: [...new Set(step.reviewers)].join(', ') }) : null,
    step.council ? w.council : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/* The card in the chat --------------------------------------------------------------------------------------------- */

export interface ProjectPlanCardView {
  /** “Project · CybexBV/whombat”. */
  kind: string;
  title: string;
  /** What it is for; null when the brief doesn't say. */
  goal: string | null;
  /** “3 steps · Gemini 4 Neon builds · Opus 5.5 reviews”. */
  meta: string;
  /** The project's state in a word; shown only where it says more than the strip on top (before and after the work). */
  state: string;
  tone: ProjectTone;
  /** Before the Go ahead: the steps it will run, for the person to read before saying yes. */
  roadmap: { n: number; title: string; who: string }[] | null;
  /** After it ended: how it ended (“Done · every step landed”); null while it isn't over. */
  outcome: string | null;
}

/** The plan card of a project's roadmap. Pure. */
export function projectPlanCard(plan: ProjectPlan, locale?: string | null): ProjectPlanCardView {
  const w = words(locale);
  const p = plan.project;
  const titleOf = (id: string) => plan.steps.find((s) => s.id === id)?.title ?? '';
  const first = p.steps.find((s) => s.state === 'working') ?? p.steps[0];
  const done = p.steps.filter(
    (s) => s.state === 'landed' || s.state === 'inBeta' || s.state === 'done',
  ).length;
  const ended = p.state === 'finished' || p.state === 'withdrawn';
  return {
    kind: p.repo ? interpolate(w.kindIn, { repo: p.repo }) : w.kind,
    title: plan.title,
    goal: p.goal,
    meta: [w.steps(p.steps.length || plan.steps.length), first ? projectStepWho(first, locale) : null]
      .filter(Boolean)
      .join(' · '),
    state: w.state[p.state],
    tone: projectPlanTone(p, null),
    roadmap:
      p.state === 'interview' || p.state === 'roadmap'
        ? p.steps.map((s, i) => ({ n: i + 1, title: titleOf(s.stepId), who: projectStepWho(s, locale) }))
        : null,
    outcome:
      p.state === 'finished'
        ? w.outcome.finished
        : p.state === 'withdrawn'
          ? interpolate(w.outcome.withdrawn, { done, of: p.steps.length })
          : ended
            ? w.state[p.state]
            : null,
  };
}

/* The pane beside the thread, the sheet on the phone ---------------------------------------------------------------- */

export interface ProjectPaneStep {
  n: number;
  stepId: string;
  title: string;
  /** “Working”, “Next”, “Landed”, … */
  word: string;
  state: PlanProjectStep['state'];
  /** Its mark: at work, waiting for the person, done, failed, or still to come. */
  mark: 'live' | 'warn' | 'done' | 'failed' | 'next';
  /** “Optimisation · Gemini 4 Neon builds · Opus 5.5 reviews”. */
  who: string;
  /** For the step at work: “Task 1 of 8 · Gemini 4 Neon is building”, from the strip's own view. */
  now: string | null;
  /** Its repository when it isn't the project's. */
  repo: string | null;
}

export interface ProjectPaneResult {
  n: number;
  title: string;
  /** “Landed 14:21 · On Beta 15:02”. */
  when: string;
  summary: string | null;
  measure: string | null;
  change: string | null;
  byHand: string | null;
}

export interface ProjectPaneEvent {
  when: string;
  text: string;
}

export interface ProjectPaneView {
  title: string;
  /** “Working · started 14:21 · CybexBV/whombat”. */
  stateLine: string;
  tone: ProjectTone;
  goal: string | null;
  /** The message it came from, for “Your request”. */
  request: string | null;
  steps: ProjectPaneStep[];
  /** The step at work as the strip shows it, with its task list and its way; null while none is at work. */
  live: ProjectCardView | null;
  results: ProjectPaneResult[];
  history: ProjectPaneEvent[];
  /** “Want to change something? Tell Dusty in the chat.” */
  tell: string;
}

const LANDED: readonly PlanProjectStep['state'][] = ['landed', 'inBeta', 'done'];

function stepMark(step: PlanProjectStep, warn: boolean): ProjectPaneStep['mark'] {
  if (step.state === 'working') return warn ? 'warn' : 'live';
  if (LANDED.includes(step.state)) return 'done';
  if (step.state === 'failed' || step.state === 'stopped') return 'failed';
  return 'next';
}

const number = (n: number, locale?: string | null) =>
  new Intl.NumberFormat(locale ?? 'en', { maximumFractionDigits: 2 }).format(n);

function measureLine(step: PlanProjectStep, locale?: string | null): string | null {
  const m = step.measure;
  if (!m || m.after === null) return null;
  const w = words(locale);
  const vars = {
    name: m.name,
    before: m.before === null ? '' : number(m.before, locale),
    after: number(m.after, locale),
    target: number(m.target, locale),
  };
  return interpolate(m.before === null ? w.measureAfter : w.measure, vars);
}

function eventText(e: PlanProjectEvent, one: boolean, agent: string, locale?: string | null): string {
  const w = words(locale).event;
  switch (e.kind) {
    case 'made':
      return interpolate(w.made, { agent });
    case 'started':
      return one ? w.startedOne : interpolate(w.started, { n: e.n ?? 1 });
    case 'landed':
      return one ? w.landedOne : interpolate(w.landed, { n: e.n ?? 1 });
    case 'inBeta':
      return one ? w.inBetaOne : interpolate(w.inBeta, { n: e.n ?? 1 });
    case 'decided':
      return interpolate(w.decided, { text: e.text ?? '' });
    default:
      return w[e.kind];
  }
}

/**
 * The project's pane. `work`: its live card when the Whombat sent one (while it runs or is paused); `agent`: the
 * assistant's name; `timeZone`: the person's, for the times. Pure.
 */
export function projectPane(
  plan: ProjectPlan,
  work: ProjectWork | null,
  opts: { now: number; timeZone: string; agent: string; locale?: string | null },
): ProjectPaneView {
  const { locale, agent, timeZone } = opts;
  const now = new Date(opts.now);
  const w = words(locale);
  const p = plan.project;
  const titleOf = (id: string) => plan.steps.find((s) => s.id === id)?.title ?? '';
  const when = (at: string) => projectWhen(at, now, timeZone, locale);
  const live = work ? projectCard(work, opts.now, locale, agent) : null;
  const one = p.steps.length <= 1;
  const firstQueued = p.steps.find((s) => s.state === 'queued');
  // The live card's step is the one it says; its words go on that step's row.
  const liveStep = work?.step ? p.steps[work.step.n - 1] : undefined;
  const ended = p.state === 'finished' || p.state === 'withdrawn';
  const stateLine = [
    w.state[p.state],
    ended && p.endedAt
      ? interpolate(w.ended, { when: when(p.endedAt) })
      : p.startedAt
        ? interpolate(w.started, { when: when(p.startedAt) })
        : null,
    p.repo,
  ]
    .filter(Boolean)
    .join(' · ');
  const steps = p.steps.map((s, i): ProjectPaneStep => {
    const isLive = !!liveStep && liveStep.stepId === s.stepId;
    const word =
      s.state === 'queued'
        ? s === firstQueued && !ended
          ? w.stepState.next
          : w.stepState.queued
        : w.stepState[s.state];
    return {
      n: i + 1,
      stepId: s.stepId,
      title: titleOf(s.stepId),
      word,
      state: s.state,
      mark: stepMark(s, isLive && !!work?.needsYou),
      who: [s.kinds.map((k) => w.kinds[k]).join(', '), projectStepWho(s, locale)].filter(Boolean).join(' · '),
      now: isLive && live ? [live.taskLine, live.doing].filter(Boolean).join(' · ') || null : null,
      repo: s.repo,
    };
  });
  const results = p.steps.flatMap((s, i): ProjectPaneResult[] => {
    if (!LANDED.includes(s.state) && !s.summary) return [];
    const at = [
      s.landedAt ? interpolate(w.landedAt, { when: when(s.landedAt) }) : null,
      s.inBetaAt ? interpolate(w.inBetaAt, { when: when(s.inBetaAt) }) : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return [
      {
        n: i + 1,
        title: titleOf(s.stepId),
        when: at,
        summary: s.summary,
        measure: measureLine(s, locale),
        change: s.change,
        byHand: s.byHand ? interpolate(w.byHand, { text: s.byHand }) : null,
      },
    ];
  });
  return {
    title: plan.title,
    stateLine: cap(stateLine),
    tone: projectPlanTone(p, work),
    goal: p.goal,
    request: p.request ?? plan.source?.messageId ?? null,
    steps,
    live: live && work?.state === 'running' ? live : null,
    results,
    history: p.history.map((e) => ({ when: when(e.at), text: eventText(e, one, agent, locale) })),
    tell: interpolate(w.tell, { agent }),
  };
}
