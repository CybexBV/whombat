/**
 * The open app's view of what waits on its other boxes (`elsewhere.ts`): the phone's push address, learned when it
 * registers for notifications, and the notifications in the shade, read again when a push arrives, when the app comes
 * to the front, after the shade check removes what was read, and every little while (a notification swiped away in
 * the shade says nothing to the app). One reader for the app (`ElsewhereBridge`); the name buttons, the sheet and the
 * app icon's badge subscribe through `elsewhereStore`.
 */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { marked, usePushHomes } from './elsewhereStore';
import { phoneNotifications } from './phoneNotifications';

// What the reader keeps is read from `elsewhereStore`, which pages import without the notification plumbing.
export { codeFor, type Elsewhere, pushAddress, sendPushNames, useElsewhere } from './elsewhereStore';

/** How often the shade is read again while the app is in front. */
const EVERY_MS = 20_000;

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

/**
 * Keeps the shade's view fresh while the app runs, and Android told which codes are homes': mounted once, beside the
 * shade check.
 */
export function ElsewhereBridge() {
  usePushHomes();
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
