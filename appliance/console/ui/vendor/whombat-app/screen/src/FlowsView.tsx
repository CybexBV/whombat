/**
 * The Software page (Whombat software-page.md): software work as live flows. Along the top, one sentence of what goes
 * on now and the newest thing that happened. Under it a lane per AI maker: its card on the left (its tokens a second,
 * its last hour, its week) and its coding threads in T3 Code on the right. Its tokens run as ribbons from the card into
 * each thread they feed (a helper's into its thread in another lane), into the chip of what goes to Whombat and
 * elsewhere at the lane's foot, and down to its elder on the council's card. On the right the builds on their way to
 * Beta, Production and the phones; under them the machines the work runs on, their processor and memory now and over
 * the last hour, and what of this page runs there. What is at work is lit, what is idle is dimmed.
 *
 * Drawn once in a fixed stage of 1400 × 820 and scaled as one to the widget's box, centred, so every size from 6 × 4 to
 * 16 × 9 cells is the same page. A ribbon is a faint line on a Bézier path, side by side with the others where it
 * leaves its maker and where it joins its card, with dots flowing along it: two strings of them, all one size, the
 * second a shade lighter and a little faster, so it slips through the first and the stream draws together and apart
 * as it flows; closer together and faster as more tokens flow. Each string is one path's dash pattern of round dots,
 * moved by a CSS animation of its offset. A ribbon draws in, moves to a new place and fades out with CSS transitions.
 * Where the screen asks for reduced motion (the box's kiosk does: it draws in software) the dots move in steps, about
 * 20 a second. The elders' thought dots pulse while they think, a live station's light and a flowing thread's dot
 * blink in two steps. No script runs per frame.
 */
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { Council } from './FlowsCouncil';
import { Machines } from './FlowsMachines';
import { MakerMark, Note } from './FlowsParts';
import { Ship, ShipLabel } from './FlowsShip';
import f from './flows.module.css';
import {
  AXIS_H,
  BAND_Y,
  type BenchSeat,
  CARD_HEAD,
  CARD_PAD_B,
  CARD_PAD_T,
  CODE_W,
  CODE_X,
  FLOWS_STAGE,
  type Flow,
  type FlowTo,
  flowsOf,
  LABEL_Y,
  LANE_GAP,
  LANES_H,
  LANES_Y,
  type Lane,
  LEAVE_MS,
  LEFT,
  lanesOf,
  MAKER_COLOUR,
  MAKER_MARK,
  MAKER_NAME,
  MAKER_W,
  MAKERS,
  NOW_H,
  PAD_T,
  RIGHT,
  type Ribbon,
  ROW_GAP,
  ROW_H,
  r1,
  restingBench,
  ribbonsOf,
  SHIP_W,
  SHIP_X,
  SINK_H,
  SPARK_GAP,
  STEPS_A_SECOND,
  seatOrder,
  seatX,
  tightCard,
  WEEK_H,
  XT,
} from './flowsLayout';
import {
  elapsed,
  type FlowWords,
  newsText,
  nowSentence,
  parse,
  shortCount,
  type Words,
  whole,
} from './flowsText';
import { cx, Face, Mark, useEnv, useScreenWords } from './parts';
import type { DeskFlowMaker, DeskFlowMakerId, DeskFlowsView, DeskFlowThread, DeskFlowWho } from './types';
import { agoText, fillWords, screenNumberText } from './words';

/* The page ------------------------------------------------------------------------------------------------------- */

export function FlowsView({ v, pw, ph }: { v: DeskFlowsView; pw: number; ph: number }) {
  const env = useEnv();
  const words = useScreenWords();
  const fw = words.flows;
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

  // Where the tokens flow now, and the cards they reach: the threads' rows, the elders, the sinks' chips.
  const flows = flowsOf(v, seats);
  const lanes = lanesOf(v, (who) =>
    flows.some((x) => x.who === who && (x.to === 'whombat' || x.to === 'elsewhere')),
  );
  const laneOf = new Map(lanes.map((l) => [l.who, l]));
  const rowY = new Map<string, number>();
  for (const lane of lanes)
    lane.threads.forEach((t, i) => {
      rowY.set(t.id, lane.y + PAD_T + i * (ROW_H + ROW_GAP));
    });
  const sinkY = (lane: Lane) => lane.y + PAD_T + lane.threads.length * (ROW_H + ROW_GAP);
  const ribbons = ribbonsOf(
    flows,
    (who) => {
      const lane = laneOf.get(who);
      return lane ? lane.y + lane.h / 2 : undefined;
    },
    (flow) => {
      if (flow.to === 'council') {
        if (!v.council) return undefined;
        const i = seats.findIndex((s) => s.who === flow.who && s.pose === 'thinking');
        const at = i < 0 ? seats.findIndex((s) => s.who === flow.who) : i;
        return at < 0 ? undefined : { at: `seat:${at}`, side: 'top', x: seatX(at, seats.length), y: BAND_Y };
      }
      if (flow.to === 'whombat' || flow.to === 'elsewhere') {
        const lane = laneOf.get(flow.who);
        return lane?.sinks
          ? { at: `sinks:${flow.who}`, side: 'left', x: XT, y: sinkY(lane) + SINK_H / 2 }
          : undefined;
      }
      const y = rowY.get(flow.to.slice(4));
      return y === undefined ? undefined : { at: flow.to, side: 'left', x: XT, y: y + ROW_H / 2 };
    },
  );
  const inflowOf = (to: FlowTo) =>
    flows.filter((x) => x.to === to).sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));
  const total = v.makers.reduce((sum, m) => sum + (m.rate ?? 0), 0);
  const measured = v.makers.some((m) => m.rate !== undefined);
  const hidden = lanes.reduce((n, l) => n + l.hidden, 0);
  const noThreads = v.threads.length === 0;

  return (
    <div className={f.page} data-flows="" data-still={env.editing ? '' : undefined}>
      <div className={f.stage} style={stage}>
        <NowLine v={v} words={words} now={now} locale={env.locale} />

        {/* The makers and their threads */}
        <div className={f.label} style={{ left: LEFT, top: LABEL_Y, width: CODE_X - LEFT - 16 }}>
          {fw.models}
          {lanes.length > 0 && down.has('models') ? (
            <em className={f.downText}>{fw.down.models}</em>
          ) : (
            measured &&
            total >= 0.5 && (
              <em>
                <b>{whole(total, env.locale)}</b> {fw.perSecond}
              </em>
            )
          )}
        </div>
        <div className={f.label} style={{ left: CODE_X, top: LABEL_Y, width: CODE_W }}>
          <Mark mark="t3code" name="T3 Code" size={14} />
          T3 Code
          <em className={cx(!noThreads && down.has('code') && f.downText)}>
            {!noThreads && down.has('code') ? fw.down.code : codeLine(v, hidden, fw)}
          </em>
          <span className={f.labelRight}>{startedLine(v.threads, fw, env.assistant)}</span>
        </div>
        {lanes.map((lane, i) => (
          <LaneView
            key={lane.who}
            lane={lane}
            last={i === lanes.length - 1}
            maker={lane.who === 'other' ? undefined : makers.get(lane.who)}
            live={lane.who !== 'other' && ribbons.some((r) => r.who === lane.who)}
            flows={flows}
            inflowOf={inflowOf}
            sinkTop={sinkY(lane)}
            locked={v.locked === true}
            words={words}
            now={now}
            locale={env.locale}
            assistant={env.assistant}
          />
        ))}
        {lanes.length === 0 && (missing.has('models') || down.has('models')) && (
          <Note
            text={missing.has('models') ? fw.missing.models : fw.down.models}
            down={!missing.has('models')}
            style={{ left: LEFT, top: LANES_Y, width: MAKER_W, height: LANES_H }}
          />
        )}
        {noThreads && (
          <Note
            text={missing.has('code') ? fw.missing.code : down.has('code') ? fw.down.code : fw.noThreads}
            sub={
              !missing.has('code') && !down.has('code') && v.done
                ? fillWords(fw.doneToday, { n: v.done })
                : undefined
            }
            down={!missing.has('code') && down.has('code')}
            quiet={!missing.has('code') && !down.has('code')}
            style={{ left: CODE_X, top: LANES_Y, width: CODE_W, height: LANES_H }}
          />
        )}

        {/* The builds */}
        <ShipLabel v={v} words={fw} down={down.has('builds')} />
        {missing.has('builds') && !v.ship ? (
          <Note
            text={fw.missing.builds}
            style={{ left: SHIP_X, top: LANES_Y, width: SHIP_W, height: LANES_H }}
          />
        ) : (
          <Ship ship={v.ship} words={words} now={now} locale={env.locale} timeZone={env.timeZone} />
        )}

        {/* The council */}
        <Council v={v} seats={seats} inflow={inflowOf('council')} words={fw} />

        {/* The machines */}
        <Machines v={v} words={words} now={now} locale={env.locale} />

        {/* The ribbons, over the cards */}
        <svg
          className={f.wires}
          width={FLOWS_STAGE.width}
          height={FLOWS_STAGE.height}
          viewBox={`0 0 ${FLOWS_STAGE.width} ${FLOWS_STAGE.height}`}
          aria-hidden="true"
        >
          <Ribbons ribbons={ribbons} />
        </svg>
      </div>
    </div>
  );
}

/**
 * The ribbons, each maker's in its colour: a faint line, and on it two strings of dots that run along it (a dash
 * pattern of round dots whose offset a CSS animation moves). A ribbon that starts draws its line out of its maker's
 * card; one that ends fades and then goes; a path that changes eases to the new one (CSS transitions on `d`).
 */
function Ribbons({ ribbons }: { ribbons: readonly Ribbon[] }) {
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
              const { gap, seconds, shadeSeconds } = r.beads;
              const run = (s: number) =>
                ({
                  ...path,
                  '--gap': gap,
                  animationDuration: `${s}s`,
                  '--steps': Math.max(2, Math.round(s * STEPS_A_SECOND)),
                }) as CSSProperties;
              return (
                <g
                  key={r.key}
                  className={f.ribbon}
                  data-from={r.who}
                  data-to={r.at}
                  data-leaving={r.leaving || undefined}
                >
                  <path d={r.d} className={f.track} pathLength={1} style={path} />
                  <path d={r.d} className={f.beads} strokeDasharray={`0 ${gap}`} style={run(seconds)} />
                  {/* The lighter string starts halfway between the other's dots, where it stands when nothing moves. */}
                  <path
                    d={r.d}
                    className={f.beads}
                    data-shade=""
                    strokeDasharray={`0 ${gap}`}
                    strokeDashoffset={-gap / 2}
                    style={{ ...run(shadeSeconds), animationDelay: `${-shadeSeconds / 2}s` }}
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

function codeLine(v: DeskFlowsView, hidden: number, fw: FlowWords): string {
  const atWork = v.threads.filter((t) => t.state !== 'waiting').length + (v.more ?? 0);
  const parts: string[] = [];
  if (atWork) parts.push(atWork === 1 ? fw.threadsOne : fillWords(fw.threadsMany, { n: atWork }));
  if (v.done) parts.push(fillWords(fw.doneToday, { n: v.done }));
  const more = hidden + (v.more ?? 0);
  if (more) parts.push(fillWords(fw.more, { n: more }));
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}

function startedLine(threads: readonly DeskFlowThread[], fw: FlowWords, assistant: string): string {
  const n = threads.filter((t) => t.assistant).length;
  return n ? fillWords(fw.started, { assistant, n }) : '';
}

/* The sentence at the top ---------------------------------------------------------------------------------------- */

function NowLine({
  v,
  words,
  now,
  locale,
}: {
  v: DeskFlowsView;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const fw = words.flows;
  const say = nowSentence(v, fw);
  const busy = v.threads.some((t) => t.state !== 'waiting') || !!v.council;
  const news = v.news;
  const at = parse(news?.at);
  const ago = Number.isFinite(at)
    ? now - at < 60_000
      ? fw.justNow
      : fillWords(fw.ago, { ago: agoText(at, now, locale) })
    : '';
  const text = news ? newsText(news, fw) : '';
  return (
    <div className={f.now} style={{ left: LEFT, top: 0, width: RIGHT - LEFT, height: NOW_H }}>
      <span className={f.nowLive} data-busy={busy || undefined}>
        <i />
        {v.title}
      </span>
      <span className={f.say}>{say}</span>
      {news && (
        <span className={f.news} data-news={news.kind}>
          <span className={f.newsAgo}>{ago}</span>
          {/* A new event comes in once, lit; the same one stays still. */}
          <b key={`${news.kind}|${news.at}|${text}`} className={f.newsText}>
            {text}
          </b>
        </span>
      )}
    </div>
  );
}

function LaneView({
  lane,
  last,
  maker,
  live,
  flows,
  inflowOf,
  sinkTop,
  locked,
  words,
  now,
  locale,
  assistant,
}: {
  lane: Lane;
  last: boolean;
  maker: DeskFlowMaker | undefined;
  live: boolean;
  flows: readonly Flow[];
  inflowOf: (to: FlowTo) => Flow[];
  sinkTop: number;
  locked: boolean;
  words: Words;
  now: number;
  locale: string | undefined;
  assistant: string;
}) {
  const who = lane.who;
  const sink = (to: 'whombat' | 'elsewhere') => flows.filter((x) => x.who === who && x.to === to);
  return (
    <>
      <MakerCard
        who={who}
        m={maker}
        threads={lane.threads}
        top={lane.y}
        height={lane.h}
        words={words.flows}
        locale={locale}
        live={live}
      />
      {lane.threads.map((t, i) => (
        <Row
          key={t.id}
          t={t}
          top={lane.y + PAD_T + i * (ROW_H + ROW_GAP)}
          inflow={inflowOf(`row:${t.id}`)}
          locked={locked}
          words={words}
          now={now}
          locale={locale}
          assistant={assistant}
        />
      ))}
      {lane.sinks && who !== 'other' && (
        <SinkChip
          who={who}
          top={sinkTop}
          whombat={sink('whombat')}
          elsewhere={sink('elsewhere')}
          words={words.flows}
          locale={locale}
        />
      )}
      {!last && (
        <div
          className={f.laneLine}
          style={{ left: CODE_X, top: lane.y + lane.h + LANE_GAP / 2, width: CODE_W }}
        />
      )}
    </>
  );
}

function MakerCard({
  who,
  m,
  threads,
  top,
  height,
  words,
  locale,
  live,
}: {
  who: DeskFlowWho;
  m: DeskFlowMaker | undefined;
  threads: readonly DeskFlowThread[];
  top: number;
  height: number;
  words: FlowWords;
  locale: string | undefined;
  /** Its output flows somewhere now. */
  live: boolean;
}) {
  const name = who === 'other' ? words.others : (m?.name ?? MAKER_NAME[who]);
  const models =
    m?.models ?? [...new Set(threads.map((t) => t.model).filter((x): x is string => !!x))].join(' · ');
  // The week only where the card has room for it (a busy page leaves a quiet maker's card at its tightest).
  const limits = height >= tightCard(true) ? (m?.limits ?? []).slice(0, 4) : [];
  const spark = m?.minutes?.slice(-60) ?? [];
  const room =
    height - CARD_PAD_T - CARD_PAD_B - CARD_HEAD - (limits.length ? WEEK_H + 4 : 0) - SPARK_GAP - 2;
  const axis = room >= 64;
  const sparkH = Math.floor(room - (axis ? AXIS_H : 0));
  const busy = m?.busy ?? 0;
  const colour = who === 'other' ? undefined : MAKER_COLOUR[who];
  const most = limits.reduce<(typeof limits)[number] | undefined>(
    (a, l) => (!a || l.pct > a.pct ? l : a),
    undefined,
  );
  return (
    <div
      className={cx(f.card, f.maker)}
      style={
        {
          left: LEFT,
          top,
          width: MAKER_W,
          height,
          ...(colour ? { '--flow': colour } : {}),
        } as CSSProperties
      }
      data-maker={who}
      data-live={live || undefined}
      data-idle={(!live && !busy && (m?.rate ?? 0) < 0.5 && threads.length === 0) || undefined}
    >
      <div className={f.makerHead}>
        <MakerMark who={who} name={name} size={18} />
        <span className={f.makerName}>{name}</span>
        {m && <span className={f.busy}>{busy ? fillWords(words.answering, { n: busy }) : words.quiet}</span>}
      </div>
      <div className={f.models}>{models || ' '}</div>
      {who !== 'other' && (
        <div className={f.rate}>
          {m?.rate !== undefined ? (
            <>
              <b>{whole(m.rate, locale)}</b>
              <span>{words.perSecond}</span>
            </>
          ) : (
            <b className={f.rateNone}>–</b>
          )}
        </div>
      )}
      {spark.length > 1 && sparkH >= 8 && <Spark values={spark} height={sparkH} colour={colour} />}
      {spark.length > 1 && sparkH >= 8 && axis && (
        <div className={f.sparkAxis}>
          <span>{words.machine.hourAgo}</span>
          <span>{words.now}</span>
        </div>
      )}
      {limits.length > 0 && (
        <div className={f.week}>
          <span className={f.weekBars}>
            {limits.map((l, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: two subscriptions may share a label
                key={i}
                className={f.weekBar}
                role="img"
                aria-label={fillWords(words.weekBar, {
                  label: l.label,
                  pct: screenNumberText(l.pct, locale),
                })}
                data-tone={l.tone}
              >
                <i style={{ width: `${Math.max(0, Math.min(100, l.pct))}%` }} />
              </span>
            ))}
          </span>
          {most && (
            <span
              className={cx(f.weekPct, most.tone === 'warn' && f.warnText, most.tone === 'bad' && f.badText)}
            >
              {screenNumberText(most.pct, locale)}&nbsp;%
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** A maker's last hour, a minute at a time: a soft area under a line, its newest minute at the right. */
function Spark({
  values,
  height,
  colour,
}: {
  values: readonly number[];
  height: number;
  colour: string | undefined;
}) {
  const w = MAKER_W - 26;
  const top = Math.max(1, ...values) * 1.08;
  const pts = values.map(
    (v, i) => `${r1((i * w) / Math.max(1, values.length - 1))} ${r1(height - 1 - (v / top) * (height - 2))}`,
  );
  const line = `M ${pts.join(' L ')}`;
  return (
    <svg
      className={f.spark}
      width={w}
      height={height}
      viewBox={`0 0 ${w} ${height}`}
      aria-hidden="true"
      style={colour ? ({ '--flow': colour } as CSSProperties) : undefined}
    >
      <path d={`${line} L ${w} ${height} L 0 ${height} Z`} className={f.sparkArea} />
      <path d={line} className={f.sparkLine} />
    </svg>
  );
}

function Row({
  t,
  top,
  inflow,
  locked,
  words,
  now,
  locale,
  assistant,
}: {
  t: DeskFlowThread;
  top: number;
  /** The makers' tokens flowing into it now, the most first. */
  inflow: readonly Flow[];
  locked: boolean;
  words: Words;
  now: number;
  locale: string | undefined;
  assistant: string;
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
      className={cx(f.card, f.row)}
      data-state={t.state}
      data-thread={t.id}
      data-fed={fed}
      style={
        {
          left: CODE_X,
          top,
          width: CODE_W,
          height: ROW_H,
          ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
        } as CSSProperties
      }
    >
      <span className={f.dot} />
      <div className={f.rowTop}>
        <span className={cx(f.title, locked && f.hidden)}>{t.title}</span>
        <span className={f.state}>{fw.thread[t.state]}</span>
        {since && <span className={f.since}>{since}</span>}
      </div>
      <div className={f.rowBottom}>
        {t.assistant && (
          <span className={f.by} title={assistant}>
            <Face size={12} />
          </span>
        )}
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
              <Mark key={who} mark={MAKER_MARK[who]} name={MAKER_NAME[who]} size={11} />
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

/** What of a maker's tokens goes to Whombat's own assistant and elsewhere: a small chip at its lane's foot. */
function SinkChip({
  who,
  top,
  whombat,
  elsewhere,
  words,
  locale,
}: {
  who: DeskFlowMakerId;
  top: number;
  whombat: readonly Flow[];
  elsewhere: readonly Flow[];
  words: FlowWords;
  locale: string | undefined;
}) {
  const part = (name: ReactNode, flows: readonly Flow[], key: string) => {
    if (flows.length === 0) return null;
    const rate = flows.reduce((sum, x) => sum + (x.rate ?? 0), 0);
    const measured = flows.some((x) => x.rate !== undefined);
    return (
      <span key={key} className={f.sinkPart} data-sink={key}>
        {name}
        {measured && <b>{shortCount(rate, locale)}</b>}
      </span>
    );
  };
  return (
    <div
      className={cx(f.card, f.sinkChip)}
      data-sinks={who}
      style={{ left: CODE_X, top, height: SINK_H, '--flow': MAKER_COLOUR[who] } as CSSProperties}
    >
      {part(
        <>
          <Face size={13} />
          <span className={f.sinkName}>{WHOMBAT}</span>
        </>,
        whombat,
        'whombat',
      )}
      {part(
        <>
          <span className={f.sinkDot} />
          <span className={f.sinkName}>{words.elsewhere}</span>
        </>,
        elsewhere,
        'elsewhere',
      )}
      <span className={f.sinkUnit}>{words.perSecond}</span>
    </div>
  );
}
