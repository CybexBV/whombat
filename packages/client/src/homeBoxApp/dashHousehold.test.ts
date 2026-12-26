/**
 * The household widgets' shared views over the contract's example board: the week opens on the Home box's today with
 * its events and dots, a list counts what is left and names who shares it, and timers count down on the Home box's
 * clock until they finish. Facts, not sentences.
 */
import type { DashboardPlanner } from '@whombat/home-api/v2';
import { DASHBOARD_PLANNER_BOARD } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  dashCalendarView,
  dashHouseholdNow,
  dashListView,
  dashTimerDigits,
  dashTimerSeconds,
  dashTimersView,
  dashWeekStart,
  homeDashboardHouseholdSpoken,
} from './dashHousehold';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
const board = DASHBOARD_PLANNER_BOARD as unknown as DashboardPlanner;
const MARA = board.people[0]?.id as string;

describe('the household widgets’ views', () => {
  it('speaks the board from Home API 2.39 only', () => {
    expect(homeDashboardHouseholdSpoken({ major: 2, minor: 38 })).toBe(false);
    expect(homeDashboardHouseholdSpoken({ major: 2, minor: 39 })).toBe(true);
    expect(homeDashboardHouseholdSpoken(null)).toBe(false);
  });

  it('opens the week on today, with a dot on each day that has something planned', () => {
    const v = dashCalendarView(board, null, O);
    expect(v?.chosen).toBe('2026-12-17');
    expect(v?.month).toBe('December');
    expect(v?.caption).toContain('17 December');
    expect(v?.events.map((e) => e.time)).toEqual(['18:30', '19:45']);
    expect(v?.events[0]?.who.id).toBeNull();
    expect(v?.days.filter((d) => d.planned).map((d) => d.date)).toEqual(['2026-12-17', '2026-12-20']);
    const sunday = dashCalendarView(board, '2026-12-20', O);
    expect(sunday?.events.map((e) => e.title)).toEqual(['Lunch with Grandma']);
    expect(sunday?.formTitle).toContain('20 December');
    expect(dashCalendarView({ ...board, calendar: null }, null, O)).toBeNull();
  });

  it('only offers to remove another person’s plans to admins and owners', () => {
    if (!board.calendar || !board.lists) throw Error('missing fixture');
    const shared = {
      ...board,
      may: { removeAny: false },
      calendar: { ...board.calendar, events: board.calendar.events.map((e) => ({ ...e, mine: false })) },
      lists: {
        ...board.lists,
        groceries: board.lists.groceries.map((i) => ({ ...i, done: true, mine: false })),
      },
    };
    expect(dashCalendarView(shared, null, O)?.events[0]?.removable).toBe(false);
    expect(dashListView(shared, 'groceries', MARA, O)?.clear).toBeNull();
    const admin = { ...shared, may: { removeAny: true } };
    expect(dashCalendarView(admin, null, O)?.events[0]?.removable).toBe(true);
    expect(dashListView(admin, 'groceries', MARA, O)?.clear).toBeTruthy();
  });

  it('starts a week on Monday', () => {
    expect(dashWeekStart('2026-12-17')).toBe('2026-12-14');
    expect(dashWeekStart('2026-12-14')).toBe('2026-12-14');
    expect(dashWeekStart('2027-01-03')).toBe('2026-12-28');
  });

  it('counts what is left on a list and names who else shares it', () => {
    const v = dashListView(board, 'groceries', MARA, O);
    expect(v?.rows.map((r) => [r.text, r.done])).toEqual([
      ['Sourdough bread', false],
      ['Olive oil', true],
    ]);
    expect(v?.left).toContain('1');
    expect(v?.foot).toContain('Teo Lindqvist');
    expect(v?.foot).not.toContain('Mara');
    const tasks = dashListView(board, 'tasks', MARA, O);
    expect(tasks?.rows[0]?.assignee).toBeNull();
  });

  it('names who shares a list on a phone, which has no Intl.ListFormat', () => {
    const real = Intl.ListFormat;
    try {
      (Intl as { ListFormat?: unknown }).ListFormat = undefined;
      for (const [locale, and] of [
        ['en', 'and'],
        ['nl', 'en'],
      ] as const)
        expect(dashListView(board, 'groceries', null, { ...O, locale })?.foot).toContain(
          `${board.people[0]?.name} ${and} ${board.people[1]?.name}`,
        );
    } finally {
      (Intl as { ListFormat?: unknown }).ListFormat = real;
    }
  });

  it('counts timers down on the Home box’s clock, not the app’s', () => {
    const read = { board, receivedAt: 1_000_000 };
    const start = dashTimersView(board, dashHouseholdNow(read, 1_000_000), O);
    expect(start?.map((t) => [t.name, t.state, t.left])).toEqual([
      ['Pasta', 'running', 282],
      ['Laundry', 'paused', 1320],
    ]);
    expect(start?.[0]?.play.op).toBe('timer.pause');
    expect(start?.[1]?.play.op).toBe('timer.resume');
    const later = dashTimersView(board, dashHouseholdNow(read, 1_000_000 + 282_000), O);
    expect(later?.[0]?.state).toBe('finished');
    expect(later?.[0]?.play.op).toBe('timer.restart');
    expect(later?.[1]?.left).toBe(1320);
  });

  it('writes timers as minutes and seconds, and takes 1 to 99 minutes', () => {
    expect(dashTimerDigits(282)).toBe('04:42');
    expect(dashTimerDigits(3725)).toBe('1:02:05');
    expect(dashTimerSeconds('5')).toBe(300);
    expect(dashTimerSeconds('0')).toBeNull();
    expect(dashTimerSeconds('100')).toBeNull();
    expect(dashTimerSeconds('2.5')).toBeNull();
  });
});
