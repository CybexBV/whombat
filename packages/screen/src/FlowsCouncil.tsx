/**
 * The Software page's Council Chamber (FlowsView.tsx): horizontal split card right under Whombat in the middle column.
 * Left pane carries the topic, round progress and elapsed time over a deep warm vignette; right pane reveals the
 * painted burrow wall bathed in warm overhead lantern light, with up to four painted elders at their wooden table,
 * maker-coloured backlit auras, thought dots / sleeping Zz, and crisp paper plaques.
 */

import type { CSSProperties } from 'react';
import fc from './council.module.css';
import f from './flows.module.css';
import { type BenchSeat, CODE_W, CODE_X, type Flow, MAKER_COLOUR, MAKER_NAME } from './flowsLayout';
import { elapsed, type Words } from './flowsText';
import { cx, keyed, useEnv } from './parts';
import type { DeskFlowsView, DeskFlowWho } from './types';
import { fillWords } from './words';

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

export function Council({
  v,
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
  seats: BenchSeat[];
  /** The makers' tokens flowing into the council now, the most first. */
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
  const c = v.council;
  const fed = inflow[0]?.who;
  const thinking = c ? seats.filter((s) => s.pose === 'thinking').length : 0;
  const round = c?.round
    ? c.rounds
      ? fillWords(fw.round, { i: c.round, n: c.rounds })
      : fillWords(fw.roundOnly, { i: c.round })
    : c
      ? ''
      : fw.pose.resting;
  const rounds = c?.rounds ? Math.min(12, c.rounds) : c?.round ? Math.min(12, Math.max(c.round, 3)) : 3;
  const since = c?.since ? elapsed(c.since, now, words, locale) : undefined;
  const baseElder = compact ? (box.h <= 134 ? 68 : 76) : 86;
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

  return (
    <div
      className={cx(f.card, fc.chamber, compact && fc.compact, onSelect && fc.interactive)}
      style={cardStyle}
      data-council=""
      data-fed={fed}
      data-active={Boolean(c)}
      data-resting={!c || undefined}
      data-dim={dim || undefined}
    >
      {env.councilRoom && (
        <img className={fc.roomBg} src={env.councilRoom} alt="" decoding="async" draggable={false} />
      )}
      <div className={fc.roomLighting} aria-hidden="true" />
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
          <span>{fw.council}</span>
          {thinking > 0 && <em className={fc.thinkingPill}>{fillWords(fw.thinking, { n: thinking })}</em>}
        </div>
        <div className={cx(fc.topic, (!c || v.locked) && fc.topicQuiet)}>{c ? c.topic : fw.noCouncil}</div>
        <div className={fc.metaBlock}>
          <div className={fc.roundRow}>
            <span>{round}</span>
            {since && <span className={fc.since}>{since}</span>}
          </div>
          <div className={fc.roundsBar} aria-hidden="true">
            {Array.from({ length: Math.max(1, rounds) }, (_, i) => `r${i}`).map((k, i) => (
              <i
                key={k}
                data-done={(c?.round !== undefined && i + 1 < c.round) || undefined}
                data-now={(c?.round !== undefined && i + 1 === c.round) || undefined}
              />
            ))}
          </div>
        </div>
      </div>

      <div className={fc.stage} data-narrow={seats.length > 3 || undefined}>
        <div className={fc.elders} aria-hidden="true">
          {keyedSeats.map(([key, seat]) => {
            const src = env.elderPicture?.(seat.elder, seat.pose);
            const col = seat.who === 'other' ? 'var(--brand)' : MAKER_COLOUR[seat.who];
            return (
              <span
                key={key}
                className={fc.elder}
                data-pose={seat.pose}
                style={{ '--flow': col } as CSSProperties}
              >
                <span className={fc.aura} />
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
            const scored = (seat.pose === 'agrees' || seat.pose === 'doubts') && seat.score !== undefined;
            const title = hasPaintings ? seat.name : seat.model;
            return (
              <li key={key} className={fc.plaque} data-pose={seat.pose}>
                <span className={fc.plaqueName} title={maker ? `${seat.model} · ${maker}` : seat.model}>
                  {title}
                </span>
                {scored ? (
                  <span className={fc.plaqueSub}>
                    <b>{seat.score}/10</b>{' '}
                    <span className={seat.pose === 'agrees' ? fc.plaqueOk : fc.plaqueWarn}>
                      {fw.pose[seat.pose]}
                    </span>
                  </span>
                ) : (
                  <span
                    className={cx(
                      fc.plaqueSub,
                      seat.pose === 'agrees' && fc.plaqueOk,
                      seat.pose === 'doubts' && fc.plaqueWarn,
                    )}
                  >
                    {fw.pose[seat.pose]}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
