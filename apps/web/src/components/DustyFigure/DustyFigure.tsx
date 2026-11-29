/**
 * Dusty standing, the whole of him (docs/decisions/painted-dusty.md): a cut-out on the page, his feet on a soft ground
 * the page draws, so he stands on it in both themes. Decorative: the words beside him say what the place is for. The
 * height comes from the caller's class; the width follows at 2:3. A pose is one of the figures or one of the daily
 * paintings (the empty Inbox's), which share the canvas.
 */

import type { DailyFigure } from '@whombat/avatars/daily';
import { DAILY_URLS } from '@whombat/avatars/daily-urls';
import { FIGURE_URLS, type FigureFiles } from '@whombat/avatars/figure-urls';
import type { FigureName } from '@whombat/avatars/figures';
import { cx } from '../cx';
import styles from './DustyFigure.module.css';

export type ShownFigure = FigureName | DailyFigure;

function filesOf(pose: ShownFigure): FigureFiles {
  return pose in DAILY_URLS ? DAILY_URLS[pose as DailyFigure] : FIGURE_URLS[pose as FigureName];
}

export function DustyFigure({ pose, className }: { pose: ShownFigure; className?: string }) {
  const files = filesOf(pose);
  return (
    <span className={cx(styles.figure, className)} data-dusty-figure={pose} aria-hidden="true">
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
