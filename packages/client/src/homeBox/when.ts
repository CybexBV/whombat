/**
 * When and how much, as the Home section says it: the options every view takes, a clock time or a day, a percent.
 * Shared by the views and the controls.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import { formatHomeNumber } from './format';

export interface HomeViewOptions {
  locale?: string | null;
  now?: Date;
  timeZone?: string;
}

const loc = (o: HomeViewOptions) => formatLocaleOf(o.locale);
const tz = (o: HomeViewOptions) => (o.timeZone ? { timeZone: o.timeZone } : {});

/** `44 %`: a whole percent, with the space the design writes. */
export function formatHomePercent(value: number, locale?: string | null): string {
  return `${formatHomeNumber(Math.round(value), 0, locale)} %`;
}

export function homeClock(iso: string | Date, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(loc(o), {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...tz(o),
  }).format(new Date(iso));
}

export function homeDayKey(at: Date, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...tz(o),
  }).format(at);
}

/** The day and the time: `Tue 22 Dec 15:45`. */
export function homeDayClock(iso: string | Date, o: HomeViewOptions): string {
  const at = new Date(iso);
  const day = new Intl.DateTimeFormat(loc(o), { weekday: 'short', day: 'numeric', month: 'short', ...tz(o) });
  return `${day.format(at)} ${homeClock(at, o)}`;
}

/** A clock time on the day of `near` (now, or the day a list stands under); from any other day with its day. */
export function homeClockNear(iso: string | Date, near: string | number, o: HomeViewOptions): string {
  const same = homeDayKey(new Date(iso), o) === homeDayKey(new Date(near), o);
  return same ? homeClock(iso, o) : homeDayClock(iso, o);
}

/**
 * When something happened, as short as it can be said: `14:21` today, the weekday within the last six days
 * (`Thursday`), else the date (`9 December`).
 */
export function homeSince(iso: string, o: HomeViewOptions = {}): string {
  const at = new Date(iso);
  const now = o.now ?? new Date();
  if (homeDayKey(at, o) === homeDayKey(now, o)) return homeClock(at, o);
  const days = (now.getTime() - at.getTime()) / 86_400_000;
  if (days > 0 && days < 6.5)
    return new Intl.DateTimeFormat(loc(o), { weekday: 'long', ...tz(o) }).format(at);
  return new Intl.DateTimeFormat(loc(o), { day: 'numeric', month: 'long', ...tz(o) }).format(at);
}
