/**
 * How the Software page's flow river moves from one frame to the next, kept apart from the drawing so it can be tested.
 *
 * Every 10 s the page gets a new view, and a stream's tokens a second (so its speed, size and spark count) and its
 * path (its ports, its card's row) may change with it. Each stream therefore carries its own state between views: how
 * far its comets have travelled, its shown intensity and path, and which of its sparks are out. A new view only
 * changes where these go next. A dot whose place were worked out from the time since the page opened times its speed
 * would jump along its whole path whenever the speed changed, and the page would stutter at each view.
 */

import { type FlowStream, type Point, RIVER_BOX, WAY_RIVER_BOX, type WayStream } from './flowsLayout';

/** A stream's four Bézier points in the river canvas' own coordinates. */
export type Quad = readonly [Point, Point, Point, Point];

/** How long a stream takes to fade in or out, and a comet or spark to come or go. */
export const FADE_SECONDS = 0.45;
/** Time constant of a stream's shown intensity following its tokens a second (settled in about a second). */
const LEVEL_TAU = 0.3;
/** Time constant of a stream's shown path following its ports and cards (settled in about a third of a second). */
const PATH_TAU = 0.1;
/** The most sparks a stream shows (at the most tokens); a trickle shows three. */
export const SPARKS = 10;
/** Where a page that just opened starts its comets: a lively spot, so its first frame and screenshots show the flows. */
const FIRST_TRAVEL_SECONDS = 1.24;
/** Above this many tokens a second a stream runs a second comet. */
const SECOND_COMET_RATE = 220;
/** The river draws at most this many frames a second, in step with the display. */
export const MAX_FPS = 60;

/** A stream's comets run this share of the path a second: faster with more tokens. */
export const streamSpeed = (level: number) => 0.36 + level * 0.32;
/** How many of a stream's sparks are out at its intensity. */
export const sparkCount = (level: number) => Math.round(3 + level * 7);
/** Each spark's own pace, a share of its stream's speed. */
export const sparkPace = (k: number) => 0.78 + ((k * 37) % 100) / 220;
/**
 * Each spark's own starting spot. The golden-ratio steps spread any first few of them evenly along the path, so the
 * sparks out at a lower intensity don't bunch up.
 */
export const sparkStart = (k: number, phase: number) => (k * 0.618034 + phase * 0.43) % 1;

/** One stream as the river shows it now. */
export interface Shown {
  /** The newest view's stream: where this one is going. */
  stream: FlowStream;
  /** The path the newest view asks for. */
  goal: Quad;
  /** The path shown now, gliding to `goal`. */
  pts: Quad;
  /** Fade in [0, 1] and where it is going. */
  alpha: number;
  target: 0 | 1;
  /** The intensity shown now, easing to the stream's. */
  level: number;
  /** How far the comets have run in path lengths; never reset, so a new speed never moves a comet. */
  travel: number;
  /** How much the second comet is out, in [0, 1]. */
  second: number;
  /** How much each spark is out, in [0, 1]. */
  sparks: number[];
}

const toLocal = (p: Point): Point => ({ x: p.x - RIVER_BOX.x, y: p.y - RIVER_BOX.y });

/** A stream's path in the river canvas' coordinates. */
export const localQuad = (s: FlowStream): Quad => [
  toLocal(s.p0),
  toLocal(s.p1),
  toLocal(s.p2),
  toLocal(s.p3),
];

const secondWanted = (s: FlowStream) => ((s.rate ?? 40) > SECOND_COMET_RATE ? 1 : 0);
const sameQuad = (a: Quad, b: Quad) => a.every((p, i) => p.x === b[i]?.x && p.y === b[i]?.y);

function freshShown(s: FlowStream, opening: boolean): Shown {
  const pts = localQuad(s);
  const count = sparkCount(s.intensity);
  return {
    stream: s,
    goal: pts,
    pts,
    alpha: opening ? 1 : 0,
    target: 1,
    level: s.intensity,
    travel: opening ? FIRST_TRAVEL_SECONDS * streamSpeed(s.intensity) : 0,
    second: secondWanted(s),
    sparks: Array.from({ length: SPARKS }, (_, k) => (k < count ? 1 : 0)),
  };
}

/**
 * Takes a new view's streams: new ones fade in (or are there at once while the page opens), gone ones fade out, and
 * the rest only change where they are going. Says whether anything their faint lines show changed.
 */
export function syncMotion(
  shown: Map<string, Shown>,
  streams: readonly FlowStream[],
  opening: boolean,
): boolean {
  let changed = false;
  const now = new Set<string>();
  for (const s of streams) {
    now.add(s.key);
    const was = shown.get(s.key);
    if (!was) {
      shown.set(s.key, freshShown(s, opening));
      changed = true;
      continue;
    }
    const goal = localQuad(s);
    if (was.target !== 1 || was.stream.intensity !== s.intensity) changed = true;
    if (!sameQuad(was.goal, goal)) {
      was.goal = goal;
      changed = true;
    }
    was.target = 1;
    was.stream = s;
  }
  for (const e of shown.values()) {
    if (now.has(e.stream.key) || e.target === 0) continue;
    e.target = 0;
    changed = true;
  }
  return changed;
}

const toward = (from: number, to: number, step: number) =>
  from < to ? Math.min(to, from + step) : Math.max(to, from - step);

function glide(pts: Quad, goal: Quad, share: number): Quad {
  let far = 0;
  const next = pts.map((p, i) => {
    const g = goal[i] as Point;
    far = Math.max(far, Math.abs(g.x - p.x), Math.abs(g.y - p.y));
    return { x: p.x + (g.x - p.x) * share, y: p.y + (g.y - p.y) * share };
  }) as unknown as Quad;
  return far * (1 - share) < 0.05 ? goal : next;
}

/**
 * Moves every stream on by `dt` seconds: comets and sparks run at the speed shown now, fades, intensity and path ease
 * to where the newest view wants them, and streams that faded out go. `settled` is true when the faint lines look as
 * they will stay, so the drawing can keep them in a baked layer.
 */
export function advanceMotion(shown: Map<string, Shown>, dt: number): { settled: boolean } {
  let settled = true;
  const fade = dt / FADE_SECONDS;
  const ease = 1 - Math.exp(-dt / LEVEL_TAU);
  const follow = 1 - Math.exp(-dt / PATH_TAU);
  for (const [key, e] of shown) {
    e.alpha = toward(e.alpha, e.target, fade);
    if (e.target === 0 && e.alpha <= 0.005) {
      shown.delete(key);
      settled = false;
      continue;
    }
    if (e.alpha < 1 || e.target === 0) settled = false;

    const want = e.stream.intensity;
    if (e.level !== want) {
      const next = e.level + (want - e.level) * ease;
      e.level = Math.abs(want - next) < 0.002 ? want : next;
      settled = false;
    }
    if (e.pts !== e.goal) {
      e.pts = glide(e.pts, e.goal, follow);
      settled = false;
    }

    e.travel += streamSpeed(e.level) * dt;
    e.second = toward(e.second, secondWanted(e.stream), fade);
    const count = sparkCount(want);
    for (let k = 0; k < SPARKS; k++) e.sparks[k] = toward(e.sparks[k] ?? 0, k < count ? 1 : 0, fade);
  }
  return { settled };
}

/** Where a comet's head is along its path, in [0, 1): the first comet (0) or the second, half a path behind (1). */
export const cometAt = (e: Shown, c: 0 | 1) => (e.travel + e.stream.phase + c * 0.5) % 1;

/** Where spark `k` is along its path, in [0, 1). */
export const sparkAt = (e: Shown, k: number) => (e.travel * sparkPace(k) + sparkStart(k, e.stream.phase)) % 1;

/* Right-hand delivery, fix-loop and release streams in motion ----------------------------------------------------- */

/** One delivery stream as the right canvas shows it now. */
export interface WayShown {
  stream: WayStream;
  goal: Quad;
  pts: Quad;
  alpha: number;
  target: 0 | 1;
  level: number;
  travel: number;
  second: number;
  sparks: number[];
}

const toWayLocal = (p: Point): Point => ({ x: p.x - WAY_RIVER_BOX.x, y: p.y - WAY_RIVER_BOX.y });

/** A right-hand stream's path in the right canvas' coordinates. */
export const wayLocalQuad = (s: WayStream): Quad => [
  toWayLocal(s.p0),
  toWayLocal(s.p1),
  toWayLocal(s.p2),
  toWayLocal(s.p3),
];

const waySparkCount = (s: WayStream) => Math.min(SPARKS, s.sparks ?? Math.round(3 + s.intensity * 6));
const waySecondWanted = (s: WayStream) => (s.comets === 2 ? 1 : 0);

function freshWayShown(s: WayStream, opening: boolean): WayShown {
  const pts = wayLocalQuad(s);
  const count = waySparkCount(s);
  return {
    stream: s,
    goal: pts,
    pts,
    alpha: opening ? 1 : 0,
    target: 1,
    level: s.intensity,
    travel: opening ? FIRST_TRAVEL_SECONDS * s.speed : 0,
    second: waySecondWanted(s),
    sparks: Array.from({ length: SPARKS }, (_, k) => (k < count ? 1 : 0)),
  };
}

/**
 * Takes a new view's right-hand streams: new ones fade in (or appear at once on open), gone ones fade out, and the
 * rest glide cleanly to their updated row/port without resetting comet travel.
 */
export function syncWayMotion(
  shown: Map<string, WayShown>,
  streams: readonly WayStream[],
  opening: boolean,
): boolean {
  let changed = false;
  const now = new Set<string>();
  for (const s of streams) {
    now.add(s.key);
    const was = shown.get(s.key);
    if (!was) {
      shown.set(s.key, freshWayShown(s, opening));
      changed = true;
      continue;
    }
    const goal = wayLocalQuad(s);
    if (was.target !== 1 || was.stream.intensity !== s.intensity || was.stream.tone !== s.tone)
      changed = true;
    if (!sameQuad(was.goal, goal)) {
      was.goal = goal;
      changed = true;
    }
    was.target = 1;
    was.stream = s;
  }
  for (const e of shown.values()) {
    if (now.has(e.stream.key) || e.target === 0) continue;
    e.target = 0;
    changed = true;
  }
  return changed;
}

/** Moves every right-hand delivery stream on by `dt` seconds. */
export function advanceWayMotion(shown: Map<string, WayShown>, dt: number): { settled: boolean } {
  let settled = true;
  const fade = dt / FADE_SECONDS;
  const ease = 1 - Math.exp(-dt / LEVEL_TAU);
  const follow = 1 - Math.exp(-dt / PATH_TAU);
  for (const [key, e] of shown) {
    e.alpha = toward(e.alpha, e.target, fade);
    if (e.target === 0 && e.alpha <= 0.005) {
      shown.delete(key);
      settled = false;
      continue;
    }
    if (e.alpha < 1 || e.target === 0) settled = false;

    const want = e.stream.intensity;
    if (e.level !== want) {
      const next = e.level + (want - e.level) * ease;
      e.level = Math.abs(want - next) < 0.002 ? want : next;
      settled = false;
    }
    if (e.pts !== e.goal) {
      e.pts = glide(e.pts, e.goal, follow);
      settled = false;
    }

    e.travel += e.stream.speed * dt;
    e.second = toward(e.second, waySecondWanted(e.stream), fade);
    const count = waySparkCount(e.stream);
    for (let k = 0; k < SPARKS; k++) e.sparks[k] = toward(e.sparks[k] ?? 0, k < count ? 1 : 0, fade);
  }
  return { settled };
}

export const wayCometAt = (e: WayShown, c: 0 | 1) => (e.travel + e.stream.phase + c * 0.5) % 1;
export const waySparkAt = (e: WayShown, k: number) =>
  (e.travel * sparkPace(k) + sparkStart(k, e.stream.phase)) % 1;

/** How many of the display's frames each drawn frame lasts: as near `fps` a second as whole frames allow. */
export function frameStride(intervalMs: number, fps = MAX_FPS): number {
  if (!(intervalMs > 0)) return 1;
  return Math.max(1, Math.round(1000 / fps / intervalMs));
}

/**
 * Says at which of the display's frames to draw, so every drawn frame stays on screen equally long (every third frame
 * on a 180 Hz panel, each one at 60 Hz), and how long to sleep before asking for the next one. It measures the
 * display's beat from a dozen frames in a row, then asks for a frame only shortly before the one it will draw: asking
 * for every frame woke the page 180 times a second for 60 drawings. A timer alone would land on the display's frames
 * unevenly and the river would judder.
 */
export function framePacer(fps = MAX_FPS) {
  const samples: number[] = [];
  let interval = 0;
  let stride = 1;
  let prev = 0;
  let drawn = 0;
  return {
    /**
     * Takes the display frame stamped `ts` (milliseconds); `next` says whether it was asked for during the frame before,
     * so the time between them is one display frame. Says whether to draw at it.
     */
    due(ts: number, next: boolean): boolean {
      const gap = ts - prev;
      if (next && prev > 0 && gap > 0 && gap < 100) {
        samples.push(gap);
        if (samples.length >= 12) {
          samples.sort((a, b) => a - b);
          interval = samples[samples.length >> 1] as number;
          stride = frameStride(interval, fps);
          samples.length = 0;
        }
      }
      prev = ts;
      if (interval > 0 && drawn > 0 && ts - drawn < (stride - 0.5) * interval) return false;
      drawn = ts;
      return true;
    },
    /**
     * How many milliseconds after `now` to ask for the next frame: a quarter of a display frame after the one before the
     * frame to draw, so a timer a little late still lands on it; 0 while the beat is being measured or when drawing on
     * every display frame (e.g. a 60 Hz panel).
     */
    wait(now: number): number {
      if (interval === 0 || drawn === 0 || stride <= 1) return 0;
      return Math.max(0, drawn + (stride - 0.75) * interval - now);
    },
    /** Starts again after a pause: the next frame draws, and the display's beat is measured again. */
    reset() {
      samples.length = 0;
      interval = 0;
      stride = 1;
      prev = 0;
      drawn = 0;
    },
  };
}
