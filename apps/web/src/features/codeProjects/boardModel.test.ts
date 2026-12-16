import type { CodeProjectIdea, CodeProjectMemory, CodeProjectSummary, ProjectBoard } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  briefingRows,
  briefingStart,
  dayLabel,
  dependencyChoices,
  endIndex,
  goalDue,
  mergeMemory,
  queueWindow,
  readyToGo,
  reorderIndex,
  roadmapLanes,
  shippedByDay,
} from './boardModel';

const idea = (id: string): CodeProjectIdea =>
  ({
    projectId: id,
    title: id,
    drafted: false,
    at: '2026-12-15T09:00:00.000Z',
  }) as unknown as CodeProjectIdea;
type Item = ProjectBoard['items'][number];
const item = (projectId: string, lane: Item['lane'], queued = false): Item =>
  ({ projectId, lane, queued }) as Item;

describe('the roadmap’s lanes', () => {
  const ideas = [idea('prj_a'), idea('prj_b'), idea('prj_c'), idea('prj_new')];
  const board = {
    items: [
      item('prj_running', 'next'),
      item('prj_b', 'next', true),
      item('prj_a', 'later'),
      item('prj_c', 'next'),
    ],
  };

  it('keeps the board’s order, joins ideas by id and puts an unlisted idea at the end of Later', () => {
    const lanes = roadmapLanes(board, ideas);
    expect(lanes.next.map((r) => [r.idea.projectId, r.queued, r.at])).toEqual([
      ['prj_b', true, 1],
      ['prj_c', false, 2],
    ]);
    expect(lanes.later.map((r) => [r.idea.projectId, r.at])).toEqual([
      ['prj_a', 0],
      ['prj_new', null],
    ]);
  });

  it('names a move’s place counted after the entry left its lane', () => {
    const { next } = roadmapLanes(board, ideas);
    const [b, c] = next as [NonNullable<(typeof next)[0]>, NonNullable<(typeof next)[0]>];
    // [running, b, c]: c up lands before b, b down lands after c.
    expect(reorderIndex(c, next, 'up')).toBe(1);
    expect(reorderIndex(b, next, 'down')).toBe(2);
    expect(reorderIndex(b, next, 'up')).toBeNull();
    expect(reorderIndex(c, next, 'down')).toBeNull();
    // Moving b to Later lands after the one entry there; moving it within its own lane leaves itself out.
    expect(endIndex(board, 'later', 'prj_b')).toBe(1);
    expect(endIndex(board, 'next', 'prj_b')).toBe(2);
  });
});

describe('notes edited at the same time', () => {
  const base: CodeProjectMemory = {
    purpose: 'p',
    audience: 'a',
    priorities: 'x',
    decisions: 'd',
    ruledOut: '',
  };

  it('takes their change where the person changed nothing and keeps the person’s words everywhere else', () => {
    const mine = { ...base, purpose: 'mine', priorities: 'mine too' };
    const theirs = { ...base, audience: 'theirs', priorities: 'theirs too' };
    expect(mergeMemory(base, mine, theirs)).toEqual({
      memory: { ...base, purpose: 'mine', audience: 'theirs', priorities: 'mine too' },
      conflicts: ['priorities'],
    });
  });

  it('sees no conflict when both wrote the same words', () => {
    const same = { ...base, ruledOut: 'no ads' };
    expect(mergeMemory(base, same, same).conflicts).toEqual([]);
  });
});

it('says when the queue may start work', () => {
  expect(queueWindow({ startHour: 9, endHour: 9 })).toBe('allDay');
  expect(queueWindow({ startHour: 9, endHour: 17 })).toBe('sameDay');
  expect(queueWindow({ startHour: 22, endHour: 6 })).toBe('overnight');
});

it('groups what shipped by day in the person’s time zone, newest first', () => {
  const ship = (title: string, at: string) => ({
    title,
    at,
    url: null,
    stage: 'landed' as const,
    tryUrl: null,
  });
  const days = shippedByDay(
    [
      ship('a', '2026-12-14T22:30:00.000Z'), // 23:30 in Amsterdam: still the 14th
      ship('b', '2026-12-15T08:00:00.000Z'),
      ship('c', '2026-12-14T23:30:00.000Z'), // 00:30 on the 15th
    ],
    'Europe/Amsterdam',
  );
  expect(days.map((d) => [d.day, d.items.map((i) => i.title)])).toEqual([
    ['2026-12-15', ['b', 'c']],
    ['2026-12-14', ['a']],
  ]);
});

describe('the briefing', () => {
  const summary = (id: string, name: string, needsYou = 0) =>
    ({ project: { id, name }, needsYou }) as unknown as CodeProjectSummary;
  const update = (
    codeProjectId: string,
    over: Partial<Record<'landed' | 'beta' | 'finished' | 'failed', number>>,
  ) => ({ codeProjectId, landed: 0, beta: 0, finished: 0, failed: 0, title: null, ...over }) as never;
  const projects = [summary('cdp_a', 'A'), summary('cdp_b', 'B'), summary('cdp_c', 'C')];
  const briefing = {
    updates: [
      update('cdp_a', { landed: 5 }),
      update('cdp_b', { failed: 1, landed: 1 }),
      update('cdp_c', {}),
      update('cdp_gone', { landed: 2 }),
    ],
  };

  it('lists failures first, leaves out projects without news or no longer listed', () => {
    expect(briefingRows(briefing, projects).map((r) => r.name)).toEqual(['B', 'A']);
  });

  it('starts where decisions wait, else where something failed, else what to try or what shipped', () => {
    const rows = briefingRows(briefing, projects);
    expect(briefingStart(rows, [summary('cdp_a', 'A', 1), summary('cdp_c', 'C', 3)])).toMatchObject({
      kind: 'decide',
      name: 'C',
      n: 3,
    });
    expect(briefingStart(rows, projects)).toMatchObject({ kind: 'failed', name: 'B' });
    const quiet = briefingRows(
      { updates: [update('cdp_a', { landed: 1 }), update('cdp_c', { beta: 1 })] },
      projects,
    );
    expect(briefingStart(quiet, projects)).toMatchObject({ kind: 'beta', name: 'C' });
    expect(briefingStart([], projects)).toBeNull();
  });
});

describe('what an idea waits for', () => {
  const dep = (projectId: string, state: 'waiting' | 'done' | 'unavailable' = 'waiting') => ({
    projectId,
    title: projectId,
    state,
  });
  const board = {
    items: [
      { ...item('prj_a', 'next'), dependencies: [dep('prj_b')] },
      { ...item('prj_b', 'later'), dependencies: [dep('prj_c')] },
      { ...item('prj_c', 'later'), dependencies: [] },
      { ...item('prj_d', 'later'), dependencies: [dep('prj_gone', 'unavailable')] },
    ] as Item[],
    dependencyOptions: ['prj_a', 'prj_b', 'prj_c', 'prj_d', 'prj_work'].map((projectId) => ({
      projectId,
      title: projectId,
    })),
  } as unknown as Pick<ProjectBoard, 'items' | 'dependencyOptions'>;

  it('leaves the idea itself out, lists what it waits for first and marks the choices that would make a loop', () => {
    const choices = dependencyChoices(board, 'prj_c');
    expect(choices.map((c) => [c.projectId, c.chosen, c.cycle])).toEqual([
      // a waits for b, which waits for c: c can't wait for either.
      ['prj_a', false, true],
      ['prj_b', false, true],
      ['prj_d', false, false],
      ['prj_work', false, false],
    ]);
    expect(dependencyChoices(board, 'prj_a').map((c) => [c.projectId, c.chosen, c.cycle])[0]).toEqual([
      'prj_b',
      true,
      false,
    ]);
  });

  it('keeps something no longer offered so it can be taken off, and holds Go until all of it is done', () => {
    expect(dependencyChoices(board, 'prj_d')[0]).toMatchObject({ projectId: 'prj_gone', chosen: true });
    expect(readyToGo({ dependencies: [dep('prj_x', 'done')] })).toBe(true);
    expect(readyToGo({ dependencies: [dep('prj_x', 'done'), dep('prj_y')] })).toBe(false);
    expect(readyToGo({ dependencies: [dep('prj_gone', 'unavailable')] })).toBe(false);
    expect(readyToGo({})).toBe(true);
  });

  it('carries them into the lanes', () => {
    const lanes = roadmapLanes(board, [idea('prj_a'), idea('prj_c')]);
    expect(lanes.next[0]?.dependencies?.map((d) => d.projectId)).toEqual(['prj_b']);
    expect(lanes.later[0]?.dependencies).toEqual([]);
  });
});

it('says where a goal’s date stands from the project’s own today', () => {
  expect(goalDue(null, '2026-12-16')).toEqual({ kind: 'none' });
  expect(goalDue('2026-12-20', '2026-12-16')).toEqual({ kind: 'ahead', days: 4 });
  expect(goalDue('2026-12-16', '2026-12-16')).toEqual({ kind: 'today' });
  expect(goalDue('2026-12-14', '2026-12-16')).toEqual({ kind: 'past', days: 2 });
  // Across the clocks going back: still whole days.
  expect(goalDue('2027-03-29', '2027-03-27')).toEqual({ kind: 'ahead', days: 2 });
  expect(dayLabel('2026-12-20', '2026-12-16', 'en-GB')).toBe('20 Dec');
  expect(dayLabel('2027-01-08', '2026-12-16', 'en-GB')).toBe('8 Jan 2027');
});
