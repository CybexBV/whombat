/**
 * “What’s new” on the phone: the web app's page of what changed lately (public on the hosted app, so the phone opens it
 * in the browser), Whombat's or Whombat Home's (`?app=home`), its row in About, and the one-time “Whombat updated”
 * notice after a Whombat's update. What this phone saw last is kept per Whombat in the secure store; a store that can't
 * be read shows nothing.
 */
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import {
  onSessionReopen,
  whatsNewAppText,
  whatsNewNotice,
  whatsNewPathFor,
  whatsNewSeenKey,
  whatsNewTold,
} from '@whombat/client/managed';
import type { ApplianceStatus } from '@whombat/client/session';
import type { AppProduct } from '@whombat/protocol/session';
import type { KeyValueStore } from '../lib/kv';
import { UI_ORIGINS } from './config';

/** `app`'s What's new on the hosted app: Whombat's page, or Whombat Home's. */
export function whatsNewUrl(app: AppProduct = 'whombat'): string {
  return `${UI_ORIGINS[0] ?? 'https://app.whombat.com'}${whatsNewPathFor(app)}`;
}

/** Whombat's What's new: what a Whombat's update brought, wherever the phone tells of it. */
export const WHATS_NEW_URL = whatsNewUrl('whombat');

/** About's row under the updates, for `app`'s What's new (Whombat's when none is named). */
export function whatsNewRow(locale?: string | null, app: AppProduct = 'whombat') {
  const text = whatsNewAppText(app, locale);
  return { title: text.link, body: text.linkMeta, label: `${text.link}. ${text.linkMeta}` } as const;
}

/** Checks of one store and Whombat waiting for the one before them (see `whatsNewToShow`). */
const turns = new WeakMap<KeyValueStore, Map<string, Promise<unknown>>>();

function inTurn<T>(store: KeyValueStore, key: string, run: () => Promise<T>): Promise<T> {
  let queue = turns.get(store);
  if (!queue) {
    queue = new Map();
    turns.set(store, queue);
  }
  const next = (queue.get(key) ?? Promise.resolve()).then(run, run);
  queue.set(key, next);
  return next;
}

/**
 * The release the notice tells about, or null for none. It is kept as seen at once, so the notice shows once even when
 * nobody taps it; the first look only remembers the release (there is nothing to compare it with), quietly; a release
 * that can't be kept says nothing. Checks of one Whombat run one after another, so a slow write can't land after a newer
 * one and bring an update back.
 */
export function whatsNewToShow(
  store: KeyValueStore,
  whombat: string,
  status: Pick<ApplianceStatus, 'update'> | null | undefined,
  live: () => boolean = () => true,
): Promise<string | null> {
  const key = whatsNewSeenKey(whombat);
  return inTurn(store, key, async () => {
    let seen: string | null;
    try {
      seen = await store.get(key);
    } catch {
      return null;
    }
    // Gone while reading (the app moved to another Whombat): nothing is kept, so coming back still tells.
    if (!live()) return null;
    // An older answer (a status from before the update) never replaces what is kept: it says 'none'.
    const { action, release, value, untold } = whatsNewNotice(status, seen);
    if (action === 'none') return null;
    // Kept as not told yet, so an app closed or moved to another Whombat before it shows still tells next time; the
    // watcher marks it told once it showed (`markTold`). Not kept, it would tell again at every start: it says nothing,
    // as when the store can't be read.
    const keep = action === 'show' ? untold : value;
    if (keep !== seen) {
      try {
        await store.set(key, keep);
      } catch {
        return null;
      }
    }
    return action === 'show' ? release : null;
  });
}

/**
 * Keeps that the notice for `release` is on screen, so it doesn't come back. Called by the notice once it is drawn with
 * the app in the foreground (`markWhenOnScreen`), not when an answer finds it: found while the connection is down or the
 * app is still loading (nothing draws it), it must still tell next time.
 */
export function markWhatsNewTold(store: KeyValueStore, whombat: string, release: string): Promise<void> {
  const key = whatsNewSeenKey(whombat);
  return inTurn(store, key, async () => {
    try {
      const told = whatsNewTold(await store.get(key), release);
      if (told) await store.set(key, told);
    } catch {
      // Not kept: it shows once more next time, which is better than never.
    }
  });
}

/**
 * Checks each status answer of one Whombat and calls `show` for the update to tell about, until stopped; the strip
 * keeps it as told once it is on screen (`markWhatsNewTold`). A later answer never cancels an earlier one's notice, and
 * one never on screen stays untold, so the next check of that Whombat (also after a restart) tells.
 */
export function whatsNewWatcher(
  store: KeyValueStore,
  whombat: string,
  show: (release: string) => void,
): { see: (status: Pick<ApplianceStatus, 'update'> | null | undefined) => void; stop: () => void } {
  let live = true;
  // The release this watcher showed: a later answer saying the same (before it is marked told) shows nothing new.
  let showed: string | null = null;
  return {
    see: (status) => {
      if (!status) return;
      void whatsNewToShow(store, whombat, status, () => live).then((release) => {
        if (!live || !release) return;
        if (release !== showed) {
          showed = release;
          show(release);
        }
      });
    },
    stop: () => {
      live = false;
    },
  };
}

/**
 * Asks for the status again each time the box's session opens after a drop (an update restarts the box), however
 * fresh the last answer, and remembers when: for a short while after, a missing or failed answer is asked again. A
 * session already open counts as just opened, so the first answer gets the same second chance.
 */
export function watchStatusOnReopen(
  session: Parameters<typeof onSessionReopen>[0],
  queryClient: QueryClient,
  queryKey: QueryKey,
): { stop: () => void; backAt: () => number } {
  let backAt = session.state().status === 'open' ? Date.now() : 0;
  const stop = onSessionReopen(session, () => {
    backAt = Date.now();
    void queryClient.invalidateQueries({ queryKey });
  });
  return { stop, backAt: () => backAt };
}

/** What the strip under the status bar draws: both notices while the session is open, neither waiting for the other. */
export function stripNotices({
  open,
  nudge,
  whatsNew,
}: {
  open: boolean;
  nudge: boolean;
  whatsNew: boolean;
}): {
  nudge: boolean;
  whatsNew: boolean;
} {
  return { nudge: open && nudge, whatsNew: open && whatsNew };
}

/** The app's foreground state, as React Native's `AppState` gives it. */
interface Foreground {
  readonly currentState: string;
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
}

/**
 * Calls `mark` once the notice drawn now is in front of the person: at once when the app is in the foreground, else
 * when it comes there. Returns the way to stop (the notice went away first, or the app was closed).
 */
export function markWhenOnScreen(app: Foreground, mark: () => void): () => void {
  if (app.currentState === 'active') {
    mark();
    return () => {};
  }
  const sub = app.addEventListener('change', (state) => {
    if (state !== 'active') return;
    sub.remove();
    mark();
  });
  return () => sub.remove();
}
