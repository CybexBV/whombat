/**
 * A software project Whombat runs from a thread (Whombat docs/decisions/projects.md): its live card at the thread's end,
 * in words the web and the phone draw alike. Its one button is the person's Pause, Carry on or Try again
 * (`conversations.projectControl`); the project's T3 Code threads stay Whombat's to drive. A card paused for more than
 * a day folds to one slim line. Pure, no DOM and no React Native.
 */
import type {
  HandoffPlanStep,
  ProjectControl,
  ProjectPhase,
  ProjectWork,
  ProjectWorkCheck,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { handoffMinutes } from './handoff';
import { clientTree } from './i18n/catalog';
import { WORK_AREA_WORDS } from './i18n/messages/chatWork/work';
import { type JobMaker, jobMaker, shortModelLabel } from './job';
import { relativeDay } from './managed/backup-options';

const words = (locale?: string | null) => clientTree(locale, WORK_AREA_WORDS).project;

/** The project work's own words (Show the work, All steps, …) in a locale, for the apps' buttons. */
export const projectWorkWords = words;

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** The projects at work from one Whombat thread. */
export const threadProjects = (projects: readonly ProjectWork[], rootId: string | null): ProjectWork[] =>
  projects.filter((p) => p.rootId === rootId);

/**
 * How a project's card reads: `live` while its builder or reviewer works, `warn` waiting for the person, `calm` paused
 * by them or waiting on something else (its repository, today's limit, Beta).
 */
export type ProjectTone = 'live' | 'warn' | 'calm';

export const projectTone = (p: Pick<ProjectWork, 'state' | 'needsYou' | 'live'>): ProjectTone =>
  p.needsYou ? 'warn' : p.state === 'running' && p.live ? 'live' : 'calm';

/** The phases a step waits in, whose card says since when, in the words' keys. */
const WAITS: Partial<Record<ProjectPhase, 'checks' | 'gate' | 'beta'>> = {
  checks: 'checks',
  gate: 'gate',
  beta: 'beta',
};

/** When the step began to wait in its phase, while the card says so; else null. */
const waitStart = (p: Pick<ProjectWork, 'state' | 'needsYou' | 'phase' | 'phaseAt'>): number | null =>
  p.state === 'running' && !p.needsYou && p.phase && WAITS[p.phase] ? ms(p.phaseAt) : null;

/** Whether a card's clock moves: its builder or reviewer works, or it says how long the step has waited. */
export const projectTicks = (p: ProjectWork): boolean => projectTone(p) === 'live' || waitStart(p) !== null;

/** A project paused for more than this folds to one slim line on top of its thread. */
export const PROJECT_LONG_PAUSE_MS = 24 * 60 * 60_000;

/**
 * The card as it shows the moment the person pressed its button, before the Whombat's answer replaces it: paused and
 * still, or going on. Pure.
 */
export function projectPressed(p: ProjectWork, action: 'pause' | 'resume', at: string): ProjectWork {
  if (action === 'pause')
    return {
      ...p,
      state: 'paused',
      needsYou: false,
      live: false,
      label: null,
      waiting: null,
      activity: null,
      activityAt: null,
      phase: null,
      phaseAt: null,
      tasks: [],
      helpers: [],
      checks: [],
      pausedAt: at,
      control: 'carryOn',
      beside: [],
    };
  return {
    ...p,
    state: 'running',
    needsYou: false,
    label: null,
    waiting: null,
    pausedAt: null,
    control: 'pause',
  };
}

/** “Step 5 of 8”, or null between steps. */
export const projectStepLine = (
  p: Pick<ProjectWork, 'step' | 'steps'>,
  locale?: string | null,
): string | null =>
  p.step ? interpolate(words(locale).step, { n: p.step.n, of: Math.max(p.steps, p.step.n) }) : null;

/** The card's thread part: who it is (builder or reviewer), its name in T3 Code, its page and the AI it runs on. */
export interface ProjectCardThread {
  role: string;
  title: string;
  url: string | null;
  /** “Opus 5.5”; null: T3 Code's own choice. */
  model: string | null;
  maker: JobMaker;
  program: string | null;
}

/** The card's button: which it is, what it asks the Whombat for, and its words. */
export interface ProjectCardControl {
  kind: ProjectControl;
  action: 'pause' | 'resume';
  label: string;
}

/** Another step at work beside the card's: “Step 4 of 6 · Polish”, its label and how long it has waited. */
export interface ProjectBesideRow {
  line: string;
  label: string | null;
  time: string | null;
}

export interface ProjectCardView {
  /** The project's title. */
  title: string;
  /** “Step 5 of 8”; null between steps. */
  stepLine: string | null;
  /** The step's own title (“Rooms page”). */
  stepTitle: string | null;
  /** Where the step stands, as the plan card says it (“Frontend · Being reviewed”). */
  label: string;
  /** Why it is paused, or what it waits for. */
  waiting: string | null;
  /** What its builder or reviewer does now. */
  activity: string | null;
  /** How long ago Whombat saw that (“3m ago”). */
  ago: string | null;
  tone: ProjectTone;
  /** When the thread at work started, for the card's running clock; null while nobody works on the step. */
  since: number | null;
  thread: ProjectCardThread | null;
  /** Every word a screen reader needs, once. */
  spoken: string;
  /**
   * The work on top of the thread, folded to one line: what is being done now (the task at work, the checks, why it
   * waits for the person), else the step's title.
   */
  headline: string;
  /** Under it: “Step 3 of 6 · Building · 2 more at work”. */
  sub: string;
  /** The task list of whoever works on the step now; null when there is none, or every task on it is done. */
  tasks: ProjectTaskRow[] | null;
  /** Its subagents and background commands that still work. */
  helpers: ProjectHelperRow[];
  /** GitHub's checks while the step waits for them; null otherwise. */
  checks: ProjectCheckRow[] | null;
  /** What comes after the phase it is in (“Then GitHub’s checks.”); null when nothing needs saying. */
  after: string | null;
  /** “Next: Time limits for guests”; null when no step is left to start. */
  next: string | null;
  /** The project's plan, whose card in the thread lists every step. */
  planId: string | null;
  /** The person's button; null for anyone else and on a Whombat from before it. */
  control: ProjectCardControl | null;
  /** “Waiting for checks · 12m”: the step waits for its checks, the final check or Beta; null otherwise. */
  waited: string | null;
  /** Its time alone (“12m”), for the open card's head and its activity line. */
  waitTime: string | null;
  /** “Paused since yesterday”; null while it runs. */
  pausedLine: string | null;
  /** Paused for more than a day: it folds to one slim line (its title, since when, its button). */
  longPaused: boolean;
  /** The project's other steps at work beside this one. */
  beside: ProjectBesideRow[];
}

export interface ProjectTaskRow {
  text: string;
  state: HandoffPlanStep['state'];
  /** “Show the password, now”. */
  spoken: string;
}

export interface ProjectHelperRow {
  title: string;
  kind: 'subagent' | 'shell';
  /** How long it has worked (“4m”); null when T3 Code didn't say. */
  time: string | null;
}

export interface ProjectCheckRow {
  name: string;
  state: ProjectWorkCheck['state'];
  /** “running”, “passed”, “running again”. */
  word: string;
}

/** What comes after each phase, in the words' keys; the other phases need no line. */
const THEN: Partial<Record<ProjectPhase, 'build' | 'review' | 'checks' | 'landing'>> = {
  building: 'build',
  fixing: 'build',
  reviewStart: 'review',
  review: 'review',
  checks: 'checks',
  landing: 'landing',
};

/**
 * A project's card, in a locale (English when none). `nowMs`: the clock the “ago” counts from; `agent`: the assistant's
 * name, for what to do when it waits for the person.
 */
export function projectCard(
  p: ProjectWork,
  nowMs: number,
  locale?: string | null,
  agent?: string | null,
): ProjectCardView {
  const w = words(locale);
  const stepLine = projectStepLine(p, locale);
  const tone = projectTone(p);
  const label = p.label ?? (p.state === 'paused' ? w.paused : '');
  const at = ms(p.activityAt);
  const thread = p.thread
    ? {
        role: p.thread.kind === 'review' ? w.review : w.lead,
        title: p.thread.title,
        url: p.thread.url,
        model: shortModelLabel(p.thread.program),
        maker: jobMaker(p.thread.program),
        program: p.thread.program,
      }
    : null;
  const list = p.tasks ?? [];
  // A list with every task done says nothing of what goes on now (a fix round often keeps the old list).
  const tasks =
    tone === 'live' && list.some((x) => x.state !== 'done')
      ? list.map((x) => ({ text: x.text, state: x.state, spoken: `${x.text}, ${w.task[x.state]}` }))
      : null;
  const helpers =
    tone === 'live'
      ? (p.helpers ?? [])
          .filter((h) => h.state === 'working')
          .map((h) => {
            const since = ms(h.since);
            return {
              title: h.title,
              kind: h.kind,
              time: since === null ? null : handoffMinutes(since, nowMs),
            };
          })
      : [];
  const checkList = p.state === 'running' && p.phase === 'checks' ? (p.checks ?? []) : [];
  const checks = checkList.length
    ? checkList.map((c) => ({ name: c.name, state: c.state, word: w.check[c.state] }))
    : null;
  const doing = tasks?.find((x) => x.state === 'now') ?? tasks?.find((x) => x.state === 'next') ?? null;
  const parts = (...xs: (string | null | undefined)[]) => xs.filter(Boolean).join(' · ');
  const waitFrom = waitStart(p);
  const waitKey = p.phase ? WAITS[p.phase] : undefined;
  const waitTime = waitFrom !== null ? handoffMinutes(waitFrom, nowMs) : null;
  const waited = waitTime && waitKey ? interpolate(w.waits[waitKey], { time: waitTime }) : null;
  const besideSub = (p.beside ?? []).map((b) => interpolate(w.besideSub, { n: b.n }));
  let headline: string;
  let sub: string;
  if (tone === 'warn') {
    headline = p.waiting || label || w.needsYou;
    sub = parts(stepLine, p.state === 'running' ? label : agent ? interpolate(w.tellAgent, { agent }) : null);
  } else if (checks) {
    const done = checkList.filter((c) => c.state === 'passed').length;
    headline = waited ?? w.checksRunning;
    sub = parts(stepLine, label, interpolate(w.checksDone, { done, total: checkList.length }));
  } else if (doing) {
    headline = doing.text;
    sub = parts(
      stepLine,
      label,
      helpers.length ? interpolate(w.moreAtWork, { count: helpers.length }) : null,
    );
  } else {
    headline = (tone === 'live' ? p.activity : null) ?? waited ?? p.step?.title ?? p.title;
    sub = parts(stepLine, label);
  }
  sub = parts(sub, ...besideSub);
  const pausedMs = p.state === 'paused' ? ms(p.pausedAt) : null;
  const afterKey = p.state === 'running' && !p.needsYou && !p.waiting && p.phase ? THEN[p.phase] : undefined;
  if (
    !p.needsYou &&
    p.state === 'running' &&
    (p.phase === 'review' || p.phase === 'fixing' || p.phase === 'checks')
  )
    sub = parts(sub, w.noAction);
  return {
    title: p.title,
    stepLine,
    stepTitle: p.step?.title ?? null,
    label,
    waiting: p.waiting,
    activity: p.activity,
    // Only while someone works: the clock that moves it runs only then.
    ago:
      tone === 'live' && p.activity && at !== null
        ? interpolate(w.ago, { time: handoffMinutes(at, nowMs) })
        : null,
    tone,
    since: tone === 'live' ? ms(p.thread?.since) : null,
    thread,
    spoken: p.step
      ? interpolate(w.spoken, { title: p.title, n: p.step.n, of: Math.max(p.steps, p.step.n), label })
      : [p.title, label].filter(Boolean).join(', '),
    headline,
    sub,
    tasks,
    helpers,
    checks,
    after: afterKey ? w.after[afterKey] : null,
    next: p.next ? interpolate(w.next, { title: p.next.title }) : null,
    planId: p.planId ?? null,
    control: p.control
      ? { kind: p.control, action: p.control === 'pause' ? 'pause' : 'resume', label: w.control[p.control] }
      : null,
    waited,
    waitTime,
    pausedLine:
      pausedMs !== null && p.pausedAt
        ? interpolate(w.pausedSince, { day: relativeDay(p.pausedAt, new Date(nowMs), locale) })
        : null,
    longPaused: pausedMs !== null && nowMs - pausedMs > PROJECT_LONG_PAUSE_MS,
    beside: (p.beside ?? []).map((b) => {
      const from = b.phase && WAITS[b.phase] ? ms(b.phaseAt) : null;
      return {
        line: [interpolate(w.step, { n: b.n, of: Math.max(p.steps, b.n) }), b.title].join(' · '),
        label: b.label,
        time: from !== null ? handoffMinutes(from, nowMs) : null,
      };
    }),
  };
}

/** The words of a project's row line: “step 3 of 11 · Frontend · Being reviewed”, and its tone. */
export function projectDoing(
  p: ProjectWork,
  stepWords: string,
  locale?: string | null,
): { text: string; tone: ProjectTone } {
  const step = p.step ? interpolate(stepWords, { n: p.step.n, of: Math.max(p.steps, p.step.n) }) : null;
  const label = p.label ?? (p.state === 'paused' ? words(locale).paused : null);
  return { text: [step, label].filter(Boolean).join(' · '), tone: projectTone(p) };
}
