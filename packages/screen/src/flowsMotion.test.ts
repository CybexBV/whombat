import { describe, expect, it } from 'vitest';
import {
  cubicPoints,
  type FlowStream,
  streamIntensity,
  streamsOf,
  WAY_X0,
  WAY_XT,
  type WayStream,
} from './flowsLayout';
import {
  advanceMotion,
  advanceWayMotion,
  cometAt,
  FADE_SECONDS,
  framePacer,
  frameStride,
  type Shown,
  SPARKS,
  sparkAt,
  streamSpeed,
  syncMotion,
  syncWayMotion,
  type WayShown,
  wayCometAt,
} from './flowsMotion';

/** One Claude stream into thread `t1` at `rate` tokens a second, its card's middle at `y`. */
function stream(rate: number, y = 200): FlowStream {
  const [s] = streamsOf(
    [{ who: 'claude', to: 'row:t1', rate }],
    () => 150,
    () => ({ at: 'row:t1', kind: 'thread', y }),
  );
  if (!s) throw new Error('no stream');
  return s;
}

/** Runs the river for `seconds` at 60 frames a second. */
function run(shown: Map<string, Shown>, seconds: number) {
  let settled = false;
  for (let i = 0; i < Math.round(seconds * 60); i++) settled = advanceMotion(shown, 1 / 60).settled;
  return settled;
}

const only = (shown: Map<string, Shown>) => {
  const [e] = shown.values();
  if (!e) throw new Error('no stream shown');
  return e;
};

describe('the Software page’s flow river in motion', () => {
  it('keeps every comet and spark in place when a new view changes the tokens a second', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(120)], true);
    run(shown, 600);
    const e = only(shown);
    const comet = cometAt(e, 0);
    const sparks = Array.from({ length: SPARKS }, (_, k) => sparkAt(e, k));

    expect(syncMotion(shown, [stream(150)], false)).toBe(true);
    expect(cometAt(e, 0)).toBe(comet);
    expect(Array.from({ length: SPARKS }, (_, k) => sparkAt(e, k))).toEqual(sparks);

    // The next frame moves the comet by no more than its fastest speed allows.
    advanceMotion(shown, 1 / 60);
    const moved = (cometAt(e, 0) - comet + 1) % 1;
    expect(moved).toBeLessThanOrEqual(streamSpeed(streamIntensity(150)) / 60 + 1e-9);
    expect(moved).toBeGreaterThan(0);
  });

  it('eases a stream’s size to its new tokens and settles', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(10)], true);
    expect(run(shown, 1)).toBe(true);
    syncMotion(shown, [stream(500)], false);
    const e = only(shown);
    expect(advanceMotion(shown, 1 / 60).settled).toBe(false);
    expect(e.level).toBeGreaterThan(streamIntensity(10));
    expect(e.level).toBeLessThan(streamIntensity(500));
    expect(run(shown, 3)).toBe(true);
    expect(e.level).toBe(streamIntensity(500));
  });

  it('brings sparks and a second comet in and out by fading, never by moving the others', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(5)], true);
    run(shown, 2);
    const e = only(shown);
    const out = () => e.sparks.filter((s) => s > 0).length;
    const before = out();
    expect(e.second).toBe(0);

    syncMotion(shown, [stream(800)], false);
    const first = sparkAt(e, 0);
    advanceMotion(shown, 0);
    expect(sparkAt(e, 0)).toBe(first);
    run(shown, FADE_SECONDS + 0.1);
    expect(out()).toBeGreaterThan(before);
    expect(e.second).toBe(1);
  });

  it('glides a path to where its card moved', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(100, 200)], true);
    const e = only(shown);
    const from = e.pts[3].y;
    syncMotion(shown, [stream(100, 240)], false);
    advanceMotion(shown, 1 / 60);
    expect(e.pts[3].y).toBeGreaterThan(from);
    expect(e.pts[3].y).toBeLessThan(from + 40);
    expect(run(shown, 1)).toBe(true);
    expect(e.pts[3].y).toBe(from + 40);
  });

  it('fades a stream that stops, then lets it go', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(100)], true);
    expect(syncMotion(shown, [], false)).toBe(true);
    expect(shown.size).toBe(1);
    run(shown, FADE_SECONDS + 0.1);
    expect(shown.size).toBe(0);
  });

  it('opens with its streams there at once and fades later ones in', () => {
    const shown = new Map<string, Shown>();
    syncMotion(shown, [stream(100)], true);
    expect(only(shown).alpha).toBe(1);
    const other = { ...stream(100), key: 'openai|row:t1', who: 'openai' as const };
    syncMotion(shown, [stream(100), other], false);
    expect(shown.get(other.key)?.alpha).toBe(0);
  });
});

describe('the flow river’s frames', () => {
  it('draws as near 60 a second as whole display frames allow', () => {
    expect(frameStride(1000 / 180)).toBe(3);
    expect(frameStride(1000 / 144)).toBe(2);
    expect(frameStride(1000 / 120)).toBe(2);
    expect(frameStride(1000 / 60)).toBe(1);
    expect(frameStride(0)).toBe(1);
    expect(frameStride(Number.NaN)).toBe(1);
  });

  it('draws every third frame of a 180 Hz display and sleeps between them', () => {
    // A display at 180 Hz: a frame asked for at `t` comes at its next beat after `t`.
    const beat = 1000 / 180;
    const pacer = framePacer();
    const drawn: number[] = [];
    let frames = 0;
    let ts = beat;
    let next = true;
    while (ts < 2000) {
      frames += 1;
      if (pacer.due(ts, next)) drawn.push(ts);
      const wait = pacer.wait(ts + 0.5);
      next = wait < 1;
      ts = (Math.floor((ts + 0.5 + wait) / beat) + 1) * beat;
    }
    const late = drawn.filter((t) => t > 200);
    for (let j = 1; j < late.length; j++)
      expect((late[j] as number) - (late[j - 1] as number)).toBeCloseTo(3 * beat, 6);
    expect(late.length).toBeGreaterThan(100);
    expect(frames).toBeLessThan(drawn.length * 1.2);

    pacer.reset();
    expect(pacer.due(10_000, true)).toBe(true);
    expect(pacer.wait(10_000)).toBe(0);
  });

  it('uses requestAnimationFrame directly without timer wakeups on a 60 Hz display', () => {
    const beat = 1000 / 60;
    const pacer = framePacer();
    for (let i = 1; i <= 20; i++) {
      const ts = i * beat;
      expect(pacer.due(ts, true)).toBe(true);
      expect(pacer.wait(ts + 0.5)).toBe(0);
    }
  });
});

describe('the right-hand delivery river in motion', () => {
  function wayStream(opts: { key?: string; comets?: 1 | 2; y1?: number; speed?: number } = {}): WayStream {
    const [p0, p1, p2, p3] = cubicPoints(WAY_X0, 120, WAY_XT, opts.y1 ?? 160);
    return {
      key: opts.key ?? 'join|row:t1|change:c1',
      kind: opts.comets === 2 ? 'join' : 'check',
      tone: 'ok',
      nodes: ['row:t1', 'change:c1'],
      intensity: 0.78,
      phase: 0.25,
      comets: opts.comets ?? 1,
      speed: opts.speed ?? 0.48,
      p0,
      p1,
      p2,
      p3,
      d: `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`,
    };
  }

  function runWay(shown: Map<string, WayShown>, seconds: number) {
    let settled = false;
    for (let i = 0; i < Math.round(seconds * 60); i++) settled = advanceWayMotion(shown, 1 / 60).settled;
    return settled;
  }

  it('keeps comets steady across refreshes, glides when rows move, and fades in a second comet', () => {
    const shown = new Map<string, WayShown>();
    syncWayMotion(shown, [wayStream({ comets: 1, y1: 160 })], true);
    runWay(shown, 4);
    const e = [...shown.values()][0];
    if (!e) throw new Error('expected way stream');
    const before = wayCometAt(e, 0);
    const y0 = e.pts[3].y;

    expect(syncWayMotion(shown, [wayStream({ comets: 2, y1: 213 })], false)).toBe(true);
    expect(wayCometAt(e, 0)).toBe(before);
    advanceWayMotion(shown, 1 / 60);
    expect(e.pts[3].y).toBeGreaterThan(y0);
    expect(e.pts[3].y).toBeLessThan(y0 + 53);

    expect(runWay(shown, 1.5)).toBe(true);
    expect(e.pts[3].y).toBe(y0 + 53);
    expect(e.second).toBe(1);

    syncWayMotion(shown, [], false);
    runWay(shown, FADE_SECONDS + 0.1);
    expect(shown.size).toBe(0);
  });
});
