import { describe, expect, it } from 'vitest';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import { CALL_EXAMPLES, DASHBOARD_HOUSEHOLD_BOARD, DASHBOARD_HOUSEHOLD_REFUSED } from '../src/v2/examples.js';
import {
  askerRefusal,
  DashboardHousehold,
  DashboardHouseholdInput,
  HOME_CALLS,
  HOME_DASHBOARD_HOUSEHOLD_MINOR,
  HOUSEHOLD_EVENTS_MAX,
  HOUSEHOLD_LIST_ITEMS_MAX,
  HOUSEHOLD_PEOPLE_MAX,
  HOUSEHOLD_TEXT_MAX,
  HOUSEHOLD_TIMER_NAME_MAX,
  HOUSEHOLD_TIMER_SECONDS_MAX,
  HOUSEHOLD_TIMERS_MAX,
  HouseholdDate,
  householdAddDays,
  householdPartOf,
} from '../src/v2/index.js';

const CALL = 'dashboard.household';

describe('dashboard.household (2.39)', () => {
  it('is a member’s call from 2.39 that changes home records, never a screen’s or an assistant’s', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec.since).toBe(HOME_DASHBOARD_HOUSEHOLD_MINOR);
    expect(HOME_DASHBOARD_HOUSEHOLD_MINOR).toBe(39);
    expect(spec.changes).toBe('home_records');
    for (const role of ['owner', 'admin', 'member'] as const)
      expect(askerRefusal(CALL, { who: 'person', role })).toBeNull();
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] })?.code).toBe('not_allowed');
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code).toBe('not_allowed');
  });

  it('reads its example both ways', () => {
    const example = CALL_EXAMPLES[CALL];
    expect(DashboardHouseholdInput.parse(example.input)).toEqual(example.input);
    expect(DashboardHousehold.parse(example.output)).toEqual(DASHBOARD_HOUSEHOLD_BOARD);
  });

  it('refuses what it should', () => {
    for (const { input, why } of DASHBOARD_HOUSEHOLD_REFUSED)
      expect(DashboardHouseholdInput.safeParse(input).success, why).toBe(false);
  });

  it('takes every op', () => {
    const on = { dashboard: 'hb_homeaaaaaaaaaaaa' };
    const timer = 'ht_pastaaaaaaaaaaaa';
    const inputs = [
      { op: 'read', ...on, from: '2026-12-14', days: 14 },
      {
        op: 'event.add',
        ...on,
        date: '2026-12-18',
        time: '08:30',
        title: ' School run ',
        for: 'hp_maraokaforaaaaaa',
      },
      { op: 'event.add', ...on, date: '2026-12-18', title: 'Groceries' },
      { op: 'event.remove', ...on, event: 'he_dinneraaaaaaaaaa' },
      { op: 'item.add', ...on, list: 'groceries', text: 'Oat milk' },
      { op: 'item.done', ...on, item: 'hi_breadaaaaaaaaaaa', done: true },
      { op: 'item.remove', ...on, item: 'hi_breadaaaaaaaaaaa' },
      { op: 'list.clearDone', ...on, list: 'tasks' },
      { op: 'timer.add', ...on, name: 'Pasta', seconds: 600, icon: 'cooking-pot' },
      { op: 'timer.pause', ...on, timer },
      { op: 'timer.resume', ...on, timer },
      { op: 'timer.restart', ...on, timer },
      { op: 'timer.extend', ...on, timer },
      { op: 'timer.remove', ...on, timer },
    ];
    for (const input of inputs) expect(DashboardHouseholdInput.safeParse(input).success, input.op).toBe(true);
    expect(
      DashboardHouseholdInput.parse(inputs[1]).op === 'event.add' && DashboardHouseholdInput.parse(inputs[1]),
    ).toMatchObject({ title: 'School run' });
  });

  it('says which widget each op needs', () => {
    expect(householdPartOf('read')).toBeNull();
    expect(householdPartOf('event.add')).toBe('calendar');
    expect(householdPartOf('list.clearDone')).toBe('list');
    expect(householdPartOf('item.done')).toBe('list');
    expect(householdPartOf('timer.extend')).toBe('timers');
  });

  it('counts local dates across months, years and leap days', () => {
    expect(householdAddDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(householdAddDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(HouseholdDate.safeParse('2027-02-29').success).toBe(false);
    expect(HouseholdDate.safeParse('2028-02-29').success).toBe(true);
  });

  it('fits a full board in one message', () => {
    const b32 = 'abcdefghijklmnopqrstuvwxyz234567';
    const id = (p: string, n: number) =>
      `${p}_${'a'.repeat(13)}${b32[(n >> 10) % 32]}${b32[(n >> 5) % 32]}${b32[n % 32]}`;
    const person = (n: number) => id('hp', n);
    const item = (n: number) => ({
      id: id('hi', n),
      text: 'W'.repeat(HOUSEHOLD_TEXT_MAX),
      assignee: person(n),
      done: false,
      addedBy: person(n),
      mine: false,
    });
    const full = {
      ...DASHBOARD_HOUSEHOLD_BOARD,
      people: Array.from({ length: HOUSEHOLD_PEOPLE_MAX }, (_, n) => ({
        id: person(n),
        name: 'N'.repeat(80),
      })),
      calendar: {
        from: '2026-12-17',
        days: 14,
        events: Array.from({ length: HOUSEHOLD_EVENTS_MAX }, (_, n) => ({
          id: id('he', n),
          date: '2026-12-17',
          time: '18:30',
          title: 'W'.repeat(HOUSEHOLD_TEXT_MAX),
          for: person(n),
          addedBy: person(n),
          mine: false,
        })),
      },
      lists: {
        groceries: Array.from({ length: HOUSEHOLD_LIST_ITEMS_MAX }, (_, n) => item(n)),
        tasks: Array.from({ length: HOUSEHOLD_LIST_ITEMS_MAX }, (_, n) => item(n + 100)),
      },
      timers: Array.from({ length: HOUSEHOLD_TIMERS_MAX }, (_, n) => ({
        id: id('ht', n),
        name: 'W'.repeat(HOUSEHOLD_TIMER_NAME_MAX),
        icon: 'washing-machine',
        total: HOUSEHOLD_TIMER_SECONDS_MAX,
        state: 'running',
        endsAt: '2026-12-17T17:04:42.000Z',
        left: HOUSEHOLD_TIMER_SECONDS_MAX,
      })),
    };
    expect(DashboardHousehold.safeParse(full).success).toBe(true);
    expect(homeJsonBytes(full)).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });
});
