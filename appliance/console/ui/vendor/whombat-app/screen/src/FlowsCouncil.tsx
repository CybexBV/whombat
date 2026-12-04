/**
 * The Software page's council card (FlowsView.tsx): its room with the painted elders at their table, each seat's
 * plaque, the topic and the rounds; the bench of resting elders while no council sits.
 */

import type { CSSProperties } from 'react';
import fc from './council.module.css';
import { MakerMark } from './FlowsParts';
import f from './flows.module.css';
import {
  BAND_H,
  BAND_Y,
  type BenchSeat,
  CARD_W,
  elderSize,
  type Flow,
  LEFT,
  MAKER_COLOUR,
  MAKER_NAME,
  ROOM,
} from './flowsLayout';
import type { FlowWords } from './flowsText';
import { cx, useEnv } from './parts';
import type { DeskFlowsView, DeskFlowWho } from './types';
import { fillWords } from './words';

/* The council: the council card's room, its painted elders at their table ------------------------------------------ */

/** Three dots over a thinking elder's shoulder, and a sleeper's z over a resting one, as the council card draws them. */
const THOUGHT = (
  <svg viewBox="0 0 34 30" aria-hidden="true">
    <g fill="currentColor">
      <circle data-dot="1" cx="5" cy="25" r="3.4" />
      <circle data-dot="2" cx="16" cy="17" r="4" />
      <circle data-dot="3" cx="28" cy="7" r="4.8" />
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
  words,
}: {
  v: DeskFlowsView;
  seats: BenchSeat[];
  /** The makers' tokens flowing into it now, the most first. */
  inflow: readonly Flow[];
  words: FlowWords;
}) {
  const env = useEnv();
  const c = v.council;
  const fed = inflow[0]?.who;
  const thinking = c ? seats.filter((s) => s.pose === 'thinking').length : 0;
  const round = c?.round
    ? c.rounds
      ? fillWords(words.round, { i: c.round, n: c.rounds })
      : fillWords(words.roundOnly, { i: c.round })
    : c
      ? ''
      : words.pose.resting;
  const rounds = c?.rounds ? Math.min(12, c.rounds) : 0;
  const size = elderSize(seats.length);
  const room: CSSProperties = {
    left: ROOM.x,
    top: ROOM.y,
    width: ROOM.w,
    height: ROOM.h,
    ...(env.councilRoom ? { '--room-painting': `url("${env.councilRoom}")` } : {}),
    '--seats': Math.max(1, seats.length),
    '--elder': `${size}px`,
  } as CSSProperties;
  const makerName = (who: DeskFlowWho) =>
    who === 'other' ? undefined : (v.makers.find((m) => m.id === who)?.name ?? MAKER_NAME[who]);
  return (
    <>
      <div
        className={cx(f.card, fc.councilCard)}
        style={
          {
            left: LEFT,
            top: BAND_Y,
            width: CARD_W,
            height: BAND_H,
            ...(fed ? { '--flow': MAKER_COLOUR[fed] } : {}),
          } as CSSProperties
        }
        data-council=""
        data-fed={fed}
        data-resting={!c || undefined}
      >
        <div className={fc.councilKey}>
          <span>{words.council}</span>
          {thinking > 0 && <em>{fillWords(words.thinking, { n: thinking })}</em>}
          <span className={fc.councilRound}>{round}</span>
        </div>
        <div className={cx(fc.topic, (!c || v.locked) && f.quietText)}>{c ? c.topic : words.noCouncil}</div>
        <div className={fc.rounds} aria-hidden="true">
          {Array.from({ length: Math.max(1, rounds) }, (_, i) => `r${i}`).map((k, i) => (
            <i
              key={k}
              data-done={(c?.round !== undefined && rounds > 0 && i + 1 < c.round) || undefined}
              data-now={(c?.round !== undefined && rounds > 0 && i + 1 === c.round) || undefined}
            />
          ))}
        </div>
      </div>
      <div
        className={cx(fc.room, env.councilRoom && fc.painted)}
        style={room}
        data-resting={!c || undefined}
        data-narrow={seats.length > 3 || undefined}
      >
        <div className={fc.elders} aria-hidden="true">
          {seats.map((seat, i) => {
            const src = env.elderPicture?.(seat.elder, seat.pose);
            return (
              // Seats keep their places while the council sits; two may have the same model.
              // biome-ignore lint/suspicious/noArrayIndexKey: a seat has no id of its own
              <span key={i} className={fc.elder} data-pose={seat.pose}>
                {src ? (
                  <img src={src} alt="" width={size} height={size} decoding="async" draggable={false} />
                ) : (
                  <span className={fc.blank} />
                )}
                {seat.pose === 'thinking' && <span className={fc.thought}>{THOUGHT}</span>}
                {seat.pose === 'resting' && <span className={fc.thought}>{SLEEP}</span>}
              </span>
            );
          })}
        </div>
        <ul className={fc.bench}>
          {seats.map((seat, i) => {
            const maker = makerName(seat.who);
            const scored = (seat.pose === 'agrees' || seat.pose === 'doubts') && seat.score !== undefined;
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a seat has no id of its own
              <li key={i} className={fc.plaque} data-pose={seat.pose}>
                <span className={fc.plaqueName}>{seat.model}</span>
                {maker && maker !== seat.model && (
                  <span className={fc.plaqueMaker}>
                    <MakerMark who={seat.who} name={maker} size={11} />
                    {maker}
                  </span>
                )}
                {scored ? (
                  <span className={fc.plaqueResult}>
                    <b>{seat.score}/10</b>
                    <span className={seat.pose === 'agrees' ? fc.plaqueOk : fc.plaqueWarn}>
                      {words.pose[seat.pose]}
                    </span>
                  </span>
                ) : (
                  <span
                    className={cx(
                      fc.plaqueState,
                      seat.pose === 'agrees' && fc.plaqueOk,
                      seat.pose === 'doubts' && fc.plaqueWarn,
                    )}
                  >
                    {words.pose[seat.pose]}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}
