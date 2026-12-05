/**
 * The agent standing, the whole of it (docs/decisions/painted-dusty.md): a cut-out on the page, its feet on a soft
 * ground the page draws, so it stands on it in both themes. Decorative: the words beside it say what the place is for.
 * The height comes from the caller's class; the width follows at 2:3. A pose is one of the figures or one of the daily
 * paintings (the empty Inbox's), which share the canvas. It is drawn as the Whombat's agent looks (Dusty or one of his
 * friends, agent-looks.md), from the nearest look around it; a picture a friend lacks is Dusty's.
 */

import type { AvatarLook } from '@whombat/avatars';
import type { DailyFigure } from '@whombat/avatars/daily';
import { DAILY_URLS } from '@whombat/avatars/daily-urls';
import type { FigureFiles } from '@whombat/avatars/figure-urls';
import type { FigureName } from '@whombat/avatars/figures';
import { dailyFilesFor, figureFilesFor } from '@whombat/avatars/look-art';
import { useAgentLook } from '@whombat/avatars/look-context';
import { cx } from '../cx';
import styles from './DustyFigure.module.css';

export type ShownFigure = FigureName | DailyFigure;

function filesOf(pose: ShownFigure, look: AvatarLook): FigureFiles {
  return pose in DAILY_URLS
    ? dailyFilesFor(pose as DailyFigure, look)
    : figureFilesFor(pose as FigureName, look);
}

export function DustyFigure({
  pose,
  look,
  className,
}: {
  pose: ShownFigure;
  /** Which character stands there. Default: the nearest look around it, else Dusty. */
  look?: AvatarLook | null;
  className?: string;
}) {
  const around = useAgentLook();
  const shown = look ?? around;
  const files = filesOf(pose, shown);
  return (
    <span
      className={cx(styles.figure, className)}
      data-dusty-figure={pose}
      data-look={shown}
      aria-hidden="true"
    >
      <img
        className={styles.picture}
        src={files.x2}
        srcSet={`${files.x2} 2x, ${files.x3} 3x`}
        width={400}
        height={600}
        decoding="async"
        draggable={false}
        alt=""
      />
    </span>
  );
}
