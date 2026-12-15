import type { CodeThreadCard, ProjectWork } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  activityWords,
  allProjectsLine,
  askKindOf,
  foldOwn,
  handoffLightStage,
  handoffNeedsYou,
  lightStageOf,
  ownTop,
  PEEKS_MAX,
  peeksOf,
  phaseLightStage,
  projectCardLine,
  projectLine,
  sentence,
  threadStatusOf,
} from './view-model';

const card = (id: string, over: Partial<CodeThreadCard> = {}): CodeThreadCard => ({
  threadId: id,
  title: `Thread ${id}`,
  url: null,
  origin: 'person',
  state: 'shown',
  status: 'working',
  stage: null,
  activity: null,
  activityAt: null,
  program: null,
  branch: null,
  since: '2026-12-15T09:00:00.000Z',
  handedAt: null,
  parentThreadId: null,
  pullRequest: null,
  ...over,
});

describe('threadStatusOf', () => {
  it('puts what waits for the person before what is at work', () => {
    expect(threadStatusOf('running', 1)).toBe('waiting');
    expect(threadStatusOf('completed', 2)).toBe('waiting');
    expect(threadStatusOf('running', 0)).toBe('working');
    expect(threadStatusOf('waiting', 0)).toBe('working');
    expect(threadStatusOf('failed', 0)).toBe('failed');
    expect(threadStatusOf('rolled_back', 0)).toBe('failed');
    expect(threadStatusOf('completed', 0)).toBe('idle');
    expect(threadStatusOf('idle', 0)).toBe('idle');
  });
});

describe('askKindOf', () => {
  it('names a question, any other request as a permission, and a plan only when nothing else waits', () => {
    expect(askKindOf({ pending: 1, asks: true, plan: false })).toBe('question');
    expect(askKindOf({ pending: 1, asks: false, plan: false })).toBe('permission');
    // A request T3 Code doesn't name is still one to allow, never a plan.
    expect(askKindOf({ pending: 1, asks: false, plan: true })).toBe('permission');
    expect(askKindOf({ pending: 0, asks: false, plan: true })).toBe('plan');
    expect(askKindOf({ pending: 0, asks: true, plan: false })).toBeNull();
  });
});

describe('lightStageOf', () => {
  const doing = (d: string, what: string | null = null) =>
    ({ doing: d, what }) as Parameters<typeof lightStageOf>[0]['doing'];
  it('reads the pull request first', () => {
    expect(lightStageOf({ pullRequest: { state: 'merged' }, doing: null, branch: 'b' })).toBe('landing');
    expect(lightStageOf({ pullRequest: { state: 'merged' }, doing: null, branch: 'b', beta: true })).toBe(
      'beta',
    );
    expect(lightStageOf({ pullRequest: { state: 'open' }, doing: doing('editing'), branch: 'b' })).toBe(
      'checks',
    );
  });
  it('else what the thread does now, else its branch', () => {
    expect(lightStageOf({ pullRequest: null, doing: doing('shipping', 'join'), branch: null })).toBe(
      'landing',
    );
    expect(lightStageOf({ pullRequest: null, doing: doing('testing', 'ci'), branch: null })).toBe('checks');
    expect(lightStageOf({ pullRequest: null, doing: doing('editing'), branch: null })).toBe('building');
    expect(lightStageOf({ pullRequest: null, doing: doing('reading'), branch: 'b' })).toBe('building');
    expect(lightStageOf({ pullRequest: null, doing: doing('reading'), branch: null })).toBeNull();
    expect(lightStageOf({ pullRequest: { state: 'closed' }, doing: null, branch: null })).toBeNull();
  });
});

describe('the way rows of hand-overs and projects', () => {
  it('maps a hand-over’s stage', () => {
    expect(handoffLightStage('reading')).toBe('building');
    expect(handoffLightStage('review')).toBe('building');
    expect(handoffLightStage('pull_request')).toBe('checks');
    expect(handoffLightStage('checks')).toBe('checks');
    expect(handoffLightStage('merged')).toBe('landing');
    expect(handoffLightStage('merged', true)).toBe('beta');
    expect(handoffLightStage('checks', true)).toBe('checks');
    expect(handoffLightStage('failed')).toBeNull();
    expect(handoffLightStage(null)).toBeNull();
  });
  it('maps a project step’s phase', () => {
    expect(phaseLightStage('review')).toBe('building');
    expect(phaseLightStage('gate')).toBe('checks');
    expect(phaseLightStage('landing')).toBe('landing');
    expect(phaseLightStage('beta')).toBe('beta');
    expect(phaseLightStage(null)).toBeNull();
  });
  it('a hand-over needs the person only for a permission', () => {
    expect(handoffNeedsYou({ state: 'needs_ok' })).toBe(true);
    expect(handoffNeedsYou({ state: 'asked' })).toBe(false);
    expect(handoffNeedsYou({ state: 'working' })).toBe(false);
  });
});

describe('activityWords', () => {
  it('names the step, and only the step when fixing', () => {
    const testing = activityWords('en', { doing: 'testing', since: 0, what: 'types' });
    expect(testing).toContain('·');
    const fixing = activityWords('en', { doing: 'fixing', since: 0, what: 'types' });
    expect(fixing).not.toContain('·');
    expect(activityWords('en', { doing: 'editing', since: 0, what: null })).toBeTruthy();
    expect(activityWords('nl', { doing: 'editing', since: 0, what: null })).not.toBe(
      activityWords('en', { doing: 'editing', since: 0, what: null }),
    );
    expect(activityWords('en', null)).toBeNull();
  });
});

describe('foldOwn', () => {
  it('shows waiting threads first and folds the rest', () => {
    const cards = Array.from({ length: 11 }, (_, i) =>
      card(`t${i}`, { since: `2026-12-15T0${i % 10}:00:00.000Z`, status: i === 3 ? 'waiting' : 'working' }),
    );
    const { own, ownMore } = foldOwn(cards, 8);
    expect(own).toHaveLength(8);
    expect(ownMore).toBe(3);
    expect(own[0]?.threadId).toBe('t3');
  });
  it('keeps another agent’s thread right under its parent, and alone when its parent isn’t shown', () => {
    const cards = [
      card('lead', { since: '2026-12-15T08:00:00.000Z' }),
      card('newer', { since: '2026-12-15T10:00:00.000Z' }),
      card('helper', { origin: 'other_agent', parentThreadId: 'lead', since: '2026-12-15T11:00:00.000Z' }),
      card('stray', { origin: 'other_agent', parentThreadId: 'gone', since: '2026-12-15T07:00:00.000Z' }),
    ];
    const ids = foldOwn(cards).own.map((c) => c.threadId);
    expect(ids).toEqual(['newer', 'lead', 'helper', 'stray']);
  });
});

describe('peeksOf', () => {
  const work = (id: string, needsYou: boolean): ProjectWork =>
    ({
      id,
      conversationId: 'cnv_a',
      rootId: null,
      agentId: 'prn_a',
      title: `Project ${id}`,
      state: 'running',
      needsYou,
      live: true,
      steps: 2,
      done: 0,
      step: null,
      label: null,
      waiting: null,
      activity: null,
      activityAt: null,
      thread: null,
      phase: 'review',
    }) as ProjectWork;
  it('puts what needs the person first and keeps a few', () => {
    const peeks = peeksOf(
      {
        dusty: [work('a', false), work('b', true)],
        handed: [card('h', { state: 'handed', origin: 'person' })],
        own: [
          card('o'),
          card('c', { parentThreadId: 'o', origin: 'other_agent' }),
          card('w', { status: 'waiting' }),
        ],
        chat: Array.from({ length: 5 }, (_, i) => ({
          kind: 'handoff' as const,
          title: `Job ${i}`,
          conversationId: 'cnv_a',
          rootId: null,
          label: null,
          stage: null,
          live: true,
          needsYou: false,
          since: '2026-12-15T09:00:00.000Z',
        })),
      },
      'en',
    );
    expect(peeks).toHaveLength(PEEKS_MAX);
    expect(peeks.slice(0, 2).map((p) => p.title)).toEqual(['Project b', 'Thread w']);
    expect(peeks.map((p) => p.origin)).toContain('handed');
    expect(peeks.some((p) => p.title === 'Thread c')).toBe(false);
    expect(peeks.find((p) => p.title === 'Project a')?.stage).toBe('building');
  });

  it('counts a job started in the project chat as Dusty’s, not one from Chat', () => {
    const job = (title: string, inProject?: boolean) => ({
      kind: 'handoff' as const,
      title,
      conversationId: 'cnv_a',
      rootId: null,
      label: null,
      stage: null,
      live: true,
      needsYou: false,
      since: '2026-12-15T09:00:00.000Z',
      ...(inProject ? { inProject } : {}),
    });
    const peeks = peeksOf({ dusty: [], handed: [], own: [], chat: [job('Here', true), job('Chat')] }, 'en');
    expect(peeks.map((p) => p.origin)).toEqual(['dusty', 'chat']);
  });

  it('shows another agent’s thread whose parent isn’t shown, as the count and the page do', () => {
    const own = [
      card('o'),
      card('c', { parentThreadId: 'o', origin: 'other_agent' }),
      card('u', { parentThreadId: 'h', origin: 'other_agent' }),
      card('lone', { parentThreadId: 'gone', origin: 'other_agent' }),
    ];
    const handed = [card('h', { state: 'handed' })];
    expect(ownTop(own, handed).map((c) => c.threadId)).toEqual(['o', 'lone']);
    const peeks = peeksOf({ dusty: [], handed, own, chat: [] }, 'en');
    expect(peeks.map((p) => p.title)).toEqual(['Thread h', 'Thread o', 'Thread lone']);
  });
});

describe('lines', () => {
  it('says a sentence from parts', () => {
    expect(sentence(['two at work', 'one needs you'])).toBe('Two at work, one needs you.');
    expect(sentence([])).toBeNull();
  });
  it('All projects counts what is at work and what needs the person', () => {
    const line = allProjectsLine('en', {
      atWork: 3,
      busyProjects: 2,
      needsYou: 1,
      landedToday: 4,
      t3: 'ready',
    });
    expect(line).toMatch(/3/);
    expect(line).toMatch(/2/);
    expect(line).toMatch(/4/);
    const quiet = allProjectsLine('en', {
      atWork: 0,
      busyProjects: 0,
      needsYou: 0,
      landedToday: 0,
      t3: 'ready',
    });
    expect(quiet).not.toMatch(/\d/);
    expect(
      allProjectsLine('nl', { atWork: 0, busyProjects: 0, needsYou: 0, landedToday: 0, t3: 'ready' }),
    ).not.toBe(quiet);
    expect(
      allProjectsLine('en', { atWork: 0, busyProjects: 0, needsYou: 0, landedToday: 0, t3: 'not_connected' }),
    ).toMatch(/T3 Code/);
    expect(
      allProjectsLine('en', { atWork: 1, busyProjects: 1, needsYou: 0, landedToday: 0, t3: 'unreachable' }),
    ).toMatch(/T3 Code/);
  });
  it('a project’s line counts what Dusty settled', () => {
    expect(projectLine('en', { atWork: 2, needsYou: 0, settledToday: 5, t3: 'ready' })).toMatch(/5/);
  });
  it('a project card says what needs the person, else what is at work, else since when it is quiet', () => {
    const at = { now: new Date('2026-12-15T12:00:00Z'), timeZone: 'Europe/Amsterdam' };
    const dayStart = new Date('2026-12-14T23:00:00Z');
    const base = { ...at, dayStart, landedToday: 0, lastAt: null };
    expect(projectCardLine('en', { ...base, needsYou: 2, working: ['Fix login'] })).toMatch(/2/);
    const working = projectCardLine('en', { ...base, needsYou: 0, working: ['Fix login', 'Docs'] });
    expect(working).toContain('Fix login');
    expect(working).not.toBe(projectCardLine('en', { ...base, needsYou: 0, working: ['Fix login'] }));
    expect(projectCardLine('en', { ...base, needsYou: 0, working: [], landedToday: 3 })).toMatch(/3/);
    expect(
      projectCardLine('en', { ...base, needsYou: 0, working: [], lastAt: new Date('2026-12-15T08:00:00Z') }),
    ).toBeNull();
    expect(
      projectCardLine('en', { ...base, needsYou: 0, working: [], lastAt: new Date('2026-12-10T08:00:00Z') }),
    ).toMatch(/Thursday/);
  });
});
