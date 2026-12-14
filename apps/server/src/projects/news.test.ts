/**
 * What a check-in tells (docs/decisions/projects.md): what happened to a step worth a word to the person is noted as it
 * is saved, and a check-in reads only what came after the last word in the thread.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import { newsOf, newsSince, newsWords, withNews } from './news';
import { newMilestone } from './record';
import { timeSteps } from './timing';

const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);

const step = (more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId: 's1', stages: ['backend', 'frontend'], doneCheck: 'x', state: 'running', ...more });

/** A save from `before` to `after` at `at`, as `timedMilestones` makes it. */
const saved = (before: ProjectMilestone, after: ProjectMilestone, at: string) => {
  const timed = timeSteps([before], [after], at);
  const m = withNews([before], timed.milestones, timed.ended, at)[0];
  if (!m) throw new Error('no step');
  return m;
};

describe('a step’s news', () => {
  it('notes a review that failed or passed, a stage that passed, a landing and what the builder said', () => {
    const handed = step({
      stage: 'backend',
      handoffs: { backendCommit: C1, backendRound: 1, backendAt: '2026-12-14T09:00:00.000Z' },
    });
    // The review found problems: the builder is sent back.
    const failed = saved(
      handed,
      {
        ...handed,
        fails: { backend: 1 },
        handoffs: { ...handed.handoffs, backendCommit: null, fixWhy: 'review' },
      },
      '2026-12-14T09:10:00.000Z',
    );
    expect(newsOf(failed)).toEqual([
      { at: '2026-12-14T09:10:00.000Z', what: 'reviewFailed', stage: 'backend', round: 1 },
    ]);
    // A fix handed on with what the builder said, then reviewed and passed.
    const fixed = saved(
      failed,
      {
        ...failed,
        handoffs: {
          ...failed.handoffs,
          backendCommit: C2,
          backendRound: 2,
          leadSaid: 'Export works; try Download.',
        },
      },
      '2026-12-14T09:30:00.000Z',
    );
    const passed = saved(
      fixed,
      { ...fixed, handoffs: { ...fixed.handoffs, backendReviewed: C2, backendChecked: C2 } },
      '2026-12-14T09:40:00.000Z',
    );
    const next = saved(
      passed,
      { ...passed, stage: 'frontend', handoffs: { ...passed.handoffs, backendDone: C2 } },
      '2026-12-14T09:41:00.000Z',
    );
    expect(newsOf(next).map((x) => x.what)).toEqual(['reviewFailed', 'said', 'reviewPassed', 'stagePassed']);
    const gate = { ...next, state: 'gate' as const };
    const landing = saved(gate, { ...gate, state: 'landing' }, '2026-12-14T10:00:00.000Z');
    expect(newsOf(landing).at(-1)?.what).toBe('landing');
  });

  it('notes nothing for work that only goes on', () => {
    const building = step({ stage: 'backend', handoffs: { activity: 'Reading the code' } });
    const still = saved(
      building,
      { ...building, handoffs: { ...building.handoffs, activity: 'Running the tests' } },
      '2026-12-14T09:00:00.000Z',
    );
    expect(newsOf(still)).toEqual([]);
  });

  it('tells only what came after the last word, a passed stage once and the builder’s latest words', () => {
    const m = step({
      handoffs: {
        leadSaid: 'Export works; try Download.',
        news: JSON.stringify([
          { at: '2026-12-14T09:10:00.000Z', what: 'reviewFailed', stage: 'backend', round: 1 },
          { at: '2026-12-14T09:30:00.000Z', what: 'said', stage: 'backend' },
          { at: '2026-12-14T09:40:00.000Z', what: 'reviewPassed', stage: 'backend', round: 2 },
          { at: '2026-12-14T09:41:00.000Z', what: 'stagePassed', stage: 'backend' },
        ]),
      },
    });
    expect(newsSince(m, '2026-12-14T09:41:00.000Z')).toEqual([]);
    expect(newsSince(m, null)).toHaveLength(4);
    const words = newsWords(m, '2026-12-14T09:20:00.000Z');
    expect(words).toHaveLength(2);
    expect(words[0]).toContain('try Download');
    expect(words[1]).toContain('backend');
    expect(words.join(' ')).not.toContain('found problems');
  });
});
