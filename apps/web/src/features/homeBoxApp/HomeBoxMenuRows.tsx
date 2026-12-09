/**
 * The person's shared Home boxes in the name's menu (docs/decisions/home.md HOM-81, HOM-84): after the Whombats, under
 * YOUR HOMES with a divider above, each once with a house however many of the person's Whombats reach it. The line says
 * how it opens now; a join that waits for the owner's yes has no dot and doesn't open. Nothing shows while there are
 * none.
 */
import { type HomeSwitchRow, homeBoxAppWords, homeSwitchRows } from '@whombat/client/home-box-app';
import { Check } from 'lucide-react';
import { useMemo } from 'react';
import styles from '../../app/shell/AssistantSidebar.module.css';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { WhombatMark } from '../unified/WhombatMark';
import { useHomeBoxEntries, useHomeHub } from './context';

/** The rows the name's menu and All Whombats show, for the person's Home boxes now. */
export function useHomeRows(current: string | null, prefer: string | null): HomeSwitchRow[] {
  const { tag } = useWebI18n();
  const entries = useHomeBoxEntries(useHomeHub());
  return useMemo(() => homeSwitchRows(entries, current, tag, prefer), [entries, current, tag, prefer]);
}

/** A home's mark: the house on Home's wood tone, with the state dot while it isn't waiting. */
export function HomeRowMark({
  row,
  small = false,
  large = false,
}: {
  row: HomeSwitchRow;
  small?: boolean;
  /** As a row on Manage your Whombats. */
  large?: boolean;
}) {
  return (
    <WhombatMark
      name={row.name}
      home
      small={small}
      large={large}
      {...(row.dot !== null && { online: row.dot === 'on' })}
    />
  );
}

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
  const rows = useHomeRows(current, prefer);
  if (!rows.length) return null;
  const w = homeBoxAppWords(tag).menu;
  return (
    <>
      <hr className={styles.menuDivider} />
      <h2 className={styles.whombatsKicker}>{w.kicker}</h2>
      <ul className={styles.whombatsList} aria-label={w.homes}>
        {rows.map((r) => {
          const hooks = { 'data-homebox': r.box, 'data-reach': r.reach, 'data-dot': r.dot ?? 'none' };
          const body = (
            <>
              <HomeRowMark row={r} />
              <span className={styles.whombatText}>
                <b>{r.name}</b>
                <small>{r.line}</small>
              </span>
              {r.here ? <Icon icon={Check} size={15} className={styles.whombatTick} /> : null}
            </>
          );
          return (
            <li key={r.box}>
              {r.opens ? (
                <button
                  type="button"
                  className={cx(styles.whombat, r.here && styles.whombatHere)}
                  aria-current={r.here ? 'true' : undefined}
                  aria-label={r.label}
                  onClick={() => onChoose(r.box)}
                  {...hooks}
                >
                  {body}
                </button>
              ) : (
                // A join waiting for the owner's yes: said, not opened.
                <div
                  className={cx(styles.whombat, styles.whombatOff)}
                  role="note"
                  aria-label={r.label}
                  {...hooks}
                >
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
