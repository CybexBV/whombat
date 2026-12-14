import type { ChatThread, Handoff, ProjectWork } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { projectCard } from './projectWork';
import { councilStepIndex, councilSteps, threadWorkLine } from './workLine';

const NOW = Date.parse('2026-11-07T10:00:00Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

const thread = (over: Partial<ChatThread> = {}): ChatThread => ({
  conversationId: 'conv_1' as never,
  room: 'chat',
  rootId: 'msg_1' as never,
  authorId: 'p_1' as never,
  text: 'The backup page has been empty since yesterday, can you fix it?',
  createdAt: at(30),
  replyCount: 3,
  lastAt: at(2),
  working: false,
  ...over,
});

const handoff = (over: Partial<Handoff> = {}): Handoff => ({
  id: 't3:1',
  to: 't3code',
  conversationId: 'conv_1' as never,
  rootId: 'msg_1' as never,
  agentId: 'a_1' as never,
  title: 'Dusty - Fix the empty backup page',
  state: 'working',
  since: at(6),
  endedAt: null,
  outcome: null,
  steps: [{ text: 'Running the tests', detail: null, done: false }],
  asks: null,
  pullRequests: [],
  program: null,
  url: null,
  ...over,
});

describe('threadWorkLine', () => {
  it('says how far a council is, with its members', () => {
    const line = threadWorkLine(
      thread({
        work: {
          kind: 'council',
          stage: 'research',
          answered: 2,
          of: 3,
          members: [
            { mark: 'openai', letter: 'G', working: false },
            { mark: 'claude', letter: 'C', working: true },
          ],
          since: at(12),
        },
      }),
      [],
      NOW,
    );
    expect(line).toMatchObject({ who: 'Council', tone: 'live' });
    expect(line?.text).toContain('2 of 3');
    expect(line?.progress).toEqual({ kind: 'steps', done: 2, working: 1, total: 3 });
    expect(line?.members).toHaveLength(2);
    expect(line?.spoken).toContain('12 minutes');
  });

  it('says it in Dutch for a Dutch page', () => {
    const council = threadWorkLine(
      thread({
        work: { kind: 'council', stage: 'research', answered: 2, of: 3, members: [], since: at(12) },
      }),
      [],
      NOW,
      'nl-NL',
    );
    expect(council).toMatchObject({ who: 'Raad', text: '2 van 3 geantwoord' });
    expect(council?.spoken).toContain('12 minuten');
    const tasks = threadWorkLine(
      thread({
        work: { kind: 'tasks', offered: true, total: 1, done: 0, working: 0, needsYou: false } as never,
      }),
      [],
      NOW,
      'nl-NL',
    );
    expect(tasks).toMatchObject({ who: 'Taken' });
    expect(tasks?.text).toContain('1 taak');
    expect(threadWorkLine(thread(), [handoff({ state: 'needs_ok' })], NOW, 'nl-NL')?.text).toBe(
      'wacht op jouw akkoord',
    );
  });

  it('a council at its go-ahead waits for the person and has no clock', () => {
    const line = threadWorkLine(
      thread({ work: { kind: 'council', stage: 'approve', answered: 3, of: 3, members: [], since: at(40) } }),
      [],
      NOW,
    );
    expect(line).toMatchObject({ tone: 'warn', since: null, progress: null });
  });

  it('says what T3 Code does now, with a sweep', () => {
    const line = threadWorkLine(thread(), [handoff()], NOW);
    expect(line).toMatchObject({ who: 'T3 Code', tone: 'live', progress: { kind: 'sweep' } });
    expect(line?.text).toBe('running the tests');
    expect(line?.since).toBe(NOW - 6 * 60_000);
  });

  it('a permission T3 Code waits for comes first', () => {
    const line = threadWorkLine(thread(), [handoff(), handoff({ id: 't3:2', state: 'needs_ok' })], NOW);
    expect(line?.tone).toBe('warn');
  });

  it('a checklist counts its tasks and says when one needs the person', () => {
    const line = threadWorkLine(
      thread({ work: { kind: 'tasks', done: 2, total: 5, working: 2, needsYou: true, since: at(41) } }),
      [handoff()],
      NOW,
    );
    expect(line).toMatchObject({ who: 'Tasks', tone: 'warn' });
    expect(line?.text).toContain('2 of 5');
    expect(line?.progress).toEqual({ kind: 'steps', done: 2, working: 2, total: 5 });
  });

  it('nothing going on: no line', () => {
    expect(threadWorkLine(thread(), [handoff({ state: 'ended', outcome: 'completed' })], NOW)).toBeNull();
  });
});

describe('council steps', () => {
  it('shows only the steps a council of its kind takes', () => {
    expect(councilSteps('improve')).toHaveLength(5);
    expect(councilStepIndex('approve', 'improve')).toBe(2);
    expect(councilStepIndex('done', 'improve')).toBe(5);
    // Research agrees on one answer; it never waits for a go-ahead or builds.
    expect(councilSteps('research')).toHaveLength(2);
    expect(councilStepIndex('agree', 'research')).toBe(1);
    expect(councilStepIndex('done', 'research')).toBe(2);
    // A review is one round: nothing to show.
    expect(councilSteps('review')).toEqual([]);
    // In the page's language: the same steps, its own words.
    expect(councilSteps('improve', 'nl-NL')).toHaveLength(5);
    expect(councilSteps('improve', 'nl-NL')).not.toEqual(councilSteps('improve'));
    expect(councilStepIndex('stopped', 'improve')).toBe(-1);
  });
});

describe('an offered list on the work line', () => {
  it('waits for the person’s Hand over, without a clock or progress', () => {
    const line = threadWorkLine(
      {
        work: {
          kind: 'tasks',
          done: 0,
          total: 4,
          working: 0,
          needsYou: true,
          offered: true,
          since: '2026-11-09T06:22:00Z',
        },
      } as never,
      [],
      Date.parse('2026-11-09T07:00:00Z'),
    );
    expect(line).toMatchObject({
      who: 'Tasks',
      text: 'waiting for your hand-over · 4 tasks',
      tone: 'warn',
      since: null,
    });
    expect(line?.progress).toBeNull();
  });
});

const project = (over: Partial<ProjectWork> = {}): ProjectWork => ({
  id: 'prj_1',
  conversationId: 'conv_1' as never,
  rootId: 'msg_1' as never,
  agentId: 'a_1' as never,
  title: 'Whombat Home stage two',
  state: 'running',
  needsYou: false,
  live: true,
  steps: 11,
  done: 2,
  step: { n: 3, title: 'Rooms page' },
  label: 'Frontend · Being reviewed',
  waiting: null,
  activity: 'Reviewer: Running the tests',
  activityAt: at(3),
  thread: {
    kind: 'review',
    title: 'Review - Rooms page',
    url: 'https://t3.example.com/env/thr_1',
    program: 'Claude · claude-opus-5-5',
    since: at(20),
  },
  ...over,
});

describe('a project at work', () => {
  it('says its step and phase in the thread’s row, with how far the roadmap is', () => {
    const line = threadWorkLine(thread(), [handoff()], NOW, null, [project()]);
    expect(line).toMatchObject({
      who: 'Project',
      tone: 'live',
      progress: { kind: 'steps', done: 2, total: 11 },
    });
    expect(line?.text).toContain('3 of 11');
    expect(line?.text).toContain('Being reviewed');
    // A paused project that waits for the person reads as such, without a clock.
    const paused = threadWorkLine(thread(), [], NOW, null, [project({ state: 'paused', needsYou: true })]);
    expect(paused).toMatchObject({ tone: 'warn', since: null });
    // T3 Code waiting for the person's OK still comes first.
    expect(threadWorkLine(thread(), [handoff({ state: 'needs_ok' })], NOW, null, [project()])?.who).toBe(
      'T3 Code',
    );
  });

  it('reads its card: the step, what the reviewer does and how long ago, and the thread at work', () => {
    const card = projectCard(project(), NOW, 'nl');
    expect(card).toMatchObject({ stepLine: 'Stap 3 van 11', tone: 'live', ago: '3m geleden' });
    expect(card.since).toBe(Date.parse(at(20)));
    expect(card.thread).toMatchObject({ title: 'Review - Rooms page', model: 'Opus 5.5', maker: 'claude' });
  });

  it('folds to the task at work, with the worker’s list, its helpers and what comes next', () => {
    const card = projectCard(
      project({
        phase: 'review',
        tasks: [
          { text: 'Read the rooms page', state: 'done' },
          { text: 'Check an empty room', state: 'now' },
          { text: 'Write the review', state: 'next' },
        ],
        helpers: [
          { title: 'Check the Dutch words', kind: 'subagent', state: 'working', since: at(4) },
          { title: 'Old helper', kind: 'shell', state: 'done', since: at(30) },
        ],
        next: { n: 4, title: 'Scenes' },
        planId: 'pln_1' as never,
      }),
      NOW,
    );
    expect(card.headline).toBe('Check an empty room');
    expect(card.sub).toContain('Step 3 of 11');
    expect(card.sub).toContain('1');
    expect(card.tasks?.map((t) => t.state)).toEqual(['done', 'now', 'next']);
    expect(card.helpers).toEqual([{ title: 'Check the Dutch words', kind: 'subagent', time: '4m' }]);
    expect(card.checks).toBeNull();
    expect(card.way?.find((x) => x.state === 'now')?.key).toBeTruthy();
    expect(card.next).toContain('Scenes');
    expect(card.planId).toBe('pln_1');
    // A list with every task done says nothing of now: the step's activity instead.
    const old = projectCard(project({ tasks: [{ text: 'Read the rooms page', state: 'done' }] }), NOW);
    expect(old).toMatchObject({ tasks: null, headline: 'Reviewer: Running the tests' });
  });

  it('folds to GitHub’s checks while the step waits for them, and to why it waits for the person', () => {
    const checks = projectCard(
      project({
        live: false,
        phase: 'checks',
        checks: [
          { name: 'e2e', state: 'running' },
          { name: 'unit', state: 'passed' },
        ],
      }),
      NOW,
      'nl',
    );
    expect(checks.checks?.map((c) => [c.name, c.state])).toEqual([
      ['e2e', 'running'],
      ['unit', 'passed'],
    ]);
    expect(checks.sub).toContain('1 van 2');
    expect(checks.sub).toContain('Je hoeft');
    const blocked = projectCard(
      project({
        live: false,
        phase: 'checks',
        needsYou: true,
        label: 'Billing',
        waiting: 'Check GitHub billing.',
      }),
      NOW,
      null,
      'Dusty',
    );
    expect(blocked).toMatchObject({ tone: 'warn', headline: 'Check GitHub billing.', way: null });
    expect(blocked.sub).toContain('Billing');
    expect(blocked.sub).not.toContain('Dusty');
    const waiting = projectCard(
      project({ state: 'paused', needsYou: true, live: false, waiting: 'It didn’t pass review.' }),
      NOW,
      null,
      'Dusty',
    );
    expect(waiting).toMatchObject({
      tone: 'warn',
      headline: 'It didn’t pass review.',
      tasks: null,
      way: null,
    });
    expect(waiting.sub).toContain('Dusty');
  });

  it('runs no clock and glows no dot while nobody works on the step (its repository, the limit, Beta)', () => {
    const waiting = project({ live: false, label: 'Waiting for repo', activity: null, activityAt: null });
    expect(projectCard(waiting, NOW)).toMatchObject({ tone: 'calm', since: null });
    // Whombat's note of the checks it waits for has no clock: nothing would move it.
    const checks = project({ live: false, activity: 'Waiting for checks still running: e2e' });
    expect(projectCard(checks, NOW)).toMatchObject({
      activity: 'Waiting for checks still running: e2e',
      ago: null,
    });
    expect(threadWorkLine(thread(), [], NOW, null, [waiting])).toMatchObject({
      tone: 'calm',
      since: null,
      progress: { working: 0 },
    });
  });
});
