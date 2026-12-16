/**
 * One layout for the cards in a thread (docs/decisions/chat-threads-cards.md): a status line (a mark, a word, the
 * time), a plain title, one sentence, the main button and at most two others in a fixed place, and every technical word
 * under one Details. This module says what each card's status line, title and sentence are, from the card's own data;
 * web and phone draw them. Pure.
 */
import type { Plan, PlanStep, Run } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { runNowText } from '@whombat/core/text';
import { clientTree } from './i18n/catalog';
import { CARDS_AREA_WORDS } from './i18n/messages/chatWork/cards';

/**
 * The status line's mark: a dot waiting for the person, an open ring at work, the branch arrow when handed over, a
 * tick done, a square stopped, a ring with a bar where it didn't finish, a hollow circle not started.
 */
export type CardMark = 'waiting' | 'working' | 'handedOver' | 'done' | 'stopped' | 'failed' | 'queued';

/** The card head's words, in a locale (English when none). */
export function cardFrameWords(locale?: string | null) {
  const w = clientTree(locale, CARDS_AREA_WORDS).frame;
  return {
    details: w.details,
    showMore: w.showMore,
    showLess: w.showLess,
    /** A plan's step the card names (the plan's own words for the step under it). */
    currentStep: w.currentStep,
    blockedStep: w.blockedStep,
    /** What kind of card it is, after the status word: “Done · Run”. */
    kinds: { plan: w.kinds.plan, run: w.kinds.run },
    marks: {
      waiting: w.marks.waiting,
      working: w.marks.working,
      handedOver: w.marks.handedOver,
      done: w.marks.done,
      stopped: w.marks.stopped,
      failed: w.marks.failed,
      queued: w.marks.queued,
    } satisfies Record<CardMark, string>,
    /** A plan's status while the assistant carries it out. */
    planWorking: (assistant: string) => interpolate(w.planWorking, { assistant }),
    planBlocked: w.planBlocked,
    /** A plan's sentence: “Now: build the export endpoint.” */
    planNow: (step: string) => interpolate(w.planNow, { step: lowerFirst(step) }),
    planNext: (step: string) => interpolate(w.planNext, { step: lowerFirst(step) }),
    planGate: (step: string) => interpolate(w.planGate, { step }),
    planStuck: (step: string) => interpolate(w.planStuck, { step }),
    /** A run's facts under Details. */
    run: (n: number) => interpolate(w.run, { n }),
    runTerm: w.runTerm,
    branch: w.branch,
  };
}

/** The card head's words, in English. */
export const CARD_FRAME_WORDS = cardFrameWords();

const frameWords = (locale?: string | null) => (locale ? cardFrameWords(locale) : CARD_FRAME_WORDS);

/** What a card's head says. */
export interface CardFrame {
  mark: CardMark;
  /** The status word: “Waiting for you”, “Neo is working”, “Done”. */
  word: string;
  /** What kind of card: “Plan”, “Run”. */
  kind: string;
  /** The time the status line ends with (the card's own time), or null. */
  at: string | null;
  title: string;
  /** A short result line in words above the sentence, or null. */
  headline: string | null;
  /** One sentence of what and why, or null. */
  sentence: string | null;
  /** For screen readers: the status, the title and the sentence. */
  label: string;
}

function lowerFirst(s: string): string {
  // “PDF export” keeps its capitals: only a word whose second letter is small turns small.
  return /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function frame(parts: Omit<CardFrame, 'label'>): CardFrame {
  return {
    ...parts,
    label: [`${parts.word} · ${parts.kind}`, parts.title, parts.headline, parts.sentence]
      .filter(Boolean)
      .join('. '),
  };
}

/* Plans ------------------------------------------------------------------------------------------------------- */

/** The step a plan's card names: the one waiting for the person, else the blocked one, else the one at work. */
export interface PlanFocus {
  step: PlanStep;
  /** “Current step” or “Blocked step”. */
  label: string;
  kind: 'gate' | 'blocked' | 'active';
}

export function planFocus(plan: Pick<Plan, 'steps'>, locale?: string | null): PlanFocus | null {
  const CARD_FRAME_WORDS = frameWords(locale);
  const gate = plan.steps.find((s) => s.state === 'gate');
  if (gate) return { step: gate, label: CARD_FRAME_WORDS.blockedStep, kind: 'gate' };
  const blocked = plan.steps.find((s) => s.state === 'blocked');
  if (blocked) return { step: blocked, label: CARD_FRAME_WORDS.blockedStep, kind: 'blocked' };
  const active = plan.steps.find((s) => s.state === 'active');
  if (active) return { step: active, label: CARD_FRAME_WORDS.currentStep, kind: 'active' };
  return null;
}

export function planFrame(
  plan: Pick<Plan, 'title' | 'steps' | 'updatedAt'>,
  assistant: string,
  locale?: string | null,
): CardFrame {
  const CARD_FRAME_WORDS = frameWords(locale);
  const focus = planFocus(plan, locale);
  const base = { kind: CARD_FRAME_WORDS.kinds.plan, at: plan.updatedAt, title: plan.title, headline: null };
  if (focus?.kind === 'gate')
    return frame({
      ...base,
      mark: 'waiting',
      word: CARD_FRAME_WORDS.marks.waiting,
      sentence: focus.step.note ?? CARD_FRAME_WORDS.planGate(focus.step.title),
    });
  if (focus?.kind === 'blocked')
    return frame({
      ...base,
      mark: 'failed',
      word: CARD_FRAME_WORDS.planBlocked,
      sentence: focus.step.note ?? CARD_FRAME_WORDS.planStuck(focus.step.title),
    });
  if (focus?.kind === 'active')
    return frame({
      ...base,
      mark: 'working',
      word: CARD_FRAME_WORDS.planWorking(assistant),
      sentence: CARD_FRAME_WORDS.planNow(focus.step.title),
    });
  const next = plan.steps.find((s) => s.state === 'queued');
  if (next)
    return frame({
      ...base,
      mark: 'queued',
      word: CARD_FRAME_WORDS.marks.queued,
      sentence: CARD_FRAME_WORDS.planNext(next.title),
    });
  return frame({ ...base, mark: 'done', word: CARD_FRAME_WORDS.marks.done, sentence: null });
}

/* Runs -------------------------------------------------------------------------------------------------------- */

const RUN_MARK: Record<Run['status'], CardMark> = {
  live: 'working',
  paused: 'queued',
  done: 'done',
  failed: 'failed',
  taken_over: 'stopped',
};

function runWord(status: Run['status'], locale?: string | null): string {
  const words = frameWords(locale);
  const w = clientTree(locale, CARDS_AREA_WORDS).frame;
  const byStatus: Record<Run['status'], string> = {
    live: words.marks.working,
    paused: w.paused,
    done: words.marks.done,
    failed: words.marks.failed,
    taken_over: w.takenOver,
  };
  return byStatus[status];
}

export function runFrame(
  run: Pick<Run, 'status' | 'title' | 'activity' | 'summary' | 'startedAt' | 'finishedAt'>,
  locale?: string | null,
): CardFrame {
  const sentence = runNowText(run);
  return frame({
    mark: RUN_MARK[run.status],
    word: runWord(run.status, locale),
    kind: frameWords(locale).kinds.run,
    at: run.finishedAt ?? run.startedAt,
    title: run.title,
    headline: null,
    sentence: sentence ? (/[.!?…]$/.test(sentence) ? sentence : `${sentence}.`) : null,
  });
}
