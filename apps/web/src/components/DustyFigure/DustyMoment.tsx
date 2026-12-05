/**
 * The agent standing in one of the app's quiet places (docs/decisions/painted-dusty.md): an empty page, nothing found,
 * a problem, a rare first win. It stands above the words that say what the place is, decorative, as the Whombat's agent
 * looks. One size rule for every
 * place, so they agree: at most `size` tall, smaller on a short window, and left out on a very short one, so the words
 * and buttons always keep their room.
 */

import type { AvatarLook } from '@whombat/avatars';
import type { CSSProperties } from 'react';
import { cx } from '../cx';
import { DustyFigure, type ShownFigure } from './DustyFigure';
import styles from './DustyMoment.module.css';

export function DustyMoment({
  pose,
  look,
  size = 150,
  align = 'start',
  className,
}: {
  pose: ShownFigure;
  /** Which character stands there. Default: the nearest look around it, else Dusty. */
  look?: AvatarLook | null;
  /** His height on a tall window, in px. */
  size?: number;
  /** As the words under him: left in a left-aligned card, centred in a centred one. */
  align?: 'start' | 'center';
  className?: string;
}) {
  return (
    <div
      className={cx(styles.moment, align === 'center' && styles.center, className)}
      style={{ '--moment-height': `${size}px` } as CSSProperties}
    >
      <DustyFigure pose={pose} look={look} className={styles.figure} />
    </div>
  );
}
