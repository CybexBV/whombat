/**
 * Your homes on Manage your Whombats (docs/app/decisions/account-home.md): the person's Whombat Home boxes after the
 * Whombats, as the name menu lists them. Those the Whombats they own link (each says them over the page's own
 * connection) and those this browser joined itself, each once, with its house, how it is reached now, Open, and ⋯ with
 * Remove, which works on a home that is gone or out of reach too: the Whombats unlink it without asking it.
 */
import {
  fillWords,
  homeBoxAppWords,
  type ManageHomeRow,
  manageHomeRows,
  type OwnHomeBox,
  type OwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { type KnownAppliance, whombatLinkText } from '@whombat/client/managed';
import { ArrowRight, MoreHorizontal, Trash2 } from 'lucide-react';
import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { HomeRowMark } from '../features/homeBoxApp/HomeBoxMenuRows';
import { webOwnHomeBoxes } from '../features/homeBoxApp/stores';
import { HOME_TEXT } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import styles from './home.module.css';
import m from './managed.module.css';
import type { WhombatReach } from './manageReach';
import { ErrorLine } from './screens';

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
  /** The Whombat opened last: a home it links names it first in its line. */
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
  onRemoveHome,
}: {
  homes: readonly ManageHomeRow[];
  onOpenHome?: ((home: ManageHomeRow) => void) | undefined;
  /** Resolves to the Whombats that couldn't unlink it now; absent: no ⋯. */
  onRemoveHome?: ((home: ManageHomeRow) => Promise<string[]>) | undefined;
}) {
  const title = homeBoxAppWords(currentLocale()).menu.homes;
  return (
    <section className={styles.section} aria-label={title}>
      <h2 className={styles.sectionLabel}>{title}</h2>
      {/* The list lets a row's ⋯ menu reach past its edge, as the Whombats' does. */}
      <ul className={cx(m.card, styles.list)}>
        {homes.map((home) => (
          <li key={home.box} className={styles.row} data-homebox={home.box} data-reach={home.reach}>
            <HomeRowMark row={home} large />
            <div className={styles.rowMain}>
              <span className={styles.rowTitle}>{home.name}</span>
              <span className={styles.meta}>
                <span>{home.line}</span>
              </span>
            </div>
            <div className={styles.rowEnd}>
              {home.opens && onOpenHome ? (
                <Button
                  variant="secondary"
                  size="sm"
                  iconEnd={<Icon icon={ArrowRight} size={15} />}
                  aria-label={HOME_TEXT.openName(home.name)}
                  onClick={() => onOpenHome(home)}
                >
                  {HOME_TEXT.open}
                </Button>
              ) : null}
              {onRemoveHome && (home.kept || home.linkedBy.length > 0) ? (
                <HomeMore home={home} onRemove={onRemoveHome} />
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A home's ⋯: Remove, asked first in place, saying which Whombat couldn't unlink it when one is offline. */
function HomeMore({
  home,
  onRemove,
}: {
  home: ManageHomeRow;
  onRemove: (home: ManageHomeRow) => Promise<string[]>;
}) {
  const w = homeBoxAppWords(currentLocale()).manage;
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuId = useId();
  const remove = async () => {
    setBusy(true);
    setError(null);
    const left = await onRemove(home);
    setBusy(false);
    if (left.length > 0) setError(fillWords(w.removeAway, { whombats: left.join(', ') }));
    else setAsking(false);
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.more}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (open || asking) && !busy) {
          event.preventDefault();
          setOpen(false);
          setAsking(false);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <IconButton
        className={styles.moreButton}
        label={fillWords(w.more, { home: home.name })}
        aria-expanded={open || asking}
        aria-controls={open || asking ? menuId : undefined}
        onClick={() => {
          setError(null);
          setAsking(false);
          setOpen((v) => !v);
        }}
      >
        <Icon icon={MoreHorizontal} size={16} />
      </IconButton>
      {open && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu)}>
          <button
            type="button"
            className={cx(styles.menuItem, styles.menuDanger)}
            onClick={() => {
              setOpen(false);
              setAsking(true);
            }}
          >
            <Icon icon={Trash2} size={15} />
            {w.remove}
          </button>
        </div>
      )}
      {asking && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu, styles.confirm)} role="dialog">
          <p className={styles.confirmText}>{fillWords(w.removeConfirm, { home: home.name })}</p>
          <ErrorLine text={error} />
          <div className={m.actions}>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void remove()}>
              {busy ? w.removing : w.removeIt}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(false)}>
              {w.cancel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
