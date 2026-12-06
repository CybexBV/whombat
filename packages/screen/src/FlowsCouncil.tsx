/**
 * The Software page's Council Chamber (FlowsView.tsx): horizontal split card right under Whombat in the middle column.
 * Left pane carries the topic, project tag, live tok/s, multi-council switcher, open-ended round pips (or last council
 * outcome when resting) over a deep warm vignette; right pane reveals the painted burrow wall bathed in warm overhead
 * lantern light, with up to four painted elders at their wooden table, pose-coloured backlit auras, thought dots /
 * sleeping Zz, one-off answer rings, and maker-accented paper plaques with scores or per-seat timers.
 */

import { type CSSProperties, useEffect, useRef, useState } from 'react';
import fc from './council.module.css';
import f from './flows.module.css';
import { type BenchSeat, CODE_W, CODE_X, type Flow, MAKER_COLOUR, MAKER_NAME } from './flowsLayout';
import { elapsed, parse, shortCount, type Words } from './flowsText';
import { cx, keyed, useEnv } from './parts';
import type { DeskFlowCouncil, DeskFlowsView, DeskFlowWho } from './types';
import { agoText, fillWords } from './words';

const THOUGHT = (
  <svg viewBox="0 0 34 30" aria-hidden="true">
    <g fill="currentColor">
      <circle data-dot="1" cx="5" cy="25" r="3.2" />
      <circle data-dot="2" cx="16" cy="17" r="3.8" />
      <circle data-dot="3" cx="28" cy="7" r="4.5" />
    </g>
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
  linked,
  box,
  compact,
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
  /** True when a live counsel arc links a council-lead thread into this chamber. */
  linked?: boolean | undefined;
  box: { y: number; h: number };
  compact: boolean;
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
  const wrapping =
    !!c && (c.wrapping === true || (thinking === 0 && seats.every((s) => s.pose !== 'waiting')));
  const allAgreed =
    wrapping && seats.some((s) => s.pose === 'agrees') && !seats.some((s) => s.pose === 'doubts');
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
  const baseElder = compact ? (box.h <= 134 ? 66 : 74) : 84;
  const size = seats.length > 3 ? Math.floor(baseElder * 0.84) : baseElder;
  const hasPaintings = !!env.elderPicture;

  const makerName = (who: DeskFlowWho) =>
    who === 'other' ? undefined : (v.makers.find((m) => m.id === who)?.name ?? MAKER_NAME[who]);

  const keyedSeats = keyed(seats, (s) => `${s.who}:${s.elder}:${s.name}`);

  const cardStyle: CSSProperties = {
    left: CODE_X,
    top: box.y,
    width: CODE_W,
    height: box.h,
    ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
    '--seats': Math.max(1, seats.length),
    '--elder': `${size}px`,
  } as CSSProperties;

  const last = !c ? v.councilLast : undefined;
  const lastAt = parse(last?.at);
  const lastKicker =
    last && Number.isFinite(lastAt)
      ? now - lastAt < 60_000
        ? fw.lastCouncilNow
        : fillWords(fw.lastCouncil, { ago: fillWords(fw.ago, { ago: agoText(lastAt, now, locale) }) })
      : undefined;

  const showProjRow = !!c && ((!v.locked && !!c.project) || (inflowMeasured && inflowRate >= 0.5));
  const donePips = c?.round ? Math.min(7, Math.max(0, c.round - 1)) : 0;

  return (
    <div
      className={cx(f.card, fc.chamber, compact && fc.compact, onSelect && fc.interactive)}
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
      {linked && <span className={fc.portR} aria-hidden="true" />}

      <div className={fc.info}>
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
        </div>

        {c ? (
          <>
            <div className={fc.bodyBlock}>
              {showProjRow && (
                <div className={fc.projRow}>
                  {!v.locked && c.project ? <span className={fc.projTag}>{c.project}</span> : <span />}
                  {inflowMeasured && inflowRate >= 0.5 && fed && (
                    <span className={fc.tokChip} style={{ '--tok': MAKER_COLOUR[fed] } as CSSProperties}>
                      <i className={fc.tokDot} aria-hidden="true" />
                      {shortCount(inflowRate, locale)} {fw.totalUnit}
                    </span>
                  )}
                </div>
              )}
              <div className={cx(fc.topic, v.locked && fc.topicQuiet)}>{c.topic}</div>
            </div>
            <div className={fc.metaBlock}>
              <div className={fc.roundRow}>
                <span className={fc.roundText}>{roundLine}</span>
                {since && <span className={fc.since}>{since}</span>}
              </div>
              {c.rounds ? (
                <div className={fc.roundsBar} aria-hidden="true">
                  {Array.from({ length: Math.min(12, Math.max(1, c.rounds)) }, (_, i) => `r${i}`).map(
                    (k, i) => (
                      <i
                        key={k}
                        data-done={(c.round !== undefined && i + 1 < c.round) || undefined}
                        data-now={(c.round !== undefined && i + 1 === c.round) || undefined}
                      />
                    ),
                  )}
                </div>
              ) : c.round ? (
                <div className={fc.roundPips} aria-hidden="true">
                  {Array.from({ length: donePips }, (_, i) => `p${i}`).map((k) => (
                    <i key={k} />
                  ))}
                  <i className={allAgreed ? fc.pipNowOk : fc.pipNow} />
                  <span className={fc.openTail} />
                </div>
              ) : null}
            </div>
          </>
        ) : last ? (
          <>
            <div className={fc.bodyBlock}>
              {lastKicker && <div className={fc.lastKicker}>{lastKicker}</div>}
              <div className={cx(fc.lastTopic, v.locked && fc.topicQuiet)}>{last.topic}</div>
            </div>
            <div
              className={cx(
                fc.lastSummary,
                last.agreed === true && fc.lastSummaryOk,
                last.agreed === false && fc.lastSummaryWarn,
              )}
            >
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
              <span className={fc.lastVerdict}>
                {last.agreed === true
                  ? fw.allAgreed
                  : last.agreed === false
                    ? fw.changesWanted
                    : fw.councilDoneShort}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className={cx(fc.topic, fc.topicQuiet)}>{fw.noCouncil}</div>
            <div className={fc.metaBlock}>
              <div className={fc.roundRow}>
                <span>{fw.pose.resting}</span>
              </div>
            </div>
          </>
        )}
      </div>

      <div className={fc.stage} data-narrow={seats.length > 3 || undefined}>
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
                {seat.pose === 'thinking' && <span className={fc.mark}>{THOUGHT}</span>}
                {seat.pose === 'resting' && <span className={fc.mark}>{SLEEP}</span>}
              </span>
            );
          })}
        </div>

        <ul className={fc.bench}>
          {keyedSeats.map(([key, seat]) => {
            const maker = makerName(seat.who);
            const col = seat.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[seat.who];
            const title = hasPaintings ? seat.name : seat.model;
            const timer = seat.pose === 'thinking' ? seatElapsed(seat.since, now, fw) : undefined;
            const hasScore = seat.score !== undefined && seat.pose !== 'resting' && seat.pose !== 'thinking';
            return (
              <li
                key={key}
                className={fc.plaque}
                data-pose={seat.pose}
                style={{ '--maker': col } as CSSProperties}
              >
                <div className={fc.plaqueTop}>
                  <span className={fc.plaqueName} title={maker ? `${seat.model} · ${maker}` : seat.model}>
                    {title}
                  </span>
                  {hasScore ? (
                    <span
                      className={cx(
                        fc.plaqueScore,
                        seat.pose === 'agrees' && fc.plaqueOk,
                        seat.pose === 'doubts' && fc.plaqueWarn,
                      )}
                    >
                      {seat.score}/10
                    </span>
                  ) : timer ? (
                    <span className={fc.plaqueTimer}>{timer}</span>
                  ) : null}
                </div>
                <span
                  className={cx(
                    fc.plaqueSub,
                    seat.pose === 'agrees' && fc.plaqueOk,
                    seat.pose === 'doubts' && fc.plaqueWarn,
                  )}
                >
                  {fw.pose[seat.pose]}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
