/**
 * Who sees and does what of everyday Home, and on which screen: a person's own browser or phone, or a shared screen on
 * the wall. One answer for the web, the phone and the wall, so the same role never gets more on one of them.
 *
 * The Home box checks every call itself; this only decides what a screen offers, so nobody gets a button that the Home
 * box would refuse, a shared screen never shows anyone's history or favourites, and nothing switches from a saved copy.
 */
import { type HomeRole, roleMay } from '@whombat/home-api/v2';

/** Where it is shown: a person's own browser or phone, or a shared screen (a wall display, a guest's view). */
export type EverydaySurface = 'web' | 'phone' | 'wall';

/** What the app has of the home now: a live session, a dated saved copy while it can't reach it, or nothing. */
export type EverydayReach = 'live' | 'saved' | 'none';

export interface EverydayAccessInput {
  /** The person's role on the Home box; null on a shared screen, which has no person behind it. */
  role: HomeRole | null;
  surface: EverydaySurface;
  reach: EverydayReach;
  /** The owner paused control (or Home listens beside Home Assistant). */
  paused?: boolean;
}

export interface EverydayAccess {
  /** The first ten minutes' steps: shown to everyone on their own screen, done by an owner or admin. */
  setupSteps: boolean;
  /** Add devices, choose their rooms and make routines now. */
  setUp: boolean;
  /** Switch things now. */
  control: boolean;
  /** The person's own favourites (a shared screen shows only what its grant allows, never someone's list). */
  favourites: boolean;
  /** A device's last update, who set it last and its day: never on a shared screen. */
  history: boolean;
  /** What to check by hand when a device stops answering. */
  repairChecks: boolean;
  /** Adding a device again, from the repair steps. */
  repairActions: boolean;
  /** Letting Whombat support in: the owner's, live. */
  remoteHelp: boolean;
  /** How Bluetooth-only Matter devices get in, with the phone first. */
  matterGuide: boolean;
  /**
   * While the app can't reach the home: `full` says what keeps working and how to get back in, `short` only that the
   * home keeps working (a shared screen gives no advice meant for the people who run the home).
   */
  manualPath: 'full' | 'short';
}

const NOTHING: EverydayAccess = {
  setupSteps: false,
  setUp: false,
  control: false,
  favourites: false,
  history: false,
  repairChecks: false,
  repairActions: false,
  remoteHelp: false,
  matterGuide: false,
  manualPath: 'short',
};

/** What a screen offers of everyday Home. */
export function everydayAccess(input: EverydayAccessInput): EverydayAccess {
  const live = input.reach === 'live';
  if (input.surface === 'wall') {
    // A shared screen switches only what it shows, while live and not paused; its grant says which (the Home box
    // checks it on every call). No setup, no history, no repair, no one's favourites.
    return { ...NOTHING, control: live && !input.paused };
  }
  const role = input.role;
  if (!role) return NOTHING;
  const admin = roleMay(role, 'admin');
  const readable = input.reach !== 'none';
  return {
    setupSteps: live,
    setUp: live && admin,
    control: live && !input.paused,
    favourites: readable,
    history: readable,
    repairChecks: readable,
    repairActions: live && admin,
    remoteHelp: live && role === 'owner',
    matterGuide: live && admin,
    manualPath: 'full',
  };
}

/**
 * The app's reach from its connection: live while the session is open; a saved copy when it dropped (or isn't up yet)
 * and the pages still have what they read or a saved start; nothing otherwise.
 */
export function everydayReach(
  phase: 'connecting' | 'open' | 'refused' | 'closed',
  hasCopy: boolean,
): EverydayReach {
  if (phase === 'open') return 'live';
  if (phase === 'refused') return 'none';
  return hasCopy ? 'saved' : 'none';
}
