/**
 * The manual path while the app can't reach the home: what keeps working without it (the wall switches, the routines
 * on the Home box), how old the copy on screen is and that nothing switches from it, and how to get back in, in the
 * order that helps most. A shared screen says only that the home keeps working: the advice is for the people who run it.
 */
import type { HomeRole } from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import type { EverydaySurface } from './everydayAccess';
import { homeEverydayWords } from './everydaySetup';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export interface EverydayOfflineInput {
  /** The home's name. */
  home: string;
  surface: EverydaySurface;
  role: HomeRole | null;
  /** When what the screen shows was read (ISO or ms); null when nothing is saved. */
  savedAt: string | number | null;
  /** The connection's next try, when it has one. */
  retryAt: string | null;
}

export interface EverydayOfflineView {
  title: string;
  lead: string;
  /** What keeps working without the app. */
  keeps: string[];
  /** How old the copy on screen is, and that nothing switches from it. */
  saved: string | null;
  /** How to get back in; null on a shared screen. */
  back: { title: string; steps: string[] } | null;
  retry: string;
  nextTry: string | null;
}

export function everydayOfflineView(
  input: EverydayOfflineInput,
  o: HomeViewOptions = {},
): EverydayOfflineView {
  const w = homeEverydayWords(o.locale).offline;
  const wall = input.surface === 'wall';
  const saved =
    input.savedAt !== null
      ? fill(w.saved, { when: homeSince(new Date(input.savedAt).toISOString(), o) })
      : wall
        ? null
        : fill(w.savedNone, { device: w.device[input.surface === 'phone' ? 'phone' : 'web'] });
  const now = o.now ?? new Date();
  const nextTry =
    input.retryAt && Date.parse(input.retryAt) > now.getTime()
      ? fill(w.nextTry, { time: homeClock(input.retryAt, o) })
      : null;
  return {
    title: fill(w.title, { home: input.home }),
    lead: w.lead,
    keeps: [w.switches, w.routines],
    saved,
    back: wall
      ? null
      : {
          title: w.backTitle,
          steps: [w.wifi, w.power, input.role === 'owner' ? w.link : w.linkMember, w.restart],
        },
    retry: w.retry,
    nextTry,
  };
}
