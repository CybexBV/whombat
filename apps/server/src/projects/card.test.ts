import { ProjectWork } from '@whombat/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type ProjectMilestone, projects } from '../db/schema/index';
import type { StoredStep } from '../domain/plans';
import type { Services } from '../services';
import { publishHandoffs } from '../t3code/handoffs';
import { type CardLaunch, type CardProject, cardLaunch, projectWorkOf, publishProjectCards } from './card';
import { newMilestone } from './record';

vi.mock('../t3code/handoffs', () => ({ publishHandoffs: vi.fn() }));

const step = (id: string, title: string): StoredStep =>
  ({ id, title, state: 'queued', stateLabel: null, note: null }) as unknown as StoredStep;

const ms = (stepId: string, more: Partial<ProjectMilestone> = {}) =>
  newMilestone({ stepId, stages: ['backend', 'frontend'], doneCheck: 'works', ...more });

const project = (more: Partial<CardProject> = {}): CardProject => ({
  id: 'prj_1',
  burrowId: 'burrow-hq',
  conversationId: 'cnv_1',
  threadRootId: 'msg_root',
  agentId: 'prn_dusty',
  title: 'Whombat Home stage two',
  state: 'running',
  pausedWhy: null,
  pausedFrom: null,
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
      steps: 3,
      done: 1,
      step: { n: 2, title: 'Rooms page' },
      label: 'Frontend · Being reviewed',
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

  it('shows a paused project with why, and whether it waits for the person', () => {
    const byWhombat = projectWorkOf(
      project({ state: 'paused', pausedWhy: 'missing_check', pausedFrom: 'running' }),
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
