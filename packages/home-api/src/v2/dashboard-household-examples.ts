/**
 * Examples of Home API 2.39: a shared dashboard's household board (`dashboard.household`). Made up: Mara and Teo's
 * home on a Thursday evening, with the ids other examples use for them and their home dashboard.
 */
import type { HomeCallName } from './calls.js';

const HOME = 'hb_homeaaaaaaaaaaaa';
const MARA = 'hp_maraokaforaaaaaa';
const TEO = 'hp_teolindqvistaaaa';

/** The board as Mara reads it at 18:00 on Thursday 17 December 2026. */
export const DASHBOARD_HOUSEHOLD_BOARD = {
  dashboard: HOME,
  revision: 12,
  now: '2026-12-17T17:00:00.000Z',
  today: '2026-12-17',
  timeZone: 'Europe/Amsterdam',
  people: [
    { id: MARA, name: 'Mara Okafor' },
    { id: TEO, name: 'Teo Lindqvist' },
  ],
  may: { removeAny: true },
  calendar: {
    from: '2026-12-17',
    days: 7,
    events: [
      {
        id: 'he_dinneraaaaaaaaaa',
        date: '2026-12-17',
        time: '18:30',
        title: 'Dinner at home',
        for: null,
        addedBy: MARA,
        mine: true,
      },
      {
        id: 'he_pianoaaaaaaaaaaa',
        date: '2026-12-17',
        time: '19:45',
        title: 'Piano lesson',
        for: TEO,
        addedBy: TEO,
        mine: false,
      },
      {
        id: 'he_grandmaaaaaaaaaa',
        date: '2026-12-20',
        time: null,
        title: 'Lunch with Grandma',
        for: null,
        addedBy: TEO,
        mine: false,
      },
    ],
  },
  lists: {
    groceries: [
      {
        id: 'hi_breadaaaaaaaaaaa',
        text: 'Sourdough bread',
        assignee: MARA,
        done: false,
        addedBy: MARA,
        mine: true,
      },
      { id: 'hi_oilaaaaaaaaaaaaa', text: 'Olive oil', assignee: TEO, done: true, addedBy: TEO, mine: false },
    ],
    tasks: [
      {
        id: 'hi_binsaaaaaaaaaaaa',
        text: 'Take bins out',
        assignee: null,
        done: false,
        addedBy: TEO,
        mine: false,
      },
    ],
  },
  timers: [
    {
      id: 'ht_pastaaaaaaaaaaaa',
      name: 'Pasta',
      icon: 'cooking-pot',
      total: 600,
      state: 'running',
      endsAt: '2026-12-17T17:04:42.000Z',
      left: 282,
    },
    {
      id: 'ht_laundryaaaaaaaaa',
      name: 'Laundry',
      icon: 'washing-machine',
      total: 2400,
      state: 'paused',
      endsAt: null,
      left: 1320,
    },
  ],
} as const;

export const DASHBOARD_HOUSEHOLD_CALL_EXAMPLES = {
  'dashboard.household': { input: { op: 'read', dashboard: HOME }, output: DASHBOARD_HOUSEHOLD_BOARD },
} as const satisfies Partial<Record<HomeCallName, { input: unknown; output: unknown }>>;

/** Inputs the call refuses before anything reads them (`invalid_input`). */
export const DASHBOARD_HOUSEHOLD_REFUSED = [
  { call: 'dashboard.household', input: { op: 'read' }, why: 'names its dashboard' },
  { call: 'dashboard.household', input: { op: 'sync', dashboard: HOME }, why: 'no other op' },
  {
    call: 'dashboard.household',
    input: { op: 'read', dashboard: HOME, days: 31 },
    why: 'two weeks of events at most',
  },
  {
    call: 'dashboard.household',
    input: { op: 'event.add', dashboard: HOME, date: '2026-02-30', title: 'Party' },
    why: 'a real date',
  },
  {
    call: 'dashboard.household',
    input: { op: 'event.add', dashboard: HOME, date: '2026-12-18', time: '8:30', title: 'School run' },
    why: 'a time is HH:MM',
  },
  {
    call: 'dashboard.household',
    input: { op: 'event.add', dashboard: HOME, date: '2026-12-18', title: 'x'.repeat(41) },
    why: 'a title fits a line',
  },
  {
    call: 'dashboard.household',
    input: { op: 'item.add', dashboard: HOME, list: 'groceries', text: 'Milk\nEggs' },
    why: 'one line of text',
  },
  {
    call: 'dashboard.household',
    input: { op: 'item.add', dashboard: HOME, list: 'chores', text: 'Dishes' },
    why: 'groceries or tasks',
  },
  {
    call: 'dashboard.household',
    input: { op: 'item.add', dashboard: HOME, list: 'tasks', text: 'Dishes', assignee: 'mara@example.com' },
    why: 'an assignee is a person on the Home box',
  },
  {
    call: 'dashboard.household',
    input: { op: 'timer.add', dashboard: HOME, name: 'Bread', seconds: 90_000 },
    why: 'a day at most',
  },
  {
    call: 'dashboard.household',
    input: { op: 'timer.add', dashboard: HOME, name: 'Bread', seconds: 600, sound: 'bell' },
    why: 'no other fields',
  },
  {
    call: 'dashboard.household',
    input: { op: 'timer.extend', dashboard: HOME, timer: 'ht_pastaaaaaaaaaaaa', seconds: 7200 },
    why: 'an hour at a time',
  },
] as const satisfies readonly { call: HomeCallName; input: unknown; why: string }[];
