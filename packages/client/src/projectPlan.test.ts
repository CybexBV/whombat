import type { Plan, PlanProject, PlanProjectStep, ProjectWork } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { isProjectPlan, projectPane, projectPlanCard } from './projectPlan';

const NOW = Date.parse('2026-12-14T15:00:00Z');

const step = (stepId: string, over: Partial<PlanProjectStep> = {}): PlanProjectStep => ({
  stepId,
  state: 'queued',
  kinds: ['frontend'],
  builder: 'Gemini 4 Neon',
  reviewers: ['Opus 5.5'],
  council: false,
  repo: null,
  landedAt: null,
  inBetaAt: null,
  summary: null,
  measure: null,
  change: null,
  byHand: null,
  ...over,
});

const project = (over: Partial<PlanProject> = {}): PlanProject => ({
  id: 'prj_1',
  state: 'running',
  repo: 'example/shop',
  goal: 'Make the shop faster without losing anything.',
  request: null,
  startedAt: '2026-12-14T13:21:00Z',
  endedAt: null,
  steps: [
    step('stp_a', {
      state: 'landed',
      landedAt: '2026-12-14T14:00:00Z',
      summary: 'Cached the prices.',
      change: 'https://github.com/example/shop/commit/abc1234',
    }),
    step('stp_b', { state: 'working' }),
    step('stp_c'),
    step('stp_d'),
  ],
  history: [
    { at: '2026-12-14T14:00:00Z', kind: 'landed', n: 1, text: null },
    { at: '2026-12-14T13:21:00Z', kind: 'approved', n: null, text: null },
    { at: '2026-12-14T13:20:00Z', kind: 'made', n: null, text: null },
  ],
  ...over,
});

const plan = (p: PlanProject | null): Plan => ({
  id: 'pln_1' as Plan['id'],
  burrowId: 'bur_1' as Plan['burrowId'],
  title: 'Speed up the shop',
  due: null,
  conversationId: 'cnv_1' as Plan['conversationId'],
  canvasId: null,
  canvasSlug: null,
  steps: ['a', 'b', 'c', 'd'].map((x) => ({
    id: `stp_${x}` as Plan['steps'][number]['id'],
    title: `Step ${x}`,
    state: 'queued',
    stateLabel: 'Queued',
    runId: null,
    approvalId: null,
    automationRunId: null,
    dispatchId: null,
    note: null,
    updatedAt: null,
    refs: { runNumber: null, approvalNumber: null, automationRunNumber: null },
  })),
  updatedAt: '2026-12-14T14:00:00Z',
  createdById: null,
  createdAt: null,
  source: { messageId: 'msg_from' as Plan['messageId'] & string, threadRootId: null },
  messageId: null,
  project: p,
});

const live: ProjectWork = {
  id: 'prj_1',
  conversationId: 'cnv_1' as ProjectWork['conversationId'],
  rootId: null,
  agentId: 'prn_dusty' as ProjectWork['agentId'],
  title: 'Speed up the shop',
  state: 'running',
  needsYou: false,
  live: true,
  steps: 4,
  done: 1,
  step: { n: 2, title: 'Step b' },
  label: 'Frontend · Building',
  status: 'Building',
  waiting: null,
  activity: null,
  activityAt: null,
  thread: {
    kind: 'lead',
    title: 'Dusty - Step b',
    url: null,
    program: 'Claude · claude-opus-5-5',
    since: '2026-12-14T14:50:00Z',
  },
  phase: 'building',
  tasks: [
    { text: 'Read it', state: 'now' },
    { text: 'Write it', state: 'next' },
  ],
};

describe('a project’s plan', () => {
  it('is a project only when the Whombat sends its project', () => {
    expect(isProjectPlan(plan(project()))).toBe(true);
    expect(isProjectPlan(plan(null))).toBe(false);
  });

  it('marks the start and end in the chat: the roadmap before the go-ahead, the outcome after the end', () => {
    const running = projectPlanCard(plan(project()) as never);
    expect(running.kind).toBe('Project · example/shop');
    expect(running.meta).toContain('4 steps');
    expect(running.meta).toContain('Gemini 4 Neon');
    expect(running.roadmap).toBeNull();
    expect(running.outcome).toBeNull();
    const waiting = projectPlanCard(plan(project({ state: 'roadmap' })) as never);
    expect(waiting.roadmap?.map((s) => s.title)).toEqual(['Step a', 'Step b', 'Step c', 'Step d']);
    expect(projectPlanCard(plan(project({ state: 'finished' })) as never, 'nl').outcome).toContain('Klaar');
    expect(projectPlanCard(plan(project({ state: 'withdrawn' })) as never).outcome).toContain('1 of 4');
  });

  it('shows the whole project: who works on the step at work, its results and what happened', () => {
    const view = projectPane(plan(project()) as never, live, {
      now: NOW,
      timeZone: 'UTC',
      agent: 'Dusty',
      locale: 'en',
    });
    expect(view.stateLine).toBe('Working · started 13:21 · example/shop');
    expect(view.request).toBe('msg_from');
    expect(view.steps.map((s) => [s.n, s.mark, s.word])).toEqual([
      [1, 'done', 'Landed'],
      [2, 'live', 'Working'],
      [3, 'next', 'Next'],
      [4, 'next', 'Later'],
    ]);
    expect(view.steps[1]?.now).toBe('Task 1 of 2 · Opus 5.5 is building');
    expect(view.results).toHaveLength(1);
    expect(view.results[0]).toMatchObject({ n: 1, summary: 'Cached the prices.', when: 'Landed 14:00' });
    expect(view.history.map((e) => e.text)).toEqual([
      'Step 1 landed',
      'You said go ahead',
      'Dusty made the project',
    ]);
    expect(view.tell).toContain('Dusty');
  });
});
