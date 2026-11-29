import { FIGURE_URLS } from '@whombat/avatars/figure-urls';
import { type AnyFigure, FIGURE_RATIO, type FigurePose, figurePoseAt } from '@whombat/avatars/figures';
import type { CSSProperties, ReactNode } from 'react';
import styles from './ui.module.css';

export interface StandingProps {
  /** Which painting of Dusty: the scene's own (`welcome` greets, `digging` while the system is copied, …). */
  figure: AnyFigure;
  /** The picture's height in layout px; his feet stand 3 % above its bottom edge. */
  height: number;
  /** Without a label Dusty is decorative. */
  label?: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}

/**
 * Dusty standing, the whole of him, on a small patch of earth: one painted still, as in the apps. Nothing moves. The
 * stage zooms the page up to twice on a large screen, so the picture is always the larger file.
 */
export function Standing({ figure, height, label, className, style, children }: StandingProps) {
  const width = Math.round(height * FIGURE_RATIO);
  const cls = [styles.standing, className].filter(Boolean).join(' ');
  return (
    <div className={cls} style={{ width, height, ...style }} data-dusty-figure={figure}>
      <span className={styles.earth} aria-hidden="true" />
      <img
        className={styles.figure}
        src={FIGURE_URLS[figure].x3}
        width={width}
        height={height}
        alt={label ?? ''}
        aria-hidden={label ? undefined : true}
        draggable={false}
      />
      {children}
    </div>
  );
}

/** The time of day's pose on this machine's clock, for a screen that stays up for days. */
export function poseNow(now: number): FigurePose {
  return figurePoseAt(new Date(now).getHours());
}
