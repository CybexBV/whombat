/**
 * The lights a page of every light on keeps while it is open: each one that was on at some moment stays, in its place,
 * whoever switched it off, so a tap can be undone and no row moves under a finger. Pure: the page holds what comes back
 * and hands it in again with the next answer, and lets go of it when the page closes.
 */
import type { DashLightView } from './dashboards';

/** What a page of every light on shows now. */
export interface DashLightsNow {
  /** The dashboard and the page. Another page starts again with what is on there. */
  place: string;
  /** Every light the answer lists, on or off. */
  lights: readonly DashLightView[];
  /** The answer lists every light of the home, so one it doesn't list is gone. */
  whole: boolean;
}

export interface DashKeptLights {
  now: DashLightsNow;
  /** The rows to draw, in the order the lights came on; empty while none has been on. */
  lights: readonly DashLightView[];
}

/**
 * The page's rows after a new answer. Rows keep their order, a light that came on joins at the end, and one that went
 * off stays as Off. The same `now` gives the same result back, so a page can ask on every render.
 */
export function dashKeepLights(
  kept: DashKeptLights | null,
  now: DashLightsNow,
  offWord: string,
): DashKeptLights {
  if (kept?.now === now) return kept;
  const before = kept?.now.place === now.place ? kept.lights : [];
  const listed = new Map(now.lights.map((l) => [l.key, l]));
  // A large home's answer leaves out lights that are off first: as long as it lists one that is off, every light it
  // leaves out is off too.
  const listsOff = now.lights.some((l) => !l.on);
  const lights: DashLightView[] = [];
  for (const was of before) {
    const light = listed.get(was.key);
    if (light) lights.push(light);
    else if (!now.whole)
      lights.push(
        was.on && listsOff ? { ...was, on: false, level: was.dimmable ? 0 : null, state: offWord } : was,
      );
  }
  const keys = new Set(before.map((l) => l.key));
  for (const light of now.lights) if (light.on && !keys.has(light.key)) lights.push(light);
  return { now, lights };
}
