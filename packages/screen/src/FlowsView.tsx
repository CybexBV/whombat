/**
 * The Software page (Whombat software-page.md): software work as live flows. The AI makers on the left with their output;
 * their lines run as metro lanes into the coding threads at work and into the council room, where the council card's
 * painted elders sit; the builds on the right on their way to Beta, Production and the phones; under it all, the tokens
 * per minute of the last hour by maker.
 *
 * Drawn once in a fixed stage of 1400 × 820 and scaled as one to the widget's box, centred, so every size from 6 × 4 to
 * 16 × 9 cells is the same page. Only live links are drawn, and only their dashes move: a CSS animation of the dash
 * offset, faster with the maker's output, stepped about four times a second where the screen asks for reduced motion
 * (the box draws in software). The elders' thought dots pulse while they think. Nothing else moves and no script runs
 * per frame.
 */
import { type CSSProperties, type ReactNode, useId } from 'react';
import f from './flows.module.css';
import { screenFormatLocale } from './i18n/catalog';
import { cx, Mark, useEnv, useScreenWords } from './parts';
import type {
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

const CODE_X = 280;
const CODE_W = 548;
const ROWS_Y = 30;
/** Five rows have the mockup's room; a sixth makes them all a little lower. */
const ROWS_ROOM = 310;
const FOOT_Y = 340;
const COUNCIL_LABEL_Y = 366;
const COUNCIL_Y = 386;
const COUNCIL_H = 304;
const ROOM = { x: 292, y: 446, w: 524, h: 236 } as const;
const ROOM_SIDE = 14;
const ROOM_TOP = 24;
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

/* The lines: one lane per maker, like a metro map --------------------------------------------------------------- */

/** Where the makers' lines leave their cards, where the threads' cards start, how far a line runs into one. */
const X0 = LEFT + MODEL_W;
const XT = CODE_X;
const XIN = CODE_X + 5;
/** Each maker's lane between the cards: Gemini, ChatGPT, Claude from the left, so only one crossing is left. */
const LANE: Record<DeskFlowMakerId, number> = { gemini: 230, openai: 244, claude: 258 };
/** The channels over the council room, Claude's highest: each line turns down to its elder without crossing another. */
const CHANNEL: Record<DeskFlowMakerId, number> = { claude: 422, openai: 430, gemini: 438 };
/** Between the cards, where a line's casing in the page's colour makes a crossing a bridge. */
const GAP = { x: X0 + 2, w: XT - X0 - 2 } as const;
/** The dashes: 10 on, 14 off; the animation moves them one period. */
const DASH = '10 14';

/** Along `y0` to the lane at `x`, along the lane to `y`, then on to `x1`; rounded where it turns. */
export function turn(x0: number, y0: number, x: number, y: number, x1: number): string {
  const dy = y - y0;
  const sg = Math.sign(dy);
  const r = Math.min(6, Math.abs(dy) / 2);
  if (r < 0.5) return `M ${x0} ${y0} L ${x1} ${y}`;
  return `M ${x0} ${y0} L ${x - r} ${y0} Q ${x} ${y0} ${x} ${y0 + sg * r} L ${x} ${y - sg * r} Q ${x} ${y} ${x + r} ${y} L ${x1} ${y}`;
}

/** The seats in the order of their makers' lanes (Gemini, ChatGPT, Claude, then the others), so no line crosses. */
export function seatOrder(seats: readonly DeskFlowSeat[]): DeskFlowSeat[] {
  const rank = (who: DeskFlowWho) => (who === 'other' ? 3 : ['gemini', 'openai', 'claude'].indexOf(who));
  return seats
    .map((seat, i) => ({ seat, i }))
    .sort((a, b) => rank(a.seat.who) - rank(b.seat.who) || a.i - b.i)
    .map((x) => x.seat);
}

/** A seat's place in the room: its column, its elder's box, and where its line ends (the thought dots). */
function seatPlace(i: number, n: number) {
  const col = (ROOM.w - 2 * ROOM_SIDE - (n - 1) * SEAT_GAP) / n;
  const size = Math.min(ELDER, col);
  const left = ROOM.x + ROOM_SIDE + i * (col + SEAT_GAP) + (col - size) / 2;
  return { size, x: Math.round(left + size * (107 / ELDER)), y: ROOM.y + ROOM_TOP + 2 };
}

/**
 * How a live link's dashes move, from the share of its maker's output it gets (tokens a second; unknown: calm). Moving,
 * the dashes run faster with the log of it; with reduced motion they step a quarter period at a time, three to six
 * times a second.
 */
export function dashPace(rate: number | undefined): { seconds: number; calmSeconds: number } {
  const log = rate === undefined ? undefined : Math.log10(1 + Math.max(0, rate));
  const speed = log === undefined ? 56 : 50 + 28 * log;
  const steps = log === undefined ? 3.5 : Math.max(3, Math.min(6, 2.4 + log));
  return { seconds: round3(24 / speed), calmSeconds: round3(4 / steps) };
}
const round3 = (n: number) => Math.round(n * 1000) / 1000;

interface Link {
  key: string;
  who: DeskFlowMakerId;
  d: string;
  pace: { seconds: number; calmSeconds: number };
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

  const many = v.threads.length > 5;
  const pitch = many ? ROWS_ROOM / v.threads.length : 62;
  const rowH = Math.floor(pitch - 6);
  const seats = v.council ? seatOrder(v.council.seats) : [];

  // The live links: a thread its maker answers now, an elder that thinks. Each gets an even share of its maker's output.
  const live: { key: string; who: DeskFlowMakerId; d: (y0: number) => string }[] = [];
  v.threads.forEach((t, i) => {
    if (t.who === 'other' || t.state === 'waiting' || !makers.has(t.who)) return;
    const mid = Math.round(ROWS_Y + i * pitch + rowH / 2);
    const lane = LANE[t.who];
    live.push({ key: `t-${t.id}`, who: t.who, d: (y0) => `${turn(X0, y0, lane, mid, XT)} L ${XIN} ${mid}` });
  });
  seats.forEach((seat, i) => {
    if (seat.who === 'other' || seat.pose !== 'thinking' || !makers.has(seat.who)) return;
    const y = CHANNEL[seat.who];
    const lane = LANE[seat.who];
    const p = seatPlace(i, seats.length);
    live.push({
      key: `s-${i}`,
      who: seat.who,
      d: (y0) =>
        `${turn(X0, y0, lane, y, XT)} L ${p.x - 8} ${y} Q ${p.x} ${y} ${p.x} ${y + 8} L ${p.x} ${p.y}`,
    });
  });
  const links: Link[] = live.map((l) => {
    const maker = makers.get(l.who);
    const share = live.filter((x) => x.who === l.who).length;
    const rate = maker?.rate === undefined ? undefined : maker.rate / Math.max(1, share);
    return { key: l.key, who: l.who, d: l.d(MODEL_Y[l.who] + MODEL_H / 2), pace: dashPace(rate) };
  });

  return (
    <div className={cx(f.page, env.editing && f.still)} data-flows="">
      <div className={f.stage} style={stage}>
        {/* The makers */}
        <div className={f.label} style={{ left: LEFT, top: 6 }}>
          {fw.models}
        </div>
        {MAKERS.map((who) => {
          const m = makers.get(who);
          return m ? <MakerCard key={who} m={m} words={fw} locale={env.locale} /> : null;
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
            tight={many}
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
            style={{ left: CODE_X, top: ROWS_Y, width: CODE_W, height: FOOT_Y - ROWS_Y - 12 }}
          />
        )}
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
        <Council v={v} seats={seats} words={fw} />

        {/* The builds */}
        <div className={f.label} style={{ left: SHIP_LABEL_X, top: 6 }}>
          {fw.ship}
          <em className={cx(down.has('builds') && f.downText)}>
            {' · '}
            {down.has('builds') ? fw.down.builds : fw.shipLine}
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

        {/* The lines, over the cards; the track behind them */}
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
          {MAKERS.map((who) => {
            const mine = links.filter((l) => l.who === who);
            if (mine.length === 0) return null;
            return (
              <g key={who} data-maker={who}>
                {mine.map((l) => (
                  <path key={`c-${l.key}`} d={l.d} className={f.casing} clipPath={`url(#${id}-gap)`} />
                ))}
                {mine.map((l) => (
                  <path
                    key={`l-${l.key}`}
                    d={l.d}
                    className={f.line}
                    style={{ stroke: `color-mix(in srgb, ${MAKER_COLOUR[who]} 62%, var(--bg))` }}
                  />
                ))}
                {mine.map((l) => (
                  <path
                    key={`d-${l.key}`}
                    d={l.d}
                    className={f.dash}
                    strokeDasharray={DASH}
                    style={
                      {
                        stroke: MAKER_COLOUR[who],
                        '--dur': `${l.pace.seconds}s`,
                        '--dur-calm': `${l.pace.calmSeconds}s`,
                      } as CSSProperties
                    }
                  />
                ))}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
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

function MakerCard({ m, words, locale }: { m: DeskFlowMaker; words: FlowWords; locale: string | undefined }) {
  const spark = m.minutes?.slice(-MINUTES) ?? [];
  const top = Math.max(1, ...spark);
  const points = spark
    .map(
      (value, i) =>
        `${((i * 180) / Math.max(1, spark.length - 1)).toFixed(1)},${(24 - (value / top) * 22).toFixed(1)}`,
    )
    .join(' ');
  return (
    <div className={cx(f.card, f.model)} style={{ left: LEFT, top: MODEL_Y[m.id] }} data-maker={m.id}>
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
  locked,
  words,
  now,
  locale,
}: {
  t: DeskFlowThread;
  top: number;
  height: number;
  tight: boolean;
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
  return (
    <div
      className={cx(f.card, f.row, tight && f.tight)}
      data-state={t.state}
      data-thread={t.id}
      style={{ left: CODE_X, top, width: CODE_W, height }}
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
        {t.step && <span className={f.step}>{t.step}</span>}
      </div>
    </div>
  );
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

function Council({ v, seats, words }: { v: DeskFlowsView; seats: DeskFlowSeat[]; words: FlowWords }) {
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
        className={f.card}
        style={{ left: CODE_X, top: COUNCIL_Y, width: CODE_W, height: COUNCIL_H }}
        data-council=""
      />
      <div className={f.councilHead} style={{ left: CODE_X + 16, top: COUNCIL_Y + 7, width: CODE_W - 32 }}>
        <span className={cx(f.topic, (!c || v.locked) && f.quietText)}>{c ? c.topic : words.noCouncil}</span>
        {round && <span className={f.round}>{round}</span>}
      </div>
      <div className={cx(f.room, env.councilRoom && f.painted)} style={room}>
        <div className={f.elders} aria-hidden="true">
          {seats.map((seat, i) => {
            const src = env.elderPicture?.(seat.elder, seat.pose);
            const size = seatPlace(i, seats.length).size;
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
                {maker && (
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
  right,
  children,
  className,
}: {
  at: { y: number; h: number };
  name: string;
  right?: ReactNode;
  children?: ReactNode;
  className?: string | undefined;
}) {
  return (
    <div
      className={cx(f.card, f.station, className)}
      style={{ left: SHIP_X, top: at.y, width: SHIP_W, height: at.h }}
    >
      <div className={f.stationHead}>
        <span className={f.stationName}>{name}</span>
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
        right={tests.length > 2 ? `+${tests.length - 2}` : undefined}
      >
        {tests.slice(0, 2).map(lane)}
      </Station>
      <Station
        at={STATION.land}
        name={fw.land}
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
      <Station at={STATION.ci} name={fw.ci}>
        {ci.slice(0, 2).map(lane)}
      </Station>
      <Station at={STATION.release} name={fw.release} right={fw.releaseLine}>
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
      >
        {(ship?.apps ?? []).slice(0, 2).map((app) => (
          <div key={app.platform} className={f.app}>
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
  const stops: [string, number][] = [
    ['tests', STOPS.tests],
    ['land', STOPS.land],
    ['ci', STOPS.ci],
    ['release', STOPS.release],
    ...apps.map((a, i): [string, number] => [a.platform, STOPS.apps[i] ?? 0]),
  ];
  const last = stops.at(-1)?.[1] ?? STOPS.release;
  return (
    <g data-track="">
      <path d={`M ${TRACK_X} ${STOPS.tests} L ${TRACK_X} ${last}`} className={f.track} />
      {stops.map(([key, y]) => (
        <circle key={key} cx={TRACK_X} cy={y} r={5} className={f.stop} />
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
