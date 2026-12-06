/**
 * Where everything sits on the Software page's stage (FlowsView.tsx), and the sums behind it: the pure left-to-right
 * token flow paths, intensities and phases, where each maker's tokens flow, the council's seats, and how the middle
 * column adapts seamlessly from 0 to 6 active coding threads alongside Whombat and the Council Chamber.
 */

import type {
  DeskElderPose,
  DeskFlowElder,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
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

/** Top live pulse strip: live beacon, summary sentence, total tok/s pill and newest event. */
export const NOW_Y = 2;
export const NOW_H = 42;

/** Main upper stage: AI Models | Flow River | T3 Code + Whombat + Council | Testing & Building. */
export const LABEL_Y = 52;
export const UPPER_Y = 76;
export const UPPER_H = 458;

export const MAKER_W = 224;
export const MAKER_GAP = 10;
export const MAKER_H = Math.floor((UPPER_H - MAKER_GAP * (MAKERS.length - 1)) / MAKERS.length);

export const RIVER_W = 104;
export const CODE_X = LEFT + MAKER_W + RIVER_W;
export const CODE_W = 516;

export const SHIP_GAP = 14;
export const SHIP_X = CODE_X + CODE_W + SHIP_GAP;
export const SHIP_W = RIGHT - SHIP_X;

/** Full-width bottom band: wide side-by-side server cards (The Dragon & The Beast). */
export const BAND_Y = 546;
export const BAND_H = FLOWS_STAGE.height - 4 - BAND_Y;
export const MACHINE_GAP = 14;
export const MACHINE_W = Math.floor((STAGE_W - MACHINE_GAP) / 2);

/* Flow river geometry --------------------------------------------------------------------------------------------- */

/** Where streams leave the makers' right edge and arrive at the middle column's left edge. */
export const X0 = LEFT + MAKER_W;
export const XT = CODE_X;
/** Tight bounding box covering the flow river channel plus 16 px headroom for arrival flares and glows. */
export const RIVER_BOX = {
  x: X0 - 16,
  y: UPPER_Y - 16,
  width: RIVER_W + 32,
  height: UPPER_H + 32,
} as const;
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

/**
 * Exact vertical positions in the middle column (T3 Code threads, dedicated Whombat card, Council Chamber, and optional
 * calm Done Today panel), adapting row heights cleanly from 0 up to 6 active threads so every active thread fits
 * alongside Whombat and the Council Chamber within `UPPER_H` (458 px).
 */
export interface MiddleLayout {
  threads: { id: string; y: number; h: number }[];
  note?: { y: number; h: number } | undefined;
  whombat: { y: number; h: number };
  council: { y: number; h: number };
  done?: { y: number; h: number } | undefined;
  compact: boolean;
}

export function middleLayout(threads: readonly DeskFlowThread[], showDonePanel: boolean): MiddleLayout {
  const shown = threads.slice(0, 6);
  const n = shown.length;

  if (n === 0) {
    const whombatH = 52;
    const councilH = 150;
    const gap = 7;
    if (showDonePanel) {
      const noteH = 74;
      const note = { y: UPPER_Y, h: noteH };
      const whombat = { y: note.y + note.h + gap, h: whombatH };
      const council = { y: whombat.y + whombat.h + gap, h: councilH };
      const doneY = council.y + council.h + gap;
      return {
        threads: [],
        note,
        whombat,
        council,
        done: { y: doneY, h: UPPER_Y + UPPER_H - doneY },
        compact: false,
      };
    }
    const noteH = UPPER_H - whombatH - councilH - gap * 2;
    const note = { y: UPPER_Y, h: noteH };
    const whombat = { y: note.y + note.h + gap, h: whombatH };
    const council = { y: whombat.y + whombat.h + gap, h: councilH };
    return { threads: [], note, whombat, council, compact: false };
  }

  let rowH = 56;
  let rowGap = 6;
  let blockGap = 7;
  let whombatH = 52;
  let councilH = 150;
  let compact = false;

  if (n === 5) {
    rowH = 48;
    rowGap = 5;
    blockGap = 6;
    whombatH = 46;
    councilH = 140;
    compact = true;
  } else if (n >= 6) {
    rowH = 42;
    rowGap = 4;
    blockGap = 6;
    whombatH = 42;
    councilH = 132;
    compact = true;
  }

  const placed: { id: string; y: number; h: number }[] = [];
  let y = UPPER_Y;
  for (let i = 0; i < n; i++) {
    const t = shown[i];
    if (!t) continue;
    placed.push({ id: t.id, y, h: rowH });
    y += rowH + (i < n - 1 ? rowGap : 0);
  }
  const whombat = { y: y + blockGap, h: whombatH };
  const council = { y: whombat.y + whombat.h + blockGap, h: councilH };
  const usedBottom = council.y + council.h;
  const spare = UPPER_Y + UPPER_H - usedBottom - blockGap;
  const done = showDonePanel && spare >= 96 ? { y: usedBottom + blockGap, h: spare } : undefined;

  return { threads: placed, whombat, council, done, compact };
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

/**
 * Where the makers' tokens flow now: the runtime says it (`inflow` on the threads and the council, and `sinks`). An
 * older runtime doesn't: each maker's coding tokens are shared over its threads at work and its thinking seats, and the
 * rest of its outlets go to *Whombat* and *Elsewhere*. Nothing flows where a maker sends no tokens.
 */
export function flowsOf(v: DeskFlowsView, seats: readonly { who: DeskFlowWho; pose: string }[]): Flow[] {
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
    for (const t of v.threads) for (const i of t.inflow ?? []) add(i.from, `row:${t.id}`, i.rate);
    for (const i of v.council?.inflow ?? []) add(i.from, 'council', i.rate);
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

/** A target inlet along the left edge of the middle column. */
export interface StreamInlet {
  /** Stable target key: `row:<id>`, `whombat`, or `council`. */
  at: string;
  /** Target category for interactive spotlighting. */
  kind: 'thread' | 'whombat' | 'council';
  /** Target center Y in stage pixels. */
  y: number;
}

/** One pure left-to-right token flow stream connecting a maker card to a target card. */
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
      d: `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`,
    };
  });
}
