import { type WhombatHealthTone, whombatLetter } from '@whombat/client/unified';
import type { BurrowAccent } from '@whombat/core';
import { Layers } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './unified.module.css';
import { accentClassName } from './WhombatPill';

/**
 * A Whombat's mark (unified-app.md): the first letter of its name on its own colour, as the phone's switcher draws it,
 * with its state at the corner (green while healthy, amber when something needs attention, red on a problem, grey offline).
 */
export function WhombatMark({
  name,
  accent,
  online,
  health,
  small = false,
  all = false,
}: {
  name: string;
  accent?: BurrowAccent | null;
  /** Its state dot; absent: none. */
  online?: boolean;
  /** Health tone from `home.overview.things` while online; absent or `'ok'` draws green. */
  health?: WhombatHealthTone | null;
  small?: boolean;
  all?: boolean;
}) {
  const dotClass = !online
    ? styles.markOff
    : health === 'bad'
      ? styles.markBad
      : health === 'warn'
        ? styles.markWarn
        : styles.markOn;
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
        <span
          className={cx(styles.markState, dotClass)}
          data-health={online ? (health ?? 'ok') : 'offline'}
        />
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
