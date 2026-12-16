/**
 * The manual path while the app can't reach the home: what keeps working without it (the wall switches, the routines
 * on the Home box), how old the copy on screen is and that nothing switches from it, and how to get back in, in the
 * order that helps most. It speaks of a copy only when the screen holds one, and gives it a time only when that time is
 * known. A shared screen says only that the home keeps working: the advice is for the people who run it.
 */
import type { HomeRole } from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import type { HomeConnectionState } from './connection';
import type { EverydaySurface } from './everydayAccess';
import { homeEverydayWords } from './everydaySetup';

/**
 * What the app keeps of a Home box between sessions, for what a saved copy may still show: the session's role is gone
 * once it closes, and its `since` moves with every failed try.
 */
export interface EverydayAway {
  /** The session is open now. */
  open: boolean;
  /** The role the Home box said in the last session that opened; null before one did, and after a refusal or removal. */
  role: HomeRole | null;
  /**
   * A try failed since the session was last open (or since the app started trying): the manual path shows until it
   * opens again, also while the next try connects. Not while the app is still connecting for the first time.
   */
  failed: boolean;
  /** When the last open session ended: what the screen shows is from then. Null while open, or before one opened. */
  endedAt: string | null;
  /**
   * When the first try failed since the session was last open; it doesn't move with the tries after it. Nothing was
   * read then, so it is never the time of a copy.
   */
  failedAt: string | null;
}

export const EVERYDAY_AWAY_START: EverydayAway = {
  open: false,
  role: null,
  failed: false,
  endedAt: null,
  failedAt: null,
};

/** The next memory for the connection's state; the same object while nothing in it changed. */
export function everydayAway(
  prev: EverydayAway,
  state: HomeConnectionState,
  now: () => Date = () => new Date(),
): EverydayAway {
  if (state.phase === 'open') {
    const role = state.you.role;
    return prev.open && prev.role === role
      ? prev
      : { open: true, role, failed: false, endedAt: null, failedAt: null };
  }
  // Turned away or removed: nothing of the role stays, and there is no way back to describe.
  const gone = state.phase === 'refused' || (state.phase === 'closed' && state.why === 'removed');
  const failed = !gone && (prev.failed || state.phase === 'closed');
  const next: EverydayAway = {
    open: false,
    role: gone ? null : prev.role,
    failed,
    endedAt: prev.open ? now().toISOString() : prev.endedAt,
    failedAt: !failed
      ? null
      : (prev.failedAt ?? (state.phase === 'closed' ? state.since : now().toISOString())),
  };
  const same = (Object.keys(next) as (keyof EverydayAway)[]).every((k) => next[k] === prev[k]);
  return same ? prev : next;
}

/**
 * When what the screen shows was read, as the manual path says it: when the last session ended, else when the saved
 * start was saved (a page that hasn't opened a session yet); null when that isn't known.
 */
export function everydayAwaySavedAt(away: EverydayAway, savedStart?: number | null): string | number | null {
  return away.endedAt ?? savedStart ?? null;
}

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export interface EverydayOfflineInput {
  /** The home's name. */
  home: string;
  surface: EverydaySurface;
  role: HomeRole | null;
  /** When what the screen shows was read (ISO or ms); null when nothing is saved, or when it isn't known. */
  savedAt: string | number | null;
  /**
   * Whether the screen holds anything the app read of the home (a saved start, or an earlier session's reads). Left
   * out, a known `savedAt` stands for it.
   */
  shown?: boolean;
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
  const shown = input.shown ?? input.savedAt !== null;
  const saved = !shown
    ? wall
      ? null
      : fill(w.savedNone, { device: w.device[input.surface === 'phone' ? 'phone' : 'web'] })
    : input.savedAt !== null
      ? fill(w.saved, { when: homeSince(new Date(input.savedAt).toISOString(), o) })
      : w.savedUndated;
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
