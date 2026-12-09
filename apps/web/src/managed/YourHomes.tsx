/**
 * Your homes on Manage your Whombats (docs/app/decisions/account-home.md): the person's Whombat Home boxes after the
 * Whombats, as the name menu lists them. Those the Whombats they own link (each says them over the page's own
 * connection) and those this browser joined itself, each once, with its house, how it is reached now, and Open.
 */
import {
  homeBoxAppWords,
  type ManageHomeRow,
  manageHomeRows,
  type OwnHomeBox,
  type OwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { type KnownAppliance, whombatLinkText } from '@whombat/client/managed';
import { ArrowRight } from 'lucide-react';
import { useMemo, useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { HomeRowMark } from '../features/homeBoxApp/HomeBoxMenuRows';
import { webOwnHomeBoxes } from '../features/homeBoxApp/stores';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import styles from './home.module.css';
import m from './managed.module.css';
import type { WhombatReach } from './manageReach';

/** The Home boxes this browser joined itself, kept in step with the store (and the browser's other tabs). */
export function useOwnHomeBoxes(): { store: OwnHomeBoxStore; list: readonly OwnHomeBox[] } {
  const store = useMemo(() => webOwnHomeBoxes(), []);
  const list = useSyncExternalStore(store.subscribe, store.list, store.list);
  return { store, list };
}

/** The homes the page lists, from the Whombats this browser is let in to and its own list. */
export function useManageHomes(input: {
  known: readonly KnownAppliance[];
  reach: (device: string) => WhombatReach | undefined;
  /** The Whombat opened last: a home it carries opens there. */
  prefer: string | null;
  /** This browser's own Home boxes (`useOwnHomeBoxes`). */
  own: readonly OwnHomeBox[];
}): ManageHomeRow[] {
  const ownList = input.own;
  const locale = currentLocale();
  return manageHomeRows({
    whombats: input.known
      .filter((k) => k.enrolled)
      .map((k) => {
        const reach = input.reach(k.device);
        return {
          device: k.device,
          name: k.name ?? whombatLinkText(locale).yourWhombatTitle,
          online: reach?.open === true,
          boxes: reach?.homes ?? null,
        };
      }),
    own: ownList,
    app: 'web',
    prefer: input.prefer,
    locale,
  });
}

/**
 * The section: each home with its house, its line and Open; a join still waiting for the owner's yes, or a home nothing
 * reaches now, says so and doesn't open.
 */
export function YourHomes({
  homes,
  onOpenHome,
}: {
  homes: readonly ManageHomeRow[];
  onOpenHome?: ((home: ManageHomeRow) => void) | undefined;
}) {
  const title = homeBoxAppWords(currentLocale()).menu.homes;
  return (
    <section className={styles.section} aria-label={title}>
      <h2 className={styles.sectionLabel}>{title}</h2>
      <ul className={m.card}>
        {homes.map((home) => (
          <li key={home.box} className={styles.row} data-homebox={home.box} data-reach={home.reach}>
            <HomeRowMark row={home} large />
            <div className={styles.rowMain}>
              <span className={styles.rowTitle}>{home.name}</span>
              <span className={styles.meta}>
                <span>{home.line}</span>
              </span>
            </div>
            {home.opens && onOpenHome ? (
              <div className={styles.rowEnd}>
                <Button
                  variant="secondary"
                  size="sm"
                  iconEnd={<Icon icon={ArrowRight} size={15} />}
                  aria-label={HOME_TEXT.openName(home.name)}
                  onClick={() => onOpenHome(home)}
                >
                  {HOME_TEXT.open}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
