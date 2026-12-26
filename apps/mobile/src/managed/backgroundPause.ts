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

let holds = 0;

/**
 * Keeps those connections while the app is in the background for something the person is doing: the system's own
 * screens for setting up a device count as another app, and the Home box is asked in between. Ends with the returned
 * function; a connection whose grace is over then rests at its next check.
 */
export function holdInBackground(): () => void {
  holds += 1;
  let held = true;
  return () => {
    if (held) holds -= 1;
    held = false;
  };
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
      const rest = () => {
        if (holds > 0) {
          timer = setTimeout(rest, graceMs);
          return;
        }
        timer = null;
        paused = true;
        input.pause();
      };
      timer = setTimeout(rest, graceMs);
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
