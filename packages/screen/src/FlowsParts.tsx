/**
 * Small parts the Software page's sections share (FlowsView.tsx).
 */

import type { CSSProperties } from 'react';
import f from './flows.module.css';
import { MAKER_MARK } from './flowsLayout';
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
