/**
 * Home API 2.39: the household board behind a dashboard's calendar, shared lists and timers (`dashboard.planner`).
 *
 * Each dashboard has at most one board, kept on the Home box. It holds what the household writes there by hand and
 * nothing else: events on a local date, a groceries list and a tasks list, and kitchen timers. Nothing comes in from a
 * personal calendar, the phone's contacts or any service on the internet, and the board never leaves the Home box but
 * in the answers below.
 *
 * Who may: whoever may see the dashboard (`dashboard`'s rule). A personal dashboard's board is its maker's alone, so to
 * anyone else it isn't there (`not_found`); a shared dashboard's is everyone's on the Home box to read, add to, tick and
 * run timers on. Removing an event or an item is for whoever added it, or an owner or admin. A board belongs to the
 * dashboard as it is shared now: when a dashboard turns from personal to shared, or the other way, or changes maker,
 * the board starts empty, so nothing private becomes shared. Each part needs its widget on one of the dashboard's pages
 * (a `calendar`, `list` or `timers` section); a part without one answers `null`, and changing it is `not_found`.
 * A linked Whombat's screen or assistant does not reach it.
 *
 * Every op answers the whole board after it, so an app replaces what it shows with the answer. A change raises the
 * board's `revision` and sends `changed` with `dashboards` to the sessions that may see the dashboard. Timers run on
 * the Home box's clock: an app counts down from `endsAt` against `now`, never against its own clock alone. An asker
 * below 2.39 doesn't know the call (`unknown_call`).
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import { DashboardId } from './dashboards.js';
import { PersonId } from './people.js';
import { LocalTime } from './workflows-climate.js';

/** The minor of major 2 that brings the household board. */
export const HOME_DASHBOARD_PLANNER_MINOR = 39;

/* Limits --------------------------------------------------------------------------------------------------------- */

/** The most events one board keeps; one more is `full`. */
export const PLANNER_EVENTS_MAX = 150;
/** The most items one list keeps (open and done together); one more is `full`. */
export const PLANNER_LIST_ITEMS_MAX = 60;
/** The most timers one board keeps; one more is `full`. */
export const PLANNER_TIMERS_MAX = 8;
/** The longest event title or list item. */
export const PLANNER_TEXT_MAX = 40;
/** The longest timer name. */
export const PLANNER_TIMER_NAME_MAX = 25;
/** The longest a timer runs, all extensions included: a day. */
export const PLANNER_TIMER_SECONDS_MAX = 86_400;
/** The most one extension adds: an hour. */
export const PLANNER_TIMER_EXTEND_MAX = 3_600;
/** The most days of events one answer holds. */
export const PLANNER_DAYS_MAX = 14;
/** The days of events an answer holds when the asker doesn't say. */
export const PLANNER_DAYS_DEFAULT = 7;
/** How far ahead an event may be dated, in days from the Home box's today. */
export const PLANNER_DAYS_AHEAD_MAX = 366;
/** How long the Home box keeps an event after its date, in days. */
export const PLANNER_DAYS_KEPT = 1;
/** The most people an answer names as assignable. */
export const PLANNER_PEOPLE_MAX = 64;

/* Words ---------------------------------------------------------------------------------------------------------- */

const boardId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z2-7]{16}$`));
export const PlannerEventId = boardId('he');
export type PlannerEventId = z.infer<typeof PlannerEventId>;
export const PlannerItemId = boardId('hi');
export type PlannerItemId = z.infer<typeof PlannerItemId>;
export const PlannerTimerId = boardId('ht');
export type PlannerTimerId = z.infer<typeof PlannerTimerId>;

/** A calendar date on the Home box, `YYYY-MM-DD`, a real one. Times are `LocalTime`, `HH:MM`. */
export const PlannerDate = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .refine((d) => new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'a real date');
export type PlannerDate = z.infer<typeof PlannerDate>;

/** Text a person typed: trimmed, on one line, without control characters. */
const typed = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'one line of text');

export const PlannerText = typed(PLANNER_TEXT_MAX);
export const PlannerTimerName = typed(PLANNER_TIMER_NAME_MAX);

export const PLANNER_LISTS = ['groceries', 'tasks'] as const;
export const PlannerList = z.enum(PLANNER_LISTS);
export type PlannerList = z.infer<typeof PlannerList>;

/** A timer's icon, by meaning; the apps draw each from their own icon set. */
export const PLANNER_TIMER_ICONS = [
  'timer',
  'cooking-pot',
  'washing-machine',
  'oven',
  'bath',
  'baby',
  'dog',
] as const;
export const PlannerTimerIcon = z.enum(PLANNER_TIMER_ICONS);
export type PlannerTimerIcon = z.infer<typeof PlannerTimerIcon>;

/* Input ---------------------------------------------------------------------------------------------------------- */

/** Every op names its dashboard and, optionally, which days of events to answer: `days` from `from` (default today). */
const on = {
  dashboard: DashboardId,
  from: PlannerDate.optional(),
  days: z.number().int().min(1).max(PLANNER_DAYS_MAX).optional(),
};

const op = <T extends string, S extends z.ZodRawShape>(name: T, shape: S) =>
  z.strictObject({ op: z.literal(name), ...on, ...shape });

export const DashboardPlannerInput = z.discriminatedUnion('op', [
  op('read', {}),
  /** An event on a date, at a time or all day, for one person or (without `for`) everyone. */
  op('event.add', {
    date: PlannerDate,
    time: LocalTime.optional(),
    title: PlannerText,
    for: PersonId.optional(),
  }),
  op('event.remove', { event: PlannerEventId }),
  /** An item on top of a list, assigned to one person or nobody. */
  op('item.add', { list: PlannerList, text: PlannerText, assignee: PersonId.optional() }),
  op('item.done', { item: PlannerItemId, done: z.boolean() }),
  op('item.remove', { item: PlannerItemId }),
  /** Remove a list's done items. */
  op('list.clearDone', { list: PlannerList }),
  /** A timer that starts at once. */
  op('timer.add', {
    name: PlannerTimerName,
    seconds: z.number().int().min(1).max(PLANNER_TIMER_SECONDS_MAX),
    icon: PlannerTimerIcon.optional(),
  }),
  op('timer.pause', { timer: PlannerTimerId }),
  /** Runs what is left; a finished timer starts again from its whole time. */
  op('timer.resume', { timer: PlannerTimerId }),
  op('timer.restart', { timer: PlannerTimerId }),
  /** Adds to its whole time and to what is left (default a minute); a finished one stays paused with what it got. */
  op('timer.extend', {
    timer: PlannerTimerId,
    seconds: z.number().int().min(1).max(PLANNER_TIMER_EXTEND_MAX).optional(),
  }),
  op('timer.remove', { timer: PlannerTimerId }),
]);
export type DashboardPlannerInput = z.infer<typeof DashboardPlannerInput>;
export type DashboardPlannerOp = DashboardPlannerInput['op'];

/* Output --------------------------------------------------------------------------------------------------------- */

export const PlannerEvent = z.object({
  id: PlannerEventId,
  date: PlannerDate,
  /** Null: all day. */
  time: LocalTime.nullable(),
  title: PlannerText,
  /** Null: everyone. */
  for: PersonId.nullable(),
  addedBy: PersonId,
  /** Whether the asker added it. */
  mine: z.boolean(),
});
export type PlannerEvent = z.infer<typeof PlannerEvent>;

export const PlannerItem = z.object({
  id: PlannerItemId,
  text: PlannerText,
  /** Null: nobody in particular. */
  assignee: PersonId.nullable(),
  done: z.boolean(),
  addedBy: PersonId,
  mine: z.boolean(),
});
export type PlannerItem = z.infer<typeof PlannerItem>;

export const PlannerTimer = z.object({
  id: PlannerTimerId,
  name: PlannerTimerName,
  icon: PlannerTimerIcon,
  /** The seconds its dial is out of: what it was set to, with every extension. */
  total: z.number().int().min(1).max(PLANNER_TIMER_SECONDS_MAX),
  state: z.enum(['running', 'paused', 'finished']),
  /** When a running timer ends; null otherwise. */
  endsAt: Timestamp.nullable(),
  /** Seconds left at `now`: 0 once finished. */
  left: z.number().int().min(0).max(PLANNER_TIMER_SECONDS_MAX),
});
export type PlannerTimer = z.infer<typeof PlannerTimer>;

export const DashboardPlanner = z.object({
  dashboard: DashboardId,
  /** Goes up by one with every change of this board. */
  revision: z.number().int().min(0),
  /** The Home box's clock when it answered. */
  now: Timestamp,
  /** The Home box's date and time zone, which dates and times on the board are in. */
  today: PlannerDate,
  timeZone: z.string().min(1).max(64),
  /** Who may be assigned: everyone on the Home box for a shared dashboard, the maker alone for a personal one. */
  people: z.array(z.object({ id: PersonId, name: z.string().min(1).max(80) })).max(PLANNER_PEOPLE_MAX),
  may: z.object({
    /** An owner or admin may remove what others added; everyone may remove their own. */
    removeAny: z.boolean(),
  }),
  /** Null without a `calendar` section on the dashboard. */
  calendar: z
    .object({
      from: PlannerDate,
      days: z.number().int().min(1).max(PLANNER_DAYS_MAX),
      /** The events of those days, by date, all-day ones first, then by time. */
      events: z.array(PlannerEvent).max(PLANNER_EVENTS_MAX),
    })
    .nullable(),
  /** Null without a `list` section. Open items first, newest first, then done ones. */
  lists: z
    .object({
      groceries: z.array(PlannerItem).max(PLANNER_LIST_ITEMS_MAX),
      tasks: z.array(PlannerItem).max(PLANNER_LIST_ITEMS_MAX),
    })
    .nullable(),
  /** Null without a `timers` section. Newest first. */
  timers: z.array(PlannerTimer).max(PLANNER_TIMERS_MAX).nullable(),
});
export type DashboardPlanner = z.infer<typeof DashboardPlanner>;

/** Which part of the board an op changes, so which widget it needs; null for `read`. */
export function plannerPartOf(op: DashboardPlannerOp): 'calendar' | 'list' | 'timers' | null {
  if (op === 'read') return null;
  if (op.startsWith('event.')) return 'calendar';
  if (op.startsWith('timer.')) return 'timers';
  return 'list';
}

/** The local date `days` after `date` (negative: before). */
export function plannerAddDays(date: PlannerDate, days: number): PlannerDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
