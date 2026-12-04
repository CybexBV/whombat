/**
 * Where everything sits on the Software page's stage (FlowsView.tsx), and the sums behind it: the ribbons' paths,
 * widths and pulses, where each maker's tokens flow, the council's seats, and how the lanes share their room.
 */

import type {
  DeskElderPose,
  DeskFlowElder,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
  DeskFlowsView,
  DeskFlowThread,
  DeskFlowWho,
} from './types';

/** The stage the page is laid out in, in its own pixels; the widget scales it to fit. */
export const FLOWS_STAGE = { width: 1400, height: 820 } as const;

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

export const LEFT = 4;
export const RIGHT = FLOWS_STAGE.width - 4;
/** The sentence at the top, over a line. */
export const NOW_H = 34;
export const LABEL_Y = 48;

/** The lanes: a maker's card, then its threads. */
export const LANES_Y = 70;
export const LANES_H = 432;
export const LANE_GAP = 8;
export const MAKER_W = 196;
/** The threads start a little away from the makers' cards, so the ribbons between them curve gently. */
export const CODE_X = 300;
export const CODE_W = 680;
export const ROW_H = 42;
export const ROW_GAP = 4;
export const SINK_H = 24;
export const PAD_T = 4;
export const PAD_B = 5;
/** A maker's card at its usual least; at its tightest it keeps its name, models, tokens and week, without its hour. */
export const MAKER_MIN = 104;

export const SHIP_X = 1004;
export const SHIP_W = RIGHT - SHIP_X;

/** The council and the machines, side by side under it all. */
export const BAND_LABEL_Y = 518;
export const BAND_Y = 540;
/** The cards end a little above the stage's edge, as they keep from its sides, so no edge of theirs is ever cut. */
export const BAND_H = FLOWS_STAGE.height - 4 - BAND_Y;
export const CARD_W = 452;
export const MACHINE_X = [474, 944] as const;
export const COUNCIL_HEAD = 64;
export const ROOM = {
  x: LEFT + 12,
  y: BAND_Y + COUNCIL_HEAD,
  w: CARD_W - 24,
  h: BAND_H - COUNCIL_HEAD - 10,
} as const;
export const ROOM_SIDE = 12;
export const SEAT_GAP = 8;
export const ELDER = 112;

/* The ribbons: each maker's tokens to the work that uses them --------------------------------------------------- */

/** Where the ribbons leave the makers' cards and where they reach the threads. */
export const X0 = LEFT + MAKER_W;
export const XT = CODE_X;
/**
 * A maker's ribbon to the council runs down the gap between the cards in its own channel and, from just above the
 * lanes' end (`SWEEP_Y`), sweeps on one curve to above its elder and into the card.
 */
export const channelX = (who: DeskFlowMakerId) => X0 + 18 + 16 * MAKERS.indexOf(who);
export const SWEEP_Y = LANES_Y + LANES_H - 12;
/** A cubic's control points at this share of a quarter turn's radius draw it as a circle's quarter. */
const QUARTER = 0.5523;
/** Ribbons side by side where they leave a card or reach one, this far apart. */
export const STACK_GAP = 1.5;
/** The pulses: three on a ribbon (its length counted as 300), each a short bright stretch. */
export const PULSE_LENGTH = 300;
export const PULSE_DASH = '15 85';
/** How often a pulse moves on a screen that asks for reduced motion (the box's kiosk, drawing in software). */
export const PULSE_STEPS_A_SECOND = 20;
/** How long an ended ribbon takes to fade before it goes. */
export const LEAVE_MS = 900;

/** A ribbon's width from its tokens a second: 2 px for a trickle, wider with the log of it, at most 9 px. */
export function ribbonWidth(rate: number | undefined): number {
  if (rate === undefined) return 1.5;
  return Math.round(Math.min(5, 1.5 + 1.2 * Math.log10(1 + Math.max(0, rate))) * 2) / 2;
}

/** How fast a ribbon's pulses run, in the stage's pixels a second: faster with the log of its tokens. */
export function pulseSpeed(rate: number | undefined): number {
  return rate === undefined ? 45 : Math.round(35 + 35 * Math.log10(1 + Math.max(0, rate)));
}

export const r1 = (n: number) => Math.round(n * 10) / 10;

/** A smooth ribbon from one card's edge to another's: a cubic bezier that leaves level and arrives level. */
export function ribbonPath(x0: number, y0: number, x1: number, y1: number): string {
  const c = r1((x1 - x0) * 0.55);
  return `M ${x0} ${r1(y0)} C ${r1(x0 + c)} ${r1(y0)} ${r1(x1 - c)} ${r1(y1)} ${x1} ${r1(y1)}`;
}

/**
 * A ribbon to the council, as Bézier curves: level out of its maker's card, a quarter turn down into its channel, down
 * the channel past the lanes, then one smooth S down to above its elder, arriving straight down into the council's
 * card. The same parts whatever the distances, so a ribbon that moves eases from one place to the next.
 */
export function councilPath(x0: number, y0: number, channel: number, x1: number, y1: number): string {
  const r = channel - x0;
  const top = Math.max(y0 + r, SWEEP_Y);
  const k = (y1 - top) * 0.6;
  return (
    `M ${x0} ${r1(y0)} C ${r1(x0 + QUARTER * r)} ${r1(y0)} ${channel} ${r1(y0 + r - QUARTER * r)} ${channel} ${r1(y0 + r)} ` +
    `L ${channel} ${r1(top)} C ${channel} ${r1(top + k)} ${r1(x1)} ${r1(y1 - k)} ${r1(x1)} ${y1}`
  );
}

/** A council ribbon's length: its quarter turn, down the channel, and its sweep into the card. */
export function councilLength(y0: number, channel: number, x1: number, y1: number): number {
  const r = channel - X0;
  const top = Math.max(y0 + r, SWEEP_Y);
  const k = (y1 - top) * 0.6;
  return (
    (Math.PI / 2) * r +
    (top - y0 - r) +
    cubicLength({ x: channel, y: top }, { x: channel, y: top + k }, { x: x1, y: y1 - k }, { x: x1, y: y1 })
  );
}

export type Point = { x: number; y: number };
/** A cubic bezier's length, measured at sixteen points. */
export function cubicLength(p0: Point, p1: Point, p2: Point, p3: Point): number {
  const at = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    };
  };
  let length = 0;
  let last = at(0);
  for (let i = 1; i <= 16; i++) {
    const p = at(i / 16);
    length += Math.hypot(p.x - last.x, p.y - last.y);
    last = p;
  }
  return length;
}

/** The seats in the order of their makers' lanes (Claude, ChatGPT, Gemini, then the others), as the council sits. */
export function seatOrder(seats: readonly DeskFlowSeat[]): DeskFlowSeat[] {
  const rank = (who: DeskFlowWho) => (who === 'other' ? 3 : MAKERS.indexOf(who));
  return seats
    .map((seat, i) => ({ seat, i }))
    .sort((a, b) => rank(a.seat.who) - rank(b.seat.who) || a.i - b.i)
    .map((x) => x.seat);
}

/** How big an elder is drawn with `n` seats in the room: its column, at most the painting's size. */
export function elderSize(n: number): number {
  return Math.floor(Math.min(ELDER, (ROOM.w - 2 * ROOM_SIDE - (n - 1) * SEAT_GAP) / n));
}

/** The middle of seat `i` of `n` on the stage. */
export function seatX(i: number, n: number): number {
  const col = (ROOM.w - 2 * ROOM_SIDE - (n - 1) * SEAT_GAP) / n;
  return ROOM.x + ROOM_SIDE + i * (col + SEAT_GAP) + col / 2;
}

/** The share of a maker's output that goes to the coding agents: all of it where Fusebox doesn't say. */
export function codeRate(m: DeskFlowMaker | undefined): number | undefined {
  if (m?.rate === undefined) return undefined;
  if (!m.to) return m.rate;
  return m.to.filter((o) => o.to === 'code').reduce((sum, o) => sum + o.rate, 0);
}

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
 * rest of its outlets go to *Whombat* and *Elsewhere*, as it drew them. Nothing flows where a maker sends no tokens.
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
  // A stream claims tokens flow there: none while a maker's coding tokens round to none; without Fusebox, a calm one.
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

/** Where a ribbon arrives: a card's left edge at `y`, or the top of the council's card at `x`; `at` names the card. */
export type Inlet = { at: string; side: 'left' | 'top'; x: number; y: number };

/** A ribbon as drawn: its maker, its path, its width, how long its pulses take to run a third of it. */
export interface Ribbon {
  key: string;
  who: DeskFlowMakerId;
  at: string;
  d: string;
  width: number;
  seconds: number;
}

/**
 * The flows as ribbons. A maker's ribbons leave its card side by side, in the order of where they go (the council's
 * last, as it turns down first), and reach a card side by side in the order they come from, so they join smoothly and
 * cross least. `from` says where a maker's card is; `inlet` where a flow's card is reached. A flow to a card the page
 * doesn't draw has no ribbon; flows to the same card from one maker are one ribbon.
 */
export function ribbonsOf(
  flows: readonly Flow[],
  from: (who: DeskFlowMakerId) => number | undefined,
  inlet: (flow: Flow) => Inlet | undefined,
): Ribbon[] {
  const merged = new Map<string, { who: DeskFlowMakerId; end: Inlet; rate: number | undefined }>();
  for (const flow of flows) {
    const end = inlet(flow);
    if (!end || from(flow.who) === undefined) continue;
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
  const placed = [...merged.entries()].map(([key, m]) => ({
    key,
    who: m.who,
    end: m.end,
    rate: m.rate,
    y0: from(m.who) ?? 0,
    width: ribbonWidth(m.rate),
    s: 0,
    e: 0,
  }));
  type P = (typeof placed)[number];
  // Leaving: down the card in the order of where they go, the council's last.
  const leaveRank = (p: P) => (p.end.side === 'top' ? 10_000 + p.end.x : p.end.y);
  // Arriving: across or down the card in the order they come from.
  const arriveRank = (p: P) => (p.end.side === 'top' ? channelX(p.who) : p.y0);
  const stack = (key: (p: P) => string, rank: (p: P) => number, centre: (p: P) => number, set: 's' | 'e') => {
    const groups = new Map<string, P[]>();
    for (const p of [...placed].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key)))
      groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
    for (const group of groups.values()) {
      const total = group.reduce((sum, p) => sum + p.width, 0) + STACK_GAP * (group.length - 1);
      let at = centre(group[0] as P) - total / 2;
      for (const p of group) {
        p[set] = at + p.width / 2;
        at += p.width + STACK_GAP;
      }
    }
  };
  stack(
    (p) => p.who,
    leaveRank,
    (p) => p.y0,
    's',
  );
  stack(
    (p) => p.end.at,
    arriveRank,
    (p) => (p.end.side === 'top' ? p.end.x : p.end.y),
    'e',
  );
  return placed.map((p) => {
    let d: string;
    let length: number;
    if (p.end.side === 'top') {
      const channel = channelX(p.who);
      d = councilPath(X0, p.s, channel, p.e, p.end.y);
      length = councilLength(p.s, channel, p.e, p.end.y);
    } else {
      d = ribbonPath(X0, p.s, p.end.x, p.e);
      const c = (p.end.x - X0) * 0.55;
      length = cubicLength(
        { x: X0, y: p.s },
        { x: X0 + c, y: p.s },
        { x: p.end.x - c, y: p.e },
        { x: p.end.x, y: p.e },
      );
    }
    return {
      key: p.key,
      who: p.who,
      at: p.end.at,
      d,
      width: p.width,
      // A third of the ribbon between two pulses; rounded so a small change of tokens doesn't jump the pulses.
      seconds: Math.max(0.5, Math.round((length / 3 / pulseSpeed(p.rate)) * 4) / 4),
    };
  });
}

/** The elder a maker's seat has on the council card: ChatGPT the scholar, Claude the tinker, Gemini the weaver. */
export const ELDER_OF: Record<DeskFlowMakerId, DeskFlowElder> = {
  openai: 'scholar',
  claude: 'tinker',
  gemini: 'weaver',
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

/* The lanes ------------------------------------------------------------------------------------------------------ */

/** A lane as laid out: whose it is, the threads it shows, whether it has the sinks' chip, where it sits. */
export interface Lane {
  who: DeskFlowWho;
  threads: DeskFlowThread[];
  /** Its threads at work that don't fit. */
  hidden: number;
  sinks: boolean;
  y: number;
  h: number;
}

/** The fixed parts of a maker's card, top to bottom; what is left is its last hour's. */
export const CARD_PAD_T = 8;
export const CARD_PAD_B = 7;
export const CARD_HEAD = 18 + 15 + 3 + 28;
export const WEEK_H = 14;
export const AXIS_H = 13;
export const SPARK_GAP = 6;
/** A maker's card at its tightest: everything but its hour, and with `weeks` its week too. */
export function tightCard(weeks: boolean): number {
  return CARD_PAD_T + CARD_HEAD + (weeks ? WEEK_H + 4 : 0) + CARD_PAD_B + 2;
}
/** Other models' card: their name and models only. */
export const OTHERS_CARD = CARD_PAD_T + 18 + 15 + CARD_PAD_B + 2;

/** The room a lane's threads and chip take. */
export function laneContent(rows: number, sinks: boolean): number {
  if (rows === 0 && !sinks) return 0;
  return (
    PAD_T +
    rows * ROW_H +
    Math.max(0, rows - 1) * ROW_GAP +
    (sinks ? (rows ? ROW_GAP : 0) + SINK_H : 0) +
    PAD_B
  );
}

/**
 * The lanes: one per maker the view has (Claude, ChatGPT, Gemini) or that has a thread at work, and one for other
 * models' threads. Each as tall as its threads need, at least a maker's card; when they don't all fit, the cards of the
 * lanes with little in them get tighter first, then the fullest lane shows a thread fewer, and so on. What room is left
 * goes to every lane alike.
 */
export function lanesOf(
  v: Pick<DeskFlowsView, 'makers' | 'threads'>,
  sinkOf: (who: DeskFlowWho) => boolean,
  height = LANES_H,
): Lane[] {
  const whos: DeskFlowWho[] = [
    ...MAKERS.filter((who) => v.makers.some((m) => m.id === who) || v.threads.some((t) => t.who === who)),
    ...(v.threads.some((t) => t.who === 'other') ? (['other'] as const) : []),
  ];
  if (whos.length === 0) return [];
  const all = whos.map((who) => v.threads.filter((t) => t.who === who));
  const rows = all.map((t) => t.length);
  const sinks = whos.map((who) => sinkOf(who));
  const weeks = whos.map((who) => (v.makers.find((m) => m.id === who)?.limits ?? []).length > 0);
  // How small each card may get: first without its hour, then without its week; other models' is small anyway.
  const steps = [
    whos.map((who, i) => (who === 'other' ? OTHERS_CARD : tightCard(weeks[i] ?? false))),
    whos.map((who) => (who === 'other' ? OTHERS_CARD : tightCard(false))),
  ];
  const room = height - LANE_GAP * (whos.length - 1);
  const heights = (): number[] | undefined => {
    const content = rows.map((n, i) => laneContent(n, sinks[i] ?? false));
    const h = content.map((c, i) => Math.max(whos[i] === 'other' ? OTHERS_CARD : MAKER_MIN, c));
    let over = h.reduce((a, b) => a + b, 0) - room;
    for (const least of steps)
      for (const i of h.map((_, i) => i).sort((a, b) => (content[a] ?? 0) - (content[b] ?? 0))) {
        if (over <= 0) break;
        const cut = Math.min(over, (h[i] ?? 0) - Math.max(least[i] ?? MAKER_MIN, content[i] ?? 0));
        if (cut > 0) {
          h[i] = (h[i] ?? 0) - cut;
          over -= cut;
        }
      }
    if (over > 0) return undefined;
    const each = Math.floor(-over / h.length);
    return h.map((x) => x + each);
  };
  let h = heights();
  while (!h) {
    const most = rows.indexOf(Math.max(...rows));
    if ((rows[most] ?? 0) === 0) break;
    rows[most] = (rows[most] ?? 0) - 1;
    h = heights();
  }
  let y = LANES_Y;
  return whos.map((who, i) => {
    const lane: Lane = {
      who,
      threads: (all[i] ?? []).slice(0, rows[i]),
      hidden: (all[i] ?? []).length - (rows[i] ?? 0),
      sinks: sinks[i] ?? false,
      y,
      h: h?.[i] ?? steps[1]?.[i] ?? MAKER_MIN,
    };
    y += lane.h + LANE_GAP;
    return lane;
  });
}
