/**
 * The Software page (Whombat software-page.md): software work as live flows. The AI makers on the left with their output;
 * their tokens run as ribbons to the work that uses them: the coding threads (a helper's maker into its thread's card
 * too), the council room where the council card's painted elders sit (dozing on the bench while no council sits), and
 * two small sinks, *Whombat* and *Elsewhere*; the builds on the right on their way to Beta, Production and the phones;
 * under it all, the tokens per minute of the last hour by maker. Only what flows has a ribbon; what is at work is lit,
 * what is idle is dimmed.
 *
 * Drawn once in a fixed stage of 1400 × 820 and scaled as one to the widget's box, centred, so every size from 6 × 4 to
 * 16 × 9 cells is the same page. A ribbon is a bezier as wide as the log of its tokens, side by side with the others
 * where it leaves its maker and where it joins its card; it grows in, eases to a new width and fades out with CSS
 * transitions, and three light pulses run along it (a CSS animation of the dash offset) at a pace that follows its
 * tokens. Where the screen asks for reduced motion (the box's kiosk does: it draws in software) they move in steps,
 * about 20 a second. The elders' thought dots pulse while they think, and a live station's light blinks. No script runs
 * per frame.
 */
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import f from './flows.module.css';
import { screenFormatLocale } from './i18n/catalog';
import { cx, Face, Mark, useEnv, useScreenWords } from './parts';
import type {
  DeskElderPose,
  DeskFlowElder,
  DeskFlowJob,
  DeskFlowMaker,
  DeskFlowMakerId,
  DeskFlowSeat,
  DeskFlowShip,
  DeskFlowsView,
  DeskFlowThread,
  DeskFlowWho,
} from './types';
import { agoText, clockText, fillWords, screenNumberText, type screenWords } from './words';

type Words = ReturnType<typeof screenWords>;
type FlowWords = Words['flows'];

/** The stage the page is laid out in, in its own pixels; the widget scales it to fit. */
export const FLOWS_STAGE = { width: 1400, height: 820 } as const;

/* Where everything sits on the stage ------------------------------------------------------------------------------ */

const MAKERS: readonly DeskFlowMakerId[] = ['claude', 'openai', 'gemini'];
/** The makers' marks (`@whombat/brand`). */
const MAKER_MARK: Record<DeskFlowMakerId, string> = { claude: 'claude', openai: 'openai', gemini: 'gemini' };
/** A maker's name where the view has no card for it (a seat's plaque). Their own names, in every language. */
const MAKER_NAME: Record<DeskFlowMakerId, string> = { claude: 'Claude', openai: 'ChatGPT', gemini: 'Gemini' };
const MAKER_COLOUR: Record<DeskFlowMakerId, string> = {
  claude: 'var(--maker-claude)',
  openai: 'var(--maker-openai)',
  gemini: 'var(--maker-gemini)',
};

const LEFT = 4;
const MODEL_W = 212;
const MODEL_H = 140;
const MODEL_Y: Record<DeskFlowMakerId, number> = { claude: 30, openai: 182, gemini: 334 };
const SUBS_Y = 490;
const SUBS_H = 200;
const SUBS_ROWS = 6;

const CODE_X = 316;
const CODE_W = 512;
const ROWS_Y = 30;
/** Five rows have the mockup's room; a sixth makes them all a little lower. */
const ROWS_ROOM = 310;
const FOOT_Y = 340;
/** *Whombat* and *Elsewhere*: a small card each under the threads, while tokens flow there; the threads give it room. */
const SINK_H = 26;
const SINK_GAP = 6;
const COUNCIL_LABEL_Y = 366;
const COUNCIL_Y = 386;
const COUNCIL_H = 304;
const ROOM = { x: 328, y: 446, w: 488, h: 236 } as const;
const ROOM_SIDE = 14;
const SEAT_GAP = 10;
const ELDER = 116;

const SHIP_X = 880;
const SHIP_W = 516;
const SHIP_LABEL_X = 852;
const TRACK_X = 864;
const STATION = {
  tests: { y: 30, h: 104 },
  land: { y: 142, h: 74 },
  ci: { y: 224, h: 100 },
  release: { y: 332, h: 120 },
  apps: { y: 462, h: 228 },
} as const;
/** The track's stops: the middle of each station, then of each phone app. */
const STOPS = { tests: 82, land: 179, ci: 274, release: 392, apps: [524, 628] } as const;

const CHART = { x: 4, y: 706, w: 1392, h: 108 } as const;
const PLOT = { x: 160, y: 8, w: 1220, h: 94, left: 8, right: 96, top: 20, bottom: 14 } as const;
const MINUTES = 60;

/* The ribbons: each maker's tokens to the work that uses them --------------------------------------------------- */

/** Where the ribbons leave the makers' cards and where they reach the cards they feed. */
const X0 = LEFT + MODEL_W;
const XT = CODE_X;
/** Between the cards, where a ribbon's casing in the page's colour makes a crossing a bridge. */
const GAP = { x: X0 + 2, w: XT - X0 - 4 } as const;
/** Where the ribbons reach the council's card: level with the elders' heads. */
const COUNCIL_INLET = ROOM.y + 34;
/** Ribbons side by side where they leave a card or reach one, this far apart. */
const STACK_GAP = 1.5;
/** The pulses: three on a ribbon (its length counted as 300), each a short bright stretch. */
const PULSE_LENGTH = 300;
const PULSE_DASH = '15 85';
/** How often a pulse moves on a screen that asks for reduced motion (the box's kiosk, drawing in software). */
const PULSE_STEPS_A_SECOND = 20;
/** How long an ended ribbon takes to fade before it goes. */
const LEAVE_MS = 900;

/** A ribbon's width from its tokens a second: 2 px for a trickle, wider with the log of it, at most 9 px. */
export function ribbonWidth(rate: number | undefined): number {
  if (rate === undefined) return 2.5;
  return Math.round(Math.min(9, 2 + 2 * Math.log10(1 + Math.max(0, rate))) * 2) / 2;
}

/** How fast a ribbon's pulses run, in the stage's pixels a second: faster with the log of its tokens. */
export function pulseSpeed(rate: number | undefined): number {
  return rate === undefined ? 45 : Math.round(35 + 35 * Math.log10(1 + Math.max(0, rate)));
}

/** A smooth ribbon from one card's edge to another's: a cubic bezier that leaves level and arrives level. */
export function ribbonPath(x0: number, y0: number, x1: number, y1: number): string {
  const c = Math.round((x1 - x0) * 0.55 * 10) / 10;
  return `M ${x0} ${r1(y0)} C ${r1(x0 + c)} ${r1(y0)} ${r1(x1 - c)} ${r1(y1)} ${x1} ${r1(y1)}`;
}
const r1 = (n: number) => Math.round(n * 10) / 10;

/** A ribbon's length, the bezier measured at sixteen points. */
function ribbonLength(x0: number, y0: number, x1: number, y1: number): number {
  const c = (x1 - x0) * 0.55;
  const at = (t: number) => {
    const u = 1 - t;
    return {
      x: u * u * u * x0 + 3 * u * u * t * (x0 + c) + 3 * u * t * t * (x1 - c) + t * t * t * x1,
      y: u * u * u * y0 + 3 * u * u * t * y0 + 3 * u * t * t * y1 + t * t * t * y1,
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

/** The seats in the order of their makers' lanes (Gemini, ChatGPT, Claude, then the others), as the council sits. */
export function seatOrder(seats: readonly DeskFlowSeat[]): DeskFlowSeat[] {
  const rank = (who: DeskFlowWho) => (who === 'other' ? 3 : ['gemini', 'openai', 'claude'].indexOf(who));
  return seats
    .map((seat, i) => ({ seat, i }))
    .sort((a, b) => rank(a.seat.who) - rank(b.seat.who) || a.i - b.i)
    .map((x) => x.seat);
}

/** How big an elder is drawn with `n` seats in the room: its column, at most the painting's size. */
function elderSize(n: number): number {
  return Math.min(ELDER, (ROOM.w - 2 * ROOM_SIDE - (n - 1) * SEAT_GAP) / n);
}

/** The share of a maker's output that goes to the coding agents: all of it where Fusebox doesn't say. */
function codeRate(m: DeskFlowMaker | undefined): number | undefined {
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

/** A ribbon as drawn: its maker, its path, its width, how long its pulses take to run a third of it. */
export interface Ribbon {
  key: string;
  who: DeskFlowMakerId;
  to: FlowTo;
  d: string;
  width: number;
  seconds: number;
}

/**
 * The flows as ribbons. A card's ribbons sit side by side where they leave it, in the order of where they go, and side
 * by side where they reach a card, in the order they come from, so they join smoothly and cross least. `inlet` says
 * where a place's card is reached; a place the page doesn't draw has no ribbon.
 */
export function ribbonsOf(flows: readonly Flow[], inlet: (to: FlowTo) => number | undefined): Ribbon[] {
  const placed = flows.flatMap((flow) => {
    const y1 = inlet(flow.to);
    return y1 === undefined
      ? []
      : [{ flow, y0: MODEL_Y[flow.who] + MODEL_H / 2, y1, width: ribbonWidth(flow.rate), ys: 0, ye: 0 }];
  });
  const stack = (
    groups: Map<string, typeof placed>,
    centre: (p: (typeof placed)[number]) => number,
    set: 'ys' | 'ye',
  ) => {
    for (const group of groups.values()) {
      const total = group.reduce((sum, p) => sum + p.width, 0) + STACK_GAP * (group.length - 1);
      let y = centre(group[0] as (typeof placed)[number]) - total / 2;
      for (const p of group) {
        p[set] = y + p.width / 2;
        y += p.width + STACK_GAP;
      }
    }
  };
  const by = (
    key: (p: (typeof placed)[number]) => string,
    order: (a: (typeof placed)[number], b: (typeof placed)[number]) => number,
  ) => {
    const groups = new Map<string, typeof placed>();
    for (const p of [...placed].sort(order)) groups.set(key(p), [...(groups.get(key(p)) ?? []), p]);
    return groups;
  };
  stack(
    by(
      (p) => p.flow.who,
      (a, b) => a.y1 - b.y1 || a.flow.to.localeCompare(b.flow.to),
    ),
    (p) => p.y0,
    'ys',
  );
  stack(
    by(
      (p) => p.flow.to,
      (a, b) => a.y0 - b.y0,
    ),
    (p) => p.y1,
    'ye',
  );
  return placed.map((p) => {
    const length = ribbonLength(X0, p.ys, XT, p.ye);
    return {
      key: `${p.flow.who}|${p.flow.to}`,
      who: p.flow.who,
      to: p.flow.to,
      d: ribbonPath(X0, p.ys, XT, p.ye),
      width: p.width,
      // A third of the ribbon between two pulses; rounded so a small change of tokens doesn't jump the pulses.
      seconds: Math.max(0.5, Math.round((length / 3 / pulseSpeed(p.flow.rate)) * 4) / 4),
    };
  });
}

/** The elder a maker's seat has on the council card: ChatGPT the scholar, Claude the tinker, Gemini the weaver. */
const ELDER_OF: Record<DeskFlowMakerId, DeskFlowElder> = {
  openai: 'scholar',
  claude: 'tinker',
  gemini: 'weaver',
};

/** A seat as the page draws it: a council's, or one of the bench dozing while no council sits. */
type BenchSeat = Omit<DeskFlowSeat, 'pose'> & { pose: DeskElderPose };

/** No council at work: the makers' elders stay on the bench, resting, each under its maker's name. */
export function restingBench(makers: readonly DeskFlowMaker[]): BenchSeat[] {
  return (['gemini', 'openai', 'claude'] as const).map((who) => {
    const name = makers.find((x) => x.id === who)?.name ?? MAKER_NAME[who];
    return { name, model: name, who, elder: ELDER_OF[who], pose: 'resting' };
  });
}

/* Numbers and times ---------------------------------------------------------------------------------------------- */

const integers = new Map<string, Intl.NumberFormat>();
function whole(n: number, locale: string | undefined): string {
  const tag = screenFormatLocale(locale);
  let format = integers.get(tag);
  if (!format) {
    format = new Intl.NumberFormat(tag, { maximumFractionDigits: 0 });
    integers.set(tag, format);
  }
  return format.format(Math.round(n));
}

/** “847”, “41k”, “1.2 M”. */
export function shortCount(n: number, locale?: string): string {
  if (n >= 1e6) return `${screenNumberText(Math.round(n / 1e5) / 10, locale)} M`;
  if (n >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e3) return `${screenNumberText(Math.round(n / 1e2) / 10, locale)}k`;
  return String(Math.round(n));
}

const parse = (iso: string | undefined) => (iso ? Date.parse(iso) : Number.NaN);

/** How long something has been going: “35 s”, “18 min”, “1 h 10 min”. */
function elapsed(
  since: string | undefined,
  now: number,
  words: Words,
  locale: string | undefined,
): string | undefined {
  const at = parse(since);
  if (!Number.isFinite(at)) return undefined;
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return s < 60 ? fillWords(words.flows.seconds, { n: s }) : agoText(at, now, locale);
}

/* The page ------------------------------------------------------------------------------------------------------- */

export function FlowsView({ v, pw, ph }: { v: DeskFlowsView; pw: number; ph: number }) {
  const env = useEnv();
  const words = useScreenWords();
  const fw = words.flows;
  const id = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const now = Number.isFinite(parse(v.at)) ? parse(v.at) : Date.now();
  const scale = Math.min(pw / FLOWS_STAGE.width, ph / FLOWS_STAGE.height);
  const stage: CSSProperties = {
    width: FLOWS_STAGE.width,
    height: FLOWS_STAGE.height,
    transform: `translate(${(pw - FLOWS_STAGE.width * scale) / 2}px, ${(ph - FLOWS_STAGE.height * scale) / 2}px) scale(${scale})`,
  };
  const missing = new Set(v.missing ?? []);
  const down = new Set(v.down ?? []);
  const makers = new Map(v.makers.map((m) => [m.id, m]));

  const seats: BenchSeat[] = v.council ? seatOrder(v.council.seats) : restingBench(v.makers);

  // Where the tokens flow now, and the cards they reach: the threads' rows, the council, and the sinks that take some.
  const flows = flowsOf(v, seats);
  const sinks = (['whombat', 'elsewhere'] as const).filter((s) => flows.some((x) => x.to === s));
  const sinkY = (i: number) => ROWS_Y + ROWS_ROOM - (sinks.length - i) * (SINK_H + SINK_GAP) + SINK_GAP;
  const room = ROWS_ROOM - sinks.length * (SINK_H + SINK_GAP);
  const pitch = Math.min(62, room / Math.max(1, v.threads.length));
  const rowH = Math.floor(pitch - 6);
  const tight = rowH < 53;
  const rowOf = new Map(v.threads.map((t, i) => [t.id, i]));
  const ribbons = ribbonsOf(flows, (to) => {
    if (to === 'council') return v.council ? COUNCIL_INLET : undefined;
    if (to === 'whombat' || to === 'elsewhere') {
      const i = sinks.indexOf(to);
      return i < 0 ? undefined : sinkY(i) + SINK_H / 2;
    }
    const i = rowOf.get(to.slice(4));
    return i === undefined ? undefined : Math.round(ROWS_Y + i * pitch + rowH / 2);
  });
  const inflowOf = (to: FlowTo) =>
    flows.filter((x) => x.to === to).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));
  const total = v.makers.reduce((sum, m) => sum + (m.rate ?? 0), 0);
  const measured = v.makers.some((m) => m.rate !== undefined);
  const running = shipRunning(v.ship);

  return (
    <div className={cx(f.page, env.editing && f.still)} data-flows="">
      <div className={f.stage} style={stage}>
        {/* The makers */}
        <div className={f.label} style={{ left: LEFT, top: 6 }}>
          {fw.models}
          {measured && total >= 0.5 && <em>{` · ${whole(total, env.locale)} ${fw.perSecond}`}</em>}
        </div>
        {MAKERS.map((who) => {
          const m = makers.get(who);
          return m ? (
            <MakerCard
              key={who}
              m={m}
              words={fw}
              locale={env.locale}
              live={ribbons.some((r) => r.who === who)}
            />
          ) : null;
        })}
        <Used makers={v.makers} words={fw} locale={env.locale} />
        {v.makers.length === 0 && (missing.has('models') || down.has('models')) && (
          <Note
            text={missing.has('models') ? fw.missing.models : fw.down.models}
            down={!missing.has('models')}
            style={{ left: LEFT, top: 30, width: MODEL_W, height: SUBS_Y + SUBS_H - 30 }}
          />
        )}

        {/* The coding threads */}
        <div className={f.label} style={{ left: CODE_X, top: 6 }}>
          <Mark mark="t3code" name="T3 Code" size={14} />
          T3 Code
          <em>{codeLine(v, fw)}</em>
        </div>
        {v.threads.map((t, i) => (
          <Row
            key={t.id}
            t={t}
            top={Math.round(ROWS_Y + i * pitch)}
            height={rowH}
            tight={tight}
            inflow={inflowOf(`row:${t.id}`)}
            locked={v.locked === true}
            words={words}
            now={now}
            locale={env.locale}
          />
        ))}
        {v.threads.length === 0 && (
          <Note
            text={missing.has('code') ? fw.missing.code : down.has('code') ? fw.down.code : fw.noThreads}
            down={!missing.has('code') && down.has('code')}
            style={{
              left: CODE_X,
              top: ROWS_Y,
              width: CODE_W,
              height: (sinks.length ? sinkY(0) - SINK_GAP : FOOT_Y - 12) - ROWS_Y,
            }}
          />
        )}
        {sinks.map((sink, i) => (
          <SinkCard
            key={sink}
            sink={sink}
            top={sinkY(i)}
            inflow={inflowOf(sink)}
            words={fw}
            locale={env.locale}
          />
        ))}
        <div className={f.foot} style={{ left: CODE_X, top: FOOT_Y, width: CODE_W }}>
          <span className={cx(v.threads.length > 0 && down.has('code') && f.downText)}>
            {v.threads.length > 0 && down.has('code')
              ? fw.down.code
              : v.more
                ? fillWords(fw.more, { n: v.more })
                : ''}
          </span>
          <span>{startedLine(v.threads, fw, env.assistant)}</span>
        </div>

        {/* The council */}
        <div className={f.label} style={{ left: CODE_X, top: COUNCIL_LABEL_Y }}>
          {fw.council}
        </div>
        <Council v={v} seats={seats} fed={inflowOf('council')[0]?.who} words={fw} />

        {/* The builds */}
        <div className={f.label} style={{ left: SHIP_LABEL_X, top: 6 }}>
          {fw.ship}
          <em
            className={cx(down.has('builds') && f.downText, !down.has('builds') && running > 0 && f.liveText)}
          >
            {' · '}
            {down.has('builds')
              ? fw.down.builds
              : running > 0
                ? fillWords(fw.running, { n: running })
                : fw.shipLine}
          </em>
        </div>
        {missing.has('builds') && !v.ship ? (
          <Note
            text={fw.missing.builds}
            style={{ left: SHIP_X, top: 30, width: SHIP_W, height: STATION.apps.y + STATION.apps.h - 30 }}
          />
        ) : (
          <Ship ship={v.ship} words={words} now={now} locale={env.locale} timeZone={env.timeZone} />
        )}

        {/* The tokens */}
        <Chart
          makers={v.makers}
          words={fw}
          locale={env.locale}
          note={missing.has('models') ? fw.missing.models : down.has('models') ? fw.down.models : undefined}
          down={!missing.has('models') && down.has('models')}
        />

        {/* The ribbons, over the cards; the track behind them */}
        <svg
          className={f.wires}
          width={FLOWS_STAGE.width}
          height={FLOWS_STAGE.height}
          viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`}
          aria-hidden="true"
        >
          <defs>
            <clipPath id={`${id}-gap`}>
              <rect x={GAP.x} y={0} width={GAP.w} height={FLOWS_STAGE.height} />
            </clipPath>
          </defs>
          {!missing.has('builds') || v.ship ? <Track ship={v.ship} /> : null}
          <Ribbons ribbons={ribbons} gap={`url(#${id}-gap)`} />
        </svg>
      </div>
    </div>
  );
}

/**
 * The ribbons, each maker's in its colour. A ribbon that starts grows out of its maker's card; one that ends fades and
 * then goes; a width or a place that changes eases to the new one (CSS transitions on `stroke-width` and `d`).
 */
function Ribbons({ ribbons, gap }: { ribbons: readonly Ribbon[]; gap: string }) {
  const shown = useLeaving(ribbons, LEAVE_MS);
  return (
    <>
      {MAKERS.map((who) => {
        const mine = shown.filter((r) => r.who === who);
        if (mine.length === 0) return null;
        return (
          <g key={who} data-maker={who} style={{ '--flow': MAKER_COLOUR[who] } as CSSProperties}>
            {mine.map((r) => {
              const path = { d: `path("${r.d}")` } as CSSProperties;
              return (
                <g
                  key={r.key}
                  className={f.ribbon}
                  data-from={r.who}
                  data-to={r.to}
                  data-leaving={r.leaving || undefined}
                >
                  <path d={r.d} className={f.glow} style={{ ...path, strokeWidth: r.width + 7 }} />
                  <path
                    d={r.d}
                    className={f.casing}
                    style={{ ...path, strokeWidth: r.width + 3 }}
                    clipPath={gap}
                  />
                  <path d={r.d} className={f.body} pathLength={1} style={{ ...path, strokeWidth: r.width }} />
                  <path
                    d={r.d}
                    className={f.pulse}
                    pathLength={PULSE_LENGTH}
                    strokeDasharray={PULSE_DASH}
                    style={
                      {
                        ...path,
                        strokeWidth: r.width + 1,
                        '--dur': `${r.seconds}s`,
                        '--steps': Math.max(2, Math.round(r.seconds * PULSE_STEPS_A_SECOND)),
                      } as CSSProperties
                    }
                  />
                </g>
              );
            })}
          </g>
        );
      })}
    </>
  );
}

/** The items now, and for a while those that were there before and aren't any more, `leaving`, so they can fade. */
function useLeaving<T extends { key: string }>(
  items: readonly T[],
  ms: number,
): (T & { leaving?: boolean })[] {
  const last = useRef(new Map<string, T>());
  const gone = useRef(new Map<string, { item: T; at: number }>());
  const [, rerender] = useState(0);
  const keys = new Set(items.map((i) => i.key));
  for (const [key, item] of last.current)
    if (!keys.has(key) && !gone.current.has(key)) gone.current.set(key, { item, at: Date.now() });
  for (const key of keys) gone.current.delete(key);
  last.current = new Map(items.map((i) => [i.key, i]));
  const leaving = [...gone.current.values()];
  useEffect(() => {
    if (leaving.length === 0) return;
    const timer = setTimeout(() => {
      const until = Date.now() - ms;
      for (const [key, g] of gone.current) if (g.at <= until) gone.current.delete(key);
      rerender((n) => n + 1);
    }, ms);
    return () => clearTimeout(timer);
  });
  return [...items, ...leaving.map((g) => ({ ...g.item, leaving: true }))];
}

function codeLine(v: DeskFlowsView, fw: FlowWords): string {
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  const parts: string[] = [];
  if (atWork) parts.push(atWork === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: atWork }));
  if (v.done) parts.push(fillWords(fw.doneToday, { n: v.done }));
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

function startedLine(threads: readonly DeskFlowThread[], fw: FlowWords, assistant: string): string {
  const n = threads.filter((t) => t.assistant).length;
  return n ? fillWords(fw.started, { assistant, n }) : '';
}

/* The parts ------------------------------------------------------------------------------------------------------ */

/** A quiet note where a part has nothing to show: not connected, or (in amber) not answering just now. */
function Note({ text, down, style }: { text: string; down?: boolean | undefined; style: CSSProperties }) {
  return (
    <div className={cx(f.note, down && f.downText)} style={style}>
      {text}
    </div>
  );
}

function MakerMark({ who, name, size }: { who: DeskFlowWho; name: string; size: number }) {
  return <Mark mark={who === 'other' ? undefined : MAKER_MARK[who]} name={name} size={size} />;
}

function MakerCard({
  m,
  words,
  locale,
  live,
}: {
  m: DeskFlowMaker;
  words: FlowWords;
  locale: string | undefined;
  /** Its output flows somewhere now. */
  live: boolean;
}) {
  const spark = m.minutes?.slice(-MINUTES) ?? [];
  const top = Math.max(1, ...spark);
  const points = spark
    .map(
      (value, i) =>
        `${((i * 180) / Math.max(1, spark.length - 1)).toFixed(1)},${(24 - (value / top) * 22).toFixed(1)}`,
    )
    .join(' ');
  return (
    <div
      className={cx(f.card, f.model)}
      style={{ left: LEFT, top: MODEL_Y[m.id], '--flow': MAKER_COLOUR[m.id] } as CSSProperties}
      data-maker={m.id}
      data-live={live || undefined}
      data-idle={(!live && !m.busy && (m.rate ?? 0) < 0.5) || undefined}
    >
      <div className={f.modelHead}>
        <Mark mark={MAKER_MARK[m.id]} name={m.name} size={22} />
        <span className={f.modelName}>{m.name}</span>
        <span className={f.busy}>{m.busy ? fillWords(words.answering, { n: m.busy }) : words.quiet}</span>
      </div>
      <div className={f.models}>{m.models ?? ' '}</div>
      <div className={f.rate}>
        <b>{m.rate === undefined ? '–' : whole(m.rate, locale)}</b>
        <span>{words.perSecond}</span>
      </div>
      {spark.length > 1 && (
        <svg className={f.spark} viewBox="0 0 180 26" preserveAspectRatio="none" aria-hidden="true">
          <polyline points={points} style={{ stroke: MAKER_COLOUR[m.id] }} />
        </svg>
      )}
    </div>
  );
}

/** “Used this week”: each maker's subscriptions, in the makers' order, as many as fit. */
function Used({
  makers,
  words,
  locale,
}: {
  makers: readonly DeskFlowMaker[];
  words: FlowWords;
  locale: string | undefined;
}) {
  const rows = MAKERS.flatMap((who) => {
    const m = makers.find((x) => x.id === who);
    return (m?.limits ?? []).map((l, i) => ({ key: `${who}-${i}`, who, name: m?.name ?? '', ...l }));
  }).slice(0, SUBS_ROWS);
  if (rows.length === 0) return null;
  return (
    <div className={cx(f.card, f.used)} style={{ left: LEFT, top: SUBS_Y, width: MODEL_W, height: SUBS_H }}>
      <div className={f.usedTitle}>
        <Mark mark="fusebox" name="Fusebox" size={16} />
        {words.used}
      </div>
      {rows.map((r) => (
        <div key={r.key} className={f.usedRow}>
          <Mark mark={MAKER_MARK[r.who]} name={r.name} size={12} />
          <span className={f.usedLabel}>{r.label}</span>
          <span className={f.usedBar}>
            <i style={{ width: `${Math.max(0, Math.min(100, r.pct))}%`, background: MAKER_COLOUR[r.who] }} />
          </span>
          <span className={cx(f.usedPct, r.tone === 'warn' && f.warnText, r.tone === 'bad' && f.badText)}>
            {screenNumberText(r.pct, locale)}&nbsp;%
          </span>
        </div>
      ))}
    </div>
  );
}

function Row({
  t,
  top,
  height,
  tight,
  inflow,
  locked,
  words,
  now,
  locale,
}: {
  t: DeskFlowThread;
  top: number;
  height: number;
  tight: boolean;
  /** The makers' tokens flowing into it now, the most first. */
  inflow: readonly Flow[];
  locked: boolean;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const fw = words.flows;
  // A turn under a minute old is just starting: no time yet.
  const since = parse(t.since) <= now - 60_000 ? elapsed(t.since, now, words, locale) : undefined;
  const meta = [t.model, t.project].filter(Boolean).join(' · ');
  const helpers = Math.min(6, t.helpers ?? 0);
  // Tinted in its own maker's colour while that maker's tokens flow in, else in the colour of what flows in most; a
  // helper of another maker shows that maker's mark by its helpers.
  const fed = inflow.find((x) => x.who === t.who)?.who ?? inflow[0]?.who;
  const others = inflow.filter((x) => x.who !== t.who).map((x) => x.who);
  return (
    <div
      className={cx(f.card, f.row, tight && f.tight)}
      data-state={t.state}
      data-thread={t.id}
      data-fed={fed}
      style={
        {
          left: CODE_X,
          top,
          width: CODE_W,
          height,
          ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
        } as CSSProperties
      }
    >
      <span className={f.dot} style={{ top: height / 2 - 4.5 }} />
      <div className={f.rowTop}>
        <span className={cx(f.title, locked && f.hidden)}>{t.title}</span>
        <span className={f.state}>
          {fw.thread[t.state]}
          {since ? ` · ${since}` : ''}
        </span>
      </div>
      <div className={f.rowBottom}>
        <MakerMark who={t.who} name={t.model ?? t.title} size={13} />
        {meta && <span className={f.meta}>{meta}</span>}
        {helpers > 0 && (
          <span className={f.helpers} role="img" aria-label={fillWords(fw.helpers, { n: t.helpers ?? 0 })}>
            {Array.from({ length: helpers }, (_, i) => `h${i}`).map((k) => (
              <i key={k} />
            ))}
          </span>
        )}
        {others.length > 0 && (
          <span className={f.helperMakers}>
            {others.map((who) => (
              <span key={who} style={{ '--flow': MAKER_COLOUR[who] } as CSSProperties}>
                <Mark mark={MAKER_MARK[who]} name={MAKER_NAME[who]} size={11} />
              </span>
            ))}
          </span>
        )}
        {t.step && <span className={f.step}>{t.step}</span>}
      </div>
    </div>
  );
}

/** Whombat's own name for the sink of its own use, the same in every language, as the makers' are. */
const WHOMBAT = 'Whombat';

/** *Whombat* or *Elsewhere*: a small card the makers' tokens flow into while they go there, with their tokens a second. */
function SinkCard({
  sink,
  top,
  inflow,
  words,
  locale,
}: {
  sink: 'whombat' | 'elsewhere';
  top: number;
  inflow: readonly Flow[];
  words: FlowWords;
  locale: string | undefined;
}) {
  const rate = inflow.reduce((sum, x) => sum + (x.rate ?? 0), 0);
  const measured = inflow.some((x) => x.rate !== undefined);
  const fed = inflow[0]?.who;
  return (
    <div
      className={cx(f.card, f.sinkCard)}
      data-sink={sink}
      style={
        {
          left: CODE_X,
          top,
          height: SINK_H,
          ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
        } as CSSProperties
      }
    >
      {sink === 'whombat' ? <Face size={15} /> : <span className={f.sinkDot} />}
      <span className={f.sinkName}>{sink === 'whombat' ? WHOMBAT : words.elsewhere}</span>
      {measured && (
        <>
          <b>{shortCount(rate, locale)}</b>
          <span className={f.sinkUnit}>{words.perSecond}</span>
        </>
      )}
      {inflow.map((x) => (
        <Mark key={x.who} mark={MAKER_MARK[x.who]} name={MAKER_NAME[x.who]} size={11} />
      ))}
    </div>
  );
}

/** How many build steps run now: the tests, the land, CI, the candidate and the phone apps. */
function shipRunning(ship: DeskFlowShip | undefined): number {
  if (!ship) return 0;
  const jobs = [
    ...ship.tests,
    ...ship.ci,
    ...(ship.land.now ? [ship.land.now] : []),
    ...(ship.release.candidate ? [ship.release.candidate] : []),
    ...ship.apps.map((a) => a.job),
  ];
  return jobs.filter((j) => j.state === 'running').length;
}

/** How a station is: lit while something there runs, quiet (dimmed) while nothing does and nothing needs anyone. */
function stationState(jobs: readonly (DeskFlowJob | undefined)[]): 'live' | 'idle' | undefined {
  const there = jobs.filter((j): j is DeskFlowJob => !!j);
  if (there.some((j) => j.state === 'running')) return 'live';
  if (there.some((j) => j.state === 'failed' || j.state === 'waiting' || j.state === 'queued'))
    return undefined;
  return 'idle';
}

/** Three dots over a thinking elder's shoulder, as the council card draws them. */
const THOUGHT = (
  <svg viewBox="0 0 34 30" aria-hidden="true">
    <g fill="currentColor">
      <circle data-dot="1" cx="5" cy="25" r="3.4" />
      <circle data-dot="2" cx="16" cy="17" r="4" />
      <circle data-dot="3" cx="28" cy="7" r="4.8" />
    </g>
  </svg>
);

function Council({
  v,
  seats,
  fed,
  words,
}: {
  v: DeskFlowsView;
  seats: BenchSeat[];
  /** The maker whose tokens flow into it most now. */
  fed: DeskFlowMakerId | undefined;
  words: FlowWords;
}) {
  const env = useEnv();
  const c = v.council;
  const round = c?.round
    ? c.rounds
      ? fillWords(words.round, { i: c.round, n: c.rounds })
      : fillWords(words.roundOnly, { i: c.round })
    : '';
  const room: CSSProperties = {
    left: ROOM.x,
    top: ROOM.y,
    width: ROOM.w,
    height: ROOM.h,
    ...(env.councilRoom ? { '--room-painting': `url("${env.councilRoom}")` } : {}),
    '--seats': Math.max(1, seats.length),
  } as CSSProperties;
  const makerName = (who: DeskFlowWho) =>
    who === 'other' ? undefined : (v.makers.find((m) => m.id === who)?.name ?? MAKER_NAME[who]);
  return (
    <>
      <div
        className={cx(f.card, f.councilCard)}
        style={
          {
            left: CODE_X,
            top: COUNCIL_Y,
            width: CODE_W,
            height: COUNCIL_H,
            ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
          } as CSSProperties
        }
        data-council=""
        data-fed={fed}
      />
      <div className={f.councilHead} style={{ left: CODE_X + 16, top: COUNCIL_Y + 7, width: CODE_W - 32 }}>
        <span className={cx(f.topic, (!c || v.locked) && f.quietText)}>{c ? c.topic : words.noCouncil}</span>
        {round && <span className={f.round}>{round}</span>}
      </div>
      <div className={cx(f.room, env.councilRoom && f.painted)} style={room} data-resting={!c || undefined}>
        <div className={f.elders} aria-hidden="true">
          {seats.map((seat, i) => {
            const src = env.elderPicture?.(seat.elder, seat.pose);
            const size = elderSize(seats.length);
            return (
              // Seats keep their places while the council sits; two may have the same model.
              // biome-ignore lint/suspicious/noArrayIndexKey: a seat has no id of its own
              <span key={i} className={f.elder} data-pose={seat.pose} style={{ width: size, height: size }}>
                {src ? (
                  <img src={src} alt="" width={size} height={size} decoding="async" draggable={false} />
                ) : (
                  <span className={f.blank} />
                )}
                {seat.pose === 'thinking' && <span className={f.thought}>{THOUGHT}</span>}
              </span>
            );
          })}
        </div>
        <ul className={f.bench}>
          {seats.map((seat, i) => {
            const maker = makerName(seat.who);
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a seat has no id of its own
              <li key={i} className={f.plaque} data-pose={seat.pose}>
                <span className={f.plaqueName}>{seat.model}</span>
                {maker && maker !== seat.model && (
                  <span className={f.plaqueMaker}>
                    <MakerMark who={seat.who} name={maker} size={11} />
                    {maker}
                  </span>
                )}
                <span className={f.plaqueState}>
                  {(seat.pose === 'agrees' || seat.pose === 'doubts') && seat.score !== undefined && (
                    <>
                      <b>{seat.score}/10</b>
                      {' · '}
                    </>
                  )}
                  <span
                    className={cx(
                      seat.pose === 'agrees' && f.plaqueOk,
                      seat.pose === 'doubts' && f.plaqueWarn,
                    )}
                  >
                    {words.pose[seat.pose]}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

/* The builds ----------------------------------------------------------------------------------------------------- */

function jobEnd(job: DeskFlowJob, words: Words, now: number, timeZone: string | undefined, locale?: string) {
  const fw = words.flows;
  switch (job.state) {
    case 'running': {
      const since = elapsed(job.at, now, words, locale);
      return since ?? (job.progress === undefined ? fw.job.running : `${job.progress} %`);
    }
    case 'passed': {
      const at = parse(job.at);
      return (
        <span className={f.okText}>
          {fw.job.passed}
          {Number.isFinite(at) ? ` ${clockText(at, timeZone, locale)}` : ''}
        </span>
      );
    }
    case 'failed':
      return <span className={f.badText}>{fw.job.failed}</span>;
    case 'waiting':
      return <span className={f.warnText}>{fw.job.waiting}</span>;
    case 'queued':
      return <span className={f.quietText}>{fw.job.queued}</span>;
    default:
      return <span className={f.quietText}>{fw.job.idle}</span>;
  }
}

function Progress({ pct, state }: { pct: number | undefined; state: DeskFlowJob['state'] }) {
  const p = state === 'passed' ? 100 : Math.max(0, Math.min(100, pct ?? 0));
  return (
    <div className={f.progress}>
      <i style={{ width: `${p}%` }} data-state={state} />
    </div>
  );
}

function Lane({
  job,
  words,
  now,
  timeZone,
  locale,
}: {
  job: DeskFlowJob;
  words: Words;
  now: number;
  timeZone: string | undefined;
  locale: string | undefined;
}) {
  const what = [job.what, job.step].filter(Boolean).join(' · ');
  const bar = job.state === 'running' || job.progress !== undefined;
  return (
    <div className={f.lane}>
      <span className={f.who}>{job.label}</span>
      <span className={f.what}>
        <span className={f.whatText}>{what || ' '}</span>
        {bar && <Progress pct={job.progress} state={job.state} />}
      </span>
      <span className={f.end}>{jobEnd(job, words, now, timeZone, locale)}</span>
    </div>
  );
}

/** Running jobs first, then the rest in their order. */
const busyFirst = (jobs: readonly DeskFlowJob[]) =>
  [...jobs].sort((a, b) => Number(b.state === 'running') - Number(a.state === 'running'));

function Station({
  at,
  name,
  state,
  right,
  children,
  className,
}: {
  at: { y: number; h: number };
  name: string;
  /** Lit while something runs there, dimmed while all is quiet. */
  state: 'live' | 'idle' | undefined;
  right?: ReactNode;
  children?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div
      className={cx(f.card, f.station, className)}
      style={{ left: SHIP_X, top: at.y, width: SHIP_W, height: at.h }}
      data-state={state}
    >
      <div className={f.stationHead}>
        <span className={f.stationName}>
          {state === 'live' && <i className={f.light} />}
          {name}
        </span>
        {right ? <span className={f.stationRight}>{right}</span> : null}
      </div>
      {children}
    </div>
  );
}

function Ship({
  ship,
  words,
  now,
  locale,
  timeZone,
}: {
  ship: DeskFlowShip | undefined;
  words: Words;
  now: number;
  locale: string | undefined;
  timeZone: string | undefined;
}) {
  const fw = words.flows;
  const tests = busyFirst(ship?.tests ?? []);
  const ci = busyFirst(ship?.ci ?? []);
  const land = ship?.land ?? { queue: [] };
  const release = ship?.release ?? {};
  // A job's place in its list is its key: two machines may run the same label.
  const lane = (job: DeskFlowJob, i: number) => (
    <Lane key={i} job={job} words={words} now={now} timeZone={timeZone} locale={locale} />
  );
  const chips = [...(land.now ? [land.now.what ?? land.now.label] : []), ...land.queue];
  const shown = chips.slice(0, 3);
  const cand = release.candidate;
  return (
    <>
      <Station
        at={STATION.tests}
        name={fw.tests}
        state={stationState(tests)}
        right={tests.length > 2 ? `+${tests.length - 2}` : undefined}
      >
        {tests.slice(0, 2).map(lane)}
      </Station>
      <Station
        at={STATION.land}
        name={fw.land}
        state={stationState([land.now])}
        right={
          land.now
            ? [land.now.what ?? land.now.label, land.now.step ?? fw.job[land.now.state]].join(' · ')
            : chips.length === 0
              ? fw.nothingWaiting
              : undefined
        }
      >
        <div className={f.queue}>
          {shown.map((q, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a branch may wait twice
            <span key={i} className={cx(i === 0 && land.now && f.first)}>
              {q}
            </span>
          ))}
          {chips.length > shown.length && (
            <span className={f.count}>{fillWords(fw.queued, { n: chips.length - shown.length })}</span>
          )}
        </div>
      </Station>
      <Station at={STATION.ci} name={fw.ci} state={stationState(ci)}>
        {ci.slice(0, 2).map(lane)}
      </Station>
      <Station at={STATION.release} name={fw.release} state={stationState([cand])} right={fw.releaseLine}>
        <div className={f.release}>
          <div>
            <div className={f.relKey}>{fw.candidate}</div>
            <div className={f.relValue}>{cand ? cand.label : '–'}</div>
            {cand && <Steps job={cand} />}
            <div className={f.relWhat}>{cand ? (cand.step ?? fw.job[cand.state]) : fw.nothingBuilding}</div>
          </div>
          <div>
            <div className={f.relKey}>{fw.beta}</div>
            <div className={f.relValue}>{release.beta?.version ?? '–'}</div>
            <div className={f.relWhat}>{whenText(release.beta?.at, now, words, timeZone, locale)}</div>
          </div>
          <div className={f.production}>
            <div className={f.relKey}>{fw.production}</div>
            <div className={f.relValue}>{release.production?.version ?? '–'}</div>
            <div className={f.relWhat}>{fw.onYourWord}</div>
          </div>
        </div>
      </Station>
      <div
        className={cx(f.card, f.station, f.apps)}
        style={{ left: SHIP_X, top: STATION.apps.y, width: SHIP_W, height: STATION.apps.h }}
        data-state={stationState((ship?.apps ?? []).slice(0, 2).map((a) => a.job))}
      >
        {(ship?.apps ?? []).slice(0, 2).map((app) => (
          <div key={app.platform} className={f.app} data-state={stationState([app.job])}>
            <Mark
              mark={app.platform === 'android' ? 'android' : 'iphone'}
              name={fw.apps[app.platform]}
              size={26}
            />
            <div>
              <div className={f.appTop}>
                <b>{fw.apps[app.platform]}</b>
                {app.version && <span className={f.appVersion}>{app.version}</span>}
                {app.to && <span className={f.appTo}>→ {app.to}</span>}
              </div>
              <div className={f.appPhase}>
                <span>{app.job.step ?? fw.job[app.job.state]}</span>
                <span>
                  {app.job.state === 'running' && app.job.progress !== undefined
                    ? `${app.job.progress} %`
                    : jobEnd(app.job, words, now, timeZone, locale)}
                </span>
              </div>
              <Progress pct={app.job.progress} state={app.job.state} />
              <div className={f.appWho}>
                {[
                  app.job.label,
                  app.job.state === 'running' ? elapsed(app.job.at, now, words, locale) : undefined,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** A candidate's way in three parts (build, deploy, publish) by how far it is. */
function Steps({ job }: { job: DeskFlowJob }) {
  const p = job.state === 'passed' ? 100 : Math.max(0, Math.min(100, job.progress ?? 0));
  return (
    <div className={f.steps}>
      {[0, 1, 2].map((i) => {
        const done = p >= ((i + 1) * 100) / 3;
        const now = !done && p >= (i * 100) / 3 && job.state !== 'passed';
        return <i key={i} data-done={done || undefined} data-now={now || undefined} data-state={job.state} />;
      })}
    </div>
  );
}

/** When a release got there: “since 13:58” within the day, else how long ago. */
function whenText(
  iso: string | undefined,
  now: number,
  words: Words,
  timeZone: string | undefined,
  locale: string | undefined,
): string {
  const at = parse(iso);
  if (!Number.isFinite(at)) return ' ';
  const clock = now - at < 20 * 3600_000 ? clockText(at, timeZone, locale) : agoText(at, now, locale);
  return fillWords(words.flows.since, { clock });
}

/** The track down the builds' side: a stop at each station and each phone app. */
function Track({ ship }: { ship: DeskFlowShip | undefined }) {
  const apps = (ship?.apps ?? []).slice(0, 2);
  const stops: [string, number, 'live' | 'idle' | undefined][] = [
    ['tests', STOPS.tests, stationState(ship?.tests ?? [])],
    ['land', STOPS.land, stationState([ship?.land.now])],
    ['ci', STOPS.ci, stationState(ship?.ci ?? [])],
    ['release', STOPS.release, stationState([ship?.release.candidate])],
    ...apps.map((a, i): [string, number, 'live' | 'idle' | undefined] => [
      a.platform,
      STOPS.apps[i] ?? 0,
      stationState([a.job]),
    ]),
  ];
  const last = stops.at(-1)?.[1] ?? STOPS.release;
  return (
    <g data-track="">
      <path d={`M ${TRACK_X} ${STOPS.tests} L ${TRACK_X} ${last}`} className={f.track} />
      {stops.map(([key, y, state]) => (
        <circle
          key={key}
          cx={TRACK_X}
          cy={y}
          r={state === 'live' ? 6 : 5}
          className={f.stop}
          data-state={state}
        />
      ))}
    </g>
  );
}

/* The chart ------------------------------------------------------------------------------------------------------ */

/** A grid step that leaves two or three lines under `max`: 1, 2 or 5 times a power of ten. */
export function gridStep(max: number): number {
  const raw = max / 3;
  const ten = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  return ([1, 2, 5, 10].map((k) => k * ten).find((s) => s >= raw) ?? 10 * ten) || 1;
}

function Chart({
  makers,
  words,
  locale,
  note,
  down,
}: {
  makers: readonly DeskFlowMaker[];
  words: FlowWords;
  locale: string | undefined;
  note: string | undefined;
  down: boolean;
}) {
  const w = PLOT.w - PLOT.left - PLOT.right;
  const h = PLOT.h - PLOT.top - PLOT.bottom;
  // Each maker's minutes, the newest at the right end.
  const series = MAKERS.map((who) => {
    const m = makers.find((x) => x.id === who);
    const minutes = (m?.minutes ?? []).slice(-MINUTES);
    const values = Array.from({ length: MINUTES }, (_, i) => minutes[i - (MINUTES - minutes.length)] ?? 0);
    return { who, name: m?.name ?? MAKER_NAME[who], has: minutes.length > 0, values };
  }).filter((s) => s.has);
  const totals = Array.from({ length: MINUTES }, (_, i) =>
    series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0),
  );
  const max = Math.max(1, ...totals) * 1.12;
  const X = (i: number) => PLOT.left + (i * w) / (MINUTES - 1);
  const Y = (value: number) => PLOT.top + h - (value / max) * h;
  const step = gridStep(max);
  const grid: number[] = [];
  if (series.length) for (let value = step; value < max && grid.length < 4; value += step) grid.push(value);

  let lower: number[] = Array.from({ length: MINUTES }, () => 0);
  const bands = series.map((s) => {
    const upper = lower.map((v, i) => v + (s.values[i] ?? 0));
    const top = upper.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' L ');
    const bottom = lower
      .map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`)
      .reverse()
      .join(' L ');
    const end = (Y(upper[MINUTES - 1] ?? 0) + Y(lower[MINUTES - 1] ?? 0)) / 2;
    lower = upper;
    return { who: s.who, name: s.name, area: `M ${top} L ${bottom} Z`, edge: `M ${top}`, end };
  });
  // The names at the right end, by their bands, never touching.
  const ends = [...bands].sort((a, b) => a.end - b.end).map((b) => ({ who: b.who, name: b.name, y: b.end }));
  for (let i = 1; i < ends.length; i++) {
    const was = ends[i - 1];
    const it = ends[i];
    if (was && it && it.y - was.y < 12) it.y = was.y + 12;
  }

  return (
    <div
      className={cx(f.card, f.chart)}
      style={{ left: CHART.x, top: CHART.y, width: CHART.w, height: CHART.h }}
    >
      <div className={f.chartTitle}>{words.chart}</div>
      <div className={f.chartSub}>{words.lastHour}</div>
      <div className={f.legend}>
        {MAKERS.map((who) => {
          const name = makers.find((m) => m.id === who)?.name ?? MAKER_NAME[who];
          return (
            <span key={who}>
              <Mark mark={MAKER_MARK[who]} name={name} size={12} />
              {name}
            </span>
          );
        })}
      </div>
      <svg
        className={f.plot}
        style={{ left: PLOT.x, top: PLOT.y }}
        width={PLOT.w}
        height={PLOT.h}
        viewBox={`0 0 ${PLOT.w} ${PLOT.h}`}
        role="img"
        aria-label={words.chartLabel}
      >
        {grid.map((value) => (
          <g key={value}>
            <line x1={PLOT.left} x2={PLOT.left + w} y1={Y(value)} y2={Y(value)} className={f.gridLine} />
            <text x={PLOT.left + w + 4} y={Y(value) + 3} className={f.axis}>
              {shortCount(value, locale)}
            </text>
          </g>
        ))}
        <line x1={PLOT.left} x2={PLOT.left + w} y1={PLOT.top + h} y2={PLOT.top + h} className={f.baseLine} />
        {bands.map((b) => (
          <g key={b.who}>
            <path d={b.area} style={{ fill: MAKER_COLOUR[b.who] }} className={f.area} />
            <path d={b.edge} className={f.edge} />
          </g>
        ))}
        {ends.map((e) => (
          <text key={e.who} x={PLOT.left + w + 40} y={e.y + 3} className={f.endName}>
            {e.name}
          </text>
        ))}
        <text x={PLOT.left} y={PLOT.h - 2} className={f.axis}>
          {fillWords(words.minAgo, { n: 60 })}
        </text>
        <text x={X(29.5)} y={PLOT.h - 2} className={f.axis} textAnchor="middle">
          {fillWords(words.minAgo, { n: 30 })}
        </text>
        <text x={PLOT.left + w} y={PLOT.h - 2} className={f.axis} textAnchor="end">
          {words.now}
        </text>
        {note && (
          <text
            x={PLOT.left + (bands.length ? 0 : w / 2)}
            y={bands.length ? PLOT.top - 6 : PLOT.top + h / 2 + 4}
            textAnchor={bands.length ? 'start' : 'middle'}
            className={cx(f.chartNote, down && f.downFill)}
          >
            {note}
          </text>
        )}
      </svg>
    </div>
  );
}
