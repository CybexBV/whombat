/**
 * One-off transition moments for the Software page's “On its way” column (`FlowsCanvas.tsx` & `FlowsWay.tsx`).
 * Compares two consecutive views (`diffWayMoments`) so real events — a check part passing, a stop passing, an amber
 * fix turning green, a joined change dropping into the next release, a release landing in Beta, a phone app going out,
 * or today's safety-net counts ticking up — play once cleanly with zero extra backend data and zero persistent blink.
 */
import type { DeskFlowChange, DeskFlowMakerId, DeskFlowsView, DeskFlowThread } from './types';

export type WayBeadTone = DeskFlowMakerId | 'brand';

export type WayMoment =
  /** A check part ticked up on a change (`part` is the 0-based part that just passed, out of `of`). */
  | { kind: 'part'; id: string; part: number; of: number }
  /** A change advanced past a stop (`0` = Check, `1` = Join, `2` = Release). */
  | { kind: 'pass'; id: string; stop: 0 | 1 | 2 }
  /** A change recovered from `fixing` back to `running` (or `passed`). */
  | { kind: 'turn'; id: string }
  /** A joined change entered the Release stop and drops as a bead into Next Whombat release. */
  | { kind: 'drop'; id: string; who: WayBeadTone }
  /** A candidate finished and reached Beta, flying its cargo beads down into the Beta dot. */
  | { kind: 'beta'; beads: readonly WayBeadTone[] }
  /** Android or iPhone finished building and went out. */
  | { kind: 'app'; platform: 'android' | 'ios' }
  /** One of today's four safety-net numbers ticked up (`0` checked, `1` caught, `2` joined, `3` released). */
  | { kind: 'count'; which: 0 | 1 | 2 | 3 };

/** One active canvas moment tracked by elapsed age in seconds (independent of wall clock). */
export interface LiveMoment {
  moment: Exclude<WayMoment, { kind: 'count' }>;
  age: number;
  duration: number;
}

const STOP_AT: Record<DeskFlowChange['stop'], number> = { check: 0, join: 1, release: 2, out: 3 };

/** Looks up the maker colour of a change from its thread (falling back to `'brand'` when its thread closed). */
export function changeBeadTone(
  c: Pick<DeskFlowChange, 'thread'>,
  threads: readonly Pick<DeskFlowThread, 'id' | 'who'>[],
): WayBeadTone {
  if (!c.thread) return 'brand';
  const t = threads.find((x) => x.id === c.thread);
  if (!t || t.who === 'other') return 'brand';
  return t.who;
}

/** How long a canvas moment plays before it is removed (so idle canvases pause again right away). */
export function momentDuration(m: Exclude<WayMoment, { kind: 'count' }>): number {
  switch (m.kind) {
    case 'part':
      return 0.85;
    case 'pass':
      return 1.5;
    case 'turn':
      return 1.25;
    case 'drop':
      return 2.3;
    case 'beta':
      return 2.6;
    case 'app':
      return 1.65;
  }
}

/**
 * Diffs two consecutive views of the Software page and returns every one-off moment that just happened.
 * Returns nothing on the first view (`prev === null`) or when the feed has no `changes`.
 */
export function diffWayMoments(prev: DeskFlowsView | null, next: DeskFlowsView): WayMoment[] {
  const prevShip = prev?.ship;
  const nextShip = next.ship;
  const prevList = prevShip?.changes;
  const nextList = nextShip?.changes;
  if (!prevShip || !nextShip || !prevList || !nextList) return [];
  const out: WayMoment[] = [];
  const prevChanges = new Map(prevList.map((c) => [c.id, c]));
  const prevThreads = prev.threads;
  const allThreads = [...next.threads, ...prevThreads];

  // 1. Per-change transitions: part passed, stop passed, fix turned green, or joined into Release.
  for (const cur of nextList) {
    const was = prevChanges.get(cur.id);
    if (!was) continue;
    const prevStop = STOP_AT[was.stop];
    const nextStop = STOP_AT[cur.stop];

    if (was.state === 'fixing' && (cur.state === 'running' || cur.state === 'passed')) {
      out.push({ kind: 'turn', id: cur.id });
    }

    if (nextStop > prevStop) {
      const passedStop = Math.min(2, prevStop) as 0 | 1 | 2;
      if (was.stop === 'check' && was.of && was.of >= 2) {
        out.push({ kind: 'part', id: cur.id, part: was.of - 1, of: was.of });
      }
      out.push({ kind: 'pass', id: cur.id, stop: passedStop });
      if (cur.stop === 'release' && cur.ships !== false) {
        out.push({
          kind: 'drop',
          id: cur.id,
          who: changeBeadTone(cur, allThreads),
        });
      }
    } else if (
      nextStop === prevStop &&
      cur.stop === 'check' &&
      cur.state !== 'fixing' &&
      cur.of &&
      cur.of >= 2 &&
      (cur.done ?? 0) > (was.done ?? 0)
    ) {
      out.push({
        kind: 'part',
        id: cur.id,
        part: Math.min(cur.of - 1, Math.max(0, (cur.done ?? 1) - 1)),
        of: cur.of,
      });
    }
  }

  // 2. Release landed in Beta.
  const prevBeta = prevShip.release.beta?.version;
  const nextBeta = nextShip.release.beta?.version;
  const betaChanged = !!prevBeta && !!nextBeta && nextBeta !== prevBeta;
  const candFinished =
    prevShip.release.candidate?.state === 'running' && nextShip.release.candidate?.state === 'passed';
  if (betaChanged || candFinished) {
    const carried = prevList
      .filter((c) => c.stop === 'release' && c.ships !== false)
      .slice(0, 4)
      .map((c) => changeBeadTone(c, prevThreads));
    out.push({ kind: 'beta', beads: carried.length ? carried : ['brand'] });
  }

  // 3. Phone apps went out.
  for (const platform of ['android', 'ios'] as const) {
    const was = prevShip.apps.find((a) => a.platform === platform)?.job.state;
    const cur = nextShip.apps.find((a) => a.platform === platform)?.job.state;
    if ((was === 'running' || was === 'queued') && cur === 'passed') {
      out.push({ kind: 'app', platform });
    }
  }

  // 4. Today's safety-net counts ticked up.
  if (prevShip.today && nextShip.today) {
    const pairs: [0 | 1 | 2 | 3, number, number][] = [
      [0, prevShip.today.checked, nextShip.today.checked],
      [1, prevShip.today.caught, nextShip.today.caught],
      [2, prevShip.today.joined, nextShip.today.joined],
      [3, prevShip.today.released, nextShip.today.released],
    ];
    for (const [which, before, after] of pairs) {
      if (after > before) out.push({ kind: 'count', which });
    }
  }

  return out;
}

/** Advances every live canvas moment by `dt` seconds and drops those that finished. */
export function advanceMoments(live: LiveMoment[], dt: number): boolean {
  for (let i = live.length - 1; i >= 0; i--) {
    const item = live[i];
    if (!item) continue;
    item.age += dt;
    if (item.age >= item.duration) live.splice(i, 1);
  }
  return live.length > 0;
}

/** Smoothly eases a progress bar's percentage toward `target`; resets immediately on a new run (large drop). */
export function easeProgress(cur: number | undefined, target: number, dt: number, rate = 2.4): number {
  if (cur === undefined || target < cur - 20) return target;
  const next = cur + (target - cur) * (1 - Math.exp(-rate * dt));
  return Math.abs(target - next) < 0.1 ? target : next;
}
