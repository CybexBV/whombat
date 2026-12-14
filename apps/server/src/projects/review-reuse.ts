/**
 * One reviewer thread per stage, kept between review rounds (docs/decisions/projects.md): once a review failed, the
 * stage's next commit goes to the same reviewer thread, which already read the change and knows what it found, instead
 * of a new thread reading everything again. A fresh reviewer starts when that thread is gone or didn't end cleanly, when
 * Settings now name another reviewer or model, or once it reviewed `REVIEWER_ROUNDS` rounds, so its context doesn't
 * grow without end. Pure.
 */
import { canonicalJson } from '@whombat/core';
import type { ProjectMilestone, ProjectStage } from '../db/schema/index';
import type { T3ThreadState } from '../t3code/threads';
import { stageKey } from './record';

/** How many rounds one reviewer thread reviews before the next round starts a fresh one. */
export const REVIEWER_ROUNDS = 3;

/** The stage's reviewer thread kept for its next round: the thread, how many rounds it reviewed, who reviews in it. */
export interface KeptReviewer {
  threadId: string;
  rounds: number;
  who: string;
}

/**
 * Where the reviewer thread stood when this round's commit was sent to it: its last run and how many it had, and how
 * long its timeline was. The round's verdict is read only from a run after that, in an answer after that point.
 */
export interface SentFrom {
  run: string | null;
  runs: number;
  items: number;
}

/** Who reviews in a thread: the model the launch named, or T3 Code's own choice. Stable across a database round trip. */
export function reviewerWho(selection: unknown): string {
  if (selection === undefined || selection === null) return 'default';
  try {
    return canonicalJson(selection);
  } catch {
    return 'unknown';
  }
}

/** The stage's kept reviewer thread, if any. */
export function keptReviewerOf(m: Pick<ProjectMilestone, 'handoffs'>, s: ProjectStage): KeptReviewer | null {
  const raw = m.handoffs[stageKey(s, 'Reviewer')];
  if (typeof raw !== 'string') return null;
  try {
    const kept = JSON.parse(raw) as Partial<KeptReviewer>;
    return typeof kept.threadId === 'string' &&
      kept.threadId &&
      typeof kept.rounds === 'number' &&
      typeof kept.who === 'string'
      ? { threadId: kept.threadId, rounds: kept.rounds, who: kept.who }
      : null;
  } catch {
    return null;
  }
}

/**
 * What a failed review keeps for the stage's next round: the thread that reviewed it, while it may review another
 * round; null once it reviewed as many as it may.
 */
export function keepReviewer(reviewer: KeptReviewer | undefined): string | null {
  return reviewer && reviewer.rounds < REVIEWER_ROUNDS ? JSON.stringify(reviewer) : null;
}

/** Whether the kept reviewer may take this round: the same reviewer and model as Settings name now. */
export const mayReuse = (kept: KeptReviewer | null, who: string): kept is KeptReviewer =>
  !!kept && kept.who === who && kept.rounds < REVIEWER_ROUNDS;

/**
 * Where a kept reviewer thread stands, when it may take the next round: its last run ended cleanly and nothing waits
 * in it. Null for a thread at work (someone else is using it), one that waits on a question, or one whose run failed,
 * was stopped or never ran: then a fresh reviewer starts.
 */
export function reusableFrom(state: T3ThreadState | null): SentFrom | null {
  if (!state || state.runs < 1 || state.activity.pending > 0) return null;
  if (state.status !== 'completed' && state.status !== 'idle') return null;
  return { run: state.latestRunId, runs: state.runs, items: state.items };
}

/** What a launch's call says of a round sent to a kept reviewer thread; null for a launch of its own. */
export function sentFromOf(call: Record<string, unknown> | null | undefined): SentFrom | null {
  if (!call || typeof call.threadId !== 'string') return null;
  const from = call.from as Partial<SentFrom> | undefined;
  return {
    run: typeof from?.run === 'string' ? from.run : null,
    runs: typeof from?.runs === 'number' ? from.runs : 0,
    items: typeof from?.items === 'number' ? from.items : 0,
  };
}

/**
 * Whether the thread shows this round's own run: one more than it had when the commit was sent, or another latest run.
 * Until then, what it shows is the round before's. Pure.
 */
export const roundRan = (state: Pick<T3ThreadState, 'runs' | 'latestRunId'>, from: SentFrom): boolean =>
  state.runs > from.runs || (!!state.latestRunId && !!from.run && state.latestRunId !== from.run);
