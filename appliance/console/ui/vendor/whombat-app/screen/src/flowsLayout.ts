/**
 * The Software screen shares one set of coordinates between the cards, the static paths and both live canvases.
 * Only a link in the build feed can put a thread and its change on the same path.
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
import { changesInOrder, onItsWay } from './wayText';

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
export const LABEL_Y = 80;
export const UPPER_Y = 106;
export const WAY_CHANGES_H = 340;
export const MAKER_W = 226;
const MAKER_GAP = 11;
export const MAKER_H = (WAY_CHANGES_H - MAKER_GAP * 2) / 3;

const RIVER_W = 98;
export const CODE_X = LEFT + MAKER_W + RIVER_W;
export const CODE_W = 496;
// Leave a clear path down the outer edge between the last stop and the release.
export const WORK_RIGHT = RIGHT - 20;
export const SHIP_X = CODE_X + CODE_W + 62;
export const SHIP_W = WORK_RIGHT - SHIP_X;

const GAP = 14;
export const WAY_RELEASE_Y = UPPER_Y + WAY_CHANGES_H + GAP;
export const WAY_RELEASE_H = 112;
export const WAY_APPS_Y = WAY_RELEASE_Y + WAY_RELEASE_H + GAP;
export const WAY_APPS_H = 52;
export const UPPER_H = WAY_APPS_Y + WAY_APPS_H - UPPER_Y;
export const BAND_Y = WAY_APPS_Y + WAY_APPS_H + GAP;
export const BAND_H = FLOWS_STAGE.height - 4 - BAND_Y;
const half = (STAGE_W - GAP) / 2;
export const WAY_RELEASE_X = RIGHT - half;
export const WAY_APP_GAP = 10;
const WAY_APP_W = (half - WAY_APP_GAP) / 2;
const WAY_ANDROID_X = WAY_RELEASE_X + WAY_APP_W / 2;
const WAY_IOS_X = RIGHT - WAY_APP_W / 2;
const WAY_APP_FORK_X = WAY_RELEASE_X + half / 2;
export const WAY_RELEASE_CONDUIT_X = RIGHT - 9;

export interface RowSlot {
  y: number;
  h: number;
}

export interface StageRect extends RowSlot {
  x: number;
  w: number;
}

export interface ChangeSlot extends RowSlot {
  change: DeskFlowChange;
  /** A linked thread already names this change. A change whose thread has closed can use the full row. */
  placement: 'paired' | 'full' | 'separate';
}

export const RAIL_INSET = 13;
export const RAIL_W = SHIP_W - RAIL_INSET * 2;
export const RAIL_OFFSET = 9;

export function wayRowBox(row: RowSlot): StageRect {
  return { x: SHIP_X, w: SHIP_W, y: row.y, h: row.h };
}

/** The line meets the stops above the caption. */
export function wayRowY(row: RowSlot): number {
  return row.y + row.h / 2 - RAIL_OFFSET;
}

export function wayRailBox(row: RowSlot): StageRect {
  return { x: SHIP_X + RAIL_INSET, w: RAIL_W, y: wayRowY(row) - 4, h: 8 };
}

export const WAY_RELEASE_BOX = { x: WAY_RELEASE_X, y: WAY_RELEASE_Y, w: half, h: WAY_RELEASE_H };
export const WAY_RELEASE_BAR = { x: WAY_RELEASE_X + 17, y: WAY_RELEASE_Y + 91, w: 306, h: 8 };
export const WAY_BETA_BOX = { x: WAY_RELEASE_X + 348, y: WAY_RELEASE_Y + 10, w: half - 362, h: 44 };
export const WAY_BETA_DOT = { x: WAY_BETA_BOX.x + 10, y: WAY_BETA_BOX.y + 13 };

export function wayAppBox(platform: 'android' | 'ios'): StageRect {
  return {
    x: platform === 'android' ? WAY_RELEASE_X : RIGHT - WAY_APP_W,
    y: WAY_APPS_Y,
    w: WAY_APP_W,
    h: WAY_APPS_H,
  };
}
export function wayAppBar(platform: 'android' | 'ios'): StageRect {
  const box = wayAppBox(platform);
  return { x: box.x + 13, y: box.y + 39, w: box.w - 26, h: 4 };
}

export const X0 = LEFT + MAKER_W;
export const XT = CODE_X;
export const WAY_X0 = CODE_X + CODE_W;
export const WAY_XT = SHIP_X;

export const RIVER_BOX = {
  x: X0 - 16,
  y: UPPER_Y - 16,
  width: RIVER_W + 32,
  height: WAY_CHANGES_H + GAP + 32,
};
export const WAY_RIVER_BOX = {
  x: WAY_RELEASE_X - 4,
  y: UPPER_Y - 16,
  width: half + 8,
  height: UPPER_H + 20,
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

export interface MiddleLayout {
  threads: (RowSlot & { id: string; wide: boolean })[];
  changes: ChangeSlot[];
  note?: RowSlot | undefined;
  whombat: RowSlot;
  council: StageRect;
  done?: RowSlot | undefined;
  compact: boolean;
}

/**
 * Reserve a thread’s own slot first. A release can outlive its thread, and several jobs can belong to one
 * lead. Keep such jobs named in their own right. On a full board they can use an empty spot on the right,
 * but only an actual thread id earns a connection.
 */
export function middleLayout(
  threads: readonly DeskFlowThread[],
  showDonePanel: boolean,
  changes?: readonly DeskFlowChange[],
  showWhombat = true,
): MiddleLayout {
  const shown = threads.slice(0, 6);
  const ordered = changesInOrder(changes ?? []);
  const going = ordered.filter(onItsWay);
  const work = going.length ? going.slice(0, 6) : ordered.slice(0, 3);
  const assigned = new Map<number, DeskFlowChange>();
  const rest: DeskFlowChange[] = [];
  for (const change of work) {
    const index = shown.findIndex((t) => t.id === change.thread);
    if (index < 0 || assigned.has(index)) rest.push(change);
    else assigned.set(index, change);
  }
  const slots = Math.min(6, shown.length + rest.length);
  // Fill fresh rows first. A full board still has space beside a thread without a change.
  const empty = Array.from({ length: slots }, (_, i) => i).filter((i) => !assigned.has(i));
  const free = [...empty.filter((i) => i >= shown.length), ...empty.filter((i) => i < shown.length)];
  for (const [i, change] of rest.entries()) {
    const index = free[i];
    if (index !== undefined) assigned.set(index, change);
  }

  // A second job for a lead can cross another row. Keep that part of the gap free of text.
  const crossed = new Set<number>();
  for (const [index, change] of assigned) {
    const lead = shown.findIndex((t) => t.id === change.thread);
    if (lead < 0 || !onItsWay(change)) continue;
    for (let i = Math.min(lead, index); i <= Math.max(lead, index); i++) crossed.add(i);
  }

  const gap = slots >= 5 ? 5 : 9;
  const bottom = UPPER_Y + WAY_CHANGES_H;
  const whombat = { y: bottom - (showWhombat ? 42 : 0), h: showWhombat ? 42 : 0 };
  const limit = whombat.y - (showWhombat ? gap : 0);
  const available = limit - UPPER_Y;
  const count = Math.max(1, slots);
  const maxHeight = showDonePanel && count <= 2 ? 94 : 112;
  const rowH = Math.min(maxHeight, Math.floor((available - (count - 1) * gap) / count));
  const slot = (i: number) => ({ y: UPPER_Y + i * (rowH + gap), h: rowH });
  const placed = shown.map((t, i) => ({
    id: t.id,
    ...slot(i),
    wide: !!changes && !assigned.has(i) && !crossed.has(i),
  }));
  const placedChanges: ChangeSlot[] = [];
  for (const [index, change] of assigned) {
    const thread = shown[index];
    const placement =
      thread && thread.id === change.thread
        ? 'paired'
        : !thread && shown.length && !crossed.has(index)
          ? 'full'
          : 'separate';
    placedChanges.push({ change, placement, ...slot(index) });
  }
  placedChanges.sort((a, b) => a.y - b.y);
  const note = shown.length ? undefined : { y: UPPER_Y, h: showDonePanel ? 72 : available };
  const doneY = note ? note.y + note.h + gap : slot(count).y;
  const done = showDonePanel && limit - doneY >= 72 ? { y: doneY, h: limit - doneY } : undefined;
  const council = {
    x: LEFT,
    y: WAY_RELEASE_Y,
    w: changes ? half : SHIP_X - LEFT - GAP,
    h: WAY_APPS_Y + WAY_APPS_H - WAY_RELEASE_Y,
  };
  return { threads: placed, changes: placedChanges, whombat, council, note, done, compact: rowH < 54 };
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

/** A stream meets a thread at its left edge or the council at the top. */
export interface StreamInlet {
  /** Stable target key: `row:<id>`, `whombat`, or `council`. */
  at: string;
  /** Target category for interactive spotlighting. */
  kind: 'thread' | 'whombat' | 'council';
  /** Council flows enter the top of the bench, spaced horizontally. */
  top?: boolean;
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
    if (item.end.top) {
      p3.x = X0 + RIVER_W / 2 - (item.ey - item.end.y);
      p3.y = item.end.y;
      p1.x = p0.x + (p3.x - p0.x) * 0.6;
      p2.x = p3.x;
      p2.y = p0.y + (p3.y - p0.y) * 0.32;
    }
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
 * Turns active changes on their way, the next Whombat release and building phone apps into right-hand delivery
 * streams. Quiet states produce no streams.
 */
export function wayStreamsOf(input: {
  threadRows: ReadonlyMap<string, { y: number; h: number }>;
  way: DeskFlowShip | undefined;
  shownChanges: readonly ChangeSlot[];
}): WayStream[] {
  const out: WayStream[] = [];
  const { threadRows, way, shownChanges } = input;

  if (!way) return out;

  // 1. Thread <-> Change streams across the right river (only for visible on-their-way changes with a visible thread).
  for (const position of shownChanges) {
    const c = position.change;
    if (!onItsWay(c) || !c.thread) continue;
    const row = threadRows.get(c.thread);
    if (!row) continue;
    const ty = row.y + row.h / 2;
    const cy = wayRowY(position);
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

  // Each visible change shipping in this release feeds it down the right margin.
  const cand = way.release.candidate;
  const relChanges = (way.changes ?? []).filter((c) => c.stop === 'release' && c.ships !== false);
  const relRunning = cand?.state === 'running';
  const relWaiting =
    !relRunning &&
    cand?.state !== 'failed' &&
    (cand?.state === 'queued' || cand?.state === 'waiting' || relChanges.length > 0);
  for (const { change, ...row } of shownChanges) {
    if (!(relRunning || relWaiting) || change.stop !== 'release' || change.ships === false) continue;
    const key = `release|${change.id}`;
    const p0 = { x: WORK_RIGHT, y: wayRowY(row) };
    const p1 = { x: WAY_RELEASE_CONDUIT_X, y: p0.y };
    const p2 = { x: WAY_RELEASE_CONDUIT_X, y: p0.y + 12 };
    const p3 = { x: WAY_RELEASE_CONDUIT_X, y: WAY_RELEASE_Y };
    out.push({
      key,
      kind: 'release',
      tone: relRunning ? 'ok' : 'warn',
      nodes: ['release', `change:${change.id}`],
      intensity: relRunning ? 0.74 : 0.38,
      phase: dashPhase(key),
      comets: 1,
      speed: relRunning ? 0.68 : 0.28,
      sparks: relRunning ? 3 : 2,
      short: true,
      dashed: !relRunning,
      p0,
      p1,
      p2,
      p3,
      d: pathOf(p0, p1, p2, p3),
    });
  }

  // Forked vertical drops from Next Whombat release into building phone apps (only while running).
  for (const platform of ['android', 'ios'] as const) {
    const app = way.apps.find((a) => a.platform === platform);
    if (app?.job.state !== 'running') continue;
    const key = `app|release|${platform}`;
    const sx = WAY_APP_FORK_X + (platform === 'android' ? -6 : 6);
    const ex = platform === 'android' ? WAY_ANDROID_X : WAY_IOS_X;
    const [p0, p1, p2, p3] = verticalCubicPoints(sx, WAY_RELEASE_Y + WAY_RELEASE_H, ex, WAY_APPS_Y);
    out.push({
      key,
      kind: 'app',
      tone: 'ok',
      nodes: ['release', `app:${platform}`],
      intensity: 0.62,
      phase: dashPhase(key),
      comets: 1,
      speed: 0.52,
      sparks: 3,
      short: true,
      p0,
      p1,
      p2,
      p3,
      d: pathOf(p0, p1, p2, p3),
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
