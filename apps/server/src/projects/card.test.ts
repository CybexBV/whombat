import { PROJECT_WORKS_MAX, ProjectWork } from '@whombat/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ProjectMilestone, projects } from '../db/schema/index';
import type { StoredStep } from '../domain/plans';
import { tServer } from '../i18n/catalog';
import type { Services } from '../services';
import { publishHandoffs } from '../t3code/handoffs';
import {
  type CardLaunch,
  type CardProject,
  cardLaunch,
  projectWorkOf,
  publishProjectCards,
  shownProjects,
} from './card';
import { newMilestone } from './record';

vi.mock('../t3code/handoffs', () => ({ publishHandoffs: vi.fn() }));

const step = (id: string, title: string): StoredStep =>
  ({ id, title, state: 'queued', stateLabel: null, note: null }) as unknown as StoredStep;

const ms = (stepId: string, more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId, stages: ['backend', 'frontend'], doneCheck: 'works', ...more });

const project = (more: Partial<CardProject> = {}): CardProject => ({
  id: 'prj_1',
  createdAt: new Date('2026-12-07T10:00:00Z'),
  burrowId: 'burrow-hq',
  conversationId: 'cnv_1',
  threadRootId: 'msg_root',
  agentId: 'prn_dusty',
  title: 'Whombat Home stage two',
  state: 'running',
  pausedWhy: null,
  pausedFrom: null,
  pausedAt: null,
  updatedAt: new Date('2026-12-07T16:20:00Z'),
  ask: null,
  planId: 'pln_1',
  milestones: [
    ms('a', { state: 'in_beta' }),
    ms('b', {
      state: 'running',
      stage: 'frontend',
      handoffs: {
        frontendCommit: 'abc1234',
        activity: 'Reviewer: Running the tests',
        eventAt: '2026-12-07T16:20:00.000Z',
      },
    }),
    ms('c'),
  ],
  ...more,
});

const STEPS = [step('a', 'Contract'), step('b', 'Rooms page'), step('c', 'Polish')];

const launch = (more: Partial<CardLaunch>): CardLaunch => ({
  projectId: 'prj_1',
  milestoneId: 'b',
  kind: 'lead',
  state: 'started',
  threadId: 'thr_lead',
  sentAt: new Date('2026-12-07T15:00:00Z'),
  answeredAt: null,
  connectionId: 'con_t3',
  title: 'Dusty - Rooms page',
  modelSelection: null,
  ...more,
});

describe('a project’s live card', () => {
  it('names the open condition and who is fixing it without asking for help', () => {
    const m = ms('b', {
      state: 'running',
      stage: 'frontend',
      fails: { frontend: 1 },
      handoffs: { fixWhy: 'council' },
      councils: [
        {
          title: 'Storage',
          question: 'Is this ready?',
          councilId: 'cnl_1',
          hold: { condition: 'Remove expired exports', commit: 'abc1234' },
        },
      ],
    });
    const shown = projectWorkOf(project({ milestones: [m] }), STEPS, launch({}), null);
    expect(shown?.needsYou).toBe(false);
    expect(shown?.waiting).toContain('builder');
    expect(shown?.waiting).toContain('Remove expired exports');
  });
  it('says the step at work, the plan card’s phase, what the reviewer does and the T3 Code thread at work', () => {
    const lead = launch({ kind: 'lead', threadId: 'thr_lead' });
    const review = launch({
      kind: 'review',
      threadId: 'thr_review',
      title: 'Review - Rooms page',
      sentAt: new Date('2026-12-07T16:00:00Z'),
      modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-5' },
    });
    const old = launch({ milestoneId: 'a', threadId: 'thr_old', sentAt: new Date('2026-12-07T17:00:00Z') });
    const picked = cardLaunch([lead, old, review], 'b');
    expect(picked?.threadId).toBe('thr_review');
    const card = projectWorkOf(project(), STEPS, picked, null, 'https://t3.example.com/env/thr_review');
    expect(() => ProjectWork.parse(card)).not.toThrow();
    expect(card).toMatchObject({
      title: 'Whombat Home stage two',
      state: 'running',
      needsYou: false,
      live: true,
      steps: 3,
      done: 1,
      step: { n: 2, title: 'Rooms page' },
      label: 'Frontend · Being reviewed',
      // The kind of work is named elsewhere: the status is what follows it.
      status: 'Being reviewed',
      waiting: null,
      activity: 'Reviewer: Running the tests',
      activityAt: '2026-12-07T16:20:00.000Z',
      thread: {
        kind: 'review',
        title: 'Review - Rooms page',
        url: 'https://t3.example.com/env/thr_review',
        program: 'Claude · claude-opus-5-5',
      },
    });
  });

  it('names the step’s builder once no thread is at work on it', () => {
    const lead = launch({ state: 'ended' });
    const review = launch({ kind: 'review', state: 'ended', threadId: 'thr_review', sentAt: new Date() });
    expect(cardLaunch([review, lead], 'b')?.kind).toBe('lead');
  });

  it('is live only while the step’s builder or reviewer is at work', () => {
    const running = project().milestones[1] as ProjectMilestone;
    const at = (more: Partial<ProjectMilestone>) =>
      project({ milestones: [ms('a', { state: 'in_beta' }), ms('b', { ...running, ...more })] });
    const lead = launch({});
    const reviewer = launch({ kind: 'review', threadId: 'thr_review' });
    const card = (p: CardProject, l: CardLaunch | null = lead) => projectWorkOf(p, STEPS, l, null);
    const passed = { frontendCommit: 'abc1234', frontendReviewed: 'abc1234' };
    // Building before it handed anything on, the review under way, and the landing.
    expect(card(at({ handoffs: {} }))).toMatchObject({ live: true });
    expect(card(project(), reviewer)).toMatchObject({ live: true, activity: 'Reviewer: Running the tests' });
    expect(card(at({ state: 'landing', handoffs: passed }))).toMatchObject({ live: true });
    const quiet = [
      // The builder handed its commit on: its launch stays open while the review starts and runs.
      card(project()),
      card(at({ handoffs: { ...running.handoffs, frontendReviewSent: 0 } })),
      // The checks run on the commit the review passed.
      card(at({ handoffs: { ...running.handoffs, ...passed } })),
      // The gate.
      card(at({ state: 'gate', handoffs: { ...running.handoffs, ...passed } })),
      // Waiting for its turn on a repository another project works on.
      card(at({ handoffs: { waitingForProject: 'Whombat Home' } })),
      // Today's limit of new threads reached.
      card(at({ handoffs: { launchCappedDay: '2026-12-07' } })),
      // Its thread ended.
      card(at({ handoffs: {} }), launch({ state: 'ended' })),
      // Landed, waiting for Beta.
      card(project({ milestones: [ms('a', { state: 'in_beta' }), ms('b', { state: 'landed' })] })),
      // Paused.
      card(project({ state: 'paused', pausedWhy: 'person', pausedFrom: 'running' }), reviewer),
    ];
    for (const c of quiet) expect(c).toMatchObject({ live: false, activity: null, activityAt: null });
  });

  it('carries the worker’s tasks and helpers while it works, the checks while the step waits for them, and the next step', () => {
    const running = project().milestones[1] as ProjectMilestone;
    const at = (more: Partial<ProjectMilestone>) =>
      project({ milestones: [ms('a', { state: 'in_beta' }), ms('b', { ...running, ...more }), ms('c')] });
    const now = {
      tasks: [{ text: 'Check an empty room', state: 'now' as const }],
      helpers: [
        { title: 'Check the Dutch words', kind: 'subagent' as const, state: 'working' as const, since: null },
      ],
      checks: [{ name: 'unit', state: 'running' as const }],
    };
    const reviewer = launch({ kind: 'review', threadId: 'thr_review' });
    const reviewing = projectWorkOf(project(), STEPS, reviewer, null, null, now);
    expect(() => ProjectWork.parse(reviewing)).not.toThrow();
    expect(reviewing).toMatchObject({
      live: true,
      tasks: now.tasks,
      helpers: now.helpers,
      checks: [],
      next: { n: 3, title: 'Polish' },
      planId: 'pln_1',
    });
    expect(reviewing?.phase).toBeTruthy();
    // The review passed and GitHub's checks run: the worker's list is old news.
    const passed = { ...running.handoffs, frontendCommit: 'abc1234', frontendReviewed: 'abc1234' };
    expect(projectWorkOf(at({ handoffs: passed }), STEPS, launch({}), null, null, now)).toMatchObject({
      phase: 'checks',
      live: false,
      tasks: [],
      helpers: [],
      checks: now.checks,
    });
    // A paused project has no phase.
    expect(
      projectWorkOf(
        project({ state: 'paused', pausedWhy: 'person', pausedFrom: 'running' }),
        STEPS,
        null,
        null,
      ),
    ).toMatchObject({ phase: null, tasks: [] });
  });

  it('names the check the step waits for while the checks run, without the live dot', () => {
    const passed = {
      frontendCommit: 'abc1234',
      frontendReviewed: 'abc1234',
      eventAt: '2026-12-07T16:30:00.000Z',
    };
    const at = (activity: string) =>
      project({
        milestones: [
          ms('a', { state: 'in_beta' }),
          ms('b', { state: 'running', stage: 'frontend', handoffs: { ...passed, activity } }),
        ],
      });
    const note = 'Waiting for checks still running: e2e';
    expect(projectWorkOf(at(note), STEPS, launch({}), null)).toMatchObject({
      live: false,
      activity: note,
      activityAt: '2026-12-07T16:30:00.000Z',
    });
    // The builder's own last words from before the checks aren't news.
    expect(projectWorkOf(at('Pushed the fix'), STEPS, launch({}), null)).toMatchObject({ activity: null });
    // A Dutch Whombat shows the note in its own words, with the checks' names.
    expect(projectWorkOf(at(note), STEPS, launch({}), 'nl')).toMatchObject({
      activity: tServer('nl', 'project.card.checks.running', { names: 'e2e' }),
    });
    expect(
      projectWorkOf(
        at('Waiting to read the repository’s required checks from GitHub'),
        STEPS,
        launch({}),
        'nl',
      ),
    ).toMatchObject({ activity: tServer('nl', 'project.card.checks.other') });
  });

  it('is about the step that failed, not one that landed before it', () => {
    const card = projectWorkOf(
      project({
        state: 'paused',
        pausedWhy: 'stage_tries',
        pausedFrom: 'running',
        milestones: [ms('a', { state: 'landed' }), ms('b', { state: 'failed' }), ms('c')],
      }),
      STEPS,
      null,
      null,
    );
    expect(card?.step).toEqual({ n: 2, title: 'Rooms page' });
  });

  it('is about the step that waits for its repository, not one that landed before it', () => {
    const card = projectWorkOf(
      project({
        milestones: [
          ms('a', { state: 'landed' }),
          ms('b', { state: 'queued', handoffs: { waitingForProject: 'Whombat Home' } }),
          ms('c'),
        ],
      }),
      STEPS,
      null,
      null,
    );
    expect(card?.step).toEqual({ n: 2, title: 'Rooms page' });
    expect(card?.waiting).toContain('Whombat Home');
  });

  it('shows a paused project with why, and whether it waits for the person', () => {
    const byWhombat = projectWorkOf(
      project({ state: 'paused', pausedWhy: 'stage_tries', pausedFrom: 'running' }),
      STEPS,
      null,
      null,
    );
    expect(byWhombat).toMatchObject({ state: 'paused', needsYou: true, activity: null, thread: null });
    expect(byWhombat?.label).toContain('Paused');
    expect(byWhombat?.waiting).toBeTruthy();
    const byPerson = projectWorkOf(
      project({ state: 'paused', pausedWhy: 'person', pausedFrom: 'running' }),
      STEPS,
      null,
      'nl',
    );
    expect(byPerson).toMatchObject({ state: 'paused', needsYou: false });
    expect(byPerson?.label).toContain('Gepauzeerd');
    expect(byPerson?.waiting).toBeTruthy();
    // An old pause on a check that never reported goes on by itself at the next pass: nothing for the person to do.
    const byCheck = projectWorkOf(
      project({ state: 'paused', pausedWhy: 'missing_check', pausedFrom: 'running' }),
      STEPS,
      null,
      null,
    );
    expect(byCheck).toMatchObject({
      needsYou: false,
      waiting: tServer(null, 'project.card.waiting.missingCheck'),
    });
  });

  it('offers the person Pause while it runs, Try again after a step kept failing, else Carry on', () => {
    expect(projectWorkOf(project(), STEPS, null, null)).toMatchObject({ control: 'pause', pausedAt: null });
    const paused = (pausedWhy: string) =>
      projectWorkOf(
        project({
          state: 'paused',
          pausedWhy,
          pausedFrom: 'running',
          pausedAt: new Date('2026-12-08T09:00:00Z'),
        }),
        STEPS,
        null,
        null,
      );
    for (const why of ['tries', 'stage_tries', 'stalled', 'refused'])
      expect(paused(why)).toMatchObject({ control: 'tryAgain', pausedAt: '2026-12-08T09:00:00.000Z' });
    for (const why of ['person', 'signin', 'landed_early', 'missing_check'])
      expect(paused(why)?.control).toBe('carryOn');
    // A pause from before its time was kept counts from the project's last change.
    expect(
      projectWorkOf(
        project({ state: 'paused', pausedWhy: 'person', pausedFrom: 'running' }),
        STEPS,
        null,
        null,
      )?.pausedAt,
    ).toBe('2026-12-07T16:20:00.000Z');
  });

  it('says since when a step waits for its checks, the final check or Beta, and not while someone works', () => {
    const at = (b: ProjectMilestone) =>
      projectWorkOf(project({ milestones: [ms('a', { state: 'in_beta' }), b] }), STEPS, null, null);
    // The checks run from when the commit was handed on, with its review.
    expect(
      at(
        ms('b', {
          state: 'running',
          stage: 'frontend',
          handoffs: {
            frontendCommit: 'abc1234',
            frontendReviewed: 'abc1234',
            frontendAt: '2026-12-07T16:00:00Z',
          },
        }),
      ),
    ).toMatchObject({ phase: 'checks', phaseAt: '2026-12-07T16:00:00.000Z' });
    expect(
      at(
        ms('b', {
          state: 'gate',
          stage: 'frontend',
          handoffs: { ready: 'abc1234', gateAt: '2026-12-07T16:10:00Z' },
        }),
      ),
    ).toMatchObject({ phase: 'gate', phaseAt: '2026-12-07T16:10:00.000Z' });
    expect(at(ms('b', { state: 'landed', landedAt: '2026-12-07T16:15:00Z' }))).toMatchObject({
      phase: 'beta',
      phaseAt: '2026-12-07T16:15:00.000Z',
    });
    // Building, or a record that didn't keep the time: nothing to count.
    expect(at(ms('b', { state: 'running', stage: 'frontend' }))?.phaseAt).toBeNull();
    expect(
      at(ms('b', { state: 'gate', stage: 'frontend', handoffs: { ready: 'abc1234' } }))?.phaseAt,
    ).toBeNull();
  });

  it('shows the other step at work beside the card’s, and none while paused', () => {
    const two = project({
      milestones: [
        ms('a', { state: 'in_beta' }),
        ms('b', { state: 'running', stage: 'frontend' }),
        ms('c', {
          state: 'running',
          stage: 'backend',
          handoffs: {
            backendCommit: 'def5678',
            backendReviewed: 'def5678',
            backendAt: '2026-12-07T16:05:00Z',
          },
        }),
      ],
    });
    const card = projectWorkOf(two, STEPS, null, null);
    expect(card?.step).toEqual({ n: 2, title: 'Rooms page' });
    expect(card?.beside).toEqual([
      {
        n: 3,
        title: 'Polish',
        label: expect.any(String),
        phase: 'checks',
        phaseAt: '2026-12-07T16:05:00.000Z',
      },
    ]);
    expect(card?.beside?.[0]?.label).toBeTruthy();
    expect(ProjectWork.safeParse(card).success).toBe(true);
    expect(
      projectWorkOf(
        { ...two, state: 'paused', pausedWhy: 'person', pausedFrom: 'running' },
        STEPS,
        null,
        null,
      )?.beside,
    ).toEqual([]);
  });

  it('shows the running projects before the paused ones, each the newest first, up to the cap', () => {
    const day = (d: number) => new Date(Date.UTC(2026, 11, d));
    const rows = [
      project({
        id: 'p_old_paused',
        state: 'paused',
        pausedWhy: 'person',
        pausedFrom: 'running',
        createdAt: day(1),
      }),
      project({ id: 'p_run_1', createdAt: day(2) }),
      project({
        id: 'p_interview',
        state: 'paused',
        pausedWhy: 'person',
        pausedFrom: 'interview',
        createdAt: day(9),
      }),
      project({
        id: 'p_new_paused',
        state: 'paused',
        pausedWhy: 'tries',
        pausedFrom: 'running',
        createdAt: day(8),
      }),
      project({ id: 'p_run_2', createdAt: day(3) }),
      project({ id: 'p_run_3', createdAt: day(4) }),
      project({ id: 'p_run_4', createdAt: day(5) }),
    ];
    expect(PROJECT_WORKS_MAX).toBe(5);
    expect(shownProjects(rows).map((p) => p.id)).toEqual([
      'p_run_4',
      'p_run_3',
      'p_run_2',
      'p_run_1',
      'p_new_paused',
    ]);
  });

  it('shows nothing before the roadmap is under way or once the project ended', () => {
    for (const p of [
      project({ state: 'interview' }),
      project({ state: 'roadmap' }),
      project({ state: 'paused', pausedFrom: 'roadmap', pausedWhy: 'person' }),
      project({ state: 'finished' }),
      project({ state: 'withdrawn' }),
    ])
      expect(projectWorkOf(p, STEPS, null, null)).toBeNull();
  });
});

describe('sending the cards again', () => {
  /** A database that answers every read of `projects` with `rows` and every other read with nothing. */
  const servicesOver = (rows: () => readonly CardProject[]) => {
    const chain = (out: () => readonly unknown[]): unknown =>
      new Proxy(() => {}, {
        get: (_, key) =>
          key === 'then'
            ? (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
                Promise.resolve(out()).then(ok, no)
            : () => chain(out),
      });
    const db = { select: () => ({ from: (table: unknown) => chain(table === projects ? rows : () => []) }) };
    return { db, log: { warn: vi.fn(), info: vi.fn() } } as unknown as Services;
  };
  const sent = vi.mocked(publishHandoffs);
  beforeEach(() => sent.mockReset());

  it('sends a card again at the next pass when it couldn’t be sent, also once its project ended', async () => {
    let open: CardProject[] = [project()];
    const services = servicesOver(() => open);
    const on = new Set(['burrow-hq']);
    sent.mockResolvedValueOnce(false).mockResolvedValue(true);
    await publishProjectCards(services, on);
    // Nothing changed, but the apps weren't told: it goes again, and then rests.
    await publishProjectCards(services, on);
    await publishProjectCards(services, on);
    expect(sent).toHaveBeenCalledTimes(2);
    open = [];
    sent.mockResolvedValueOnce(false);
    await publishProjectCards(services, on);
    await publishProjectCards(services, on);
    await publishProjectCards(services, on);
    expect(sent).toHaveBeenCalledTimes(4);
    expect(sent).toHaveBeenLastCalledWith(services, 'burrow-hq', 'cnv_1');
  });
});
