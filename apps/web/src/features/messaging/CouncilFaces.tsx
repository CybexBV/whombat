/**
 * The council's three elders as small round faces side by side: beside “What the council decided”, in a point's advice
 * when the council gave it, and on T3 Code's line while the council reviews. Each seat's painted elder, its smiling
 * head; decoration only, the words beside it say who.
 */
import { elderAt } from '@whombat/avatars';
import { ELDER_FACE_URLS } from '@whombat/avatars/elder-urls';
import { cx } from '../../components/cx';
import styles from './CouncilFaces.module.css';

const FACES = [0, 1, 2].map((seat) => ELDER_FACE_URLS[elderAt(seat)]);

export function CouncilFaces({ size = 22, className }: { size?: 20 | 22 | 26; className?: string }) {
  return (
    <span
      className={cx(styles.faces, size === 20 && styles.small, size === 26 && styles.large, className)}
      aria-hidden="true"
      data-council-faces=""
    >
      {FACES.map((src) => (
        <img
          key={src}
          src={src}
          alt=""
          className={styles.face}
          width={size}
          height={size}
          draggable={false}
        />
      ))}
    </span>
  );
}
