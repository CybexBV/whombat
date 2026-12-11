/**
 * Your homes on Manage your boxes (docs/app/decisions/account-home.md, docs/decisions/multi-box.md): every Whombat Home
 * the person has, once, whether the account's Whombat Link lists it, this browser keeps it, or both. Each row has its
 * house, its name, what was just seen of it, the devices that need a look, and what fits it, each apart: Settings and
 * Open (or Claim, or Unlock) on the row; Rename (its owners and admins), Forget on this browser and Remove from Whombat
 * Link behind ⋯, each that can't be undone here asked first.
 */
import { homeBoxPath, type OwnHomeBox, type OwnHomeBoxStore } from '@whombat/client/home-box-app';
import {
  type HomeRow,
  homeHealthWords,
  type ManageHome,
  type ManageHomeActions,
  manageHomeActions,
  manageHomeLine,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { ArrowRight, LogOut, MoreHorizontal, Pencil, Settings2, Trash2 } from 'lucide-react';
import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import { Button, ButtonLink, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { webOwnHomeBoxes } from '../features/homeBoxApp/stores';
import { WhombatMark } from '../features/unified/WhombatMark';
import { HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import { HomeOpenButton } from './HomeOpenButton';
import styles from './home.module.css';
import { Health, Line, NameEditor } from './ManageRows';
import m from './managed.module.css';
import type { HomeReach } from './manageHomeReach';
import { ErrorLine } from './screens';

/** The Home boxes this browser joined itself, kept in step with the store (and the browser's other tabs). */
export function useOwnHomeBoxes(): { store: OwnHomeBoxStore; list: readonly OwnHomeBox[] } {
  const store = useMemo(() => webOwnHomeBoxes(), []);
  const list = useSyncExternalStore(store.subscribe, store.list, store.list);
  return { store, list };
}

export interface YourHomesProps {
  homes: readonly ManageHome[];
  /** The section's label shows (the Whombats are listed above); without it the page's title says “Your home”. */
  labelled: boolean;
  /** What the page's own session to a home says now. */
  reach?: ((box: string) => HomeReach | undefined) | undefined;
  /** Opens a home's own pages (`rest`: a page under them, `/settings`). */
  onOpenHome: (box: string, rest?: string) => void;
  /** Opens a home only the account's Link lists: its claim, or unlocking it with the person's passkey. */
  onOpenLink: (row: HomeRow) => void;
  onClaimHome?: ((device: string) => void) | undefined;
  /** Names it over the page's session to it: why it failed, or null. */
  onRename?: ((home: ManageHome, name: string) => Promise<string | null>) | undefined;
  /** This browser forgets it. */
  onForget?: ((home: ManageHome) => void) | undefined;
  /** Takes it out of the account's Whombat Link: why it failed, or null. */
  onRemove?: ((home: ManageHome) => Promise<string | null>) | undefined;
}

/** The section: one row per home, in the account's order, then the ones only this browser keeps. */
export function YourHomes(props: YourHomesProps) {
  const { homes, labelled } = props;
  const [editing, setEditing] = useState<string | null>(null);
  const id = useId();
  const title = HOME_TEXT.titleHomes(Math.max(1, homes.length));
  if (homes.length === 0) return null;
  return (
    <section
      className={styles.section}
      {...(labelled ? { 'aria-labelledby': id } : { 'aria-label': title })}
      data-testid="your-homes"
    >
      {labelled ? (
        <h2 id={id} className={styles.sectionLabel}>
          {HOME_TEXT.titleHomes(2)}
        </h2>
      ) : null}
      {/* The list lets a row's ⋯ menu reach past its edge, as the Whombats' does. */}
      <ul className={cx(m.card, styles.list)}>
        {homes.map((home) => (
          <HomeRowItem
            key={home.id}
            home={home}
            editing={editing === home.id}
            onEdit={(on) => setEditing(on ? home.id : null)}
            {...props}
          />
        ))}
      </ul>
    </section>
  );
}

function HomeRowItem(
  props: YourHomesProps & { home: ManageHome; editing: boolean; onEdit: (on: boolean) => void },
) {
  const { home, editing, onEdit } = props;
  const locale = currentLocale();
  const live = home.box ? props.reach?.(home.box) : undefined;
  const offers = manageHomeActions(home, { app: 'web', seen: live?.seen, role: live?.role ?? null });
  const actions: ManageHomeActions = {
    ...offers,
    rename: offers.rename && props.onRename !== undefined,
    forget: offers.forget && props.onForget !== undefined,
    remove: offers.remove && props.onRemove !== undefined,
  };
  const line = manageHomeLine(home, live?.seen, { app: 'web', locale });
  const health = live?.seen === 'open' ? homeHealthWords(live.health, locale) : [];
  const box = home.box;
  return (
    <li
      className={styles.row}
      data-home={home.id}
      data-homebox={home.box ?? undefined}
      data-link-state={home.link?.link?.state}
      data-seen={live?.seen}
    >
      <WhombatMark large home name={home.name} online={line.tone === 'ok'} />
      {editing && props.onRename ? (
        <NameEditor
          name={home.name}
          onSave={(name) => props.onRename?.(home, name) ?? Promise.resolve(null)}
          onDone={() => onEdit(false)}
        />
      ) : (
        <>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>{home.name}</span>
            <Line text={line.text} host={null} />
            <Health words={health} />
          </div>
          <div className={styles.rowEnd}>
            {actions.settings && box ? (
              <Button
                variant="ghost"
                size="sm"
                iconStart={<Icon icon={Settings2} size={15} />}
                onClick={() => props.onOpenHome(box, '/settings')}
                aria-label={HOME_TEXT.settingsName(home.name)}
              >
                {unifiedWords(locale).switcher.fleetSettings}
              </Button>
            ) : null}
            {actions.open?.kind === 'home' ? (
              <ButtonLink
                variant="secondary"
                size="sm"
                href={homeBoxPath(actions.open.box)}
                iconEnd={<Icon icon={ArrowRight} size={15} />}
                aria-label={HOME_TEXT.openName(home.name)}
                onClick={(event) => {
                  event.preventDefault();
                  props.onOpenHome(actions.open?.kind === 'home' ? actions.open.box : '');
                }}
                data-testid="home-open"
              >
                {HOME_TEXT.open}
              </ButtonLink>
            ) : actions.open && home.link ? (
              <HomeOpenButton
                row={{ ...home.link, name: home.name }}
                size="sm"
                variant="secondary"
                label={HOME_TEXT.open}
                onOpen={props.onOpenLink}
                onClaimHome={props.onClaimHome}
              />
            ) : null}
            <HomeMore {...props} home={home} actions={actions} onEdit={onEdit} />
          </div>
        </>
      )}
    </li>
  );
}

/**
 * A home's ⋯: Rename, then Forget on this browser (only this browser forgets it) and Remove from Whombat Link (no device
 * reaches it from away any more), each asked first in place.
 */
function HomeMore({
  home,
  actions,
  onEdit,
  onForget,
  onRemove,
}: YourHomesProps & { home: ManageHome; actions: ManageHomeActions; onEdit: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<'forget' | 'remove' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuId = useId();
  const words = HOME_TEXT.device('browser');
  if (!actions.rename && !actions.forget && !actions.remove) return null;
  const close = () => {
    setOpen(false);
    setAsking(null);
  };
  const pick = (go: () => void) => () => {
    setOpen(false);
    go();
  };
  const remove = async () => {
    if (!onRemove) return;
    setBusy(true);
    setError(null);
    try {
      const failed = await onRemove(home);
      if (failed) setError(failed);
      else setAsking(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : HOME_TEXT.rename.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.more}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (open || asking) && !busy) {
          event.preventDefault();
          close();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <IconButton
        className={styles.moreButton}
        label={HOME_TEXT.more(home.name)}
        aria-expanded={open || asking !== null}
        aria-controls={open || asking ? menuId : undefined}
        onClick={() => {
          setError(null);
          setAsking(null);
          setOpen((v) => !v);
        }}
      >
        <Icon icon={MoreHorizontal} size={16} />
      </IconButton>
      {open && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu)}>
          {actions.rename && (
            <button type="button" className={styles.menuItem} onClick={pick(() => onEdit(true))}>
              <Icon icon={Pencil} size={15} />
              {HOME_TEXT.actions.rename}
            </button>
          )}
          {actions.rename && (actions.forget || actions.remove) && <hr className={styles.menuDivider} />}
          {actions.forget && (
            <button type="button" className={styles.menuItem} onClick={pick(() => setAsking('forget'))}>
              <Icon icon={LogOut} size={15} />
              <span className={styles.menuItemText}>
                {words.forget}
                <small>{words.forgetMeta}</small>
              </span>
            </button>
          )}
          {actions.remove && (
            <button
              type="button"
              className={cx(styles.menuItem, styles.menuDanger)}
              onClick={pick(() => setAsking('remove'))}
            >
              <Icon icon={Trash2} size={15} />
              <span className={styles.menuItemText}>
                {HOME_TEXT.remove}
                <small>{HOME_TEXT.removeMeta}</small>
              </span>
            </button>
          )}
        </div>
      )}
      {asking === 'remove' && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu, styles.confirm)} role="dialog">
          <p className={styles.confirmText}>{HOME_TEXT.homeRow.removeConfirm(home.name)}</p>
          <ErrorLine text={error} />
          <div className={m.actions}>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void remove()}>
              {busy ? T.removing : T.removeIt}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAsking(null)}>
              {T.cancel}
            </Button>
          </div>
        </div>
      )}
      {asking === 'forget' && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu, styles.confirm)} role="dialog">
          <p className={styles.confirmText}>{HOME_TEXT.homeRow.forgetConfirm('browser', home.name)}</p>
          <div className={m.actions}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setAsking(null);
                onForget?.(home);
              }}
            >
              {HOME_TEXT.forgetIt}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setAsking(null)}>
              {T.cancel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
