/**
 * Seasons, whole days and a light's fade and lowest level in the automation editors (Home API 2.32,
 * `docs/contracts/home-lighting.md`): whether a Home box takes them, what each light takes now (`rules.lighting`'s
 * `options`), and how they read in words. A Home box below 2.32 is offered none of them, and a light is offered a fade or
 * a lowest level only when the Home box said it takes one. A rule that already has one keeps it exactly: the editors show
 * it and let the person remove it, never round or drop it. Pure: the web and the phone share it.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import {
  CLOCK_DAY_END,
  CLOCK_DAY_START,
  HOME_LIGHTING_MINOR,
  LIGHT_TRANSITION_MAX_MS,
  type LightOptionsRow,
  lightingOffered,
} from '@whombat/home-api/v2';
import { clientTree } from '../i18n/catalog';
import { HOME_RULE_EDITOR_WORDS } from '../i18n/messages/homeRuleEditor';
import { formatHomeNumber } from './format';

export { CLOCK_DAY_END, CLOCK_DAY_START, HOME_LIGHTING_MINOR, LIGHT_TRANSITION_MAX_MS };
export type HomeLightOptionsRow = LightOptionsRow;

const words = (locale?: string | null) => clientTree(locale, HOME_RULE_EDITOR_WORDS).lighting;
const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

/**
 * Whether a Home box speaking this minor of Home API 2 takes seasons, whole days, fades, lowest levels and template
 * overrides (2.32). Below it the editors offer none, and the older box's strict schema refuses them rather than dropping
 * them.
 */
export function homeLightingSpoken(minor: number | null | undefined): boolean {
  return lightingOffered(minor ?? 0);
}

/* Seasons -------------------------------------------------------------------------------------------------------- */

/** The months of the year from January, each with its short and long name in the page's language. */
export function homeMonths(locale?: string | null): { month: number; short: string; long: string }[] {
  const loc = formatLocaleOf(locale);
  // The middle of each month at noon in UTC is the same month everywhere a home is.
  return Array.from({ length: 12 }, (_, i) => {
    const at = new Date(Date.UTC(2026, i, 15, 12));
    return {
      month: i + 1,
      short: new Intl.DateTimeFormat(loc, { month: 'short', timeZone: 'UTC' }).format(at),
      long: new Intl.DateTimeFormat(loc, { month: 'long', timeZone: 'UTC' }).format(at),
    };
  });
}

/** Months as the contract takes them: whole numbers from 1 to 12, each once and in order. */
export function homeMonthsOf(months: readonly number[] | null | undefined): number[] {
  return [...new Set((months ?? []).filter((m) => Number.isInteger(m) && m >= 1 && m <= 12))].sort(
    (a, b) => a - b,
  );
}

/**
 * The months of a season as runs that may go over the new year (November to February is one run), in calendar order
 * from the first month whose month before isn't in it.
 */
function monthRuns(months: readonly number[]): number[][] {
  const has = new Set(months);
  const prev = (m: number) => (m === 1 ? 12 : m - 1);
  const start = months.find((m) => !has.has(prev(m)));
  if (start === undefined) return [];
  const runs: number[][] = [];
  let run: number[] = [];
  for (let k = 0; k < 12; k++) {
    const m = ((start - 1 + k) % 12) + 1;
    if (has.has(m)) run.push(m);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  if (run.length) runs.push(run);
  return runs;
}

/**
 * A season in a few words, small at the start so it reads inside a sentence: “from November to February”, “in June and
 * July”, “in January–March and October”; empty for no months.
 */
export function homeSeasonText(months: readonly number[] | null | undefined, locale?: string | null): string {
  const list = homeMonthsOf(months);
  if (!list.length) return '';
  const w = words(locale);
  if (list.length === 12) return w.inEveryMonth;
  const names = homeMonths(locale);
  const name = (m: number) => names[m - 1]?.long ?? String(m);
  const runs = monthRuns(list);
  const only = runs[0];
  if (runs.length === 1 && only && only.length >= 3)
    return fill(w.fromTo, { from: name(only[0] as number), to: name(only[only.length - 1] as number) });
  const items = runs.flatMap((run) =>
    run.length >= 3
      ? [fill(w.span, { from: name(run[0] as number), to: name(run[run.length - 1] as number) })]
      : run.map(name),
  );
  return fill(w.in, { months: formatLocaleList(items, locale) });
}

/** Whether a time window is the whole day (`00:00` to `24:00`), which needs days or months. */
export function homeWholeDay(cond: { from: string; to: string }): boolean {
  return cond.from === CLOCK_DAY_START && cond.to === CLOCK_DAY_END;
}

/** Whether a month (1 = January) is in a season; every month is in no season. */
export function homeInSeason(months: readonly number[] | null | undefined, month: number): boolean {
  return !months?.length || months.includes(month);
}

/** The month (1 = January) of a moment in the home's own time. */
export function homeMonthAt(iso: string, timeZone?: string): number {
  const text = new Intl.DateTimeFormat('en', { month: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(
    new Date(iso),
  );
  return Number(text);
}

/* What each light takes ------------------------------------------------------------------------------------------ */

/**
 * What each light takes now, as the Home box said (`rules.lighting` `options`). `known` is true only when every light
 * was read: then a value it doesn't list is no light. While it isn't, nothing new is offered and nothing is refused
 * here: the Home box's review decides.
 */
export interface HomeLightOptions {
  known: boolean;
  of(value: string): LightOptionsRow | null;
}

/** Nothing known: no fade or lowest level is offered, and those a rule has are kept for the Home box to check. */
export const NO_LIGHT_OPTIONS: HomeLightOptions = { known: false, of: () => null };

/** The options of every light the Home box listed; null while they aren't all read. */
export function homeLightOptions(rows: readonly LightOptionsRow[] | null | undefined): HomeLightOptions {
  if (!rows) return NO_LIGHT_OPTIONS;
  const byValue = new Map(rows.map((r) => [r.value, r]));
  return { known: true, of: (value) => byValue.get(value) ?? null };
}

const isColour = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether a value set takes a fade at all: on or off, a level, a colour temperature or a colour, never a state. */
export function homeFadeFitsValue(value: unknown): boolean {
  return typeof value === 'boolean' || typeof value === 'number' || isColour(value);
}

/**
 * Whether a step that sets `value` to `set` may be given a fade here: the Home box takes them (2.32), every light was
 * read, and this light said it fades.
 */
export function homeFadeOffered(
  minor: number | null | undefined,
  lights: HomeLightOptions,
  value: string | null,
  set: unknown,
): boolean {
  if (!homeLightingSpoken(minor) || !lights.known || !value) return false;
  return lights.of(value)?.transition === 'yes' && homeFadeFitsValue(set);
}

/** Whether a step that sets `value` may keep a lowest level: a level of a light whose driver carries one. */
export function homeFloorOffered(
  minor: number | null | undefined,
  lights: HomeLightOptions,
  value: string | null,
): boolean {
  if (!homeLightingSpoken(minor) || !lights.known || !value) return false;
  const row = lights.of(value);
  return row?.sets === 'level' && row.floor;
}

/** The steps and longest fade a light takes, in milliseconds (an hour where it says no longest). */
export function homeFadeBounds(row: LightOptionsRow | null): { step: number; max: number } {
  return { step: row?.stepMs ?? 1, max: row?.maxTransitionMs ?? LIGHT_TRANSITION_MAX_MS };
}

/** A first fade for a light that takes one: a second, or the nearest it takes. */
export function homeDefaultFadeMs(row: LightOptionsRow | null): number {
  const { step, max } = homeFadeBounds(row);
  return Math.min(max, Math.max(step, Math.round(1000 / step) * step));
}

/** A first lowest level for a light that keeps one: its own lowest level, else 1 %. */
export function homeDefaultFloor(row: LightOptionsRow | null): number {
  return Math.max(1, Math.ceil(row?.minLevel ?? 1));
}

/** Milliseconds as seconds for a field, exact: 1500 is 1.5, never rounded. */
export function homeFadeSeconds(ms: number): number {
  return ms / 1000;
}

/** Seconds typed in a field as milliseconds; null when it isn't a whole number of milliseconds. */
export function homeFadeMsOf(seconds: number | null): number | null {
  if (seconds === null || !Number.isFinite(seconds)) return null;
  const ms = Math.round(seconds * 1000);
  // Only what was typed exactly: 1.2345 s is no whole number of milliseconds.
  return Math.abs(ms - seconds * 1000) < 1e-6 ? ms : null;
}

/** A fade as people read it: “0,4 s”, “1.5 s”, “2 min”. */
export function homeFadeText(ms: number, locale?: string | null): string {
  const w = words(locale);
  if (ms >= 60_000 && ms % 60_000 === 0) return fill(w.minutes_short, { n: String(ms / 60_000) });
  const s = ms / 1000;
  const decimals = Number.isInteger(s) ? 0 : (String(s).split('.')[1]?.length ?? 0);
  return fill(w.seconds_short, { n: formatHomeNumber(s, Math.min(3, decimals), locale) });
}

/** A step's fade and lowest level in words (“fading over 2 s, never below 10 %”); null when it has neither. */
export function homeSetOptionsText(
  step: { transitionMs?: number | null; minLevel?: number | null },
  locale?: string | null,
): string | null {
  const w = words(locale);
  const parts: string[] = [];
  if (typeof step.transitionMs === 'number')
    parts.push(fill(w.fading, { time: homeFadeText(step.transitionMs, locale) }));
  if (typeof step.minLevel === 'number')
    parts.push(fill(w.floorAt, { level: `${formatHomeNumber(step.minLevel, 0, locale)} %` }));
  return parts.length ? parts.join(', ') : null;
}

/**
 * A time window's whole day and season in words, for a part's own sentence: `allDay` for `00:00` to `24:00` (“all
 * day”), and its season (“from November to February”) or empty.
 */
export function homeTimeIfWords(
  cond: { from: string; to: string; months?: readonly number[] | null },
  locale?: string | null,
): { allDay: string | null; season: string } {
  return {
    allDay: homeWholeDay(cond) ? words(locale).allDay : null,
    season: homeSeasonText(cond.months, locale),
  };
}

/** A phrase with its first letter capital, for a part that starts a line (“From November to February”). */
export function homeCapital(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}
