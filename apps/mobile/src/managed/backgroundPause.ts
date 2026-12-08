/**
 * Connections the phone keeps beside the open Whombat's (All Whombats' pool, an open Home box) rest while the app is in
 * the background, as the open Whombat's own does (`createBackgroundRelease`): after the same grace, so a quick look at
 * another app keeps them, and back at once when the app is in front again. Pure: the app's state is passed in.
 */
import { BACKGROUND_GRACE_MS } from './background';

/** React Native's `AppState`, as far as this needs it. */
export interface AppStateSource {
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
}

/** Calls `pause` once the app has been in the background for `graceMs`, `resume` when it is active again. */
export function pauseInBackground(input: {
  pause: () => void;
  resume: () => void;
  appState: AppStateSource;
  graceMs?: number;
}): () => void {
  const graceMs = input.graceMs ?? BACKGROUND_GRACE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const sub = input.appState.addEventListener('change', (next) => {
    if (next === 'background') {
      if (paused || timer) return;
      timer = setTimeout(() => {
        timer = null;
        paused = true;
        input.pause();
      }, graceMs);
    } else if (next === 'active') {
      clear();
      if (!paused) return;
      paused = false;
      input.resume();
    }
  });
  return () => {
    clear();
    sub.remove();
  };
}
