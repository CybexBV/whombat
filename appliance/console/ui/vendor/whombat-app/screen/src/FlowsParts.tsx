/**
 * Small parts the Software page's sections share (FlowsView.tsx).
 */

import { type CSSProperties, memo, useEffect, useState } from 'react';
import { prefersReducedMotion } from './FlowsCanvas';
import f from './flows.module.css';
import { MAKER_MARK } from './flowsLayout';
import { etaText, type FlowWords } from './flowsText';
import { cx, Mark } from './parts';
import type { DeskFlowWho } from './types';

/* The parts ------------------------------------------------------------------------------------------------------ */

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
    <div className={cx(f.note, quiet && f.noteQuiet, down && f.downText)} style={style}>
      <b>{text}</b>
      {sub && <span>{sub}</span>}
    </div>
  );
}

export function MakerMark({ who, name, size }: { who: DeskFlowWho; name: string; size: number }) {
  return <Mark mark={who === 'other' ? undefined : MAKER_MARK[who]} name={name} size={size} />;
}

/**
 * Isolated 1-second ETA countdown: ticks only its own text node in live GPU mode so the rest of the Software page
 * never re-renders between 10-second server snapshots.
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
