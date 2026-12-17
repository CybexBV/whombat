/**
 * The dashboard's household widgets, the part the web and the phone share (Home API 2.39, `dashboard.planner`): a
 * week of the household's Calendar, the Groceries and Tasks lists, and Timers. Everything is kept on the Home box for
 * one dashboard and written there by hand; nothing comes from a personal calendar or the phone's contacts. Timers
 * count down on the Home box's clock: the app counts from its answer's `now`, never from its own clock alone.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type DashboardPlanner,
  HOME_DASHBOARD_PLANNER_MINOR,
  type HomeApiVersion,
  type PlannerDate,
  type PlannerList,
  type PlannerTimer,
  type PlannerTimerIcon,
  plannerAddDays,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { type DashHouseholdWords, dashHouseholdWords } from '../i18n/messages/dashHousehold';
import { homeAppError, homeAppErrorText } from './api';
import { fillWords } from './words';

export { type DashHouseholdWords, dashHouseholdWords };

/** The contract's words the apps' cards name, which they don't import from the Home API themselves. */
export type DashHouseholdDate = PlannerDate;
export type DashHouseholdList = PlannerList;
export type DashTimerIcon = PlannerTimerIcon;

/** The widget kinds the household board draws. */
export const DASH_HOUSEHOLD_KINDS = ['calendar', 'list', 'timers'] as const;
export type DashHouseholdKind = (typeof DASH_HOUSEHOLD_KINDS)[number];

/** Whether a Home box keeps household boards (Home API 2.39). */
export function homeDashboardHouseholdSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARD_PLANNER_MINOR;
}

/** A person's or a timer's colour: one of the charts' four, drawn as a tint and never as words. */
export type DashHouseholdTone = 'chart1' | 'chart2' | 'chart3' | 'chart4';

/** The board as it was answered, and when the app received it (its own clock), so timers can count on from there. */
export interface DashHouseholdRead {
  board: DashboardPlanner;
  receivedAt: number;
}

/* People --------------------------------------------------------------------------------------------------------- */

/** Everyone is amber; each person after that takes the next tone, in the order the Home box names them. */
const PERSON_TONES: readonly DashHouseholdTone[] = ['chart4', 'chart3', 'chart1'];

export interface DashHouseholdPerson {
  /** Null: everyone, or nobody in particular. */
  id: string | null;
  name: string;
  initial: string;
  tone: DashHouseholdTone;
}

function initialOf(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase() : '?';
}

/** Who a person id is on this board, with the initial and tone the cards draw; null for one it no longer names. */
export function dashHouseholdPerson(
  board: Pick<DashboardPlanner, 'people'>,
  id: string | null,
  o: HomeViewOptions,
): DashHouseholdPerson {
  const w = dashHouseholdWords(o.locale);
  if (id === null) return { id: null, name: w.everyone, initial: initialOf(w.everyone), tone: 'chart2' };
  const at = board.people.findIndex((p) => p.id === id);
  const name = at >= 0 ? (board.people[at]?.name ?? '') : '';
  return {
    id,
    name: name || '?',
    initial: initialOf(name),
    tone: PERSON_TONES[Math.max(0, at) % PERSON_TONES.length] ?? 'chart3',
  };
}

/* Words for a refusal --------------------------------------------------------------------------------------------- */

/** What a refused or lost change says on the card. */
export function dashHouseholdRefusal(error: unknown, o: HomeViewOptions): string {
  const w = dashHouseholdWords(o.locale).refused;
  const e = homeAppError(error);
  if (!e) return w.lost;
  switch (e.code) {
    case 'full':
      return w.full;
    case 'not_found':
    case 'conflict':
      return w.gone;
    case 'not_allowed':
    case 'only_owner':
      return w.notAllowed;
    case 'invalid_input':
      return w.failed;
    default:
      return homeAppErrorText(error, o);
  }
}

/* Dates ---------------------------------------------------------------------------------------------------------- */

/** A board date at noon UTC, so formatting in UTC never moves it to another day. */
const noon = (date: PlannerDate) => new Date(`${date}T12:00:00Z`);

function formatDate(date: PlannerDate, o: HomeViewOptions, parts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), { ...parts, timeZone: 'UTC' }).format(noon(date));
}

/** The Monday of a date's week. */
export function dashWeekStart(date: PlannerDate): PlannerDate {
  const weekday = (noon(date).getUTCDay() + 6) % 7;
  return plannerAddDays(date, -weekday);
}

/** Today's date in a time zone, as the Home box writes dates. */
export function dashLocalDate(now: Date, timeZone: string | undefined): PlannerDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** “17 December”, “Event · 17 December”: the day and month. */
export function dashDayMonth(date: PlannerDate, o: HomeViewOptions): string {
  return formatDate(date, o, { day: 'numeric', month: 'long' });
}

/* Calendar ------------------------------------------------------------------------------------------------------- */

export interface DashCalendarDay {
  date: PlannerDate;
  /** “Mon” */
  weekday: string;
  /** “14” */
  day: string;
  today: boolean;
  /** Something is planned that day: the strip's dot. */
  planned: boolean;
  /** “Thursday 17 December” */
  spoken: string;
}

export interface DashCalendarEvent {
  removable: boolean;
  key: string;
  /** “18:30”, or “All day” */
  time: string;
  title: string;
  who: DashHouseholdPerson;
  spoken: string;
}

export interface DashCalendarView {
  /** The chosen day's month, which heads the card unless the person gave it a title. */
  month: string;
  days: DashCalendarDay[];
  chosen: PlannerDate;
  /** “Today · 17 December” or “Fri · 18 December” */
  caption: string;
  /** For the Add event form: “Event · 18 December”. */
  formTitle: string;
  addSpoken: string;
  events: DashCalendarEvent[];
}

/**
 * The week the board's calendar answered, with the chosen day's events. Without a choice, or with one outside the
 * week, it opens on the Home box's today when that is in the week, else on the week's first day.
 */
export function dashCalendarView(
  board: DashboardPlanner,
  choice: PlannerDate | null,
  o: HomeViewOptions,
): DashCalendarView | null {
  const cal = board.calendar;
  if (!cal) return null;
  const w = dashHouseholdWords(o.locale).calendar;
  const dates = Array.from({ length: cal.days }, (_, i) => plannerAddDays(cal.from, i));
  const planned = new Set(cal.events.map((e) => e.date));
  const chosen =
    choice && dates.includes(choice)
      ? choice
      : dates.includes(board.today)
        ? board.today
        : (dates[0] ?? cal.from);
  const days = dates.map((date) => ({
    date,
    weekday: formatDate(date, o, { weekday: 'short' }),
    day: formatDate(date, o, { day: 'numeric' }),
    today: date === board.today,
    planned: planned.has(date),
    spoken: formatDate(date, o, { weekday: 'long', day: 'numeric', month: 'long' }),
  }));
  const dayMonth = dashDayMonth(chosen, o);
  const events = cal.events
    .filter((e) => e.date === chosen)
    .map((e) => {
      const who = dashHouseholdPerson(board, e.for, o);
      const time = e.time ?? w.allDay;
      return {
        key: e.id,
        removable: e.mine || board.may.removeAny,
        time,
        title: e.title,
        who,
        spoken: fillWords(w.eventSpoken, { time, title: e.title, who: who.name }),
      };
    });
  return {
    month: formatDate(chosen, o, { month: 'long' }),
    days,
    chosen,
    caption: `${chosen === board.today ? w.today : formatDate(chosen, o, { weekday: 'short' })} · ${dayMonth}`,
    formTitle: fillWords(w.form.title, { date: dayMonth }),
    addSpoken: fillWords(w.addSpoken, { date: dayMonth }),
    events,
  };
}

/* Lists ---------------------------------------------------------------------------------------------------------- */

export interface DashListRow {
  key: string;
  text: string;
  done: boolean;
  /** Null: nobody in particular. */
  assignee: DashHouseholdPerson | null;
  spoken: string;
}

export interface DashListView {
  list: PlannerList;
  rows: DashListRow[];
  clear: string | null;
  /** “2 left” */
  left: string;
  /** “Shared with Mila and Jules”, or that only the person sees it. */
  foot: string;
  formTitle: string;
}

/** One of the board's lists, open items first as the Home box keeps them. `you` leaves the person out of the foot. */
export function dashListView(
  board: DashboardPlanner,
  list: PlannerList,
  you: string | null,
  o: HomeViewOptions,
): DashListView | null {
  if (!board.lists) return null;
  const words = dashHouseholdWords(o.locale);
  const w = words.list;
  const rows = board.lists[list].map((item) => ({
    key: item.id,
    text: item.text,
    done: item.done,
    assignee: item.assignee === null ? null : dashHouseholdPerson(board, item.assignee, o),
    spoken: fillWords(item.done ? w.doneSpoken : w.openSpoken, { text: item.text }),
  }));
  const others = board.people.filter((p) => p.id !== you).map((p) => p.name);
  const names = new Intl.ListFormat(formatLocaleOf(o.locale), { type: 'conjunction' }).format(others);
  return {
    list,
    rows,
    clear: board.lists[list].some((i) => i.done && (i.mine || board.may.removeAny))
      ? board.may.removeAny
        ? words.clearDone
        : words.clearMine
      : null,
    left: fillWords(w.left, { count: String(rows.filter((r) => !r.done).length) }),
    foot: others.length ? fillWords(w.sharedWith, { names }) : words.onlyYou,
    formTitle: list === 'groceries' ? w.form.groceries : w.form.tasks,
  };
}

/* Timers --------------------------------------------------------------------------------------------------------- */

/** The timer icons' tones, as the mockup tints them; the rest are green. */
const TIMER_TONE: Partial<Record<PlannerTimerIcon, DashHouseholdTone>> = {
  'cooking-pot': 'chart2',
  oven: 'chart2',
  'washing-machine': 'chart1',
  bath: 'chart1',
};

/** The Home box's clock now, from its answer's `now` and how long ago the app received it. */
export function dashHouseholdNow(read: DashHouseholdRead, nowMs: number): number {
  return Date.parse(read.board.now) + Math.max(0, nowMs - read.receivedAt);
}

/** A timer's seconds left at the Home box's clock `boxNow`. */
export function dashTimerLeft(timer: PlannerTimer, boxNow: number): number {
  if (timer.state !== 'running' || timer.endsAt === null) return timer.left;
  return Math.max(0, Math.ceil((Date.parse(timer.endsAt) - boxNow) / 1000));
}

/** “04:42”, or “1:02:05” from an hour. */
export function dashTimerDigits(seconds: number): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export type DashTimerState = PlannerTimer['state'];

export interface DashTimerRow {
  key: string;
  name: string;
  icon: PlannerTimerIcon;
  tone: DashHouseholdTone;
  /** As it is now on the Home box's clock: a running one whose end has passed is finished. */
  state: DashTimerState;
  left: number;
  digits: string;
  /** How much of its dial is left, 0 to 1. */
  share: number;
  status: string;
  /** What its round button does now, and what a screen reader calls it. */
  play: {
    op: 'timer.pause' | 'timer.resume' | 'timer.restart';
    icon: 'pause' | 'play' | 'restart';
    spoken: string;
  };
  optionsSpoken: string;
  spoken: string;
}

/** The board's timers at the Home box's clock `boxNow`, newest first. */
export function dashTimersView(
  board: DashboardPlanner,
  boxNow: number,
  o: HomeViewOptions,
): DashTimerRow[] | null {
  if (!board.timers) return null;
  const w = dashHouseholdWords(o.locale).timers;
  return board.timers.map((t) => {
    const left = dashTimerLeft(t, boxNow);
    const state: DashTimerState = t.state === 'running' && left === 0 ? 'finished' : t.state;
    const status = state === 'running' ? w.running : state === 'paused' ? w.paused : w.finished;
    const digits = dashTimerDigits(left);
    const play: DashTimerRow['play'] =
      state === 'finished'
        ? { op: 'timer.restart', icon: 'restart', spoken: fillWords(w.restart, { name: t.name }) }
        : state === 'running'
          ? { op: 'timer.pause', icon: 'pause', spoken: fillWords(w.pause, { name: t.name }) }
          : { op: 'timer.resume', icon: 'play', spoken: fillWords(w.start, { name: t.name }) };
    return {
      key: t.id,
      name: t.name,
      icon: t.icon,
      tone: TIMER_TONE[t.icon] ?? 'chart3',
      state,
      left,
      digits,
      share: Math.min(1, Math.max(0, left / t.total)),
      status,
      play,
      optionsSpoken: fillWords(w.optionsOf, { name: t.name }),
      spoken: fillWords(w.leftSpoken, { name: t.name, time: digits, state: status }),
    };
  });
}

/** When a running timer ends next, at the app's clock; null when none runs. The board is read again then. */
export function dashNextTimerEnd(read: DashHouseholdRead): number | null {
  const ends = (read.board.timers ?? [])
    .filter((t) => t.state === 'running' && t.endsAt !== null)
    .map((t) => Date.parse(t.endsAt as string) - Date.parse(read.board.now) + read.receivedAt);
  return ends.length ? Math.min(...ends) : null;
}

/** The most minutes the New timer form takes, as the mockup's field does. */
export const DASH_TIMER_MINUTES_MAX = 99;

/** The New timer form's minutes as seconds, or null for minutes that aren't 1 to 99. */
export function dashTimerSeconds(minutes: string): number | null {
  const n = Number(minutes.trim());
  if (!Number.isInteger(n) || n < 1 || n > DASH_TIMER_MINUTES_MAX) return null;
  return n * 60;
}
