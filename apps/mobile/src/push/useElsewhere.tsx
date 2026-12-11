/**
 * The open app's view of what waits on its other Whombats (`elsewhere.ts`): the phone's push address, learned when it
 * registers for notifications, and the notifications in the shade, read again when a push arrives, when the app comes
 * to the front, after the shade check removes what was read, and every little while (a notification swiped away in
 * the shade says nothing to the app). One reader for the app (`ElsewhereBridge`); the button and the switcher's sheet
 * subscribe.
 */
import { pushFromCode } from '@whombat/client/managed';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { type ShadeNotification, WhombatLive } from '../../modules/whombat-live';
import { totalWaiting, type Waiting, waitingElsewhere } from './elsewhere';
import { phoneNotifications } from './phoneNotifications';

/** How often the shade is read again while the app is in front. */
const EVERY_MS = 20_000;

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      for (const l of [...listeners]) l();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** This install's push address (its FCM or APNs token), once it registered for notifications. */
export const pushAddress = store<string | null>(null);

/** The notifications in the shade that carry which Whombat sent them. */
const marked = store<readonly ShadeNotification[]>([]);

let reading: Promise<void> | null = null;

/** Reads the shade again (once at a time). */
export function readShadeAgain(): Promise<void> {
  if (!phoneNotifications.available()) return Promise.resolve();
  reading ??= phoneNotifications
    .shade()
    .then(
      (shade) => {
        const next = shade.filter((n) => !!n.from);
        const now = marked.get();
        const same =
          next.length === now.length &&
          next.every((n, i) => n.tag === now[i]?.tag && n.kind === now[i]?.kind && n.from === now[i]?.from);
        if (!same) marked.set(next);
      },
      () => {},
    )
    .finally(() => {
      reading = null;
    });
  return reading;
}

/** Keeps the shade's view fresh while the app runs: mounted once, beside the shade check. */
export function ElsewhereBridge() {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const startPolling = () => {
      timer ??= setInterval(() => void readShadeAgain(), EVERY_MS);
    };
    const stopPolling = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    };
    if (AppState.currentState === 'active') {
      void readShadeAgain();
      startPolling();
    }
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void readShadeAgain();
        startPolling();
      } else {
        stopPolling();
      }
    });
    const again = () => void readShadeAgain();
    const offs = [WhombatLive.onPush(again), phoneNotifications.onPush(again)];
    return () => {
      stopPolling();
      appState.remove();
      for (const off of offs) off();
    };
  }, []);
  return null;
}

/** This phone's code for a Whombat, or null while its push address is unknown. */
export function codeFor(address: string | null, device: string): string | null {
  return address ? pushFromCode(address, device) : null;
}

export interface Elsewhere {
  /** The open Whombat's code (null: the phone's push address is unknown, nothing counts as elsewhere). */
  here: string | null;
  /** What waits on another Whombat, by its device id (null: nothing, or it is the open one). */
  of(device: string): Waiting | null;
  /** Everything that waits on the other Whombats. */
  total: number;
}

/** What waits on the other Whombats, seen from the open one (`device`). */
export function useElsewhere(device: string | null): Elsewhere {
  const address = useSyncExternalStore(pushAddress.subscribe, pushAddress.get, pushAddress.get);
  const shade = useSyncExternalStore(marked.subscribe, marked.get, marked.get);
  return useMemo(() => {
    const here = device ? codeFor(address, device) : null;
    const waiting = waitingElsewhere(shade, here);
    return {
      here,
      total: totalWaiting(waiting),
      of: (other: string) => {
        const code = codeFor(address, other);
        return code && code !== here ? (waiting.get(code) ?? null) : null;
      },
    };
  }, [address, shade, device]);
}
