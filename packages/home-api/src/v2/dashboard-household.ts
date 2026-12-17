/**
 * Home API 2.39: the household board behind a dashboard's calendar, shared lists and timers (`dashboard.household`).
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
export const HOME_DASHBOARD_HOUSEHOLD_MINOR = 39;

/* Limits --------------------------------------------------------------------------------------------------------- */

/** The most events one board keeps; one more is `full`. */
export const HOUSEHOLD_EVENTS_MAX = 150;
/** The most items one list keeps (open and done together); one more is `full`. */
export const HOUSEHOLD_LIST_ITEMS_MAX = 60;
/** The most timers one board keeps; one more is `full`. */
export const HOUSEHOLD_TIMERS_MAX = 8;
/** The longest event title or list item. */
export const HOUSEHOLD_TEXT_MAX = 40;
/** The longest timer name. */
export const HOUSEHOLD_TIMER_NAME_MAX = 25;
/** The longest a timer runs, all extensions included: a day. */
export const HOUSEHOLD_TIMER_SECONDS_MAX = 86_400;
/** The most one extension adds: an hour. */
export const HOUSEHOLD_TIMER_EXTEND_MAX = 3_600;
/** The most days of events one answer holds. */
export const HOUSEHOLD_DAYS_MAX = 14;
/** The days of events an answer holds when the asker doesn't say. */
export const HOUSEHOLD_DAYS_DEFAULT = 7;
/** How far ahead an event may be dated, in days from the Home box's today. */
export const HOUSEHOLD_DAYS_AHEAD_MAX = 366;
/** How long the Home box keeps an event after its date, in days. */
export const HOUSEHOLD_DAYS_KEPT = 1;
/** The most people an answer names as assignable. */
export const HOUSEHOLD_PEOPLE_MAX = 64;

/* Words ---------------------------------------------------------------------------------------------------------- */

const boardId = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z2-7]{16}$`));
export const HouseholdEventId = boardId('he');
export type HouseholdEventId = z.infer<typeof HouseholdEventId>;
export const HouseholdItemId = boardId('hi');
export type HouseholdItemId = z.infer<typeof HouseholdItemId>;
export const HouseholdTimerId = boardId('ht');
export type HouseholdTimerId = z.infer<typeof HouseholdTimerId>;

/** A calendar date on the Home box, `YYYY-MM-DD`, a real one. Times are `LocalTime`, `HH:MM`. */
export const HouseholdDate = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
  .refine((d) => new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'a real date');
export type HouseholdDate = z.infer<typeof HouseholdDate>;

/** Text a person typed: trimmed, on one line, without control characters. */
const typed = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'one line of text');

export const HouseholdText = typed(HOUSEHOLD_TEXT_MAX);
export const HouseholdTimerName = typed(HOUSEHOLD_TIMER_NAME_MAX);

export const HOUSEHOLD_LISTS = ['groceries', 'tasks'] as const;
export const HouseholdList = z.enum(HOUSEHOLD_LISTS);
export type HouseholdList = z.infer<typeof HouseholdList>;

/** A timer's icon, by meaning; the apps draw each from their own icon set. */
export const HOUSEHOLD_TIMER_ICONS = [
  'timer',
  'cooking-pot',
  'washing-machine',
  'oven',
  'bath',
  'baby',
  'dog',
] as const;
export const HouseholdTimerIcon = z.enum(HOUSEHOLD_TIMER_ICONS);
export type HouseholdTimerIcon = z.infer<typeof HouseholdTimerIcon>;

/* Input ---------------------------------------------------------------------------------------------------------- */

/** Every op names its dashboard and, optionally, which days of events to answer: `days` from `from` (default today). */
const on = {
  dashboard: DashboardId,
  from: HouseholdDate.optional(),
  days: z.number().int().min(1).max(HOUSEHOLD_DAYS_MAX).optional(),
};

const op = <T extends string, S extends z.ZodRawShape>(name: T, shape: S) =>
  z.strictObject({ op: z.literal(name), ...on, ...shape });

export const DashboardHouseholdInput = z.discriminatedUnion('op', [
  op('read', {}),
  /** An event on a date, at a time or all day, for one person or (without `for`) everyone. */
  op('event.add', {
    date: HouseholdDate,
    time: LocalTime.optional(),
    title: HouseholdText,
    for: PersonId.optional(),
  }),
  op('event.remove', { event: HouseholdEventId }),
  /** An item on top of a list, assigned to one person or nobody. */
  op('item.add', { list: HouseholdList, text: HouseholdText, assignee: PersonId.optional() }),
  op('item.done', { item: HouseholdItemId, done: z.boolean() }),
  op('item.remove', { item: HouseholdItemId }),
  /** Remove a list's done items. */
  op('list.clearDone', { list: HouseholdList }),
  /** A timer that starts at once. */
  op('timer.add', {
    name: HouseholdTimerName,
    seconds: z.number().int().min(1).max(HOUSEHOLD_TIMER_SECONDS_MAX),
    icon: HouseholdTimerIcon.optional(),
  }),
  op('timer.pause', { timer: HouseholdTimerId }),
  /** Runs what is left; a finished timer starts again from its whole time. */
  op('timer.resume', { timer: HouseholdTimerId }),
  op('timer.restart', { timer: HouseholdTimerId }),
  /** Adds to its whole time and to what is left (default a minute); a finished one stays paused with what it got. */
  op('timer.extend', {
    timer: HouseholdTimerId,
    seconds: z.number().int().min(1).max(HOUSEHOLD_TIMER_EXTEND_MAX).optional(),
  }),
  op('timer.remove', { timer: HouseholdTimerId }),
]);
export type DashboardHouseholdInput = z.infer<typeof DashboardHouseholdInput>;
export type DashboardHouseholdOp = DashboardHouseholdInput['op'];

/* Output --------------------------------------------------------------------------------------------------------- */

export const HouseholdEvent = z.object({
  id: HouseholdEventId,
  date: HouseholdDate,
  /** Null: all day. */
  time: LocalTime.nullable(),
  title: HouseholdText,
  /** Null: everyone. */
  for: PersonId.nullable(),
  addedBy: PersonId,
  /** Whether the asker added it. */
  mine: z.boolean(),
});
export type HouseholdEvent = z.infer<typeof HouseholdEvent>;

export const HouseholdItem = z.object({
  id: HouseholdItemId,
  text: HouseholdText,
  /** Null: nobody in particular. */
  assignee: PersonId.nullable(),
  done: z.boolean(),
  addedBy: PersonId,
  mine: z.boolean(),
});
export type HouseholdItem = z.infer<typeof HouseholdItem>;

export const HouseholdTimer = z.object({
  id: HouseholdTimerId,
  name: HouseholdTimerName,
  icon: HouseholdTimerIcon,
  /** The seconds its dial is out of: what it was set to, with every extension. */
  total: z.number().int().min(1).max(HOUSEHOLD_TIMER_SECONDS_MAX),
  state: z.enum(['running', 'paused', 'finished']),
  /** When a running timer ends; null otherwise. */
  endsAt: Timestamp.nullable(),
  /** Seconds left at `now`: 0 once finished. */
  left: z.number().int().min(0).max(HOUSEHOLD_TIMER_SECONDS_MAX),
});
export type HouseholdTimer = z.infer<typeof HouseholdTimer>;

export const DashboardHousehold = z.object({
  dashboard: DashboardId,
  /** Goes up by one with every change of this board. */
  revision: z.number().int().min(0),
  /** The Home box's clock when it answered. */
  now: Timestamp,
  /** The Home box's date and time zone, which dates and times on the board are in. */
  today: HouseholdDate,
  timeZone: z.string().min(1).max(64),
  /** Who may be assigned: everyone on the Home box for a shared dashboard, the maker alone for a personal one. */
  people: z.array(z.object({ id: PersonId, name: z.string().min(1).max(80) })).max(HOUSEHOLD_PEOPLE_MAX),
  may: z.object({
    /** An owner or admin may remove what others added; everyone may remove their own. */
    removeAny: z.boolean(),
  }),
  /** Null without a `calendar` section on the dashboard. */
  calendar: z
    .object({
      from: HouseholdDate,
      days: z.number().int().min(1).max(HOUSEHOLD_DAYS_MAX),
      /** The events of those days, by date, all-day ones first, then by time. */
      events: z.array(HouseholdEvent).max(HOUSEHOLD_EVENTS_MAX),
    })
    .nullable(),
  /** Null without a `list` section. Open items first, newest first, then done ones. */
  lists: z
    .object({
      groceries: z.array(HouseholdItem).max(HOUSEHOLD_LIST_ITEMS_MAX),
      tasks: z.array(HouseholdItem).max(HOUSEHOLD_LIST_ITEMS_MAX),
    })
    .nullable(),
  /** Null without a `timers` section. Newest first. */
  timers: z.array(HouseholdTimer).max(HOUSEHOLD_TIMERS_MAX).nullable(),
});
export type DashboardHousehold = z.infer<typeof DashboardHousehold>;

/** Which part of the board an op changes, so which widget it needs; null for `read`. */
export function householdPartOf(op: DashboardHouseholdOp): 'calendar' | 'list' | 'timers' | null {
  if (op === 'read') return null;
  if (op.startsWith('event.')) return 'calendar';
  if (op.startsWith('timer.')) return 'timers';
  return 'list';
}

/** The local date `days` after `date` (negative: before). */
export function householdAddDays(date: HouseholdDate, days: number): HouseholdDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
