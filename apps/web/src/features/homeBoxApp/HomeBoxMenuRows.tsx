/**
 * The person's shared Home boxes in the name's menu (docs/decisions/home.md): after the Whombats, under their own
 * heading, each once with a house, however many of the person's Whombats reach it. Nothing shows while there are none.
 */
import { homeBoxAppWords, homeSwitchRows } from '@whombat/client/home-box-app';
import { Check } from 'lucide-react';
import { useMemo } from 'react';
import styles from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { WhombatMark } from '../unified/WhombatMark';
import { useHomeBoxEntries, useHomeHub } from './context';

export function HomeBoxMenuRows({
  current,
  prefer,
  onChoose,
}: {
  /** The Home box open now, ticked; null on a Whombat's pages. */
  current: string | null;
  /** The Whombat open now: a Home box it reaches says so. */
  prefer: string | null;
  onChoose: (box: string) => void;
}) {
  const { tag } = useWebI18n();
  const entries = useHomeBoxEntries(useHomeHub());
  const rows = useMemo(() => homeSwitchRows(entries, current, tag, prefer), [entries, current, tag, prefer]);
  if (!rows.length) return null;
  const w = homeBoxAppWords(tag).menu;
  return (
    <>
      <hr className={styles.menuDivider} />
      <h2 className={styles.whombatsKicker}>{w.homes}</h2>
      <ul className={styles.whombatsList} aria-label={w.homes}>
        {rows.map((r) => (
          <li key={r.box}>
            <button
              type="button"
              className={cx(styles.whombat, r.here && styles.whombatHere)}
              aria-current={r.here ? 'true' : undefined}
              aria-label={r.label}
              data-homebox={r.box}
              onClick={() => onChoose(r.box)}
            >
              <WhombatMark name={r.name} home online={r.reachable} />
              <span className={styles.whombatText}>
                <b>{r.name}</b>
                <small>{r.line}</small>
              </span>
              {r.here ? <Icon icon={Check} size={15} className={styles.whombatTick} /> : null}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
