/**
 * Where everything sits on the Software page's stage (FlowsView.tsx), and the sums behind it. The page is one journey
 * from left to right above the ground: the AI models, then a lane for each piece of work, whose ring stands under
 * Writing, Checking or Joining, then what is out. Below the ground are the rooms of the machines the work runs on.
 */

import type {
  DeskFlowChange,
  DeskFlowCouncil,
  DeskFlowDone,
  DeskFlowElder,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
  DeskFlowShip,
  DeskFlowsView,
  DeskFlowThread,
  DeskFlowWeek,
  DeskFlowWho,
} from './types';
import { changesInOrder, onItsWay, problemCaught, sentBack } from './wayText';

/**
 * The stage the page is laid out in, in logical pixels: an exact 1:1 match to the box's 1280 × 800 8 × 5 screen
 * under its 56 px top bar and 20 px margins, scaled smoothly to any other widget box.
 */
export const FLOWS_STAGE = { width: 1240, height: 724 } as const;

export const MAKERS: readonly DeskFlowMakerId[] = ['claude', 'openai', 'gemini'];
/** The makers' marks (`@whombat/brand`). */
export const MAKER_MARK: Record<DeskFlowMakerId, string> = {
  claude: 'claude',
  openai: 'openai',
  gemini: 'gemini',
};
/** A maker's name where the view has no card for it (a seat's plaque). Their own names, in every language. */
export const MAKER_NAME: Record<DeskFlowMakerId, string> = {
  claude: 'Claude',
  openai: 'ChatGPT',
  gemini: 'Gemini',
};
export const MAKER_COLOUR: Record<DeskFlowMakerId, string> = {
  claude: 'var(--maker-claude)',
  openai: 'var(--maker-openai)',
  gemini: 'var(--maker-gemini)',
};

/* Where everything sits on the stage ------------------------------------------------------------------------------ */

export const LEFT = 8;
export const RIGHT = FLOWS_STAGE.width - 8;

/** The stops' names above the lanes. */
export const ZONE_Y = 96;
/** The room the lanes share. */
export const LANES = { y: 124, h: 392 } as const;
/** The most lanes: every thread the runtime sends, and one more piece of work. */
export const LANES_MAX = 7;

/** A model's ring, and where its streams leave it. */
export const MODEL_X = LEFT + 32;
export const PORT_X = 238;
export const X0 = PORT_X + 4;
/** A lane's own dot, and where the streams reach it. */
export const WRITE_X = 340;
export const XT = WRITE_X - 13;
/** A lane's words start here. */
export const WORDS_X = WRITE_X + 28;
/** Where a stop's name and its line begin. */
export const STOP_X = { write: WRITE_X - 12, check: 604, join: 842, out: 1012 } as const;
/** The rings under Checking and Joining move over this much as their parts pass. */
const CHECK_RING = { x: 642, w: 132 } as const;
const JOIN_RING = { x: 868, w: 38 } as const;
/** Where the work's lines leave their lanes for the release. */
const TURN_X = 932;
/** Where work of a project without releases of its own here ends: joined. */
export const END_X = 936;

/** What is out: Beta, the phone apps under it, and Production behind its gate. */
export const OUT_X = 1026;
export const OUT_Y = { beta: 178, android: 266, ios: 332, gate: 390, production: 446 } as const;
export const APP_X = OUT_X + 36;

/** The ground, and the rooms below it. */
export const GROUND_Y = 540;
export const ROOMS = { x: LEFT, y: 566, w: RIGHT - LEFT, h: 154, gap: 20 } as const;

/** The part of the stage the moving lines are drawn in. */
export const RIVER_BOX = { x: 224, y: 112, width: 872, height: 428 } as const;

/** Horizontal separation between stacked ports leaving a model or arriving at a lane. */
const PORT_STEP = 9;
const INLET_STEP = 7;

export const r1 = (n: number) => Math.round(n * 10) / 10;

/** The machines' rooms side by side, one or two. */
export function roomBox(index: number, count: number): { x: number; w: number } {
  const w = (ROOMS.w - ROOMS.gap * (count - 1)) / Math.max(1, count);
  return { x: ROOMS.x + index * (w + ROOMS.gap), w };
}

/** A deterministic phase in [0, 1) for a stream key so streams never pulse in lockstep. */
export function dashPhase(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** Normalized stream intensity in [0.15, 1] scaled logarithmically by tokens/s. */
export function streamIntensity(rate: number | undefined): number {
  if (rate === undefined) return 0.35;
  return Math.min(1, Math.max(0.15, Math.log10(1 + Math.max(0, rate)) / 2.9));
}

export interface Point {
  x: number;
  y: number;
}

/** A pure left-to-right cubic Bézier curve leaving the maker card level and arriving at the target card level. */
export function cubicPoints(x0: number, y0: number, x1: number, y1: number): [Point, Point, Point, Point] {
  const dx = (x1 - x0) * 0.54;
  return [
    { x: r1(x0), y: r1(y0) },
    { x: r1(x0 + dx), y: r1(y0) },
    { x: r1(x1 - dx), y: r1(y1) },
    { x: r1(x1), y: r1(y1) },
  ];
}

/** Evaluates a cubic Bézier curve at parameter t in [0, 1]. */
export function evalCubic(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

/* Council seats and the models' weeks ----------------------------------------------------------------------------- */

/** The seats in the order of their makers' lanes (Claude, ChatGPT, Gemini, then others), as the council sits. */
export function seatOrder(seats: readonly DeskFlowSeat[]): DeskFlowSeat[] {
  const rank = (who: DeskFlowWho) => (who === 'other' ? 3 : MAKERS.indexOf(who));
  return seats
    .map((seat, i) => ({ seat, i }))
    .sort((a, b) => rank(a.seat.who) - rank(b.seat.who) || a.i - b.i)
    .map((x) => x.seat);
}

/**
 * The elder in each maker's colours, as on the council card: Claude the weaver (orange), ChatGPT the tinker (green),
 * Gemini the scholar (blue).
 */
export const ELDER_OF: Record<DeskFlowMakerId, DeskFlowElder> = {
  openai: 'tinker',
  claude: 'weaver',
  gemini: 'scholar',
};

/** The share of a maker's output that goes to the coding agents: all of it where Fusebox doesn't say. */
export function codeRate(m: DeskFlowMaker | undefined): number | undefined {
  if (m?.rate === undefined) return undefined;
  if (!m.to) return m.rate;
  return m.to.filter((o) => o.to === 'code').reduce((sum, o) => sum + o.rate, 0);
}

/**
 * What is left of a maker's subscriptions this week together, so three untouched leave 300 %: the view's, else added up
 * from each one's use (a Whombat from before `week`), one at its limit counting for nothing.
 */
export function weekOf(m: DeskFlowMaker | undefined): DeskFlowWeek | undefined {
  if (m?.week) return m.week;
  const limits = m?.limits ?? [];
  if (limits.length === 0) return undefined;
  const left = limits.reduce(
    (sum, l) => sum + (l.tone === 'bad' ? 0 : 100 - Math.min(100, Math.max(0, l.pct))),
    0,
  );
  const of = limits.length;
  return { left, of, ...(left === 0 ? { tone: 'bad' } : left <= of * 20 ? { tone: 'warn' } : {}) };
}

/* Where the tokens flow ------------------------------------------------------------------------------------------- */

/** Where a flow goes: a thread's lane, a council's without a thread on the page, or one of the two sinks. */
export type FlowTo = `row:${string}` | `council:${string}` | 'whombat' | 'elsewhere';

/** One maker's tokens flowing into one place now, in tokens a second; no `rate` where nothing measures them. */
export interface Flow {
  who: DeskFlowMakerId;
  to: FlowTo;
  rate: number | undefined;
}

/** All active councils in the view, newest first (falls back to `v.council` on older runtimes). */
export function activeCouncilsOf(v: Pick<DeskFlowsView, 'council' | 'councils'>): DeskFlowCouncil[] {
  if (v.councils && v.councils.length > 0) return v.councils;
  return v.council ? [v.council] : [];
}

/**
 * Which thread row owns a sitting council: the runtime's explicit `council.thread`, else on an older runtime the sole
 * `council` thread or the unique one whose title matches the council's topic. Never links an unrelated thread when two
 * councils sit at once.
 */
export function councilLeadId(
  council: DeskFlowCouncil,
  threads: readonly DeskFlowThread[],
): string | undefined {
  if (council.thread) return council.thread;
  const leads = threads.filter((t) => t.state === 'council');
  if (leads.length === 1) return leads[0]?.id;
  const byTopic = leads.filter((t) => t.title === council.topic);
  return byTopic.length === 1 ? byTopic[0]?.id : undefined;
}

/** Whether a council's elders are all done, and whether they agree. */
export function councilStateOf(council: DeskFlowCouncil): {
  wrapping: boolean;
  allAgreed: boolean;
  tone: 'ok' | 'warn';
} {
  const wrapping =
    council.wrapping === true ||
    (council.seats.length > 0 && council.seats.every((s) => s.pose !== 'thinking' && s.pose !== 'waiting'));
  const allAgreed =
    wrapping &&
    council.seats.some((s) => s.pose === 'agrees') &&
    !council.seats.some((s) => s.pose === 'doubts');
  return { wrapping, allAgreed, tone: allAgreed ? 'ok' : 'warn' };
}

/** The lane a council's tokens flow into: its lead's, else one of its own. */
export function councilTo(council: DeskFlowCouncil, threads: readonly DeskFlowThread[]): FlowTo {
  const lead = councilLeadId(council, threads);
  return lead && threads.some((t) => t.id === lead)
    ? `row:${lead}`
    : `council:${council.thread ?? council.topic}`;
}

/**
 * Where the makers' tokens flow now: the runtime says it (`inflow` on the threads and the councils, and `sinks`). An
 * older runtime doesn't: each maker's coding tokens are shared over its threads at work and its thinking seats, and the
 * rest of its outlets go to *Whombat* and *Elsewhere*. Nothing flows where a maker sends no tokens.
 */
export function flowsOf(v: DeskFlowsView): Flow[] {
  const makers = new Map(v.makers.map((m) => [m.id, m]));
  const out = new Map<string, Flow>();
  const add = (who: DeskFlowWho, to: FlowTo, rate: number | undefined) => {
    if (who === 'other' || !makers.has(who)) return;
    if (rate !== undefined && rate <= 0) return;
    const key = `${who}|${to}`;
    const was = out.get(key);
    out.set(key, {
      who,
      to,
      rate: was && was.rate !== undefined && rate !== undefined ? was.rate + rate : (rate ?? was?.rate),
    });
  };
  const councils = activeCouncilsOf(v);
  if (v.sinks) {
    for (const t of v.threads) for (const i of t.inflow ?? []) add(i.from, `row:${t.id}`, i.rate);
    for (const c of councils) for (const i of c.inflow ?? []) add(i.from, councilTo(c, v.threads), i.rate);
    for (const i of v.sinks.whombat) add(i.from, 'whombat', i.rate);
    for (const i of v.sinks.elsewhere) add(i.from, 'elsewhere', i.rate);
    return [...out.values()];
  }
  const flowing = (who: DeskFlowMakerId) => {
    const code = codeRate(makers.get(who));
    return code === undefined || code >= 0.5;
  };
  const live: { who: DeskFlowMakerId; to: FlowTo }[] = [
    ...v.threads.flatMap((t) =>
      t.who !== 'other' && t.state !== 'waiting' && flowing(t.who)
        ? [{ who: t.who, to: `row:${t.id}` as const }]
        : [],
    ),
    ...councils.flatMap((c) =>
      c.seats.flatMap((s) =>
        s.who !== 'other' && s.pose === 'thinking' && flowing(s.who)
          ? [{ who: s.who, to: councilTo(c, v.threads) }]
          : [],
      ),
    ),
  ];
  for (const l of live) {
    const code = codeRate(makers.get(l.who));
    add(l.who, l.to, code === undefined ? undefined : code / live.filter((x) => x.who === l.who).length);
  }
  for (const who of MAKERS) {
    const fed = live.some((l) => l.who === who);
    for (const o of makers.get(who)?.to ?? [])
      if (o.rate >= 0.5 && (o.to !== 'code' || !fed))
        add(who, o.to === 'whombat' ? 'whombat' : 'elsewhere', o.rate);
  }
  return [...out.values()];
}

/* The lanes ------------------------------------------------------------------------------------------------------- */

/** Where a lane's work is: being written, at one of the two checks, or joined and in the release. */
export type LaneStop = 'write' | 'check' | 'join' | 'release';

/** One piece of work: a thread, a change no thread on the page works on, a council without one, Whombat, or one done. */
export interface Lane {
  /** The node its lines run to: `row:`, `change:`, `council:`, `whombat` or `done:`. */
  key: string;
  y: number;
  stop: LaneStop;
  /** Where the ring stands, under Checking or Joining. */
  ringX?: number | undefined;
  who?: DeskFlowWho | undefined;
  thread?: DeskFlowThread | undefined;
  change?: DeskFlowChange | undefined;
  council?: DeskFlowCouncil | undefined;
  done?: DeskFlowDone | undefined;
}

/** A change that was sent back is with its thread: its lane is written on again. */
function stopOf(c: DeskFlowChange | undefined): LaneStop {
  if (!c || c.stop === 'out' || sentBack(c)) return 'write';
  if (c.stop === 'release') return c.ships === false ? 'write' : 'release';
  return c.stop;
}

function ringOf(c: DeskFlowChange | undefined, stop: LaneStop): number | undefined {
  if (!c || (stop !== 'check' && stop !== 'join')) return undefined;
  const at = stop === 'check' ? CHECK_RING : JOIN_RING;
  const part = c.state === 'passed' ? 1 : c.of && c.done !== undefined ? c.done / c.of : 0;
  return r1(at.x + at.w * Math.max(0, Math.min(1, part)));
}

/** Where a problem was caught: the gate its line comes back from. */
export const gateX = (c: DeskFlowChange) => (c.stop === 'join' ? JOIN_RING.x : CHECK_RING.x + 48);

const lanePitch = (n: number) => Math.max(56, Math.min(62, LANES.h / Math.max(1, n)));

/**
 * The page's lanes, top to bottom: the threads next to their own model, so the streams hardly cross, each keeping its
 * place while it works; under them the changes no thread here works on and Whombat's own work, while there is room.
 * With nothing at work, what was finished today. `more` counts what found no room.
 */
export function lanesOf(v: DeskFlowsView, flows: readonly Flow[]): { lanes: Lane[]; more: number } {
  const changes = changesInOrder(v.ship?.changes ?? []).filter(onItsWay);
  const taken = new Set<string>();
  const councils = activeCouncilsOf(v);
  const councilBy = new Map(councils.map((c) => [councilTo(c, v.threads) as string, c]));
  const make = (lane: Omit<Lane, 'y' | 'stop' | 'ringX'>): Lane => {
    const stop = stopOf(lane.change);
    return { ...lane, y: 0, stop, ringX: ringOf(lane.change, stop) };
  };

  const rank = (who: DeskFlowWho) => (who === 'other' ? MAKERS.length : MAKERS.indexOf(who));
  const lanes: Lane[] = v.threads
    .map((t, i) => ({ t, i }))
    .sort((a, b) => rank(a.t.who) - rank(b.t.who) || a.i - b.i)
    .map(({ t }) => {
      // One being fixed first: it is what this thread is busy with.
      const mine = changes.filter((c) => c.thread === t.id);
      const change =
        mine.find(sentBack) ??
        mine.find((c) => c.stop !== 'release' && c.state === 'running') ??
        mine.find((c) => c.stop !== 'release') ??
        mine[0];
      if (change) taken.add(change.id);
      return make({
        key: `row:${t.id}`,
        who: t.who,
        thread: t,
        change,
        council: councilBy.get(`row:${t.id}`),
      });
    });

  const own: Lane[] = [];
  for (const [key, council] of councilBy) if (key.startsWith('council:')) own.push(make({ key, council }));
  const left = changes.filter((c) => !taken.has(c.id) && c.stop !== 'release');
  const changeLane = (c: DeskFlowChange) => make({ key: `change:${c.id}`, change: c });
  own.push(...left.filter(sentBack).map(changeLane));
  if (v.whombat?.active || flows.some((x) => x.to === 'whombat')) own.push(make({ key: 'whombat' }));
  own.push(...left.filter((c) => !sentBack(c)).map(changeLane));

  const room = Math.max(0, LANES_MAX - lanes.length);
  lanes.push(...own.slice(0, room));
  const more = Math.max(0, own.length - room);

  // Nothing at work: what was finished today keeps the page company, never crowding who waits for an answer.
  if (!v.threads.some((t) => t.state !== 'waiting') && !v.more) {
    const free = Math.max(0, 6 - lanes.length);
    for (const [i, done] of (v.doneList ?? []).slice(0, free).entries())
      lanes.push(make({ key: `done:${i}`, who: done.who, done }));
  }

  const pitch = lanePitch(lanes.length);
  lanes.forEach((lane, i) => {
    lane.y = r1(LANES.y + pitch * (i + 0.5));
  });
  return { lanes, more };
}

/** The smallest room between two models' centres. */
const MODEL_GAP = 88;

/**
 * Each model's height on the left: next to the middle of the lanes it feeds, else in its own third, always in the
 * makers' order and never over each other.
 */
export function modelsY(
  lanes: readonly Lane[],
  flows: readonly Flow[],
): Readonly<Record<DeskFlowMakerId, number>> {
  const top = LANES.y + 36;
  const bottom = LANES.y + LANES.h - 40;
  const yOf = new Map(lanes.map((l) => [l.key, l.y]));
  const want = MAKERS.map((who, i) => {
    const fed = flows.flatMap((x) => (x.who === who ? (yOf.get(x.to) ?? []) : []));
    const own = fed.length ? fed : lanes.flatMap((l) => (l.who === who && !l.done ? l.y : []));
    if (own.length) return own.reduce((a, b) => a + b, 0) / own.length;
    return LANES.y + (LANES.h * (i + 0.5)) / MAKERS.length;
  });
  const y = [...want];
  for (let i = 0; i < y.length; i++) y[i] = Math.max(y[i] ?? 0, i === 0 ? top : (y[i - 1] ?? 0) + MODEL_GAP);
  for (let i = y.length - 1; i >= 0; i--)
    y[i] = Math.min(y[i] ?? 0, i === y.length - 1 ? bottom : (y[i + 1] ?? 0) - MODEL_GAP);
  return { claude: r1(y[0] ?? top), openai: r1(y[1] ?? top), gemini: r1(y[2] ?? top) };
}

/* The moving lines ------------------------------------------------------------------------------------------------ */

export type StreamColour = DeskFlowMakerId | 'ok' | 'warn';
export type StreamKind = 'tokens' | 'work' | 'fix' | 'wait' | 'release' | 'app' | 'root';

/** One moving line, in one colour: a maker's tokens, or how the work is getting on. Its motion shows which way it goes. */
export interface Stream {
  key: string;
  kind: StreamKind;
  colour: StreamColour;
  /** The nodes it runs from and to, for tracing a tapped one. */
  from: string;
  to: string;
  rate?: number | undefined;
  intensity: number;
  phase: number;
  /** Path lengths travelled per second. */
  speed: number;
  comets: 1 | 2;
  /** Sparks at most; by the intensity without it. */
  sparks?: number | undefined;
  /** A long straight line: its comets keep their size. */
  long?: boolean | undefined;
  /** A light where it arrives. */
  flare: boolean;
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  d: string;
}

/** A line that doesn't move: the way ahead, or the root from a check to the machine it runs on. */
export interface Guide {
  key: string;
  kind: 'ahead' | 'root';
  node: string;
  d: string;
}

type Curve = readonly [Point, Point, Point, Point];
const pathOf = ([p0, p1, p2, p3]: Curve) =>
  `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`;
const at = (x: number, y: number): Point => ({ x: r1(x), y: r1(y) });
const straight = (x0: number, y0: number, x1: number, y1: number): Curve => [
  at(x0, y0),
  at(x0 + (x1 - x0) / 3, y0 + (y1 - y0) / 3),
  at(x0 + ((x1 - x0) * 2) / 3, y0 + ((y1 - y0) * 2) / 3),
  at(x1, y1),
];
const streamOf = (curve: Curve, s: Omit<Stream, 'phase' | 'p0' | 'p1' | 'p2' | 'p3' | 'd'>): Stream => ({
  ...s,
  phase: dashPhase(s.key),
  p0: curve[0],
  p1: curve[1],
  p2: curve[2],
  p3: curve[3],
  d: pathOf(curve),
});

/** A stream's comets run this share of the path a second: faster with more tokens. */
export const streamSpeed = (level: number) => 0.36 + level * 0.32;
/** Above this many tokens a second a stream runs a second comet. */
const SECOND_COMET_RATE = 220;

/**
 * The makers' tokens as left-to-right curves into the lanes they flow into. The ports a model's streams leave by are
 * sorted by where they go, and those they arrive at by where they come from, so they cross as little as they can.
 */
export function tokenStreamsOf(
  flows: readonly Flow[],
  models: Readonly<Record<DeskFlowMakerId, number>>,
  lanes: readonly Lane[],
): Stream[] {
  const yOf = new Map(lanes.map((l) => [l.key, l.y]));
  const items = flows.flatMap((flow) => {
    const y = yOf.get(flow.to);
    return y === undefined ? [] : [{ flow, y, y0: models[flow.who], from: 0, into: 0 }];
  });
  type Item = (typeof items)[number];
  const stack = (
    groupBy: (i: Item) => string,
    sortBy: (i: Item) => number,
    middle: (i: Item) => number,
    step: number,
    set: 'from' | 'into',
  ) => {
    const groups = new Map<string, Item[]>();
    for (const item of [...items].sort((a, b) => sortBy(a) - sortBy(b)))
      groups.set(groupBy(item), [...(groups.get(groupBy(item)) ?? []), item]);
    for (const group of groups.values())
      group.forEach((item, i) => {
        item[set] = middle(item) + (i - (group.length - 1) / 2) * step;
      });
  };
  stack(
    (i) => i.flow.who,
    (i) => i.y,
    (i) => i.y0,
    PORT_STEP,
    'from',
  );
  stack(
    (i) => i.flow.to,
    (i) => i.y0,
    (i) => i.y,
    INLET_STEP,
    'into',
  );
  return items.map(({ flow, from, into }) => {
    const intensity = streamIntensity(flow.rate);
    return streamOf(cubicPoints(X0, from, XT, into), {
      key: `${flow.who}|${flow.to}`,
      kind: 'tokens',
      colour: flow.who,
      from: `maker:${flow.who}`,
      to: flow.to,
      rate: flow.rate,
      intensity,
      speed: streamSpeed(intensity),
      comets: (flow.rate ?? 40) > SECOND_COMET_RATE ? 2 : 1,
      flare: true,
    });
  });
}

/** How tall a model's port is for the streams leaving it. */
export const portHeight = (streams: number) => 14 + Math.max(0, streams - 1) * PORT_STEP;

/**
 * The work's own lines: green from a lane's dot to its ring and on into the release, amber back from the gate that
 * caught a problem, the drops from Beta to the phone apps being built, the way still ahead, and a root from each check
 * down to the machine it runs on.
 */
export function workLinesOf(
  lanes: readonly Lane[],
  ship: DeskFlowShip | undefined,
  machines: readonly { name: string }[],
): { streams: Stream[]; guides: Guide[] } {
  const streams: Stream[] = [];
  const guides: Guide[] = [];
  const beta = { x: OUT_X - 20, y: OUT_Y.beta };
  const releasing = ship?.release.candidate?.state === 'running';

  for (const lane of lanes) {
    const c = lane.change;
    if (!c) continue;
    const { key, y } = lane;
    const into = (x0: number): Curve => [
      at(x0, y),
      at(x0 + (beta.x - x0) * 0.5, y),
      at(x0 + (beta.x - x0) * 0.4, beta.y),
      at(beta.x, beta.y),
    ];

    // Sent back while it is still being worked on: nothing runs back, the work just goes on.
    if (sentBack(c) && !problemCaught(c)) continue;
    if (problemCaught(c)) {
      streams.push(
        streamOf(straight(gateX(c) - 8, y, WRITE_X + 14, y), {
          key: `fix|${key}`,
          kind: 'fix',
          colour: 'warn',
          from: `change:${c.id}`,
          to: key,
          intensity: 0.68,
          speed: 0.34,
          comets: 2,
          long: true,
          flare: true,
        }),
      );
      continue;
    }

    if (lane.stop === 'release') {
      const speed = releasing ? 0.38 : 0.16;
      streams.push(
        streamOf(straight(WRITE_X + 14, y, TURN_X, y), {
          key: `out|${key}`,
          kind: 'work',
          colour: 'ok',
          from: key,
          to: `change:${c.id}`,
          intensity: releasing ? 0.72 : 0.3,
          speed,
          comets: releasing ? 2 : 1,
          long: true,
          flare: false,
        }),
        streamOf(into(TURN_X), {
          key: `in|${key}`,
          kind: 'release',
          colour: 'ok',
          from: `change:${c.id}`,
          to: 'beta',
          intensity: releasing ? 0.72 : 0.3,
          speed: releasing ? 0.7 : 0.3,
          comets: 1,
          sparks: 4,
          flare: releasing,
        }),
      );
      continue;
    }

    const ring = lane.ringX;
    if (ring === undefined) continue;
    const moving = c.state === 'running';
    streams.push(
      streamOf(straight(WRITE_X + 14, y, ring - 17, y), {
        key: `work|${key}`,
        kind: moving ? 'work' : 'wait',
        colour: c.state === 'waiting' ? 'warn' : 'ok',
        from: key,
        to: `change:${c.id}`,
        intensity: moving ? (lane.stop === 'join' ? 0.82 : 0.72) : 0.3,
        speed: moving ? 0.37 : 0.14,
        comets: moving ? 2 : 1,
        sparks: moving ? undefined : 2,
        long: true,
        flare: moving,
      }),
    );
    guides.push({
      key: `ahead|${key}`,
      kind: 'ahead',
      node: key,
      d:
        c.ships === false
          ? `M ${ring + 20} ${y} L ${Math.max(ring + 24, END_X - 7)} ${y}`
          : `M ${ring + 20} ${y} L ${TURN_X} ${y} ${pathOf(into(TURN_X)).replace(/^M [\d.]+ [\d.]+ /, '')}`,
    });

    const room = moving && c.where ? machines.findIndex((m) => m.name === c.where) : -1;
    if (room >= 0) {
      const box = roomBox(room, machines.length);
      const x = Math.max(box.x + 70, Math.min(box.x + box.w - 70, ring));
      const turn = GROUND_Y - 12;
      streams.push(
        streamOf(straight(ring, y + 18, ring, turn), {
          key: `root|${key}`,
          kind: 'root',
          colour: 'ok',
          from: `change:${c.id}`,
          to: `machine:${room}`,
          intensity: 0.15,
          speed: 0.22,
          comets: 1,
          sparks: 0,
          flare: false,
        }),
      );
      guides.push({
        key: `root|${key}`,
        kind: 'root',
        node: key,
        d: `M ${ring} ${turn} C ${ring} ${turn + 28} ${r1(x)} ${turn + 10} ${r1(x)} ${ROOMS.y + 2}`,
      });
    }
  }

  for (const platform of ['android', 'ios'] as const) {
    if (ship?.apps.find((a) => a.platform === platform)?.job.state !== 'running') continue;
    const y = OUT_Y[platform];
    streams.push(
      streamOf([at(OUT_X, OUT_Y.beta + 20), at(OUT_X, y - 6), at(OUT_X, y), at(APP_X, y)], {
        key: `app|${platform}`,
        kind: 'app',
        colour: 'ok',
        from: 'beta',
        to: `app:${platform}`,
        intensity: 0.48,
        speed: 0.5,
        comets: 1,
        sparks: 5,
        flare: true,
      }),
    );
  }
  return { streams, guides };
}

/**
 * End-to-end directional chain for interactive tap tracing: returns the tapped node plus every upstream ancestor and
 * every downstream descendant along the directed `[from, to]` edges, without bleeding across sibling branches.
 */
export function spotlightNodes(start: string, edges: readonly (readonly [string, string])[]): Set<string> {
  const result = new Set<string>([start]);
  const walk = (dir: 'up' | 'down') => {
    const queue = [start];
    const seen = new Set<string>([start]);
    while (queue.length > 0) {
      const cur = queue.shift() as string;
      for (const [from, to] of edges) {
        const next = dir === 'up' ? (to === cur ? from : undefined) : from === cur ? to : undefined;
        if (!next || seen.has(next)) continue;
        seen.add(next);
        result.add(next);
        queue.push(next);
      }
    }
  };
  walk('up');
  walk('down');
  return result;
}
