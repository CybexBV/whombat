import { whombatLetter } from '@whombat/client/unified';
import type { BurrowAccent } from '@whombat/core';
import { Layers } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './unified.module.css';
import { accentClassName } from './WhombatPill';

/**
 * A Whombat's mark (unified-app.md): the first letter of its name on its own colour, as the phone's switcher draws it,
 * with its state at the corner (green while it answers). `all` is All Whombats' mark.
 */
export function WhombatMark({
  name,
  accent,
  online,
  small = false,
  all = false,
}: {
  name: string;
  accent?: BurrowAccent | null;
  /** Its state dot; absent: none. */
  online?: boolean;
  small?: boolean;
  all?: boolean;
}) {
  return (
    <span
      className={cx(
        styles.mark,
        small && styles.markSmall,
        all ? styles.markAll : accentClassName(accent ?? null),
      )}
      aria-hidden="true"
    >
      {all ? <Icon icon={Layers} size={small ? 13 : 16} /> : whombatLetter(name)}
      {online !== undefined && !all ? (
        <span className={cx(styles.markState, online ? styles.markOn : styles.markOff)} />
      ) : null}
    </span>
  );
}

/**
 * The Whombat a row belongs to in All Whombats: its name, quiet, after a dot in its colour (where a thread's repository
 * name sits). Read as part of the row's own words.
 */
export function WhombatTag({
  name,
  accent,
  className,
}: {
  name: string;
  accent?: BurrowAccent | null;
  className?: string;
}) {
  return (
    <span className={cx(styles.tag, accentClassName(accent ?? null), className)} data-whombat-tag="">
      <span className={styles.tagDot} aria-hidden="true" />
      {name}
    </span>
  );
}
