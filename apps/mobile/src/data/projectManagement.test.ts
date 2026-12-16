/**
 * Steering a project on the phone (docs/decisions/projects-place.md): how it is going in words and tones, the goal's
 * day on the box's calendar and as typed, what an idea may wait for (never itself, never a loop at any depth, and what
 * it waits for that the box no longer offers stays to take off), and the morning briefing in words.
 */
import type { ProjectBoard, ProjectGoal } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysUntil,
  dependencyChoices,
  dueInputText,
  goalFromDraft,
  goalLine,
  goalView,
  healthView,
  morningWords,
  parseDueInput,
  todayIn,
  waitsWords,
  wouldLoop,
} from './projectManagement';

const TZ = 'Europe/Amsterdam';
/** The seed day on the box's calendar. */
const TODAY = '2026-09-23';

describe('how a project is going', () => {
  it('gives each status its tone and says the reason with the assistant’s name', () => {
    expect(healthView({ status: 'progressing', reason: 'shipped' }, 'Neo').tone).toBe('ok');
    expect(healthView({ status: 'blocked', reason: 'dependency' }, 'Neo').tone).toBe('warn');
    expect(healthView({ status: 'behind', reason: 'stalled' }, 'Neo').tone).toBe('bad');
    const unknown = healthView({ status: 'unknown', reason: 'unreachable' }, 'Neo');
    expect(unknown.tone).toBe('calm');
    expect(unknown.reason).toContain('Neo');
    expect(unknown.spoken.startsWith(`${unknown.label}. `)).toBe(true);
    expect(healthView({ status: 'quiet', reason: 'idle' }, 'Neo', 'nl').label).toBe('Rustig');
  });
});

describe('the goal', () => {
  const goal = (extra: Partial<ProjectGoal> = {}): ProjectGoal => ({
    outcome: 'Ship it',
    success: '',
    due: null,
    achieved: false,
    ...extra,
  });

  it('counts days on the box’s calendar, not in UTC', () => {
    // 23:30 on 22 September in UTC is already the 23rd in Amsterdam.
    const late = new Date('2026-09-22T23:30:00Z');
    expect(todayIn(late, TZ)).toBe('2026-09-23');
    expect(todayIn(late, 'UTC')).toBe('2026-09-22');
    expect(daysUntil('2026-09-23', todayIn(late, TZ))).toBe(0);
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
  });

  it('says when it is due, how far off, and when it is late; a reached goal has no countdown', () => {
    expect(goalView(goal({ due: '2026-09-24' }), TODAY).dueNote).toBe('tomorrow');
    const late = goalView(goal({ due: '2026-09-20' }), TODAY);
    expect(late).toMatchObject({ late: true, dueNote: '3 days late' });
    expect(late.due).toBe('By Sun 20 Sep');
    const reached = goalView(goal({ due: '2026-09-20', achieved: true, success: ' It works. ' }), TODAY);
    expect(reached).toMatchObject({ late: false, dueNote: null, success: 'It works.' });
    expect(reached.spoken).toContain('Goal reached');
    expect(goalLine(goal({ due: '2027-01-05' }), TODAY).text).toBe('Goal: Ship it · by 5 Jan 2027');
    expect(goalLine(goal(), TODAY)).toEqual({ text: 'Goal: Ship it', late: false, achieved: false });
  });

  it('reads a typed day first or as a plain date, and refuses a day that doesn’t exist', () => {
    expect(parseDueInput('9-10-2026')).toBe('2026-10-09');
    expect(parseDueInput('09/10/2026')).toBe('2026-10-09');
    expect(parseDueInput('2026-10-09')).toBe('2026-10-09');
    expect(parseDueInput('')).toBeNull();
    expect(parseDueInput('31-02-2027')).toBeUndefined();
    expect(parseDueInput('next week')).toBeUndefined();
    expect(dueInputText('2026-10-09')).toBe('09-10-2026');
  });

  it('sends trimmed words and keeps whether it was reached; an empty outcome can’t be sent', () => {
    expect(goalFromDraft({ outcome: '  Ship it ', success: ' Works. ', due: null }, true)).toEqual({
      outcome: 'Ship it',
      success: 'Works.',
      due: null,
      achieved: true,
    });
    expect(goalFromDraft({ outcome: '   ', success: 'x', due: '2026-10-01' }, false)).toBeNull();
  });
});

describe('what an idea waits for', () => {
  const item = (id: string, deps: string[] = [], state: 'waiting' | 'done' | 'unavailable' = 'waiting') => ({
    projectId: `prj_${id}`,
    lane: 'next' as const,
    queued: false,
    dependencies: deps.map((d) => ({ projectId: `prj_${d}`, title: d, state })),
  });
  const board = (items: ProjectBoard['items'], options: string[]): ProjectBoard =>
    ({
      revision: 1,
      memory: { purpose: '', audience: '', priorities: '', decisions: '', ruledOut: '' },
      queue: { enabled: false, limit: 1, startHour: 22, endHour: 7, stopOnDecision: true },
      items,
      dependencyOptions: options.map((o) => ({ projectId: `prj_${o}`, title: o })),
      signals: [],
      history: [],
    }) as ProjectBoard;

  it('never offers the idea itself, and marks a choice that would close a loop at any depth', () => {
    // c waits for b, which waits for a: a can't wait for c.
    const b = board([item('a'), item('b', ['a']), item('c', ['b'])], ['a', 'b', 'c', 'd']);
    expect(wouldLoop(b, 'prj_a', 'prj_c')).toBe(true);
    expect(wouldLoop(b, 'prj_c', 'prj_a')).toBe(false);
    const choices = dependencyChoices(b, 'prj_a', [], 'en');
    expect(choices.map((c) => c.projectId)).toEqual(['prj_b', 'prj_c', 'prj_d']);
    expect(choices.filter((c) => c.loops).map((c) => c.projectId)).toEqual(['prj_b', 'prj_c']);
  });

  it('keeps what it waits for that the box no longer offers, so it can be taken off', () => {
    const b = board([item('a', ['gone'], 'unavailable')], ['b']);
    const choices = dependencyChoices(b, 'prj_a', ['prj_gone'], 'en');
    expect(choices.at(-1)).toMatchObject({ projectId: 'prj_gone', chosen: true, state: 'unavailable' });
  });

  it('names two of what it waits for, counts the rest, and says nothing once all are done', () => {
    const deps = ['One', 'Two', 'Three'].map((title, i) => ({
      projectId: `prj_${i}` as never,
      title,
      state: 'waiting' as const,
    }));
    expect(waitsWords(deps, 'en')).toBe('Waits for “One”, “Two” and 1 more');
    expect(waitsWords([{ ...deps[0], state: 'unavailable' } as never], 'en')).toContain('no longer here');
    expect(waitsWords([{ ...deps[0], state: 'done' } as never], 'en')).toBeNull();
    expect(waitsWords(undefined, 'en')).toBeNull();
  });
});

describe('the morning briefing', () => {
  it('says it is off, or when it comes and what it holds', () => {
    expect(morningWords({ revision: 0, enabled: false, hour: 8 }).head).toBe('Off');
    const on = morningWords({ revision: 2, enabled: true, hour: 7 });
    expect(on.head).toBe('Every morning at 07:00');
    expect(on.how).toContain('Chat');
  });
});
