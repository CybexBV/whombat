import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import { freshAfterPause, goOnMessage, pauseStops, stoppedByPause } from './controls';
import { LANDED_MARK, newMilestone, stageLine } from './record';

const ms = (stepId: string, more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId, stages: ['backend', 'frontend'], doneCheck: 'works', ...more });

const live = (
  milestoneId: string,
  kind: 'lead' | 'review',
  more: { state?: 'sent' | 'started'; threadId?: string | null } = {},
) => ({
  requestId: `req-${milestoneId}-${kind}`,
  milestoneId,
  kind,
  state: more.state ?? 'started',
  threadId: more.threadId === undefined ? `thr-${milestoneId}-${kind}` : more.threadId,
  connectionId: 'con_t3',
});

const AT = '2026-12-14T09:00:00.000Z';

describe('what the person’s pause stops', () => {
  it('stops a builder at work and marks its step, so the end of its run is the pause’s', () => {
    const building = ms('b', { state: 'running', stage: 'backend' });
    const out = pauseStops({ milestones: [building] }, [live('b', 'lead')], AT);
    expect(out.stop.map((s) => [s.kind, s.threadId])).toEqual([['lead', 'thr-b-lead']]);
    expect(out.milestones[0]?.handoffs.pauseStopped).toBe(AT);
    expect(out.reviews).toEqual([]);
  });

  it('stops a reviewer at work and ends its review, leaving the waiting builder alone', () => {
    const reviewed = ms('b', {
      state: 'running',
      stage: 'backend',
      handoffs: { backendCommit: 'abc1234', backendReviewSent: 'abc1234' },
    });
    const out = pauseStops({ milestones: [reviewed] }, [live('b', 'lead'), live('b', 'review')], AT);
    expect(out.stop.map((s) => s.kind)).toEqual(['review']);
    expect(out.reviews).toEqual([{ stepId: 'b', stage: 'backend' }]);
    expect(out.milestones[0]?.handoffs.pauseStopped).toBeUndefined();
  });

  it('stops both steps at work side by side', () => {
    const out = pauseStops(
      {
        milestones: [
          ms('a', { state: 'running', stage: 'backend' }),
          ms('b', { state: 'running', stage: 'frontend', handoffs: { frontendCommit: 'abc1234' } }),
        ],
      },
      [live('a', 'lead'), live('b', 'lead'), live('b', 'review')],
      AT,
    );
    expect(out.stop.map((s) => `${s.stepId}:${s.kind}`).sort()).toEqual(['a:lead', 'b:review']);
  });

  it('stops nothing that doesn’t work now: checks, the gate, a builder still to hear its fix, a launch not answered', () => {
    const checks = ms('a', {
      state: 'running',
      stage: 'backend',
      handoffs: { backendCommit: 'abc1234', backendReviewed: 'abc1234' },
    });
    const gate = ms('b', { state: 'gate', stage: 'frontend', handoffs: { ready: 'abc1234' } });
    const toHear = ms('c', { state: 'running', stage: 'backend', handoffs: { tell: 'fix:backend:1' } });
    const unanswered = ms('d', { state: 'running', stage: 'backend' });
    const out = pauseStops(
      { milestones: [checks, gate, toHear, unanswered] },
      [
        live('a', 'lead'),
        live('b', 'lead'),
        live('c', 'lead'),
        live('d', 'lead', { state: 'sent', threadId: null }),
      ],
      AT,
    );
    expect(out.stop).toEqual([]);
    expect(out.milestones.every((m) => m.handoffs.pauseStopped === undefined)).toBe(true);
  });

  it('stops a builder that lands only once it was told to land', () => {
    const told = ms('b', {
      state: 'landing',
      stage: 'frontend',
      approvedCommit: 'abc1234',
      handoffs: { landTold: 'abc1234' },
    });
    expect(pauseStops({ milestones: [told] }, [live('b', 'lead')], AT).stop).toHaveLength(1);
    const notYet = { ...told, handoffs: {} };
    expect(pauseStops({ milestones: [notYet] }, [live('b', 'lead')], AT).stop).toEqual([]);
  });
});

describe('going on after the pause', () => {
  it('reads only the run of a builder launched before the pause as the pause’s', () => {
    const m = ms('b', { handoffs: { pauseStopped: AT } });
    expect(stoppedByPause(m, { sentAt: new Date('2026-12-14T08:00:00Z') })).toBe(true);
    expect(stoppedByPause(m, { sentAt: new Date('2026-12-14T10:00:00Z') })).toBe(false);
    expect(stoppedByPause(ms('b'), { sentAt: new Date('2026-12-14T08:00:00Z') })).toBe(false);
  });

  it('tells the builder to carry on its stage, or its landing, ending with its usual line', () => {
    expect(goOnMessage(ms('b', { state: 'running', stage: 'frontend' }))).toContain(stageLine('frontend'));
    expect(goOnMessage(ms('b', { state: 'landing', stage: 'frontend' }))).toContain(LANDED_MARK);
  });

  it('starts a fresh builder under a new launch id when the old one can’t go on, a landing from what passed', () => {
    const building = ms('b', {
      state: 'running',
      stage: 'backend',
      handoffs: { attempt: 2, tell: 'x', told: 'x' },
    });
    expect(freshAfterPause(building)).toMatchObject({
      state: 'running',
      handoffs: { attempt: 3, tell: null, told: null },
    });
    const landing = ms('b', {
      state: 'landing',
      stage: 'frontend',
      approvedCommit: 'abc1234',
      handoffs: { attempt: 1, landTold: 'abc1234', frontendDone: 'abc1234', frontendCommit: 'abc1234' },
    });
    const fresh = freshAfterPause(landing);
    expect(fresh).toMatchObject({ state: 'running', stage: 'frontend', approvedCommit: null });
    expect(fresh.handoffs).toMatchObject({
      attempt: 2,
      frontendResumeCommit: 'abc1234',
      frontendDone: null,
      landTold: null,
    });
    // No try is counted.
    expect(fresh.handoffs.frontendHard).toBeUndefined();
  });
});
