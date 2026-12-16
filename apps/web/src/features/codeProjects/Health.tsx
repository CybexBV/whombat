/**
 * How a project is doing, and why, in a word and a short sentence: on its card on All projects and under its name on
 * its page. Worked out by the Whombat; a Whombat that doesn't say leaves it out, and nothing shows.
 */
import type { ProjectHealth } from '@whombat/core';
import { cx } from '../../components/cx';
import s from './Health.module.css';
import type { PlaceWords } from './parts';

export function HealthLine({
  health,
  words,
  size = 'md',
  className,
}: {
  health: ProjectHealth;
  words: PlaceWords;
  /** `sm` on a project's card, `md` on its page. */
  size?: 'sm' | 'md';
  className?: string;
}) {
  const { t } = words;
  return (
    <p
      className={cx(s.health, size === 'sm' && s.sm, className)}
      data-health={health.status}
      data-health-reason={health.reason}
    >
      <span className={s.pill}>
        <span className={s.mark} aria-hidden="true" />
        {t(`cp.health.status.${health.status}`)}
      </span>
      <span className={s.reason}>{t(`cp.health.reason.${health.reason}`)}</span>
    </p>
  );
}
