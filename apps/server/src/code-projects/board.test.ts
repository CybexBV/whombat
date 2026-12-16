import { type CodeProjectIdea, type CodeProjectManagement, ManageProjectBody } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { moveIdea, orderedIdeas } from './board';
import { effectiveQueue, emptyManagement } from './management';

type Item = CodeProjectManagement['items'][number];
const approval = { planId: 'pln_first', stepId: 'stp_first', personId: 'prn_test', fingerprint: 'abc' };
const a: Item = { projectId: 'prj_a', lane: 'next', approval };
const b: Item = { projectId: 'prj_b', lane: 'later', approval: null };
const c: Item = { projectId: 'prj_c', lane: 'next', approval: null };

function idea(projectId: string, drafted: boolean): CodeProjectIdea {
  return {
    projectId,
    title: projectId,
    drafted,
    at: '2026-01-01T10:00:00Z',
    conversationId: 'cnv_test',
    rootId: null,
    state: drafted ? 'roadmap' : 'interview',
    approvalNumber: null,
    planId: null,
    stepId: null,
  };
}

describe('the roadmap', () => {
  it('keeps the person’s order, drops started ideas and never approves a new draft', () => {
    expect(
      orderedIdeas(
        [a, b, c],
        [idea('prj_c', true), idea('prj_a', true), idea('prj_d', false), idea('prj_e', true)],
      ),
    ).toEqual([
      a,
      c,
      { projectId: 'prj_d', lane: 'later', approval: null },
      { projectId: 'prj_e', lane: 'next', approval: null },
    ]);
  });
  it('moves within a lane by its visible index, revoking approval on the way out only', () => {
    const reordered = moveIdea([a, b, c], a, 'next', 1);
    expect(reordered.filter((i) => i.lane === 'next')).toEqual([c, a]);
    const aside = moveIdea(reordered, a, 'aside', 0);
    const moved = aside.find((i) => i.projectId === a.projectId);
    if (!moved) throw new Error('Missing idea');
    expect(moved.approval).toBeNull();
    expect(moveIdea(aside, moved, 'next', 0).find((i) => i.projectId === a.projectId)?.approval).toBeNull();
  });
  it('rejects forged consent and invalid schedules', () => {
    expect(ManageProjectBody.safeParse({ revision: 0, action: 'move', ...a, index: 0 }).success).toBe(false);
    for (const invalid of [
      { limit: 0 },
      { limit: 3 },
      { startHour: 24 },
      { endHour: -1 },
      { expiresAt: 'tomorrow' },
    ]) {
      expect(
        ManageProjectBody.safeParse({
          revision: 0,
          action: 'queue',
          queue: { ...emptyManagement().queue, ...invalid },
        }).success,
      ).toBe(false);
    }
  });
  it('switches a one-off schedule off at the exact end and leaves recurring schedules alone', () => {
    const expiresAt = '2026-01-02T07:00:00+01:00';
    const queue = { ...emptyManagement().queue, enabled: true };
    const once = { ...queue, expiresAt };
    expect(effectiveQueue(once, new Date('2026-01-02T05:59:59Z'))).toEqual(once);
    expect(effectiveQueue(once, new Date(expiresAt))).toEqual({ ...queue, enabled: false });
    expect(effectiveQueue(queue, new Date(expiresAt))).toEqual(queue);
  });
});
