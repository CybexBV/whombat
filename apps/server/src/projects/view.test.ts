import { describe, expect, it } from 'vitest';
import type { ProjectMilestone } from '../db/schema/index';
import { planProjectOf, projectGoal, type ViewProject } from './view';

const milestone = (stepId: string, over: Partial<ProjectMilestone> = {}): ProjectMilestone => ({
  stepId,
  stages: ['optimisation'],
  doneCheck: 'Before and after numbers for every path.',
  dependsOn: null,
  uses: null,
  sensitive: [],
  check: null,
  councils: [],
  state: 'queued',
  stage: null,
  fails: {},
  handoffs: {},
  approvedCommit: null,
  landedCommit: null,
  landedAt: null,
  inBetaAt: null,
  runtime: null,
  checkedAt: null,
  ...over,
});

const neon = {
  provider: 'antigravity',
  model: 'gemini-4-neon',
  effort: 'xhigh',
  modelLabel: 'Gemini 4 Neon',
};
const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high', modelLabel: 'Opus 5.5' };

const project = (over: Partial<ViewProject> = {}): ViewProject => ({
  id: 'prj_1',
  state: 'running',
  repo: 'example/shop',
  brief: { goal: 'Make it faster.', success: 'Real speed-ups, nothing lost.', fromPrompt: 'msg_prompt' },
  approval: { fingerprint: 'f', at: '2026-12-14T13:21:13.262Z', by: 'prn_p', message: 'msg_prompt' },
  milestones: [
    milestone('stp_a', {
      state: 'in_beta',
      stage: 'optimisation',
      landedCommit: 'ABC1234',
      landedAt: '2026-12-14T14:00:00.000Z',
      inBetaAt: '2026-12-14T14:30:00.000Z',
      check: { name: 'Seconds to open a chat', target: 0.5, better: 'lower' },
      handoffs: {
        buildAt: '2026-12-14T13:21:15.000Z',
        leadSaid: 'Cached the chat list.',
        optimisationBefore: 1.8,
        optimisationAfter: 0.4,
      },
      software: { optimisation: { builder: neon, reviewers: [opus], mustAgree: false, fallback: null } },
      councils: [{ title: 'Check the numbers', question: '?', required: true, councilId: null }],
    }),
    milestone('stp_b', {
      state: 'running',
      stage: 'frontend',
      stages: ['frontend'],
      handoffs: { buildAt: '2026-12-14T14:40:00.000Z' },
    }),
  ],
  decisions: [
    {
      id: 'd1',
      level: 'small',
      title: 'Renamed a helper',
      choice: null,
      why: null,
      at: '2026-12-14T14:10:00.000Z',
    },
    {
      id: 'd2',
      level: 'council',
      title: 'Keep the cache in memory',
      choice: null,
      why: null,
      at: '2026-12-14T14:20:00.000Z',
    },
  ],
  pausedAt: null,
  createdAt: new Date('2026-12-14T13:20:58.000Z'),
  endedAt: null,
  ...over,
});

describe('the project a plan carries', () => {
  it('says what it is for: what counts as done, else the start of the request', () => {
    expect(projectGoal({ success: 'Real speed-ups.', goal: 'Long words' })).toBe('Real speed-ups.');
    const long = projectGoal({ goal: `${'word '.repeat(100)}end` });
    expect(long?.length).toBeLessThanOrEqual(300);
    expect(long?.endsWith('…')).toBe(true);
    expect(projectGoal({})).toBeNull();
  });

  it('shows each step with who builds and reviews it and what came out of it, in the plan’s order', () => {
    const view = planProjectOf(project(), ['stp_a', 'stp_b']);
    expect(view).toMatchObject({
      repo: 'example/shop',
      request: 'msg_prompt',
      startedAt: '2026-12-14T13:21:13.262Z',
    });
    const [a, b] = view?.steps ?? [];
    expect(a).toMatchObject({
      stepId: 'stp_a',
      state: 'inBeta',
      builder: 'Gemini 4 Neon',
      reviewers: ['Opus 5.5'],
      council: true,
      summary: 'Cached the chat list.',
      measure: { before: 1.8, after: 0.4, target: 0.5, better: 'lower' },
      change: 'https://github.com/example/shop/commit/abc1234',
    });
    expect(b).toMatchObject({ stepId: 'stp_b', state: 'working', builder: null, change: null });
    expect(planProjectOf(project(), ['stp_b', 'stp_a'])?.steps.map((s) => s.stepId)).toEqual([
      'stp_b',
      'stp_a',
    ]);
  });

  it('tells what happened, the newest first, without the small decisions', () => {
    const kinds = planProjectOf(project(), ['stp_a', 'stp_b'])?.history.map((e) => [e.kind, e.n]);
    expect(kinds).toEqual([
      ['started', 2],
      ['inBeta', 1],
      ['decided', null],
      ['landed', 1],
      ['started', 1],
      ['approved', null],
      ['made', null],
    ]);
    const ended = planProjectOf(
      project({ state: 'finished', endedAt: new Date('2026-12-14T15:00:00Z') }),
      [],
    );
    expect(ended?.history[0]).toMatchObject({ kind: 'finished' });
  });

  it('leaves out a step that isn’t a plan step, and gives no project for a record the apps can’t read', () => {
    const odd = project();
    const extra = { ...odd.milestones[0], stepId: 'earlier' } as (typeof odd.milestones)[number];
    const view = planProjectOf({ ...odd, milestones: [...odd.milestones, extra] }, ['stp_a', 'stp_b']);
    expect(view?.steps.map((s) => s.stepId)).toEqual(['stp_a', 'stp_b']);
    expect(planProjectOf({ ...odd, id: 'x'.repeat(65) }, ['stp_a', 'stp_b'])).toBeNull();
  });
});
