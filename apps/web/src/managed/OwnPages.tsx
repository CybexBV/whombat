/**
 * The account's own pages on Manage your boxes (docs/decisions/multi-box.md): after the boxes, a row each as
 * theirs, with its mark, its name, whether it can be reached and Open. Open is a plain link to the page's address in
 * this tab: this page holds no connection to it and gives it nothing.
 */
import { type ControlApi, ControlError, type OwnPage } from '@whombat/client/managed';
import { ArrowRight } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { ButtonLink } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { WhombatMark } from '../features/unified/WhombatMark';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import styles from './home.module.css';
import { Line } from './ManageRows';
import m from './managed.module.css';

/** How often a page that shows asks again: what control says of it is minutes old at most. */
export const OWN_PAGES_POLL_MS = 60_000;

/**
 * The account's own pages as control lists them now: asked when this page opens, each time the tab comes back into view,
 * and every minute while it is in view and there is one to be wrong about. They come beside the boxes and never keep
 * them waiting: without an answer there are none. When asking again fails, what stood there stays, without saying
 * whether it can be reached; once the person is signed out nothing stays.
 */
export function useOwnPages(
  control: Pick<ControlApi, 'ownPages'> | undefined,
  /** Asks from the start again when it changes. */
  run: number,
): readonly OwnPage[] {
  const [pages, setPages] = useState<readonly OwnPage[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `run` asks again with the boxes.
  useEffect(() => {
    setPages([]);
    if (!control?.ownPages) return;
    let asked = 0;
    let shown: readonly OwnPage[] = [];
    const show = (next: readonly OwnPage[]) => {
      shown = next;
      setPages(next);
    };
    const ask = () => {
      const mine = ++asked;
      control.ownPages?.().then(
        (next) => {
          // A slow answer never undoes a newer one, nor what another account shows by now.
          if (mine === asked) show(next);
        },
        (error) => {
          if (mine !== asked) return;
          const out = error instanceof ControlError && error.code === 'signed_out';
          show(out ? [] : shown.map(({ name, address }) => ({ name, address })));
        },
      );
    };
    const inView = () => document.visibilityState !== 'hidden';
    const onVisible = () => inView() && ask();
    ask();
    const timer = setInterval(() => shown.length > 0 && inView() && ask(), OWN_PAGES_POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      asked++;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [control, run]);
  return pages;
}

export function OwnPages({ pages }: { pages: readonly OwnPage[] }) {
  const id = useId();
  if (pages.length === 0) return null;
  return (
    <section className={styles.section} aria-labelledby={id} data-testid="own-pages">
      <h2 id={id} className={styles.sectionLabel}>
        {HOME_TEXT.ownPages}
      </h2>
      <ul className={cx(m.card, styles.list)}>
        {pages.map(({ name, address, reachable }) => (
          <li key={address} className={styles.row}>
            <WhombatMark large name={name} online={reachable} />
            <div className={styles.rowMain}>
              <span className={cx(styles.rowTitle, styles.ownPageName)}>{name}</span>
              {/* Control didn't say: neither does the row. */}
              <Line
                text={reachable === undefined ? null : reachable ? HOME_TEXT.online : HOME_TEXT.homeRow.away}
              />
            </div>
            <div className={styles.rowEnd}>
              <ButtonLink
                variant="secondary"
                size="sm"
                href={address}
                rel="noreferrer"
                iconEnd={<Icon icon={ArrowRight} size={15} />}
                aria-label={HOME_TEXT.openName(name)}
              >
                {HOME_TEXT.open}
              </ButtonLink>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
