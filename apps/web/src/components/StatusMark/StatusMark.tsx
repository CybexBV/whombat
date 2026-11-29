import type { StatusLevel } from '@whombat/client';
import { cx } from '../cx';
import styles from './StatusMark.module.css';

/**
 * A status level by shape (ui-refresh-status.md): not working is a dot in a ring, needs a look a filled dot, learning a
 * hollow ring, connected nothing. With `label` it is an image with that name (“blackbox: disk array failed”); without,
 * it is decoration beside words that say it.
 */
export function StatusMark({
  level,
  label,
  className,
}: {
  level: StatusLevel;
  label?: string | null | undefined;
  className?: string | undefined;
}) {
  if (level === 'connected') return null;
  return (
    <span
      className={cx(styles.mark, styles[level], className)}
      data-level={level}
      {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
    />
  );
}
