/**
 * Dusty standing, the whole of him (docs/decisions/painted-dusty.md): a cut-out on the page, his feet on a soft ground
 * the page draws, so he stands on it in both themes. Decorative: the words beside him say what the place is for. The
 * height comes from the caller's class; the width follows at 2:3.
 */

import { FIGURE_URLS, figureSrcSet } from '@whombat/avatars/figure-urls';
import type { FigurePose } from '@whombat/avatars/figures';
import { cx } from '../cx';
import styles from './DustyFigure.module.css';

export function DustyFigure({ pose, className }: { pose: FigurePose; className?: string }) {
  return (
    <span className={cx(styles.figure, className)} data-dusty-figure={pose} aria-hidden="true">
      <img
        className={styles.picture}
        src={FIGURE_URLS[pose].x2}
        srcSet={figureSrcSet(pose)}
        width={400}
        height={600}
        decoding="async"
        draggable={false}
        alt=""
      />
    </span>
  );
}
