/**
 * Household boards on a made-up Home box (Home API 2.39, `dashboard.planner`), for fixture mode, the phone's demo and
 * tests: each dashboard's calendar, groceries and tasks lists and timers, kept here while the fake runs. It follows the
 * contract's rules: whoever may see the dashboard reads and changes its board, a part answers only while the dashboard
 * has its widget, removing an event or item is for whoever added it or an owner or admin, and timers run on the fake's
 * clock. A new board starts with a few made-up entries so the widgets have something to show.
 */
import {
  type Dashboard,
  type DashboardPlanner,
  DashboardPlannerInput,
  type HomeError,
  type HomeRole,
  PLANNER_DAYS_AHEAD_MAX,
  PLANNER_DAYS_DEFAULT,
  PLANNER_DAYS_KEPT,
  PLANNER_EVENTS_MAX,
  PLANNER_LIST_ITEMS_MAX,
  PLANNER_TIMER_SECONDS_MAX,
  PLANNER_TIMERS_MAX,
  type PlannerEvent,
  type PlannerItem,
  type PlannerList,
  type PlannerTimer,
  plannerAddDays,
  plannerPartOf,
} from '@whombat/home-api/v2';

export type FakeHouseholdAnswer = { ok: true; output: DashboardPlanner } | { ok: false; error: HomeError };

export interface FakeHouseholdCaller {
  person: string;
  role: HomeRole;
}

export interface FakeDashboardHouseholdOptions {
  now: () => Date;
  /** The Home box's time zone, which its dates are in. */
  timeZone?: string;
  /** Everyone on the Home box, in the order the board names them. */
  people: () => readonly { id: string; name: string }[];
  /** The dashboard as the caller may see it, or null when it isn't there for them. */
  dashboard: (id: string, who: FakeHouseholdCaller) => Promise<Dashboard | null>;
  /** A board changed: the sessions that may see the dashboard read it again. */
  changed?: () => void;
  /** Whether a new board starts with made-up entries (default true). */
  seed?: boolean;
}

export interface FakeDashboardHousehold {
  answer(input: unknown, who: FakeHouseholdCaller): Promise<FakeHouseholdAnswer>;
}

interface Board {
  /** Who the board was made for: a dashboard shared, or one person's. A change of either starts it empty. */
  owner: string;
  revision: number;
  events: PlannerEvent[];
  lists: Record<PlannerList, PlannerItem[]>;
  timers: PlannerTimer[];
}

const FULL: HomeError = { code: 'full', what: 'planner' };
const GONE: HomeError = { code: 'not_found', what: 'dashboard' };

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Today in a time zone, `YYYY-MM-DD`. */
function localDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function createFakeDashboardHousehold(options: FakeDashboardHouseholdOptions): FakeDashboardHousehold {
  const timeZone = options.timeZone ?? 'Europe/Amsterdam';
  const boards = new Map<string, Board>();
  let ids = 0;
  const nextId = (prefix: 'he' | 'hi' | 'ht') => {
    let n = ++ids;
    let tail = '';
    for (let i = 0; i < 16; i++) {
      tail = ALPHABET[n % 32] + tail;
      n = Math.floor(n / 32);
    }
    return `${prefix}_${tail}`;
  };
  const nowMs = () => options.now().getTime();
  const iso = (ms: number) => new Date(ms).toISOString();

  /** A running timer whose end has passed is finished. */
  const settle = (t: PlannerTimer): PlannerTimer => {
    if (t.state !== 'running' || t.endsAt === null) return t;
    const left = Math.max(0, Math.ceil((Date.parse(t.endsAt) - nowMs()) / 1000));
    return left === 0 ? { ...t, state: 'finished', endsAt: null, left: 0 } : { ...t, left };
  };

  const seedBoard = (owner: string, people: readonly { id: string }[], who: string): Board => {
    const today = localDate(options.now(), timeZone);
    const [a, b] = [people[0]?.id ?? who, people[1]?.id ?? who];
    const item = (text: string, assignee: string | null, done = false): PlannerItem => ({
      id: nextId('hi'),
      text,
      assignee,
      done,
      addedBy: who,
      mine: false,
    });
    const event = (
      days: number,
      time: string | null,
      title: string,
      person: string | null,
    ): PlannerEvent => ({
      id: nextId('he'),
      date: plannerAddDays(today, days),
      time,
      title,
      for: person,
      addedBy: who,
      mine: false,
    });
    const timer = (name: string, icon: PlannerTimer['icon'], total: number, left: number, run: boolean) =>
      ({
        id: nextId('ht'),
        name,
        icon,
        total,
        state: run ? 'running' : 'paused',
        endsAt: run ? iso(nowMs() + left * 1000) : null,
        left,
      }) satisfies PlannerTimer;
    if (options.seed === false)
      return { owner, revision: 0, events: [], lists: { groceries: [], tasks: [] }, timers: [] };
    return {
      owner,
      revision: 0,
      events: [
        event(0, '18:30', 'Dinner at home', null),
        event(0, '19:45', 'Piano lesson', b),
        event(0, '21:00', 'Put bins outside', a),
        event(1, '08:30', 'School run', a),
        event(1, '16:00', 'Groceries', null),
        event(2, '10:00', 'Football practice', b),
      ],
      lists: {
        groceries: [
          item('Sourdough bread', b),
          item('Oat milk', a),
          item('Fresh basil', b),
          item('Olive oil', a, true),
        ],
        tasks: [item('Water the plants', a), item('Take bins out', b), item('Collect parcel', a, true)],
      },
      timers: [
        timer('Pasta', 'cooking-pot', 600, 282, true),
        timer('Laundry', 'washing-machine', 2400, 1320, false),
      ],
    };
  };

  const answer = async (raw: unknown, who: FakeHouseholdCaller): Promise<FakeHouseholdAnswer> => {
    const refuse = (error: HomeError): FakeHouseholdAnswer => ({ ok: false, error });
    const parsed = DashboardPlannerInput.safeParse(raw);
    if (!parsed.success)
      return refuse({
        code: 'invalid_input',
        paths: parsed.error.issues.map((i) => i.path.join('.') || 'op'),
      });
    const input = parsed.data;
    const dashboard = await options.dashboard(input.dashboard, who);
    if (!dashboard) return refuse({ code: 'not_found', what: 'dashboard' });
    const kinds = new Set(dashboard.pages.flatMap((p) => p.sections.map((s) => s.kind as string)));
    const has = { calendar: kinds.has('calendar'), list: kinds.has('list'), timers: kinds.has('timers') };
    const part = plannerPartOf(input.op);
    if (part && !has[part]) return refuse(GONE);

    const everyone = options.people();
    const people = dashboard.shared ? [...everyone] : everyone.filter((p) => p.id === dashboard.maker);
    const owner = dashboard.shared ? '*' : dashboard.maker;
    let board = boards.get(dashboard.id);
    if (!board || board.owner !== owner) {
      board = seedBoard(owner, people, dashboard.maker);
      boards.set(dashboard.id, board);
    }
    board.timers = board.timers.map(settle);
    const today = localDate(options.now(), timeZone);
    // Events dated more than a day before today are gone.
    board.events = board.events.filter((e) => e.date >= plannerAddDays(today, -PLANNER_DAYS_KEPT));
    const removeAny = who.role !== 'member';
    const may = (addedBy: string) => removeAny || addedBy === who.person;
    const known = (id: string | undefined) => id === undefined || people.some((p) => p.id === id);
    const findItem = (id: string) => {
      for (const list of ['groceries', 'tasks'] as const) {
        const at = board.lists[list].findIndex((i) => i.id === id);
        if (at >= 0) return { list, at, item: board.lists[list][at] as PlannerItem };
      }
      return null;
    };
    const findTimer = (id: string) => board.timers.findIndex((t) => t.id === id);
    const sortItems = (items: PlannerItem[]) => [
      ...items.filter((i) => !i.done),
      ...items.filter((i) => i.done),
    ];

    let changed = true;
    switch (input.op) {
      case 'read':
        changed = false;
        break;
      case 'event.add': {
        if (!known(input.for)) return refuse({ code: 'invalid_input', paths: ['for'] });
        if (input.date > plannerAddDays(today, PLANNER_DAYS_AHEAD_MAX))
          return refuse({ code: 'invalid_input', paths: ['date'] });
        if (board.events.length >= PLANNER_EVENTS_MAX) return refuse(FULL);
        board.events.push({
          id: nextId('he'),
          date: input.date,
          time: input.time ?? null,
          title: input.title,
          for: input.for ?? null,
          addedBy: who.person,
          mine: true,
        });
        break;
      }
      case 'event.remove': {
        const e = board.events.find((x) => x.id === input.event);
        if (!e) return refuse({ code: 'not_found', what: 'event' });
        if (!may(e.addedBy)) return refuse({ code: 'not_allowed', need: 'admin' });
        board.events = board.events.filter((x) => x !== e);
        break;
      }
      case 'item.add': {
        if (!known(input.assignee)) return refuse({ code: 'invalid_input', paths: ['assignee'] });
        const list = board.lists[input.list];
        if (list.length >= PLANNER_LIST_ITEMS_MAX) return refuse(FULL);
        board.lists[input.list] = [
          {
            id: nextId('hi'),
            text: input.text,
            assignee: input.assignee ?? null,
            done: false,
            addedBy: who.person,
            mine: true,
          },
          ...list,
        ];
        break;
      }
      case 'item.done': {
        const found = findItem(input.item);
        if (!found) return refuse({ code: 'not_found', what: 'item' });
        const list = board.lists[found.list].map((i) =>
          i.id === input.item ? { ...i, done: input.done } : i,
        );
        board.lists[found.list] = sortItems(list);
        break;
      }
      case 'item.remove': {
        const found = findItem(input.item);
        if (!found) return refuse({ code: 'not_found', what: 'item' });
        if (!may(found.item.addedBy)) return refuse({ code: 'not_allowed', need: 'admin' });
        board.lists[found.list] = board.lists[found.list].filter((i) => i.id !== input.item);
        break;
      }
      case 'list.clearDone':
        board.lists[input.list] = board.lists[input.list].filter((i) => !i.done || !may(i.addedBy));
        break;
      case 'timer.add': {
        if (board.timers.length >= PLANNER_TIMERS_MAX) return refuse(FULL);
        board.timers.unshift({
          id: nextId('ht'),
          name: input.name,
          icon: input.icon ?? 'timer',
          total: input.seconds,
          state: 'running',
          endsAt: iso(nowMs() + input.seconds * 1000),
          left: input.seconds,
        });
        break;
      }
      default: {
        const at = findTimer(input.timer);
        const t = board.timers[at];
        if (!t) return refuse({ code: 'not_found', what: 'timer' });
        const run = (left: number): PlannerTimer => ({
          ...t,
          state: 'running',
          endsAt: iso(nowMs() + left * 1000),
          left,
        });
        if (input.op === 'timer.remove') board.timers.splice(at, 1);
        else if (input.op === 'timer.pause')
          board.timers[at] = t.state === 'running' ? { ...t, state: 'paused', endsAt: null } : t;
        else if (input.op === 'timer.resume')
          board.timers[at] = t.state === 'finished' ? run(t.total) : t.state === 'paused' ? run(t.left) : t;
        else if (input.op === 'timer.restart') board.timers[at] = run(t.total);
        else {
          const add = input.seconds ?? 60;
          const total = Math.min(PLANNER_TIMER_SECONDS_MAX, t.total + add);
          const left = Math.min(total, t.left + add);
          board.timers[at] =
            t.state === 'running'
              ? { ...run(left), total }
              : { ...t, state: 'paused', endsAt: null, total, left };
        }
      }
    }
    if (changed) {
      board.revision += 1;
      options.changed?.();
    }

    const from = input.from ?? today;
    const days = input.days ?? PLANNER_DAYS_DEFAULT;
    const until = plannerAddDays(from, days);
    const mine = <T extends { addedBy: string }>(x: T) => ({ ...x, mine: x.addedBy === who.person });
    return {
      ok: true,
      output: {
        dashboard: dashboard.id,
        revision: board.revision,
        now: iso(nowMs()),
        today,
        timeZone,
        people,
        may: { removeAny },
        calendar: has.calendar
          ? {
              from,
              days,
              events: board.events
                .filter((e) => e.date >= from && e.date < until)
                .sort(
                  (x, y) =>
                    x.date.localeCompare(y.date) ||
                    Number(x.time !== null) - Number(y.time !== null) ||
                    (x.time ?? '').localeCompare(y.time ?? ''),
                )
                .map(mine),
            }
          : null,
        lists: has.list
          ? { groceries: board.lists.groceries.map(mine), tasks: board.lists.tasks.map(mine) }
          : null,
        timers: has.timers ? board.timers.map((t) => ({ ...t })) : null,
      },
    };
  };

  return { answer };
}
