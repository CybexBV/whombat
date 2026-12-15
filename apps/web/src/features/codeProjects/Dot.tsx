import type { CodeProjectDot } from '@whombat/client';
import { cx } from '../../components/cx';
import styles from './Dot.module.css';

/**
 * The Projects place's status dot: a pulsing green dot while something is at work, an amber diamond while something
 * waits for the person, a grey dot when calm. `label` says it for a screen reader; null when the words beside it do.
 */
export function Dot({
  dot,
  label = null,
  size = 'md',
  className,
}: {
  dot: CodeProjectDot;
  label?: string | null;
  /** `md` 9px (cards, the status line), `sm` 7px (lists and peeks). */
  size?: 'md' | 'sm';
  className?: string;
}) {
  return (
    <span
      className={cx(styles.dot, styles[dot], size === 'sm' && styles.sm, className)}
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      data-dot={dot}
    />
  );
}
