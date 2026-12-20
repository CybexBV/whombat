/**
 * The Whombats' rows on Manage your boxes (docs/app/decisions/account-home.md): the one Whombat as a hero with one big
 * Open, or a row each, with its mark, its name, its line, what it just said of its backups and updates, its purpose,
 * and what it offers (Settings, Open or Let this browser in, ⋯ with Rename, Purpose and colour, Forget on this browser
 * and Remove from Whombat Link). The name field is shared with the homes' rows.
 */
import {
  type HealthWord,
  type HomeRow,
  type HomeRowActions,
  homeRowActions,
  homeRowLine,
  type KnownAppliance,
  WHOMBAT_NAME_MAX,
  whombatHealthWords,
  whombatNameError,
  whombatUrl,
} from '@whombat/client/managed';
import { unifiedWords, type WhombatName, whombatIdentityWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import {
  ExternalLink,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Palette,
  Pencil,
  Settings2,
  Shapes,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { Input } from '../components/Input';
import { StatusDot } from '../components/StatusDot';
import unifiedStyles from '../features/unified/unified.module.css';
import { WhombatIdentityEditor } from '../features/unified/WhombatIdentityEditor';
import { WhombatMark } from '../features/unified/WhombatMark';
import { accentClassName } from '../features/unified/WhombatPill';
import { HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import type { HomeScreenProps } from './Home';
import { HomeOpenButton as OpenButton } from './HomeOpenButton';
import styles from './home.module.css';
import m from './managed.module.css';
import { ErrorLine } from './screens';

/** What a row shows and offers, from the lists, this browser's record and the page's own connection to it. */
export function rowView(row: HomeRow, props: HomeScreenProps) {
  const live = row.known ? props.reach?.(row.known.device) : undefined;
  const offers = homeRowActions(row, {
    owner: live?.owner ?? null,
    opensHere: props.onOpenBox !== undefined,
  });
  const actions: HomeRowActions = {
    ...offers,
    rename: offers.rename && props.onRename !== undefined,
    forget: offers.forget && props.onForget !== undefined,
    settings: offers.settings && props.onOpenBox !== undefined,
    look: offers.look && props.onOpenBox !== undefined,
  };
  const line = homeRowLine(row, live?.open === true, currentLocale());
  const lockedText =
    row.locked && !line.text ? unifiedWords(currentLocale()).signIn.lockedOnBrowser : line.text;
  return {
    actions,
    tone: line.tone,
    // Not let in here: that's what matters about it now.
    text: row.letIn ? HOME_TEXT.device('browser').notLetIn : lockedText,
    // What the Whombat itself just said of its backups and updates, while the page's connection to it is open.
    health: live?.open ? whombatHealthWords(live.health, { now: Date.now(), locale: currentLocale() }) : [],
  };
}

export type RowProps = {
  row: HomeRow;
  display?: WhombatName | undefined;
  editing: boolean;
  onEdit: (on: boolean) => void;
} & HomeScreenProps;

/** The Whombat's own mark as the name menu draws it, with its state at the corner. */
export function RowMark({ row, tone }: { row: HomeRow; tone: HomeRow['tone'] }) {
  // A Whombat Home box: the house on Home's wood tone, as Your homes and the name menu draw it.
  if (row.kind === 'homebox') return <WhombatMark large home name={row.name} online={tone !== 'mut'} />;
  const k = row.known;
  const accent = burrowAccentOf(k);
  return (
    <WhombatMark
      large
      name={row.name}
      device={row.device}
      peerId={k?.peerId}
      accent={accent}
      {...(!row.retired && {
        online: tone !== 'mut',
        health: tone === 'warn' ? ('warn' as const) : tone === 'bad' ? ('bad' as const) : ('ok' as const),
      })}
    />
  );
}

/** A row's line under its name. Never the box's address: people open every Whombat here, not at its address. */
export function Line({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <span className={styles.meta}>
      <span>{text}</span>
    </span>
  );
}

/** What a box just said of its health, each with the dot of its tone (the words say it, so the dots are quiet). */
export function Health({ words }: { words: readonly HealthWord[] }) {
  if (words.length === 0) return null;
  return (
    <span className={styles.health} data-testid="box-health">
      {words.map((w) => (
        <span key={w.text} className={styles.healthItem} data-tone={w.tone}>
          <StatusDot tone={w.tone} size={6} label={null} />
          {w.text}
        </span>
      ))}
    </span>
  );
}

/** Its purpose, in its colour, once this browser knows it. */
function Purpose({ known }: { known: KnownAppliance | null }) {
  if (!known?.purpose) return null;
  const accent = burrowAccentOf({ purpose: known.purpose, accent: known.accent ?? null });
  return (
    <div className={unifiedStyles.fleetFacts} data-fleet-facts={known.device}>
      <span className={cx(unifiedStyles.tag, accentClassName(accent))}>
        <span className={unifiedStyles.chipDot} aria-hidden="true" />
        {unifiedWords(currentLocale()).purposes[known.purpose].label}
      </span>
    </div>
  );
}

/** “Let this browser in”, in Open's place: opening an older organization's Whombat here lets this browser in first. */
function LetInButton({
  row,
  displayName = row.name,
  size,
  onOpen,
}: {
  row: HomeRow;
  displayName?: string;
  size: 'sm' | 'xl';
  onOpen: (row: HomeRow) => void;
}) {
  const words = HOME_TEXT.device('browser');
  return (
    <Button
      variant={size === 'xl' ? 'primary' : 'secondary'}
      size={size}
      iconStart={<Icon icon={KeyRound} size={size === 'xl' ? 16 : 15} />}
      aria-label={words.letInName(displayName)}
      onClick={() => onOpen(row)}
      data-testid="home-let-in"
    >
      {words.letIn}
    </Button>
  );
}

function SettingsButton({
  row,
  displayName = row.name,
  variant,
  onOpenBox,
}: {
  row: HomeRow;
  displayName?: string;
  variant: 'ghost' | 'secondary';
  onOpenBox?: HomeScreenProps['onOpenBox'];
}) {
  const device = row.known?.device;
  if (!device || !onOpenBox) return null;
  return (
    <Button
      variant={variant}
      size="sm"
      iconStart={<Icon icon={Settings2} size={15} />}
      onClick={() => onOpenBox(device, '/settings')}
      aria-label={HOME_TEXT.settingsName(displayName)}
    >
      {unifiedWords(currentLocale()).switcher.fleetSettings}
    </Button>
  );
}

export function OnlyWhombat(props: RowProps) {
  const { row, editing, onEdit, onOpen, onOpenBox } = props;
  const view = rowView(row, props);
  return (
    <div
      className={styles.hero}
      data-testid="home-only"
      data-whombat={row.device}
      data-kind={row.kind}
      data-link-state={row.link?.state}
    >
      <div className={styles.heroTop}>
        <RowMark row={row} tone={view.tone} />
        {editing && props.onRename ? (
          <NameEditor
            name={row.name}
            onSave={(name) => props.onRename?.(row, name) ?? Promise.resolve(null)}
            onDone={() => onEdit(false)}
          />
        ) : (
          <>
            <div className={styles.heroText}>
              <span className={styles.heroName}>{row.name}</span>
              <Line text={view.text} />
              <Health words={view.health} />
              <Purpose known={row.known} />
            </div>
            {view.actions.settings ? (
              <SettingsButton row={row} variant="secondary" onOpenBox={onOpenBox} />
            ) : null}
            <MoreMenu {...props} actions={view.actions} />
          </>
        )}
      </div>
      {editing ? null : view.actions.letIn ? (
        <LetInButton row={row} size="xl" onOpen={onOpen} />
      ) : view.actions.open ? (
        <OpenButton
          row={row}
          size="xl"
          variant="primary"
          label={HOME_TEXT.openName(row.name)}
          onOpen={onOpen}
          onPrepare={props.onPrepare}
          onOpenBox={onOpenBox}
          className={styles.heroOpen}
        />
      ) : null}
    </div>
  );
}

export function WhombatRow(props: RowProps & { lead: boolean }) {
  const { row, display, lead, editing, onEdit, onOpen, onOpenBox, onForget } = props;
  const label = display?.label ?? row.name;
  const view = rowView(row, props);
  return (
    <li
      className={cx(styles.row, row.retired && styles.rowRetired, label !== row.name && styles.duplicateName)}
      data-whombat={row.device}
      data-kind={row.kind}
      data-link-state={row.link?.state}
      data-state={row.retired ? 'retired' : undefined}
      aria-description={display?.fingerprint}
    >
      <RowMark row={row} tone={view.tone} />
      {editing && props.onRename ? (
        <NameEditor
          name={row.name}
          displayName={label}
          onSave={(name) => props.onRename?.(row, name) ?? Promise.resolve(null)}
          onDone={() => onEdit(false)}
        />
      ) : (
        <>
          <div className={styles.rowMain}>
            <span
              className={styles.rowTitle}
              title={display?.fingerprint && `${label} (${display.fingerprint})`}
            >
              {label}
              {row.openedLast && <span className={styles.tag}>{HOME_TEXT.openedLast}</span>}
            </span>
            <Line text={view.text} />
            <Health words={view.health} />
            <Purpose known={row.known} />
          </div>
          <div className={styles.rowEnd}>
            {row.retired ? (
              view.actions.forget && onForget ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onForget(row)}
                  aria-label={HOME_TEXT.forgetName(label)}
                >
                  {HOME_TEXT.forget}
                </Button>
              ) : null
            ) : (
              <>
                {view.actions.settings ? (
                  <SettingsButton row={row} displayName={label} variant="ghost" onOpenBox={onOpenBox} />
                ) : null}
                {view.actions.letIn ? (
                  <LetInButton row={row} displayName={label} size="sm" onOpen={onOpen} />
                ) : view.actions.open ? (
                  <OpenButton
                    row={row}
                    displayName={label}
                    size="sm"
                    variant={lead ? 'primary' : 'secondary'}
                    label={HOME_TEXT.open}
                    onOpen={onOpen}
                    onPrepare={props.onPrepare}
                    onOpenBox={onOpenBox}
                  />
                ) : null}
                <MoreMenu {...props} actions={view.actions} />
              </>
            )}
          </div>
        </>
      )}
    </li>
  );
}

/** The name in the row's place, a Whombat's or a home's: Enter saves, Esc and Cancel leave it as it was. */
export function NameEditor({
  name,
  displayName = name,
  onSave,
  onDone,
}: {
  name: string;
  displayName?: string;
  onSave: (name: string) => Promise<string | null>;
  onDone: () => void;
}) {
  const R = HOME_TEXT.rename;
  const id = useId();
  const [typed, setTyped] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const next = typed.trim();
    if (next === name) return onDone();
    const wrong = whombatNameError(next);
    if (wrong) return setError(wrong);
    setBusy(true);
    setError(null);
    const failed = await onSave(next);
    setBusy(false);
    if (failed) setError(failed);
    else onDone();
  };
  return (
    <form
      className={styles.nameForm}
      noValidate
      onSubmit={(e) => void save(e)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault();
          onDone();
        }
      }}
      data-testid="home-rename"
    >
      <label htmlFor={id} className={styles.nameLabel}>
        {R.label}
      </label>
      <div className={styles.nameRow}>
        <Input
          id={id}
          className={styles.nameInput}
          value={typed}
          placeholder={R.placeholder}
          maxLength={WHOMBAT_NAME_MAX}
          autoFocus
          aria-label={R.labelFor(displayName)}
          invalid={error !== null}
          onChange={(e) => {
            setTyped(e.target.value);
            setError(null);
          }}
        />
        <Button variant="primary" size="sm" type="submit" disabled={busy}>
          {busy ? R.saving : R.save}
        </Button>
        <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={onDone}>
          {R.cancel}
        </Button>
      </div>
      <ErrorLine text={error} />
    </form>
  );
}

/**
 * The ⋯ menu offers a personal icon and colour on this browser. Only the owner can change the name or shared
 * defaults. Forgetting and removing ask first.
 */
function MoreMenu({
  row,
  display,
  actions,
  onEdit,
  onOpenBox,
  onForget,
  onRemove,
}: RowProps & { actions: HomeRowActions }) {
  const [open, setOpen] = useState(false);
  const [identityOpen, setIdentityOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState<'remove' | 'forget' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuId = useId();
  const words = HOME_TEXT.device('browser');
  const label = display?.label ?? row.name;
  const identity = whombatIdentityWords(currentLocale());
  const directUrl = row.kind === 'whombat' && row.link && row.host ? whombatUrl(row.host) : null;
  const peerId = row.kind === 'whombat' && row.known?.enrolled && !row.retired ? row.known.peerId : null;
  const has =
    peerId || actions.rename || actions.look || actions.forget || actions.remove || directUrl !== null;
  if (!has) return null;
  const close = () => {
    setOpen(false);
    setAsking(null);
  };
  const pick = (go: () => void) => () => {
    setOpen(false);
    go();
  };
  const remove = async () => {
    setBusy(true);
    setError(null);
    const failed = await onRemove(row);
    setBusy(false);
    if (failed) setError(failed);
    else setAsking(null);
  };
  const device = row.known?.device;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.more}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (open || asking)) {
          event.preventDefault();
          close();
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <IconButton
        ref={trigger}
        className={styles.moreButton}
        label={HOME_TEXT.more(label)}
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
          {peerId && (
            <button
              type="button"
              className={styles.menuItem}
              aria-label={identity.title}
              aria-describedby={`${menuId}-scope`}
              onClick={pick(() => {
                // The menu item goes away. Give the dialog a button it can return focus to.
                trigger.current?.focus();
                setIdentityOpen(true);
              })}
            >
              <Icon icon={Shapes} size={15} />
              <span className={styles.menuItemText}>
                {identity.title}
                <small id={`${menuId}-scope`}>{identity.local}</small>
              </span>
            </button>
          )}
          {actions.look && device && onOpenBox && (
            <button
              type="button"
              className={styles.menuItem}
              onClick={pick(() => onOpenBox(device, '/settings?tab=help'))}
            >
              <Icon icon={Palette} size={15} />
              {HOME_TEXT.actions.look}
            </button>
          )}
          {directUrl && (
            <a
              className={styles.menuItem}
              href={directUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setOpen(false)}
            >
              <Icon icon={ExternalLink} size={15} />
              {unifiedWords(currentLocale()).signIn.openDirectPage}
            </a>
          )}
          {(actions.rename || actions.look || peerId) && (actions.forget || actions.remove) && (
            <hr className={styles.menuDivider} />
          )}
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
      {identityOpen && peerId && (
        <WhombatIdentityEditor
          key={peerId}
          peerId={peerId}
          name={row.name}
          displayName={label}
          accent={burrowAccentOf(row.known)}
          onClose={() => setIdentityOpen(false)}
        />
      )}
      {asking === 'remove' && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu, styles.confirm)} role="dialog">
          <p className={styles.confirmText}>{T.removeConfirm(label)}</p>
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
          <p className={styles.confirmText}>{words.forgetConfirm(label)}</p>
          <div className={m.actions}>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setAsking(null);
                onForget?.(row);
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
