/**
 * The line a thread's row says while work goes on from it: who is at work (a council, a checklist of tasks, T3 Code),
 * what they do now in a few words, how far along it is, and when it waits for the person; and the council card's steps.
 * Shared by web and mobile. Pure.
 */
import type {
  ChatThread,
  CouncilKind,
  CouncilStage,
  Handoff,
  ProjectWork,
  ThreadWork,
  ThreadWorkMember,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { currentStep, handoffMinutes, pullRequestLabel, T3_CODE_NAME } from './handoff';
import { clientTree } from './i18n/catalog';
import { CARDS_AREA_WORDS } from './i18n/messages/chatWork/cards';
import { WORK_AREA_WORDS } from './i18n/messages/chatWork/work';
import { jobDoing } from './job';
import { projectDoing } from './projectWork';

/** The work line's words in a locale (English when none is given). */
const lineWords = (locale?: string | null) => clientTree(locale, WORK_AREA_WORDS).workLine;
type LineWords = ReturnType<typeof lineWords>;

/* The work line ----------------------------------------------------------------------------------------------------- */

/** How a row draws how far along the work is. */
export type WorkProgress =
  /** A bar of segments: `done` full, `working` breathing, the rest empty. */
  | { kind: 'steps'; done: number; working: number; total: number }
  /** Work with no count (T3 Code): a soft sweep says it moves. */
  | { kind: 'sweep' }
  | null;

export interface WorkLine {
  /** `Council`, `Tasks`, `T3 Code`: the first word, a little stronger. */
  who: string;
  /** After it: `2 of 3 answered`, `running the tests`, `needs your go-ahead`. */
  text: string;
  /** `warn`: it waits for the person (amber); `live`: at work; `calm`: waits for something else. */
  tone: 'live' | 'warn' | 'calm';
  /** The clock's start (`12m`); null without one. */
  since: number | null;
  progress: WorkProgress;
  /** A council's members, its marks in the row. */
  members: readonly ThreadWorkMember[];
  /** Every word once, for a screen reader: “Council, 2 of 3 answered, 12 minutes”. */
  spoken: string;
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

const lowerFirst = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);

/** A council's stage, as its row says it. */
function councilText(
  w: Extract<ThreadWork, { kind: 'council' }>,
  words: LineWords,
): { text: string; tone: WorkLine['tone'] } {
  const count = w.of ? interpolate(words.answered, { answered: w.answered, of: w.of }) : null;
  switch (w.stage) {
    case 'research':
      return { text: count ?? words.looking, tone: 'live' };
    case 'agree':
      return { text: [words.agreeing, count].filter(Boolean).join(' · '), tone: 'live' };
    case 'approve':
      return { text: words.goAhead, tone: 'warn' };
    case 'build':
      return { text: words.building, tone: 'live' };
    case 'check':
      return { text: [words.checking, count].filter(Boolean).join(' · '), tone: 'live' };
    default:
      return { text: words.finished, tone: 'calm' };
  }
}

/** What T3 Code does now, in a few words, in a locale (English when none is given): its step, else its state. */
export function handoffDoing(h: Handoff, locale?: string | null): { text: string; tone: WorkLine['tone'] } {
  const words = lineWords(locale);
  switch (h.state) {
    case 'needs_ok':
      return { text: words.needsOk, tone: 'warn' };
    case 'asked':
      return { text: words.asked, tone: 'live' };
    case 'checks': {
      const doing = jobDoing(h, locale);
      if (doing) return { text: doing, tone: 'calm' };
      const prs = h.pullRequests.map(pullRequestLabel).filter((l): l is string => !!l);
      return {
        text: prs.length ? interpolate(words.checksOn, { prs: prs.join(', ') }) : words.checks,
        tone: 'calm',
      };
    }
    case 'finishing':
      return { text: words.finishing, tone: 'live' };
    case 'ended':
      return { text: words.finished, tone: 'calm' };
    default: {
      // A failed check it fixes, else the step it is on now.
      const doing = jobDoing(h, locale);
      if (doing) return { text: doing, tone: 'live' };
      const step = currentStep(h);
      return { text: step ? lowerFirst(step.text) : words.working, tone: 'live' };
    }
  }
}

function spokenOf(who: string, text: string, since: number | null, nowMs: number, words: LineWords): string {
  const minutes = since !== null ? Math.max(1, Math.floor((nowMs - since) / 60_000)) : null;
  return [who, text, minutes ? words.minutes(minutes, { count: minutes }) : null].filter(Boolean).join(', ');
}

/**
 * The work line of a thread's row, or null when nothing goes on from it, in a locale (English when none is given). A
 * council or checklist (`thread.work`) comes before a project, and a project before a lone T3 Code hand-over; whatever
 * waits for the person wins. `handoffs`: the thread's own (`threadHandoffs`); `projects`: its own (`threadProjects`).
 */
export function threadWorkLine(
  thread: Pick<ChatThread, 'work'>,
  handoffs: readonly Handoff[],
  nowMs: number,
  locale?: string | null,
  projects: readonly ProjectWork[] = [],
): WorkLine | null {
  const words = lineWords(locale);
  const w = thread.work ?? null;
  const active = handoffs.filter((h) => h.state !== 'ended');
  const handoff = active.find((h) => h.state === 'needs_ok') ?? active[0] ?? null;
  if (w?.kind === 'council') {
    const { text, tone } = councilText(w, words);
    const since = ms(w.since);
    return {
      who: words.council,
      text,
      tone,
      since: tone === 'warn' ? null : since,
      progress:
        w.of && (w.stage === 'research' || w.stage === 'agree' || w.stage === 'check')
          ? { kind: 'steps', done: w.answered, working: w.of - w.answered, total: w.of }
          : w.stage === 'build'
            ? { kind: 'sweep' }
            : null,
      members: w.members,
      spoken: spokenOf(words.council, text, tone === 'warn' ? null : since, nowMs, words),
    };
  }
  if (w?.kind === 'tasks' && w.offered) {
    // Offered, waiting for the person's Hand over: nothing works yet, so no clock and no progress.
    const text = words.handOver(w.total, { count: w.total });
    return {
      who: words.tasks,
      text,
      tone: 'warn',
      since: null,
      progress: null,
      members: [],
      spoken: spokenOf(words.tasks, text, null, nowMs, words),
    };
  }
  if (w?.kind === 'tasks') {
    const count = interpolate(words.done, { done: w.done, total: w.total });
    const text = w.needsYou ? interpolate(words.needsOkCount, { count }) : count;
    const since = ms(w.since);
    return {
      who: words.tasks,
      text,
      tone: w.needsYou ? 'warn' : 'live',
      since,
      progress: w.total ? { kind: 'steps', done: w.done, working: w.working, total: w.total } : null,
      members: [],
      spoken: spokenOf(words.tasks, text, since, nowMs, words),
    };
  }
  const project = projects[0] ?? null;
  if (project && handoff?.state !== 'needs_ok') {
    const { text, tone } = projectDoing(project, words.projectStep, locale);
    const since = tone === 'live' ? ms(project.thread?.since) : null;
    return {
      who: words.project,
      text,
      tone,
      since,
      progress: project.steps
        ? {
            kind: 'steps',
            done: Math.min(project.done, project.steps),
            working: tone === 'live' && project.done < project.steps ? 1 : 0,
            total: project.steps,
          }
        : null,
      members: [],
      spoken: spokenOf(words.project, text, since, nowMs, words),
    };
  }
  if (handoff) {
    const { text, tone } = handoffDoing(handoff, locale);
    const doing =
      active.length > 1 && tone !== 'warn' ? interpolate(words.jobs, { text, count: active.length }) : text;
    const since = tone === 'live' ? ms(handoff.since) : null;
    return {
      who: T3_CODE_NAME,
      text: doing,
      tone,
      since,
      progress: tone === 'live' ? { kind: 'sweep' } : null,
      members: [],
      spoken: spokenOf(T3_CODE_NAME, doing, since, nowMs, words),
    };
  }
  return null;
}

/** The work line's clock: `12m`, `1h 05m`. */
export const workClock = (fromMs: number, nowMs: number): string => handoffMinutes(fromMs, nowMs);

/* The council card's steps ------------------------------------------------------------------------------------------ */

/**
 * The steps on a council's card, by what it does: an improve council looks, plans, waits for the go-ahead, builds and
 * checks; a research council researches and agrees on one answer; a review is one round and has no steps to show.
 */
const COUNCIL_STEPS: Record<CouncilKind, readonly CouncilStage[]> = {
  improve: ['research', 'agree', 'approve', 'build', 'check'],
  research: ['research', 'agree'],
  review: [],
};

/** The steps a council of this kind goes through, in a locale (English when none is given); none for a review. */
export function councilSteps(kind: CouncilKind, locale?: string | null): string[] {
  if (kind === 'review') return [];
  const words: Readonly<Record<string, string>> = clientTree(locale, CARDS_AREA_WORDS).council.steps[kind];
  return COUNCIL_STEPS[kind].map((stage) => words[stage] ?? stage);
}

/** Which of its steps a council is on (its number of steps: all done; -1: stopped, or a stage it has no step for). */
export function councilStepIndex(stage: CouncilStage, kind: CouncilKind = 'improve'): number {
  const steps = COUNCIL_STEPS[kind];
  if (stage === 'done') return steps.length;
  if (stage === 'stopped') return -1;
  return steps.indexOf(stage);
}
