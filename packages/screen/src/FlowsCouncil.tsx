/**
 * The Software page's council (FlowsView.tsx), under the threads, where the models' streams reach it from the left: the
 * painted burrow behind the elders, who sit at a wooden desk with a name plate each (the maker's dot, the name, and how
 * far it got: thinking, or its verdict with its score). Above them the topic, and at the top right which round it is in,
 * as words and marks.
 * Resting, the elders doze behind the same desk and the last council's outcome stays in the corner.
 */

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import fc from './council.module.css';
import f from './flows.module.css';
import {
  type BenchSeat,
  councilStateOf,
  type Flow,
  MAKER_COLOUR,
  MAKER_NAME,
  type StageRect,
} from './flowsLayout';
import { elapsed, parse, shortCount, type Words } from './flowsText';
import { cx, keyed, useEnv } from './parts';
import type { DeskFlowCouncil, DeskFlowsView, DeskFlowWho } from './types';
import { agoText, fillWords } from './words';

const TICK = (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="m6 12.5 4 4 8-9" />
  </svg>
);

const SLEEP = (
  <svg viewBox="0 0 34 30" aria-hidden="true">
    <g fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 18h7l-7 8h7" />
      <path d="M17 3h10l-10 11h10" />
    </g>
  </svg>
);

/** Compact per-seat elapsed time for a thinking elder's plaque: “45s”, “3m”, “1h 5m”. */
function seatElapsed(since: string | undefined, now: number, fw: Words['flows']): string | undefined {
  const at = parse(since);
  if (!Number.isFinite(at)) return undefined;
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return fillWords(fw.eta.sec, { s });
  const m = Math.floor(s / 60);
  if (m < 60) return fillWords(fw.eta.min, { m });
  return fillWords(fw.eta.hourMin, { h: Math.floor(m / 60), m: m % 60 });
}

interface CouncilMoment {
  /** Monotonic sequence counter per seat index when that seat transitions from thinking to answered/verdicted. */
  rings: Record<number, { seq: number; tone: 'ok' | 'warn' | 'brand' }>;
  /** Monotonic counter when the council advances to a new round. */
  sweep: number;
}

export function Council({
  v,
  council,
  councilIndex = 0,
  councilCount = council ? 1 : 0,
  onNextCouncil,
  seats,
  inflow,
  box,
  dim,
  onSelect,
  words,
  now,
  locale,
}: {
  v: DeskFlowsView;
  /** The active council currently shown in the chamber (undefined when resting). */
  council?: DeskFlowCouncil | undefined;
  /** 0-based index when multiple councils sit at once. */
  councilIndex?: number | undefined;
  /** Total active councils sitting right now. */
  councilCount?: number | undefined;
  /** Switches the chamber to the next active council. */
  onNextCouncil?: (() => void) | undefined;
  seats: BenchSeat[];
  /** The makers' tokens flowing into this council now, the most first. */
  inflow: readonly Flow[];
  box: StageRect;
  dim: boolean;
  onSelect?: (() => void) | undefined;
  words: Words;
  now: number;
  locale: string | undefined;
}) {
  const env = useEnv();
  const fw = words.flows;
  const c = council;
  const fed = inflow[0]?.who;
  const inflowRate = inflow.reduce((sum, x) => sum + (x.rate ?? 0), 0);
  const inflowMeasured = inflow.some((x) => x.rate !== undefined);
  const thinking = c ? seats.filter((s) => s.pose === 'thinking').length : 0;
  const cState = c ? councilStateOf(c) : undefined;
  const wrapping = cState?.wrapping ?? false;
  const allAgreed = cState?.allAgreed ?? false;
  const consensus = allAgreed ? 'ok' : undefined;

  // One-off transition moments: elder answer ring burst & new-round sweep (never on first mount or while editing).
  const prevRef = useRef<{ key: string; round: number | undefined; poses: string[] } | null>(null);
  const [moment, setMoment] = useState<CouncilMoment>({ rings: {}, sweep: 0 });
  const cKey = c ? (c.thread ?? c.topic) : '';
  const poseSig = seats.map((s) => s.pose).join(',');
  useEffect(() => {
    const poses = poseSig ? poseSig.split(',') : [];
    if (env.editing || !cKey) {
      prevRef.current = cKey ? { key: cKey, round: c?.round, poses } : null;
      return;
    }
    const prev = prevRef.current;
    prevRef.current = { key: cKey, round: c?.round, poses };
    if (!prev || prev.key !== cKey) return;

    const ringUpdates: [number, 'ok' | 'warn' | 'brand'][] = [];
    for (let i = 0; i < poses.length; i++) {
      const was = prev.poses[i];
      const cur = poses[i];
      if (was === 'thinking' && (cur === 'agrees' || cur === 'doubts' || cur === 'answered')) {
        ringUpdates.push([i, cur === 'agrees' ? 'ok' : cur === 'doubts' ? 'warn' : 'brand']);
      }
    }
    const roundUp = c?.round !== undefined && prev.round !== undefined && c.round > prev.round;
    if (ringUpdates.length === 0 && !roundUp) return;

    setMoment((m) => {
      const rings = { ...m.rings };
      for (const [idx, tone] of ringUpdates) {
        rings[idx] = { seq: (rings[idx]?.seq ?? 0) + 1, tone };
      }
      return { rings, sweep: roundUp ? m.sweep + 1 : m.sweep };
    });
  }, [cKey, c?.round, poseSig, env.editing]);

  const roundLabel = c?.round
    ? c.rounds
      ? fillWords(fw.round, { i: c.round, n: c.rounds })
      : fillWords(fw.roundOnly, { i: c.round })
    : '';
  const roundLine = c
    ? allAgreed
      ? roundLabel
        ? `${roundLabel} · ${fw.allAgreed}`
        : fw.allAgreed
      : roundLabel
    : fw.pose.resting;

  const since = c?.since ? elapsed(c.since, now, words, locale) : undefined;
  // Three elders sit at 112 px with their paws on the desk; a fourth makes them all a little smaller.
  const size = seats.length > 3 ? 92 : 112;
  const gap = seats.length > 3 ? 6 : 8;
  const hasPaintings = !!env.elderPicture;

  const makerName = (who: DeskFlowWho) =>
    who === 'other' ? undefined : (v.makers.find((m) => m.id === who)?.name ?? MAKER_NAME[who]);

  const keyedSeats = keyed(seats, (s) => `${s.who}:${s.elder}:${s.name}`);

  const cardStyle: CSSProperties = {
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
    '--elder': `${size}px`,
    '--gap': `${gap}px`,
  } as CSSProperties;

  const last = !c ? v.councilLast : undefined;
  const lastAt = parse(last?.at);
  const lastKicker =
    last && Number.isFinite(lastAt)
      ? now - lastAt < 60_000
        ? fw.lastCouncilNow
        : fillWords(fw.lastCouncil, { ago: fillWords(fw.ago, { ago: agoText(lastAt, now, locale) }) })
      : undefined;

  const roundText = [roundLine, since].filter(Boolean).join(' · ');
  const marks = c?.rounds ? Math.min(12, Math.max(1, c.rounds)) : 0;
  const donePips = c?.round && !c.rounds ? Math.min(7, Math.max(0, c.round - 1)) : 0;
  const tok = c && inflowMeasured && inflowRate >= 0.5 && fed;

  return (
    <div
      className={cx(f.card, fc.chamber, onSelect && fc.interactive)}
      style={cardStyle}
      data-council=""
      data-fed={fed}
      data-active={Boolean(c)}
      data-wrapping={wrapping || undefined}
      data-consensus={consensus}
      data-resting={!c || undefined}
      data-dim={dim || undefined}
    >
      {env.councilRoom && (
        <img className={fc.roomBg} src={env.councilRoom} alt="" decoding="async" draggable={false} />
      )}
      <div className={fc.roomLighting} aria-hidden="true" />
      {moment.sweep > 0 && <span key={`sw-${moment.sweep}`} className={fc.roundSweep} aria-hidden="true" />}
      {onSelect && (
        <button
          type="button"
          className={f.hit}
          aria-label={c && !v.locked ? `${fw.council}: ${c.topic}` : fw.council}
          onClick={onSelect}
        />
      )}

      <div className={fc.head}>
        <span className={fc.headLeft}>
          <span>{fw.council}</span>
          {thinking > 0 ? (
            <em className={fc.thinkingPill}>
              {thinking === 1 ? fw.thinkingOne : fillWords(fw.thinking, { n: thinking })}
            </em>
          ) : wrapping ? (
            <em className={cx(fc.thinkingPill, allAgreed && fc.pillOk)}>{fw.wrapping}</em>
          ) : !c && (v.councilsToday ?? 0) > 0 ? (
            <em className={cx(fc.thinkingPill, fc.pillQuiet)}>
              {fillWords(fw.councilsToday, { n: v.councilsToday ?? 0 })}
            </em>
          ) : null}
        </span>
        {c && councilCount > 1 && onNextCouncil && (
          <button
            type="button"
            className={fc.switcher}
            aria-label={fillWords(fw.switchCouncil, { i: councilIndex + 1, n: councilCount })}
            onClick={(e) => {
              e.stopPropagation();
              onNextCouncil();
            }}
          >
            {councilIndex + 1}/{councilCount} ▾
          </button>
        )}
        {c ? (
          <span className={fc.rounds}>
            <span className={fc.roundText}>{roundText}</span>
            {marks > 0 ? (
              <span className={fc.roundMarks} data-many={marks > 6 || undefined} aria-hidden="true">
                {Array.from({ length: marks }, (_, i) => `r${i}`).map((k, i) => (
                  <i
                    key={k}
                    data-done={(c.round !== undefined && i + 1 < c.round) || undefined}
                    data-now={(c.round !== undefined && i + 1 === c.round) || undefined}
                  />
                ))}
              </span>
            ) : c.round ? (
              <span className={fc.roundMarks} aria-hidden="true">
                {Array.from({ length: donePips }, (_, i) => `p${i}`).map((k) => (
                  <i key={k} data-done="" />
                ))}
                <i data-now="" />
                <span className={fc.openTail} />
              </span>
            ) : null}
          </span>
        ) : last ? (
          <span
            className={cx(
              fc.lastSummary,
              last.agreed === true && fc.lastSummaryOk,
              last.agreed === false && fc.lastSummaryWarn,
            )}
          >
            <span className={fc.lastVerdict}>
              {last.agreed === true
                ? fw.allAgreed
                : last.agreed === false
                  ? fw.changesWanted
                  : fw.councilDoneShort}
            </span>
            {last.scores && last.scores.length > 0 && (
              <span className={fc.miniScores}>
                {last.scores.map((s, idx) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed seat order up to 4
                    key={`${s.who}-${idx}`}
                    className={fc.miniScore}
                    style={
                      {
                        '--maker': s.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[s.who],
                      } as CSSProperties
                    }
                  >
                    <i aria-hidden="true" />
                    {s.score}
                  </span>
                ))}
              </span>
            )}
          </span>
        ) : null}
      </div>

      <div className={fc.topicRow}>
        {c && !v.locked && c.project && <span className={fc.projTag}>{c.project}</span>}
        {!c && lastKicker && <span className={fc.lastKicker}>{lastKicker}</span>}
        <span className={cx(fc.topic, (v.locked || (!c && !last)) && fc.topicQuiet)}>
          {c ? c.topic : last ? last.topic : fw.noCouncil}
        </span>
        {tok && (
          <span className={fc.tokChip} style={{ '--tok': MAKER_COLOUR[fed] } as CSSProperties}>
            <i className={fc.tokDot} aria-hidden="true" />
            {shortCount(inflowRate, locale)} {fw.totalUnit}
          </span>
        )}
      </div>

      <div className={fc.elders} aria-hidden="true">
        {keyedSeats.map(([key, seat], idx) => {
          const src = env.elderPicture?.(seat.elder, seat.pose);
          const col = seat.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[seat.who];
          const ring = moment.rings[idx];
          return (
            <span
              key={key}
              className={fc.elder}
              data-pose={seat.pose}
              style={{ '--flow': col } as CSSProperties}
            >
              <span className={fc.aura} />
              {ring && <span key={`rg-${ring.seq}`} className={fc.answerRing} data-tone={ring.tone} />}
              {src ? (
                <img
                  className={fc.elderImg}
                  src={src}
                  alt=""
                  width={size}
                  height={size}
                  decoding="async"
                  draggable={false}
                />
              ) : (
                <span className={fc.blank} />
              )}
              {seat.pose === 'thinking' && (
                <span className={fc.think}>
                  <i />
                  <i />
                  <i />
                </span>
              )}
              {seat.pose === 'agrees' && <span className={fc.tick}>{TICK}</span>}
              {seat.pose === 'resting' && <span className={fc.mark}>{SLEEP}</span>}
            </span>
          );
        })}
      </div>

      <div className={fc.desk} aria-hidden="true" />
      <ul className={fc.bench}>
        {keyedSeats.map(([key, seat]) => {
          const maker = makerName(seat.who);
          const col = seat.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[seat.who];
          const title = hasPaintings ? seat.name : seat.model;
          const timer = seat.pose === 'thinking' ? seatElapsed(seat.since, now, fw) : undefined;
          const hasScore = seat.score !== undefined && seat.pose !== 'resting' && seat.pose !== 'thinking';
          const state = [fw.pose[seat.pose], hasScore ? `${seat.score}/10` : timer]
            .filter(Boolean)
            .join(' · ');
          return (
            <li key={key} className={fc.seat}>
              <div className={fc.plaque} data-pose={seat.pose} style={{ '--maker': col } as CSSProperties}>
                <span className={fc.plaqueName} title={maker ? `${seat.model} · ${maker}` : seat.model}>
                  {title}
                </span>
                <span
                  className={cx(
                    fc.plaqueSub,
                    seat.pose === 'agrees' && fc.plaqueOk,
                    seat.pose === 'doubts' && fc.plaqueWarn,
                  )}
                >
                  {state}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
