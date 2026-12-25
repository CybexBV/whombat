/**
 * Whether a newer build of this app is out (AP-701): the APK control hands out (`downloads.android`, CT-191) against
 * this build's `versionCode`. “Update the app” is offered only when there is one; without it the notice says the update
 * is on its way and offers nothing to tap (DEV once served an old APK for days, and the button led to the same build).
 *
 * One answer for the whole app (update-check.md AP-2970): every screen that shows an update reads the same check, so
 * “Check for updates” in Settings moves the card on top, the banner and the tab dot at once. An answer counts five
 * minutes; the app asks again when it comes back to the front or Settings opens after that, and a forced check asks
 * now. It was an hour for the life of the process, so a phone left in the background only saw a new build after
 * the app was closed. Pure: control and the clock are injected, so the rule and the cache are unit-tested.
 *
 * A version that only changed the app's own code also comes as a small update (smallUpdate.ts): the check asks for both
 * and offers the small one when it brings the newest version.
 */
import { type AndroidDownload, buildNumberOfVersion, type ControlApi } from '@whombat/client/managed';
import { sameAppProduct } from '@whombat/protocol/session';
import { PRODUCT } from '../product';
import { currentAppChannel, onAppChannel } from './appChannel';
import type { AppUpdate, SmallUpdates } from './smallUpdate';

/** How long an answer (or a failure) counts: asked again after it, at most this often. */
export const UPDATE_CHECK_FRESH_MS = 5 * 60_000;

// Old control versions return Whombat without an app selector, even when asked for Home.
export function isOwnDownload(apk: AndroidDownload): boolean {
  return (
    sameAppProduct(PRODUCT, apk.app) &&
    apk.versionCode > 0 &&
    buildNumberOfVersion(apk.version) === apk.versionCode
  );
}

/** A published APK newer than this build: its `versionCode` above ours. Unknown on either side: no. */
export function newerAppPublished(published: AndroidDownload | null, ownBuild: number | undefined): boolean {
  return (
    !!published && isOwnDownload(published) && ownBuild !== undefined && published.versionCode > ownBuild
  );
}

export interface UpdateCheckState {
  /** The update last found (null: none published, or not asked yet). A failed ask keeps the one before. */
  published: AppUpdate | null;
  /** Control has answered at least once. */
  answered: boolean;
  /** A request is out. */
  checking: boolean;
  /** The last ask failed. */
  failed: boolean;
}

export interface UpdateCheck {
  /** Asks control unless an ask younger than `UPDATE_CHECK_FRESH_MS` stands, or now with `force`; one at a time. */
  get(force?: boolean): Promise<AppUpdate | null>;
  state(): UpdateCheckState;
  subscribe(listener: () => void): () => void;
}

/** Before control has been asked. */
export const UPDATE_UNASKED: UpdateCheckState = {
  published: null,
  answered: false,
  checking: false,
  failed: false,
};

export function createUpdateCheck(
  fetch: () => Promise<AppUpdate | null>,
  now: () => number = Date.now,
): UpdateCheck & { changeChannel(): void } {
  let state = UPDATE_UNASKED;
  let askedAt: number | null = null;
  let pending: Promise<AppUpdate | null> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Partial<UpdateCheckState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l();
  };
  return {
    get(force = false) {
      if (pending) return pending;
      if (!force && askedAt !== null && now() - askedAt < UPDATE_CHECK_FRESH_MS)
        return Promise.resolve(state.published);
      askedAt = now();
      set({ checking: true });
      const request = fetch().then(
        (published) => {
          if (pending !== request) return null;
          pending = null;
          set({ published, answered: true, checking: false, failed: false });
          return published;
        },
        () => {
          if (pending !== request) return null;
          pending = null;
          set({ checking: false, failed: true });
          return state.published;
        },
      );
      pending = request;
      return pending;
    },
    changeChannel() {
      // Neither a cached Beta build nor a late reply belongs to the new channel, even if its first check fails.
      pending = null;
      state = UPDATE_UNASKED;
      void this.get(true);
    },
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** What the check asks: control's public download list (the control client), on the phone's channel. */
export type AppUpdateSource = Pick<ControlApi, 'androidDownload'>;

const checks = new WeakMap<object, UpdateCheck>();

const made = new Set<UpdateCheck>();

/** Asks again now, wherever updates are looked for: what was offered didn't work out. */
export function checkUpdatesAgain(): void {
  for (const check of made) void check.get(true);
}

/**
 * The one check per control client (it outlives a session: switching Whombats doesn't ask again). It asks for the
 * channel the phone follows and asks again at once when the phone moves to the other one.
 */
export function updateCheckFor(control: AppUpdateSource, small?: SmallUpdates): UpdateCheck {
  let check = checks.get(control);
  if (!check) {
    const own = createUpdateCheck(async () => {
      const channel = currentAppChannel();
      const [apk, found] = await Promise.all([
        control.androidDownload(channel, { app: PRODUCT }),
        small?.find(channel) ?? null,
      ]);
      const whole = apk && isOwnDownload(apk) ? apk : null;
      return small ? small.best(whole, found) : whole;
    });
    onAppChannel(() => own.changeChannel());
    made.add(own);
    check = own;
    checks.set(control, check);
  }
  return check;
}

/**
 * Where this app stands, for the VERSION card's “This app” row (AP-2972): a newer build is out, this is the newest,
 * the check is running, it failed, or nothing is known yet (no answer, or this build doesn't know its number).
 */
export type AppUpdateStatus = 'newer' | 'newest' | 'wentBack' | 'checking' | 'failed' | 'unknown';

/** `wentBack`: a newer version is out, but it didn't start on this phone. “Up to date” wouldn't be true. */
export function appUpdateStatus(
  state: UpdateCheckState,
  ownBuild: number | undefined,
  wentBack = false,
): AppUpdateStatus {
  if (newerAppPublished(state.published, ownBuild)) return 'newer';
  if (state.checking) return 'checking';
  if (state.failed) return 'failed';
  if (wentBack) return 'wentBack';
  return state.answered && ownBuild !== undefined ? 'newest' : 'unknown';
}

/**
 * The newer build the pop-up offers (update-check.md): once per version, so “Later” holds until the next one. Null
 * while nothing newer is out, once the pop-up showed this version or a later one, and where the phone can't remember
 * what it showed (`seen` null: no pop-up rather than one at every start).
 */
export function updateToAnnounce(update: AppUpdate | null, seen: number | null): AppUpdate | null {
  return update && isOwnDownload(update) && seen !== null && update.versionCode > seen ? update : null;
}
