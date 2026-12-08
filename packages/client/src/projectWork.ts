/**
 * A software project Whombat runs from a thread (Whombat docs/decisions/projects.md): its live card at the thread's end,
 * in words the web and the phone draw alike. The card only shows: the project's T3 Code threads are Whombat's to drive,
 * so it has none of a job card's controls. Pure, no DOM and no React Native.
 */
import type { ProjectWork } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { handoffMinutes } from './handoff';
import { clientTree } from './i18n/catalog';
import { WORK_AREA_WORDS } from './i18n/messages/chatWork/work';
import { type JobMaker, jobMaker, shortModelLabel } from './job';

const words = (locale?: string | null) => clientTree(locale, WORK_AREA_WORDS).project;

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
}

/** A project's card, in a locale (English when none). `nowMs`: the clock the “ago” counts from. */
export function projectCard(p: ProjectWork, nowMs: number, locale?: string | null): ProjectCardView {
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
