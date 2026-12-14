/**
 * The Software screen shares one set of coordinates between the cards, the static paths and both live canvases.
 * Only a link in the build feed can put a thread and its change on the same path. Each column answers one question:
 * who thinks and where (the models, and the machines under them), who works (the threads, and the council under them)
 * and where the work is (one track from Check to the phones, the whole height). Every stream runs left to right.
 */

import type {
  DeskElderPose,
  DeskFlowChange,
  DeskFlowCouncil,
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

/**
 * The stage the page is laid out in, in logical pixels: an exact 1:1 match to the box's 1280 × 800 8 × 5 screen
 * under its 56 px top bar and 20 px margins, scaled smoothly to any other widget box.
 */
export const FLOWS_STAGE = { width: 1240, height: 724 } as const;

/* Where everything sits on the stage ------------------------------------------------------------------------------ */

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

/** Breathing room on every edge so glowing borders and shadows are never clipped at the widget boundary. */
export const LEFT = 4;
export const RIGHT = FLOWS_STAGE.width - 4;
export const STAGE_W = RIGHT - LEFT;

export const NOW_Y = 2;
export const NOW_H = 72;
export const LABEL_Y = 84;
export const UPPER_Y = 106;
/** The height of the models and the threads; the machines and the council sit under them. */
export const MAIN_H = 386;
/** The track to the phones has the whole height, from under its label to the bottom. */
export const FULL_H = FLOWS_STAGE.height - 4 - UPPER_Y;
/** The older builds feed's Testing & Building column fills the same height. */
export const UPPER_H = FULL_H;
export const MAKER_W = 244;
const MAKER_GAP = 11;
export const MAKER_H = (MAIN_H - MAKER_GAP * 2) / 3;

const RIVER_W = 60;
export const CODE_X = LEFT + MAKER_W + RIVER_W;
export const CODE_W = 462;
const WAY_GAP = 50;
export const SHIP_X = CODE_X + CODE_W + WAY_GAP;
export const SHIP_W = RIGHT - SHIP_X;

const GAP = 12;
/** The band under the models and the threads: the machines in the models' column, the council in the threads'. */
export const BAND_Y = UPPER_Y + MAIN_H + GAP;
export const BAND_H = FLOWS_STAGE.height - 4 - BAND_Y;
export const MACHINES_X = LEFT;
export const MACHINES_W = MAKER_W;

export interface RowSlot {
  y: number;
  h: number;
}

export interface StageRect extends RowSlot {
  x: number;
  w: number;
}

/* One track from Check to the phones ------------------------------------------------------------------------------ */

/** The track runs down the card's left side; the changes, the release and where it went out sit to its right. */
export const RAIL_X = SHIP_X + 24;
export const PILL_X = SHIP_X + 44;
export const PILL_W = RIGHT - 14 - PILL_X;
const STOP_H = 20;
const PILL_GAP = 6;
const CARD_PAD = 12;
const SECTION_GAP = 8;
const RELEASE_H = 60;
/** Beta and Production on a line each, then the two apps. */
const OUT_H = 68;
/** Taller pills read better; more changes make them shorter before any is left out. */
const PILL_HEIGHTS = [44, 38, 32] as const;
const MAX_PILLS = 8;
/** What went out today, in the room the pills leave above the release: a heading and a short line each. */
const RECENT_HEAD = 20;
export const RECENT_ROW = 22;
const RECENT_GAP = 12;
const MAX_RECENT = 5;

export type JourneyStop = 'check' | 'join' | 'release' | 'out';
export const JOURNEY_STOPS: readonly JourneyStop[] = ['check', 'join', 'release', 'out'];

/** A change at Check or Join, on its own pill beside the stop. */
export interface PillSlot extends RowSlot {
  change: DeskFlowChange;
}

export interface Journey {
  /** Each stop's heading: its top, and the dot's centre on the track. */
  heads: Record<JourneyStop, number>;
  stops: Record<JourneyStop, number>;
  pills: PillSlot[];
  /** Nothing on its way: a quiet line under Check. */
  quiet?: RowSlot | undefined;
  /** What went out today: its heading's top, and how many of its lines fit. */
  recent?: { y: number; rows: number } | undefined;
  release: StageRect;
  releaseBar: StageRect;
  out: StageRect;
  betaDot: Point;
  apps: Record<'android' | 'ios', { box: StageRect; bar: StageRect }>;
  /** Changes on their way that found no place on the card. */
  more: number;
}

/** At one stop, a change being fixed first: it is what someone may want to see. */
const STATE_RANK: Record<DeskFlowChange['state'], number> = { fixing: 0, running: 1, waiting: 2, passed: 3 };
const stopRank = (c: DeskFlowChange) => (c.stop === 'check' ? 0 : 1);

/** The pills' heights for `counts` changes at Check and Join, or undefined when they don't fit above the release. */
function pillHeight(check: number, join: number, room: number): number | undefined {
  const section = (n: number, h: number) => STOP_H + (n ? 4 + n * h + (n - 1) * PILL_GAP : 0);
  return PILL_HEIGHTS.find((h) => section(check, h) + SECTION_GAP + section(join, h) <= room);
}

/**
 * Where the changes sit on the track: those at Check and Join get a pill (being fixed first, then those linked to a
 * thread on the page, then those still under way before those that passed), the release and where it went out keep
 * their place at the bottom, so the bar the canvas draws never moves. Room the pills leave goes first to the
 * `outToday` changes that went out today, above the release, as many as fit; the rest is shared out above and below
 * Join, so a quiet track has its stops evenly along it.
 */
export function journeyLayout(
  changes: readonly DeskFlowChange[],
  linked: (c: DeskFlowChange) => boolean = () => false,
  outToday = 0,
): Journey {
  const bottom = UPPER_Y + FULL_H - CARD_PAD;
  const out = { x: PILL_X, y: bottom - OUT_H, w: PILL_W, h: OUT_H };
  const outHead = out.y - STOP_H - 2;
  const release = { x: PILL_X, y: outHead - SECTION_GAP - RELEASE_H, w: PILL_W, h: RELEASE_H };
  const releaseHead = release.y - STOP_H;
  const checkHead = UPPER_Y + CARD_PAD;
  const room = releaseHead - SECTION_GAP - checkHead;

  const going = changes.filter((c) => c.stop === 'check' || c.stop === 'join');
  const wanted = [...going].sort(
    (a, b) =>
      Number(b.state === 'fixing') - Number(a.state === 'fixing') ||
      Number(linked(b)) - Number(linked(a)) ||
      Number(a.state === 'passed') - Number(b.state === 'passed') ||
      stopRank(a) - stopRank(b),
  );
  let shown = wanted.slice(0, MAX_PILLS);
  let h: number | undefined;
  while (shown.length) {
    const check = shown.filter((c) => c.stop === 'check').length;
    h = pillHeight(check, shown.length - check, room);
    if (h !== undefined) break;
    shown = shown.slice(0, -1);
  }
  shown.sort((a, b) => stopRank(a) - stopRank(b) || STATE_RANK[a.state] - STATE_RANK[b.state]);

  const pills: PillSlot[] = [];
  let y = checkHead + STOP_H;
  const place = (stop: 'check' | 'join') => {
    const here = shown.filter((c) => c.stop === stop);
    if (here.length) y += 4;
    for (const change of here) {
      pills.push({ change, y, h: h ?? PILL_HEIGHTS[0] });
      y += (h ?? PILL_HEIGHTS[0]) + PILL_GAP;
    }
    if (here.length) y -= PILL_GAP;
  };
  place('check');
  const quiet = going.length ? undefined : { y: y + 4, h: 40 };
  if (quiet) y = quiet.y + quiet.h;
  const atJoin = shown.filter((c) => c.stop === 'join').length;
  const joinSection = STOP_H + (atJoin ? 4 + atJoin * (h ?? 0) + (atJoin - 1) * PILL_GAP : 0);
  const free = Math.max(0, releaseHead - SECTION_GAP - (y + SECTION_GAP + joinSection));
  const rows = Math.min(
    outToday,
    MAX_RECENT,
    Math.max(0, Math.floor((free - 2 * RECENT_GAP - RECENT_HEAD) / RECENT_ROW)),
  );
  const recentH = rows ? RECENT_HEAD + rows * RECENT_ROW : 0;
  const spare = Math.max(0, free - (rows ? recentH + 2 * RECENT_GAP : 0));
  const joinHead = y + SECTION_GAP + Math.floor(spare / 2);
  y = joinHead + STOP_H;
  place('join');
  const recent = rows ? { y: releaseHead - RECENT_GAP - recentH, rows } : undefined;

  const heads = { check: checkHead, join: joinHead, release: releaseHead, out: outHead };
  const half = (PILL_W - 18) / 2;
  const appBox = (x: number): StageRect => ({ x, y: out.y + 46, w: half, h: 22 });
  const app = (x: number) => {
    const box = appBox(x);
    return { box, bar: { x: box.x, y: box.y + box.h - 2, w: box.w, h: 3 } };
  };
  return {
    heads,
    stops: {
      check: checkHead + STOP_H / 2,
      join: joinHead + STOP_H / 2,
      release: releaseHead + STOP_H / 2,
      out: outHead + STOP_H / 2,
    },
    pills,
    quiet,
    recent,
    release,
    releaseBar: { x: release.x, y: release.y + release.h - 9, w: release.w, h: 6 },
    out,
    betaDot: { x: out.x + 4, y: out.y + 10 },
    apps: { android: app(out.x), ios: app(out.x + half + 18) },
    more: going.length - pills.length,
  };
}

export const X0 = LEFT + MAKER_W;
export const XT = CODE_X;
export const WAY_X0 = CODE_X + CODE_W;
export const WAY_XT = PILL_X;

export const RIVER_BOX = {
  x: X0 - 16,
  y: UPPER_Y - 16,
  width: RIVER_W + 32,
  height: FULL_H + 32,
};
/** The right canvas covers the gap to the track and the whole card, where the bars and the track's comets run. */
export const WAY_RIVER_BOX = {
  x: WAY_X0 - 16,
  y: UPPER_Y - 16,
  width: FLOWS_STAGE.width - (WAY_X0 - 16),
  height: FULL_H + 32,
};
/** Horizontal separation between stacked ports leaving a maker card or arriving at a target card. */
export const PORT_STEP = 9;
/** Duration of one dash cycle in static/reduced-motion CSS mode. */
export const DASH_SECONDS = 1.8;

export const r1 = (n: number) => Math.round(n * 10) / 10;

/** A maker card's top and center Y in stage pixels. */
export function makerY(index: number): { y: number; h: number; cy: number } {
  const y = UPPER_Y + index * (MAKER_H + MAKER_GAP);
  return { y, h: MAKER_H, cy: y + MAKER_H / 2 };
}

export interface PageLayout {
  threads: (RowSlot & { id: string })[];
  /** The track, when the builds feed says where each change is. */
  journey?: Journey | undefined;
  note?: RowSlot | undefined;
  whombat: RowSlot;
  council: StageRect;
  done?: RowSlot | undefined;
  compact: boolean;
}

const WHOMBAT_H = 44;

/**
 * The threads in the order of their change on the track, so no line from a thread to its change crosses another:
 * those with a pill first, in the pills' order, then the others as T3 Code lists them. A thread with a change on the
 * card gets a row before one without.
 */
export function pageLayout(
  threads: readonly DeskFlowThread[],
  showDonePanel: boolean,
  changes?: readonly DeskFlowChange[],
  showWhombat = true,
  outToday = 0,
): PageLayout {
  const ids = new Set(threads.map((t) => t.id));
  const journey = changes
    ? journeyLayout(changes, (c) => !!c.thread && ids.has(c.thread), outToday)
    : undefined;
  const order: string[] = [];
  for (const p of journey?.pills ?? []) {
    const id = p.change.thread;
    if (id && ids.has(id) && !order.includes(id)) order.push(id);
  }
  const linked = new Set(order);
  const shown = [
    ...order.map((id) => threads.find((t) => t.id === id) as DeskFlowThread),
    ...threads.filter((t) => !linked.has(t.id)),
  ].slice(0, 6);

  const whombat = {
    y: UPPER_Y + MAIN_H - (showWhombat ? WHOMBAT_H : 0),
    h: showWhombat ? WHOMBAT_H : 0,
  };
  const count = Math.max(1, shown.length);
  const gap = count >= 5 ? 6 : 8;
  const limit = whombat.y - (showWhombat ? gap : 0);
  const available = limit - UPPER_Y;
  const rowH = Math.min(64, Math.floor((available - (count - 1) * gap) / count));
  const slot = (i: number) => ({ y: UPPER_Y + i * (rowH + gap), h: rowH });
  const placed = shown.map((t, i) => ({ id: t.id, ...slot(i) }));
  const note = shown.length ? undefined : { y: UPPER_Y, h: showDonePanel ? 72 : available };
  const doneY = note ? note.y + note.h + gap : slot(count).y;
  const done = showDonePanel && limit - doneY >= 72 ? { y: doneY, h: limit - doneY } : undefined;
  const council = { x: CODE_X, y: BAND_Y, w: CODE_W, h: BAND_H };
  return { threads: placed, journey, whombat, council, note, done, compact: rowH < 54 };
}

/** A deterministic phase in [0, 1) for a stream key so streams never pulse in lockstep. */
export function dashPhase(key: string): number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
}

/** A stream's stroke width from its tokens a second: 1.5 px for a trickle, up to 5 px for heavy streams. */
export function ribbonWidth(rate: number | undefined): number {
  if (rate === undefined) return 1.5;
  return Math.round(Math.min(5, 1.5 + 1.2 * Math.log10(1 + Math.max(0, rate))) * 2) / 2;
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

/** SVG path string for a pure left-to-right cubic Bézier stream. */
export function ribbonPath(x0: number, y0: number, x1: number, y1: number): string {
  const [p0, p1, p2, p3] = cubicPoints(x0, y0, x1, y1);
  return `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`;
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

/* Council seats & makers' weekly capacity ------------------------------------------------------------------------- */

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

/** A seat as the page draws it: a council's, or one of the bench dozing while no council sits. */
export type BenchSeat = Omit<DeskFlowSeat, 'pose'> & { pose: DeskElderPose };

/** No council at work: the makers' elders stay on the bench, resting, each under its maker's name. */
export function restingBench(makers: readonly DeskFlowMaker[]): BenchSeat[] {
  return MAKERS.map((who) => {
    const name = makers.find((x) => x.id === who)?.name ?? MAKER_NAME[who];
    return { name, model: name, who, elder: ELDER_OF[who], pose: 'resting' };
  });
}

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

/** Where a flow goes: a thread's card (`row:` and its id), the council's card, or one of the two sinks. */
export type FlowTo = `row:${string}` | 'council' | 'whombat' | 'elsewhere';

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
 * Where the makers' tokens flow now: the runtime says it (`inflow` on the threads and the council, and `sinks`). An
 * older runtime doesn't: each maker's coding tokens are shared over its threads at work and its thinking seats, and the
 * rest of its outlets go to *Whombat* and *Elsewhere*. Nothing flows where a maker sends no tokens.
 */
export function flowsOf(
  v: DeskFlowsView,
  seats: readonly { who: DeskFlowWho; pose: string }[],
  shownCouncil?: DeskFlowCouncil | undefined,
): Flow[] {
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
      rate: was && was.rate !== undefined && rate !== undefined ? was.rate + rate : rate,
    });
  };
  if (v.sinks) {
    const activeCouncil = shownCouncil ?? v.council;
    for (const t of v.threads) for (const i of t.inflow ?? []) add(i.from, `row:${t.id}`, i.rate);
    for (const i of activeCouncil?.inflow ?? []) add(i.from, 'council', i.rate);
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
    ...seats.flatMap((s) =>
      s.who !== 'other' && s.pose === 'thinking' && flowing(s.who)
        ? [{ who: s.who, to: 'council' as const }]
        : [],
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

/** A stream meets a thread, the Whombat row or the council at its left edge. */
export interface StreamInlet {
  /** Stable target key: `row:<id>`, `whombat`, or `council`. */
  at: string;
  /** Target category for interactive spotlighting. */
  kind: 'thread' | 'whombat' | 'council';
  /** Target center Y in stage pixels. */
  y: number;
}

/** A token stream connecting a maker to its target. */
export interface FlowStream {
  key: string;
  who: DeskFlowMakerId;
  at: string;
  kind: 'thread' | 'whombat' | 'council';
  rate: number | undefined;
  intensity: number;
  width: number;
  phase: number;
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  d: string;
}

/**
 * Turns active flows into neatly stacked, pure left-to-right cubic Bézier streams across the central flow river.
 * Departing ports on each maker card are sorted top-to-bottom by destination Y; arriving ports on each target card are
 * sorted top-to-bottom by origin Y so crossings are minimized.
 */
export function streamsOf(
  flows: readonly Flow[],
  fromY: (who: DeskFlowMakerId) => number | undefined,
  inlet: (flow: Flow) => StreamInlet | undefined,
): FlowStream[] {
  const merged = new Map<string, { who: DeskFlowMakerId; end: StreamInlet; rate: number | undefined }>();
  for (const flow of flows) {
    const end = inlet(flow);
    if (!end || fromY(flow.who) === undefined) continue;
    const key = `${flow.who}|${end.at}`;
    const was = merged.get(key);
    merged.set(key, {
      who: flow.who,
      end,
      rate:
        was === undefined
          ? flow.rate
          : was.rate !== undefined && flow.rate !== undefined
            ? was.rate + flow.rate
            : (was.rate ?? flow.rate),
    });
  }
  const items = [...merged.entries()].map(([key, m]) => ({
    key,
    who: m.who,
    end: m.end,
    rate: m.rate,
    y0: fromY(m.who) ?? 0,
    sy: 0,
    ey: 0,
  }));

  type Item = (typeof items)[number];
  const stack = (
    groupBy: (item: Item) => string,
    sortBy: (item: Item) => number,
    center: (item: Item) => number,
    step: (group: Item[]) => number,
    set: 'sy' | 'ey',
  ) => {
    const groups = new Map<string, Item[]>();
    for (const item of [...items].sort((a, b) => sortBy(a) - sortBy(b) || a.key.localeCompare(b.key)))
      groups.set(groupBy(item), [...(groups.get(groupBy(item)) ?? []), item]);
    for (const group of groups.values()) {
      const gap = step(group);
      const mid = center(group[0] as Item);
      group.forEach((item, idx) => {
        item[set] = mid + (idx - (group.length - 1) / 2) * gap;
      });
    }
  };

  stack(
    (item) => item.who,
    (item) => item.end.y,
    (item) => item.y0,
    () => PORT_STEP,
    'sy',
  );
  stack(
    (item) => item.end.at,
    (item) => item.y0,
    (item) => item.end.y,
    (group) => (group[0]?.end.kind === 'council' ? 18 : 10),
    'ey',
  );

  return items.map((item) => {
    const [p0, p1, p2, p3] = cubicPoints(X0, item.sy, XT, item.ey);
    return {
      key: item.key,
      who: item.who,
      at: item.end.at,
      kind: item.end.kind,
      rate: item.rate,
      intensity: streamIntensity(item.rate),
      width: ribbonWidth(item.rate),
      phase: dashPhase(item.key),
      p0,
      p1,
      p2,
      p3,
      d: pathOf(p0, p1, p2, p3),
    };
  });
}

/* Delivery, fix-loop and release flows ---------------------------------------------------------------------------- */

export type WayStreamTone = 'ok' | 'warn';
export type WayStreamKind = 'check' | 'join' | 'fix' | 'wait' | 'release' | 'app';

/**
 * One animated delivery, fix-loop or release stream in the right-hand canvas, in one colour for how its change is
 * getting on (`tone`); which way it goes shows in its motion.
 */
export interface WayStream {
  key: string;
  kind: WayStreamKind;
  tone: WayStreamTone;
  /** Logical upstream → downstream node pair (or release drop nodes) for end-to-end spotlighting. */
  nodes: readonly string[];
  intensity: number;
  phase: number;
  /** Two comets for a verified join stream; one for checks, fix loops and vertical drops. */
  comets: 1 | 2;
  /** Path lengths travelled per second. */
  speed: number;
  /** Explicit spark count override (otherwise derived from intensity). */
  sparks?: number | undefined;
  /** Short vertical/forked conduit with tighter glow and comet radius. */
  short?: boolean | undefined;
  /** Quiet dashed guide filament (waiting changes). */
  dashed?: boolean | undefined;
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  d: string;
}

/** A vertical cubic Bézier stream connecting two stacked cards cleanly. */
export function verticalCubicPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): [Point, Point, Point, Point] {
  const dy = (y1 - y0) * 0.56;
  return [
    { x: r1(x0), y: r1(y0) },
    { x: r1(x0), y: r1(y0 + dy) },
    { x: r1(x1), y: r1(y1 - dy) },
    { x: r1(x1), y: r1(y1) },
  ];
}

const pathOf = (p0: Point, p1: Point, p2: Point, p3: Point) =>
  `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`;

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

/** Shared wrapping / consensus state for both the Council Chamber and its linked lead thread row. */
export function councilStateOf(council: DeskFlowCouncil): {
  wrapping: boolean;
  allAgreed: boolean;
  tone: WayStreamTone;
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

/**
 * The streams on the right: each thread to its change's pill (green forward, amber back for a fix, dashed while it
 * waits), and comets down the track while a release takes joined changes and goes out to Beta and the phones.
 */
export function wayStreamsOf(input: {
  threadRows: ReadonlyMap<string, { y: number; h: number }>;
  way: DeskFlowShip | undefined;
  journey: Journey | undefined;
}): WayStream[] {
  const out: WayStream[] = [];
  const { threadRows, way, journey } = input;

  if (!way || !journey) return out;

  // 1. Thread <-> change streams across the gap (only for a pill whose thread has a row).
  for (const pill of journey.pills) {
    const c = pill.change;
    if (!c.thread) continue;
    const row = threadRows.get(c.thread);
    if (!row) continue;
    const ty = row.y + row.h / 2;
    const cy = pill.y + pill.h / 2;
    const nodes = [`row:${c.thread}`, `change:${c.id}`] as const;

    if (c.state === 'fixing') {
      const key = `fix|change:${c.id}|row:${c.thread}`;
      const [p0, p1, p2, p3] = cubicPoints(WAY_XT, cy, WAY_X0, ty);
      out.push({
        key,
        kind: 'fix',
        tone: 'warn',
        nodes,
        intensity: 0.78,
        phase: dashPhase(key),
        comets: 1,
        speed: 0.48,
        p0,
        p1,
        p2,
        p3,
        d: pathOf(p0, p1, p2, p3),
      });
    } else if (c.state === 'running') {
      const joining = c.stop === 'join';
      const kind: WayStreamKind = joining ? 'join' : 'check';
      const key = `${kind}|row:${c.thread}|change:${c.id}`;
      const [p0, p1, p2, p3] = cubicPoints(WAY_X0, ty, WAY_XT, cy);
      out.push({
        key,
        kind,
        tone: 'ok',
        nodes,
        intensity: joining ? 0.82 : 0.72,
        phase: dashPhase(key),
        comets: joining ? 2 : 1,
        speed: joining ? 0.52 : 0.46,
        p0,
        p1,
        p2,
        p3,
        d: pathOf(p0, p1, p2, p3),
      });
    } else if (c.state === 'waiting') {
      const key = `wait|row:${c.thread}|change:${c.id}`;
      const [p0, p1, p2, p3] = cubicPoints(WAY_X0, ty, WAY_XT, cy);
      out.push({
        key,
        kind: 'wait',
        tone: 'warn',
        nodes,
        intensity: 0.34,
        phase: dashPhase(key),
        comets: 1,
        speed: 0.22,
        sparks: 2,
        dashed: true,
        p0,
        p1,
        p2,
        p3,
        d: pathOf(p0, p1, p2, p3),
      });
    }
  }

  // 2. Down the track from Join to the release, while it takes the joined changes.
  const cand = way.release.candidate;
  const relChanges = (way.changes ?? []).filter((c) => c.stop === 'release' && c.ships !== false);
  const relRunning = cand?.state === 'running';
  const relWaiting =
    !relRunning &&
    cand?.state !== 'failed' &&
    (cand?.state === 'queued' || cand?.state === 'waiting' || relChanges.length > 0);
  const down = (key: string, from: number, to: number) => {
    const [p0, p1, p2, p3] = verticalCubicPoints(RAIL_X, from + 9, RAIL_X, to - 9);
    return { key, phase: dashPhase(key), p0, p1, p2, p3, d: pathOf(p0, p1, p2, p3) };
  };
  if ((relRunning || relWaiting) && relChanges.length) {
    out.push({
      ...down('release|track', journey.stops.join, journey.stops.release),
      kind: 'release',
      tone: relRunning ? 'ok' : 'warn',
      nodes: ['release'],
      intensity: relRunning ? 0.74 : 0.38,
      comets: 1,
      speed: relRunning ? 0.68 : 0.28,
      sparks: relRunning ? 3 : 2,
      short: true,
      dashed: !relRunning,
    });
  }

  // 3. On from the release to Beta and the phones, while it is built or an app is.
  const building = way.apps.find((a) => a.job.state === 'running');
  if (relRunning || building) {
    out.push({
      ...down('app|track', journey.stops.release, journey.stops.out),
      kind: 'app',
      tone: 'ok',
      nodes: ['release', `app:${building?.platform ?? 'android'}`],
      intensity: 0.62,
      comets: 1,
      speed: 0.52,
      sparks: 3,
      short: true,
    });
  }

  return out;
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
