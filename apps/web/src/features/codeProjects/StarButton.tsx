/**
 * A project's star: a starred project always shows on All projects and never folds under the quiet ones. The new state
 * shows at once while the press goes through; a press that fails puts the old one back and says why.
 */
import { useFavoriteCodeProject } from '@whombat/client/react';
import type { CodeProjectRef } from '@whombat/core';
import { useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import type { PlaceWords } from './parts';
import { pressFailed } from './parts';
import styles from './StarButton.module.css';

export function StarButton({
  burrow,
  project,
  words,
  announce = false,
  className,
}: {
  burrow: string;
  project: CodeProjectRef;
  words: PlaceWords;
  /** Say in a toast what the star does once it is on (the project's own page). */
  announce?: boolean;
  className?: string;
}) {
  const { t } = words;
  const toast = useToast();
  const favorite = useFavoriteCodeProject(burrow, project.id);
  // What the person pressed, until the place reads it back.
  const [wanted, setWanted] = useState<boolean | null>(null);
  useEffect(() => {
    if (wanted !== null && project.favorite === wanted) setWanted(null);
  }, [project.favorite, wanted]);
  // An older Whombat has no stars.
  if (project.favorite === undefined) return null;
  const on = wanted ?? project.favorite;

  const press = async () => {
    const next = !on;
    setWanted(next);
    try {
      await favorite.mutateAsync({ favorite: next });
      if (announce) toast.show(next ? t('cp.star.added') : t('cp.star.removed'));
    } catch (err) {
      setWanted(null);
      toast.show(pressFailed(err, t('cp.failed')));
    }
  };

  const label = on ? t('cp.star.remove', { name: project.name }) : t('cp.star.add', { name: project.name });
  return (
    <button
      type="button"
      className={cx(styles.star, className)}
      aria-pressed={on}
      aria-label={label}
      title={label}
      data-star={on ? 'on' : 'off'}
      onClick={() => void press()}
    >
      <Icon name="star" size={18} fill={on ? 'currentColor' : 'none'} />
    </button>
  );
}
