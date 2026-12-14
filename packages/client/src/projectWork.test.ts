import type { ProjectWork } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { projectCard, projectPressed, projectTicks } from './projectWork';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const work = (over: Partial<ProjectWork> = {}): ProjectWork => ({
  id: 'prj_1',
  conversationId: 'cnv_1' as ProjectWork['conversationId'],
  rootId: 'msg_root' as ProjectWork['rootId'],
  agentId: 'prn_dusty' as ProjectWork['agentId'],
  title: 'Whombat Home stage two',
  state: 'running',
  needsYou: false,
  live: false,
  steps: 6,
  done: 2,
  step: { n: 3, title: 'Rooms page' },
  label: 'Backend · Checks running',
  waiting: null,
  activity: null,
  activityAt: null,
  thread: null,
  ...over,
});

describe('a project card’s button', () => {
  it('is the one the Whombat offers the person, and none on a card without it', () => {
    expect(projectCard(work({ control: 'pause' }), NOW).control).toEqual({
      kind: 'pause',
      action: 'pause',
      label: 'Pause',
    });
    expect(projectCard(work({ state: 'paused', control: 'tryAgain' }), NOW).control).toMatchObject({
      action: 'resume',
      label: 'Try again',
    });
    expect(projectCard(work({ state: 'paused', control: 'carryOn' }), NOW, 'nl').control?.label).toBe(
      'Ga verder',
    );
    expect(projectCard(work(), NOW).control).toBeNull();
    expect(projectCard(work({ control: null }), NOW).control).toBeNull();
  });

  it('shows the press at once: paused and still, or going on', () => {
    const live = work({
      live: true,
      phase: 'building',
      control: 'pause',
      tasks: [{ text: 'Write it', state: 'now' }],
    });
    const paused = projectPressed(live, 'pause', ago(0));
    expect(paused).toMatchObject({
      state: 'paused',
      live: false,
      control: 'carryOn',
      pausedAt: ago(0),
      tasks: [],
    });
    expect(projectCard(paused, NOW).tone).toBe('calm');
    const going = projectPressed(
      work({ state: 'paused', needsYou: true, control: 'tryAgain' }),
      'resume',
      ago(0),
    );
    expect(going).toMatchObject({ state: 'running', needsYou: false, control: 'pause', pausedAt: null });
  });
});

describe('how long a step has waited', () => {
  it('says since when it waits for its checks, the final check or Beta, and its clock moves', () => {
    const checks = work({ phase: 'checks', phaseAt: ago(12) });
    const view = projectCard(checks, NOW);
    expect(view.waited).toBe('Waiting for checks · 12m');
    expect(view.waitTime).toBe('12m');
    expect(view.headline).toBe('Waiting for checks · 12m');
    expect(projectTicks(checks)).toBe(true);
    expect(projectCard(work({ phase: 'gate', phaseAt: ago(4) }), NOW).waited).toContain('4m');
    expect(projectCard(work({ phase: 'beta', phaseAt: ago(125) }), NOW, 'nl').waited).toBe(
      'Wacht op Beta · 2h 05m',
    );
  });

  it('says nothing of it while someone works, without a time, or while it waits for the person', () => {
    expect(projectCard(work({ phase: 'building', phaseAt: ago(3) }), NOW).waited).toBeNull();
    expect(projectCard(work({ phase: 'checks' }), NOW).waited).toBeNull();
    expect(projectCard(work({ phase: 'checks', phaseAt: ago(3), needsYou: true }), NOW).waited).toBeNull();
    expect(projectTicks(work({ phase: 'checks' }))).toBe(false);
  });
});

describe('a long pause', () => {
  it('folds a card paused for more than a day, saying since when', () => {
    const view = projectCard(work({ state: 'paused', pausedAt: ago(26 * 60), control: 'carryOn' }), NOW);
    expect(view.longPaused).toBe(true);
    expect(view.pausedLine).toBe('Paused since yesterday');
  });

  it('keeps a shorter pause, and a running project, as it is', () => {
    const short = projectCard(work({ state: 'paused', pausedAt: ago(60) }), NOW);
    expect(short.longPaused).toBe(false);
    expect(short.pausedLine).toBe('Paused since today');
    expect(projectCard(work(), NOW)).toMatchObject({ longPaused: false, pausedLine: null });
  });
});

describe('two steps side by side', () => {
  it('shows the other step at work with its words and how long it has waited', () => {
    const view = projectCard(
      work({
        beside: [
          { n: 4, title: 'Scenes', label: 'Frontend · Checks running', phase: 'checks', phaseAt: ago(7) },
        ],
      }),
      NOW,
    );
    expect(view.beside).toEqual([
      { line: 'Step 4 of 6 · Scenes', label: 'Frontend · Checks running', time: '7m' },
    ]);
    expect(view.sub).toContain('step 4 at work too');
  });
});

describe('the strip on top of the thread', () => {
  const building = (over: Partial<ProjectWork> = {}) =>
    work({
      live: true,
      phase: 'building',
      label: 'Optimisation · Building',
      status: 'Building',
      thread: {
        kind: 'lead',
        title: 'Dusty - Speed it up',
        url: null,
        program: 'Antigravity · gemini-4-neon',
        since: ago(4),
      },
      tasks: [
        { text: 'Read the code', state: 'done' },
        { text: 'Measure the slow pages', state: 'now' },
        { text: 'Try faster ways', state: 'next' },
      ],
      ...over,
    });

  it('says the task at work, its place on the list and who works on it', () => {
    const view = projectCard(building(), NOW);
    expect(view.headline).toBe('Measure the slow pages');
    expect(view.taskLine).toBe('Task 2 of 3');
    expect(view.doing).toBe('Gemini 4 Neon is building');
    expect(view.sub).toBe('Step 3 of 6 · Task 2 of 3 · Gemini 4 Neon is building');
  });

  it('never names the step of a project with one step: the project is its step', () => {
    const one = projectCard(building({ steps: 1, step: { n: 1, title: 'Benchmark everything' } }), NOW);
    expect(one.multiStep).toBe(false);
    expect(one.sub).not.toContain('Step 1');
    expect(`${one.headline} ${one.sub}`).not.toContain('Benchmark everything');
    const quiet = projectCard(
      work({
        steps: 1,
        step: { n: 1, title: 'Benchmark everything' },
        phase: 'reviewStart',
        status: 'Starting the review',
      }),
      NOW,
    );
    expect(quiet.headline).toBe('Starting the review');
    expect(quiet.sub).toBe('');
  });

  it('shows the step’s way with where it is now, and none while it is paused', () => {
    const way = projectCard(building({ phase: 'review', thread: null, live: false }), NOW).way;
    expect(way?.map((x) => [x.key, x.state])).toEqual([
      ['build', 'done'],
      ['review', 'now'],
      ['checks', 'next'],
      ['land', 'next'],
    ]);
    expect(projectCard(building({ phase: 'fixing' }), NOW).way?.[0]).toMatchObject({
      word: 'Fixing',
      state: 'now',
    });
    expect(projectCard(building({ phase: 'beta', live: false }), NOW, 'nl').way?.map((x) => x.key)).toEqual([
      'build',
      'review',
      'checks',
      'land',
      'beta',
    ]);
    expect(projectCard(work({ state: 'paused', phase: null }), NOW).way).toBeNull();
    expect(projectCard(building({ needsYou: true }), NOW).way).toBeNull();
  });
});
