/**
 * Where everything sits on the Software page's stage (FlowsView.tsx), and the sums behind it: the left token flow
 * paths, intensities and phases, the right delivery and counsel paths (checks, joins, amber fix loops, release and
 * phone app drops), where each maker's tokens flow, the council's seats, end-to-end spotlight tracing, and how the
 * middle column adapts seamlessly from 0 to 6 active coding threads alongside Whombat and the Council Chamber.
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
import { onItsWay } from './wayText';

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

export const MAKER_W = 208;
export const MAKER_GAP = 10;
export const MAKER_H = Math.floor((UPPER_H - MAKER_GAP * (MAKERS.length - 1)) / MAKERS.length);

export const RIVER_W = 82;
export const CODE_X = LEFT + MAKER_W + RIVER_W;
export const CODE_W = 484;

export const WAY_RIVER_W = 70;
export const SHIP_GAP = WAY_RIVER_W;
export const SHIP_X = CODE_X + CODE_W + WAY_RIVER_W;
export const SHIP_W = RIGHT - SHIP_X;

/** Right-column (“On its way”) vertical layout, shared between DOM cards and delivery flow conduits. */
export const WAY_CHANGES_H = 214;
export const WAY_CONDUIT_GAP = 14;
export const WAY_RELEASE_Y = UPPER_Y + WAY_CHANGES_H + WAY_CONDUIT_GAP;
export const WAY_RELEASE_H = 110;
export const WAY_APPS_Y = WAY_RELEASE_Y + WAY_RELEASE_H + WAY_CONDUIT_GAP;
export const WAY_APPS_H = 50;
export const WAY_NET_GAP = 8;
export const WAY_NET_Y = WAY_APPS_Y + WAY_APPS_H + WAY_NET_GAP;
export const WAY_NET_H = UPPER_Y + UPPER_H - WAY_NET_Y;
/** Top offset inside the Changes card (1 px border + 6 px padding + 19 px stops header) before the first change row. */
export const WAY_ROW_TOP_OFFSET = 26;
/** Height of the “Nothing on its way now” banner shown above recent changes when quiet. */
export const WAY_QUIET_H = 24;
/** Fixed height of each change row so river ports and canvas transit rails align cleanly with every row. */
export const WAY_ROW_H = 53;
/** Horizontal inset inside the Changes and Release cards (1 px border + 12 px padding). */
export const WAY_CARD_INSET = 13;
/** Vertical offset from a change row's top edge to its 8 px transit rail (5 px pad + 16 px title + 3 px gap). */
export const WAY_RAIL_TOP = 24;
export const WAY_RAIL_H = 8;
/** Horizontal centre of the Release drop under the “3 Release” stop, clear of the Release card's ETA. */
export const WAY_RELEASE_CONDUIT_X = SHIP_X + Math.round(SHIP_W * 0.72);
export const WAY_APP_GAP = 8;
export const WAY_APP_W = (SHIP_W - WAY_APP_GAP) / 2;
export const WAY_ANDROID_X = SHIP_X + WAY_APP_W / 2;
export const WAY_IOS_X = SHIP_X + SHIP_W - WAY_APP_W / 2;
export const WAY_APP_FORK_X = SHIP_X + SHIP_W / 2;

export interface StageRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Exact stage rect of change row `index` inside the Changes card (`quiet` shifts down below the quiet banner). */
export function wayRowBox(index: number, quiet = false): StageRect {
  return {
    x: SHIP_X + WAY_CARD_INSET,
    y: UPPER_Y + WAY_ROW_TOP_OFFSET + (quiet ? WAY_QUIET_H : 0) + index * WAY_ROW_H,
    w: SHIP_W - WAY_CARD_INSET * 2,
    h: WAY_ROW_H,
  };
}

/** Exact stage rect of the 3-stop transit rail inside change row `index`. */
export function wayRailBox(index: number, quiet = false): StageRect {
  const row = wayRowBox(index, quiet);
  return { x: row.x, y: row.y + WAY_RAIL_TOP, w: row.w, h: WAY_RAIL_H };
}

/** Exact stage rect of the Next Whombat release card. */
export const WAY_RELEASE_BOX: StageRect = {
  x: SHIP_X,
  y: WAY_RELEASE_Y,
  w: SHIP_W,
  h: WAY_RELEASE_H,
};
/** Exact stage rect of the Release card's progress bar (1 px border + 7 px pad + 18 px head + 3 px gap). */
export const WAY_RELEASE_BAR: StageRect = {
  x: SHIP_X + WAY_CARD_INSET,
  y: WAY_RELEASE_Y + 29,
  w: SHIP_W - WAY_CARD_INSET * 2,
  h: 5,
};
/** Exact stage rect of the Beta tile inside the Release card's bottom channels grid. */
export const WAY_BETA_BOX: StageRect = {
  x: SHIP_X + WAY_CARD_INSET - 4,
  y: WAY_RELEASE_Y + 63,
  w: Math.round((SHIP_W - WAY_CARD_INSET * 2 - 8) / 2) + 8,
  h: 42,
};
/** Stage centre of the green Beta dot inside the Release card. */
export const WAY_BETA_DOT = {
  x: SHIP_X + WAY_CARD_INSET + 3,
  y: WAY_RELEASE_Y + 70,
} as const;

/** Exact stage rect of the Android or iPhone card. */
export function wayAppBox(platform: 'android' | 'ios'): StageRect {
  return {
    x: platform === 'android' ? SHIP_X : SHIP_X + WAY_APP_W + WAY_APP_GAP,
    y: WAY_APPS_Y,
    w: WAY_APP_W,
    h: WAY_APPS_H,
  };
}

/** Exact stage rect of the progress bar inside the Android or iPhone card. */
export function wayAppBar(platform: 'android' | 'ios'): StageRect {
  const card = wayAppBox(platform);
  return { x: card.x + 11, y: card.y + 24, w: card.w - 22, h: 5 };
}

/** Full-width bottom band: wide side-by-side server cards (The Dragon & The Beast). */
export const BAND_Y = 546;
export const BAND_H = FLOWS_STAGE.height - 4 - BAND_Y;
export const MACHINE_GAP = 14;
export const MACHINE_W = Math.floor((STAGE_W - MACHINE_GAP) / 2);

/* Flow river geometry --------------------------------------------------------------------------------------------- */

/** Where streams leave the makers' right edge and arrive at the middle column's left edge. */
export const X0 = LEFT + MAKER_W;
export const XT = CODE_X;
/** Where delivery and counsel streams leave the middle column's right edge and arrive at the right column. */
export const WAY_X0 = CODE_X + CODE_W;
export const WAY_XT = SHIP_X;
/** Tight bounding box covering the left token river channel plus 16 px headroom for arrival flares and glows. */
export const RIVER_BOX = {
  x: X0 - 16,
  y: UPPER_Y - 16,
  width: RIVER_W + 32,
  height: UPPER_H + 32,
} as const;
/** Tight bounding box covering the right delivery river, counsel arc and vertical release/app conduits. */
export const WAY_RIVER_BOX = {
  x: WAY_X0 - 16,
  y: UPPER_Y - 16,
  width: RIGHT - (WAY_X0 - 16) + 4,
  height: UPPER_H + 16,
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

/* Delivery, fix-loop, counsel and release flows ------------------------------------------------------------------- */

export type WayStreamTone = 'ok' | 'warn';
export type WayStreamKind = 'check' | 'join' | 'fix' | 'wait' | 'counsel' | 'release' | 'app';

/** One animated delivery, fix-loop, counsel or release stream in the right-hand canvas. */
export interface WayStream {
  key: string;
  kind: WayStreamKind;
  tone: WayStreamTone;
  /** Thread maker colour on the left end of a thread <-> change stream, blending into `tone` at the change. */
  who?: DeskFlowMakerId | undefined;
  /** Logical upstream → downstream node pair (or release drop nodes) for end-to-end spotlighting. */
  nodes: readonly string[];
  intensity: number;
  phase: number;
  /** Two comets for a verified join stream; one for checks, fix loops, counsel and vertical drops. */
  comets: 1 | 2;
  /** Path lengths travelled per second. */
  speed: number;
  /** Explicit spark count override (otherwise derived from intensity). */
  sparks?: number | undefined;
  /** Short vertical/forked conduit with tighter glow and comet radius. */
  short?: boolean | undefined;
  /** Quiet dashed guide filament (counsel arc and waiting changes). */
  dashed?: boolean | undefined;
  /** Draws a small directional return chevron at the midpoint (amber fix loop flowing right to left). */
  reverseBadge?: boolean | undefined;
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
  d: string;
}

/** Vertical centre Y of active change row `index` inside the Changes card. */
export function wayRowY(index: number): number {
  return UPPER_Y + WAY_ROW_TOP_OFFSET + index * WAY_ROW_H + WAY_ROW_H / 2;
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
 * Which thread row owns the council shown in the Council Chamber: the runtime's explicit `council.thread`, else on an
 * older runtime the sole `council` thread or the unique one whose title matches the council's topic. Never links an
 * unrelated thread when two councils sit at once.
 */
function councilLeadId(council: DeskFlowCouncil, threads: readonly DeskFlowThread[]): string | undefined {
  if (council.thread) return council.thread;
  const leads = threads.filter((t) => t.state === 'council');
  if (leads.length === 1) return leads[0]?.id;
  const byTopic = leads.filter((t) => t.title === council.topic);
  return byTopic.length === 1 ? byTopic[0]?.id : undefined;
}

/**
 * Turns the live council lead, active changes on their way, the next Whombat release and building phone apps into
 * right-hand delivery and counsel streams. Drawn behind-to-front (quiet counsel arcs first, active checks/joins/fixes
 * on top). Quiet states produce no streams.
 */
export function wayStreamsOf(input: {
  threads: readonly DeskFlowThread[];
  threadRows: ReadonlyMap<string, { y: number; h: number }>;
  council: DeskFlowCouncil | undefined;
  councilBox: { y: number; h: number };
  way: DeskFlowShip | undefined;
  shownChanges: readonly DeskFlowChange[];
}): WayStream[] {
  const out: WayStream[] = [];
  const { threads, threadRows, council, councilBox, way, shownChanges } = input;

  // 1. Counsel arc between the lead thread and the Council Chamber: flows down while elders think, and flows back up
  //    to the lead (in calm green when all agreed) once every seat has answered and the lead is wrapping up.
  if (council) {
    const leadId = councilLeadId(council, threads);
    const row = leadId ? threadRows.get(leadId) : undefined;
    if (leadId && row) {
      const councilY = councilBox.y + councilBox.h * 0.52;
      const y0 = r1(row.y + row.h / 2);
      const y1 = r1(councilY);
      const wrapping =
        council.wrapping === true ||
        (council.seats.length > 0 &&
          council.seats.every((s) => s.pose !== 'thinking' && s.pose !== 'waiting'));
      const allAgreed =
        wrapping &&
        council.seats.some((s) => s.pose === 'agrees') &&
        !council.seats.some((s) => s.pose === 'doubts');
      const key = `counsel|row:${leadId}|council`;
      const topPt: Point = { x: WAY_X0, y: y0 };
      const topCtrl: Point = { x: r1(WAY_X0 + 28), y: r1(y0 + Math.min(32, Math.max(12, (y1 - y0) * 0.16))) };
      const botCtrl: Point = { x: r1(WAY_X0 + 28), y: r1(y1 - Math.min(36, Math.max(12, (y1 - y0) * 0.18))) };
      const botPt: Point = { x: WAY_X0, y: y1 };
      const [p0, p1, p2, p3] = wrapping ? [botPt, botCtrl, topCtrl, topPt] : [topPt, topCtrl, botCtrl, botPt];
      out.push({
        key,
        kind: 'counsel',
        tone: allAgreed ? 'ok' : 'warn',
        nodes: [`row:${leadId}`, 'council'],
        intensity: wrapping ? 0.56 : 0.42,
        phase: dashPhase(key),
        comets: 1,
        speed: wrapping ? 0.34 : 0.28,
        sparks: 4,
        dashed: !wrapping,
        p0,
        p1,
        p2,
        p3,
        d: pathOf(p0, p1, p2, p3),
      });
    }
  }

  if (!way) return out;

  // 2. Thread <-> Change streams across the right river (only for visible on-their-way changes with a visible thread).
  const threadById = new Map(threads.map((t) => [t.id, t]));
  const hasGoing = shownChanges.some(onItsWay);
  if (hasGoing) {
    for (let i = 0; i < shownChanges.length; i++) {
      const c = shownChanges[i];
      if (!c || !onItsWay(c) || !c.thread) continue;
      const row = threadRows.get(c.thread);
      if (!row) continue;
      const th = threadById.get(c.thread);
      const who = th && th.who !== 'other' ? th.who : undefined;
      const ty = row.y + row.h / 2;
      const cy = wayRowY(i);
      const nodes = [`row:${c.thread}`, `change:${c.id}`] as const;

      if (c.state === 'fixing') {
        const key = `fix|change:${c.id}|row:${c.thread}`;
        const [p0, p1, p2, p3] = cubicPoints(WAY_XT, cy, WAY_X0, ty);
        out.push({
          key,
          kind: 'fix',
          tone: 'warn',
          ...(who ? { who } : {}),
          nodes,
          intensity: 0.78,
          phase: dashPhase(key),
          comets: 1,
          speed: 0.48,
          reverseBadge: true,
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
          ...(who ? { who } : {}),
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
          ...(who ? { who } : {}),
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
  }

  // 3. Vertical release drop from the “3 Release” lane into Next Whombat release.
  const cand = way.release.candidate;
  const relChanges = (way.changes ?? []).filter((c) => c.stop === 'release' && c.ships !== false);
  const relRunning = cand?.state === 'running';
  const relWaiting =
    !relRunning &&
    cand?.state !== 'failed' &&
    (cand?.state === 'queued' || cand?.state === 'waiting' || relChanges.length > 0);
  if (relRunning || relWaiting) {
    const key = relRunning ? 'release|live' : 'release|wait';
    const [p0, p1, p2, p3] = verticalCubicPoints(
      WAY_RELEASE_CONDUIT_X,
      UPPER_Y + WAY_CHANGES_H,
      WAY_RELEASE_CONDUIT_X,
      WAY_RELEASE_Y,
    );
    out.push({
      key,
      kind: 'release',
      tone: relRunning ? 'ok' : 'warn',
      nodes: ['release', ...relChanges.map((c) => `change:${c.id}`)],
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

  // 4. Forked vertical drops from Next Whombat release into building phone apps (only while running).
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
