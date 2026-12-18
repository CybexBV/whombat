/**
 * The person's phones and browsers in Phone messages (Home API 2.8), on the web and the phone: which app each one gets
 * a Home box's messages in, when the Home box says so from its registration (`app`), the mark on this phone's or
 * browser's own row, and what removing another one stops and leaves. A Home box that doesn't say shows each row as it
 * always did.
 *
 * Two rows are never taken for one phone by their names or platforms: only the Home box's `thisOne` marks this phone or
 * browser, and the note about messages coming twice names no row.
 */
import type { NotifyDeviceRow } from '@whombat/home-api/v2';
import { fillWords, type HomeNotifyWords } from './words';

/** The app a phone or browser gets a Home box's messages in, as the Home box knows it from its registration. */
export type HomeNotifyDeviceApp = 'home' | 'whombat' | 'browser';

const APPS: readonly string[] = ['home', 'whombat', 'browser'] satisfies readonly HomeNotifyDeviceApp[];

/** A row of `notify.devices`, with the app its registration names when the Home box says. */
export type HomeNotifyDevice = NotifyDeviceRow & { app?: HomeNotifyDeviceApp };

/** The app a row names; null when the Home box doesn't say, or names one this app doesn't know. */
export function homeNotifyDeviceApp(device: Pick<HomeNotifyDevice, 'app'>): HomeNotifyDeviceApp | null {
  const app: unknown = device.app;
  return typeof app === 'string' && APPS.includes(app) ? (app as HomeNotifyDeviceApp) : null;
}

/** What is asked before another of the person's phones or browsers stops getting a Home box's messages. */
export interface HomeNotifyStopAsk {
  title: string;
  /** Which one stops, in which app, and what stays. */
  line: string;
  go: string;
  cancel: string;
}

/** One row of the person's phones and browsers, as both apps show it. */
export interface HomeNotifyDeviceView {
  app: HomeNotifyDeviceApp | null;
  /** The mark on this phone's or browser's own row; null on every other row. */
  here: string | null;
  /** The app, when it was added and whether it waits for the box's own Link. */
  meta: string;
  /** What a screen reader hears on its Remove, the app included, so two rows with one name tell apart. */
  removeLabel: string;
  /** Asked before another one's messages stop; null on this one's own row, which goes at once, as its switch does. */
  ask: HomeNotifyStopAsk | null;
}

export function homeNotifyDeviceView(
  device: HomeNotifyDevice,
  input: { home: string; date: string },
  words: HomeNotifyWords,
): HomeNotifyDeviceView {
  const app = homeNotifyDeviceApp(device);
  const appName = app ? words.apps[app] : null;
  const name = device.name;
  const here = device.thisOne
    ? app === 'browser'
      ? words.thisBrowser
      : app
        ? words.thisApp
        : words.thisOne
    : null;
  const meta = [appName, fillWords(words.added, { date: input.date }), device.registered ? null : words.waits]
    .filter(Boolean)
    .join(' · ');
  return {
    app,
    here,
    meta,
    removeLabel: appName
      ? fillWords(words.removeAppLabel, { name, app: appName })
      : fillWords(words.removeLabel, { name }),
    ask: homeNotifyStopAsk(device, input.home, words),
  };
}

/** What removing a row asks first; null for this phone's or browser's own row, which goes at once, as its switch does. */
export function homeNotifyStopAsk(
  device: HomeNotifyDevice,
  home: string,
  words: HomeNotifyWords,
): HomeNotifyStopAsk | null {
  if (device.thisOne) return null;
  const stop = words.stop;
  const name = device.name;
  return {
    title: fillWords(stop.title, { name }),
    line: [
      fillWords(stop[homeNotifyDeviceApp(device) ?? 'unknown'], { name, home }),
      stop.stays,
      fillWords(stop.again, { home }),
    ].join(' '),
    go: stop.go,
    cancel: stop.cancel,
  };
}

/**
 * A short note while this phone or browser gets the Home box's messages and another of the person's rows is the
 * Whombat app, which may still get them on a phone that now has Whombat Home too. Null otherwise, and on a Home box
 * that doesn't say which app a row is.
 */
export function homeNotifyTwiceLine(
  devices: readonly HomeNotifyDevice[],
  words: HomeNotifyWords,
): string | null {
  const here = devices.find((d) => d.thisOne);
  if (!here?.registered) return null;
  return devices.some((d) => !d.thisOne && homeNotifyDeviceApp(d) === 'whombat') ? words.twice : null;
}
