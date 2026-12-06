/**
 * What a browser keeps per Whombat for *Use as a screen*: that it's in screen mode, and its screen once added. Apart
 * from the screen page itself, so the box's page can ask it at start without loading that page.
 */
import type { ScreenRecord } from '../features/screens/screenMode/ScreenMode';

/** Where this browser keeps a Whombat's screen mode: on, and the screen it became. */
const storeKey = (whombat: string) => `whombat:screen-mode:${whombat}`;

type Stored = { on: true; screen: ScreenRecord | null };

export function readScreenMode(whombat: string): Stored | null {
  try {
    const raw = localStorage.getItem(storeKey(whombat));
    const v = raw ? (JSON.parse(raw) as Stored) : null;
    return v?.on === true ? v : null;
  } catch {
    return null;
  }
}

export function writeScreenMode(whombat: string, value: Stored | null) {
  try {
    if (value) localStorage.setItem(storeKey(whombat), JSON.stringify(value));
    else localStorage.removeItem(storeKey(whombat));
  } catch {
    // A browser that keeps nothing asks for the letters again after a reload.
  }
}

/** Whether this browser was left showing a Whombat's screen (a reload opens it again). */
export function screenModeOn(whombat: string): boolean {
  return readScreenMode(whombat) !== null;
}

/** Turns screen mode on for a Whombat (its letters next). */
export function startScreenMode(whombat: string) {
  writeScreenMode(whombat, { on: true, screen: readScreenMode(whombat)?.screen ?? null });
}
