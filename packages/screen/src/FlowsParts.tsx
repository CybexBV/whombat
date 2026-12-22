/**
 * Small parts the Software page's sections share (FlowsView.tsx).
 */

import { type CSSProperties, memo, useEffect, useState } from 'react';
import { prefersReducedMotion } from './FlowsCanvas';
import f from './flows.module.css';
import { MAKER_COLOUR, MAKER_MARK } from './flowsLayout';
import { etaText, type FlowWords } from './flowsText';
import { cx, Mark } from './parts';
import type { DeskFlowWho } from './types';

export const colourOf = (who: DeskFlowWho | undefined) =>
  !who || who === 'other' ? 'var(--brand)' : MAKER_COLOUR[who];

/** A quiet note where a part has nothing to show: not connected, or (in amber) not answering just now. */
export function Note({
  text,
  sub,
  down,
  quiet,
  style,
}: {
  text: string;
  sub?: string | undefined;
  down?: boolean | undefined;
  /** Nothing is wrong: no frame, only the words. */
  quiet?: boolean | undefined;
  style: CSSProperties;
}) {
  return (
    <div className={cx(f.note, quiet && f.noteQuiet, down && f.warnText)} style={style}>
      <b>{text}</b>
      {sub && <span>{sub}</span>}
    </div>
  );
}

export function MakerMark({ who, name, size }: { who: DeskFlowWho; name: string; size: number }) {
  return <Mark mark={who === 'other' ? undefined : MAKER_MARK[who]} name={name} size={size} />;
}

/** An hour's figures as one line over a wash, as wide as its box; `max` is the top of the scale. */
export function HourLine({
  values,
  max,
  height,
  colour,
  wash,
}: {
  values: readonly number[];
  max: number;
  height: number;
  colour: string;
  wash?: boolean | undefined;
}) {
  if (values.length < 2) return null;
  const line = values
    .map((v, i) => {
      const x = Math.round((i / (values.length - 1)) * 6000) / 10;
      const y = Math.round((height - 2 - (Math.max(0, Math.min(max, v)) / max) * (height - 5)) * 10) / 10;
      return `${i ? 'L' : 'M'}${x} ${y}`;
    })
    .join('');
  return (
    <>
      {wash && <path d={`${line}L600 ${height}L0 ${height}Z`} fill={colour} fillOpacity="0.15" />}
      <path
        d={line}
        fill="none"
        stroke={colour}
        strokeWidth="2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </>
  );
}

/**
 * The time left, counted down a second at a time in its own text, so the rest of the page isn't drawn again between two
 * views.
 */
export const LiveEta = memo(function LiveEta({
  baseS,
  at,
  still,
  words,
}: {
  baseS: number;
  at: string | undefined;
  still: boolean;
  words: FlowWords;
}) {
  const [tick, setTick] = useState<{ key: string; s: number }>({ key: `${at ?? ''}:${baseS}`, s: 0 });
  const key = `${at ?? ''}:${baseS}`;
  const elapsedS = tick.key === key ? tick.s : 0;

  useEffect(() => {
    setTick({ key, s: 0 });
    if (still || prefersReducedMotion()) return;
    const timer = window.setInterval(
      () => setTick((prev) => ({ key, s: prev.key === key ? Math.min(59, prev.s + 1) : 1 })),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [key, still]);

  return <>{etaText(Math.max(5, baseS - elapsedS), words)}</>;
});
