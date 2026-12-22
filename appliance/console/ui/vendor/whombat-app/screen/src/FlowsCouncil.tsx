/**
 * A council on the Software page: it sits on its own thread's lane as its elders' faces (`SeatFaces`), and at its table
 * in the burrow once that lane is tapped (`CouncilRoom`).
 */

import type { CSSProperties } from 'react';
import { colourOf, MakerMark } from './FlowsParts';
import f from './flows.module.css';
import { seatOrder } from './flowsLayout';
import type { Words } from './flowsText';
import { keyed, useEnv } from './parts';
import type { DeskFlowCouncil } from './types';

const SEATS_MAX = 4;
const seatsOf = (council: DeskFlowCouncil) =>
  keyed(seatOrder(council.seats).slice(0, SEATS_MAX), (s) => `${s.who}:${s.elder}:${s.name}`);

/** The elders of a sitting council in a row, each in its maker's colour, with a tick once it agrees. */
export function SeatFaces({ council }: { council: DeskFlowCouncil }) {
  const env = useEnv();
  return (
    <span className={f.faces} aria-hidden="true">
      {seatsOf(council).map(([key, seat]) => {
        const src = env.elderPicture?.(seat.elder, seat.pose);
        return (
          <span
            key={key}
            className={f.face}
            style={{ '--flow': colourOf(seat.who) } as CSSProperties}
            data-seat-pose={seat.pose}
          >
            <span className={f.faceIn}>
              {src ? (
                <img src={src} alt="" decoding="async" draggable={false} />
              ) : (
                <MakerMark who={seat.who} name={seat.name} size={16} />
              )}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/** The council at its table: each elder behind a plate with its name and what it says so far. */
export function CouncilRoom({ council, words }: { council: DeskFlowCouncil; words: Words }) {
  const env = useEnv();
  const fw = words.flows;
  const seats = seatsOf(council);
  return (
    <div className={f.council} data-council="">
      {env.councilRoom && (
        <img className={f.councilWall} src={env.councilRoom} alt="" decoding="async" draggable={false} />
      )}
      <ul className={f.table} style={{ '--seats': Math.max(1, seats.length) } as CSSProperties}>
        {seats.map(([key, seat]) => {
          const src = env.elderPicture?.(seat.elder, seat.pose);
          return (
            <li key={key} data-seat-pose={seat.pose}>
              {src && <img src={src} alt="" decoding="async" draggable={false} />}
              <span title={seat.model}>
                <b>{seat.name}</b> {fw.pose[seat.pose]}
                {seat.score !== undefined && seat.pose !== 'thinking' && ` · ${seat.score}/10`}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
