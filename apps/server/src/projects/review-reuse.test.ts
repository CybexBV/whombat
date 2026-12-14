/**
 * One reviewer thread per stage, kept between rounds (docs/decisions/projects.md): which thread a failed review keeps,
 * when the next round may go to it, and how that round's own run and answer are told from the round before's.
 */
import { describe, expect, it } from 'vitest';
import { newMilestone } from './record';
import {
  keepReviewer,
  keptReviewerOf,
  mayReuse,
  REVIEWER_ROUNDS,
  reusableFrom,
  reviewerWho,
  roundRan,
  sentFromOf,
} from './review-reuse';
import { reReviewBrief } from './stages';

const state = (over: Record<string, unknown> = {}) =>
  ({
    threadId: 't1',
    title: null,
    status: 'completed',
    latestRunId: 'run-1',
    activeRunId: null,
    runs: 1,
    items: 9,
    activity: { pending: 0, startedAt: null, asks: false, approval: null, waitingSince: null },
    ...over,
  }) as Parameters<typeof reusableFrom>[0];

describe('the kept reviewer', () => {
  it('keeps the thread a failed review came from, until it reviewed as many rounds as it may', () => {
    const one = keepReviewer({ threadId: 't1', rounds: 1, who: 'default' });
    const m = newMilestone({
      stepId: 's',
      stages: ['backend'],
      doneCheck: 'x',
      handoffs: { backendReviewer: one },
    });
    expect(keptReviewerOf(m, 'backend')).toEqual({ threadId: 't1', rounds: 1, who: 'default' });
    expect(keptReviewerOf(m, 'frontend')).toBeNull();
    expect(keepReviewer({ threadId: 't1', rounds: REVIEWER_ROUNDS, who: 'default' })).toBeNull();
    expect(keepReviewer(undefined)).toBeNull();
    expect(keptReviewerOf({ handoffs: { backendReviewer: 'not json' } }, 'backend')).toBeNull();
  });

  it('takes the next round only for the reviewer and model Settings name now', () => {
    const model = { instanceId: 'claude', model: 'claude-opus', options: [{ id: 'effort', value: 'high' }] };
    const who = reviewerWho(model);
    // The same model read back with its keys in another order is the same reviewer.
    expect(
      reviewerWho({ options: [{ value: 'high', id: 'effort' }], model: 'claude-opus', instanceId: 'claude' }),
    ).toBe(who);
    const kept = { threadId: 't1', rounds: 1, who };
    expect(mayReuse(kept, who)).toBe(true);
    expect(mayReuse(kept, reviewerWho({ ...model, model: 'gpt-6' }))).toBe(false);
    expect(mayReuse(kept, reviewerWho(null))).toBe(false);
    expect(mayReuse({ ...kept, rounds: REVIEWER_ROUNDS }, who)).toBe(false);
    expect(mayReuse(null, who)).toBe(false);
  });

  it('sends to a thread only once its last run ended cleanly and nothing waits in it', () => {
    expect(reusableFrom(state())).toEqual({ run: 'run-1', runs: 1, items: 9 });
    expect(reusableFrom(state({ status: 'idle' }))).toEqual({ run: 'run-1', runs: 1, items: 9 });
    for (const status of ['running', 'failed', 'interrupted', 'cancelled'])
      expect(reusableFrom(state({ status }))).toBeNull();
    expect(
      reusableFrom(
        state({ activity: { pending: 1, startedAt: null, asks: true, approval: null, waitingSince: null } }),
      ),
    ).toBeNull();
    expect(reusableFrom(state({ status: 'idle', runs: 0 }))).toBeNull();
    expect(reusableFrom(null)).toBeNull();
  });

  it('reads a round sent to the kept thread only from its own run', () => {
    const from = sentFromOf({ threadId: 't1', message: 'Again', from: { run: 'run-1', runs: 1, items: 9 } });
    expect(from).toEqual({ run: 'run-1', runs: 1, items: 9 });
    expect(sentFromOf({ title: 'Review', message: 'First' })).toBeNull();
    if (!from) throw new Error('no round');
    expect(roundRan({ runs: 1, latestRunId: 'run-1' }, from)).toBe(false);
    expect(roundRan({ runs: 2, latestRunId: 'run-2' }, from)).toBe(true);
    // A T3 Code that counts no runs still names the new one.
    expect(roundRan({ runs: 0, latestRunId: 'run-2' }, { ...from, runs: 0 })).toBe(true);
  });

  it('tells the kept reviewer of the new commit with what changed, the findings and the checklist', () => {
    const m = newMilestone({
      stepId: 's1',
      stages: ['backend'],
      doneCheck: 'Exports work',
      state: 'running',
      stage: 'backend',
      handoffs: {
        backendCommit: 'b'.repeat(40),
        backendResumeCommit: 'a'.repeat(40),
        backendFindings: `Commit ${'a'.repeat(40)}:\nDuplicate export`,
        fixWhy: 'review',
        fixDetail: 'Duplicate export',
      },
    });
    const text = reReviewBrief(
      { title: 'Invoices', repo: 'o/r', milestones: [m], sensitive: [] },
      m,
      'backend',
      'b'.repeat(40),
      2,
    );
    expect(text).toContain(`git checkout --detach ${'b'.repeat(40)}`);
    expect(text).toContain(`${'a'.repeat(40)}..HEAD`);
    expect(text).toContain('Duplicate export');
    expect(text).toContain('review round 2');
    expect(text).toContain('Checklist:');
    expect(text).toContain('[whombat: review failed]');
  });
});
