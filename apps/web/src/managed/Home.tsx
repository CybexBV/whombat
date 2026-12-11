/**
 * The account site's own pages once signed in (docs/app/decisions/account-home.md): the home at `/` (the person's
 * Whombats, each opening at its own address; one leads with one big Open; none shows how to add the first), and the
 * account at `/account` (Whombat Link, email, the phone app, signing out, deleting the account). Both under one top bar
 * with the logo and the account's menu. The containers talk to control; the screens only show what they are given.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import {
  homeBoxPath,
  type ManageHomeRow,
  ownHomeBoxOfLinked,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  type ControlApi,
  type ControlSession,
  type HomeRow,
  type HomeRowActions,
  homePlanLine,
  homeRowActions,
  homeRowLine,
  homeRows,
  type KnownAppliance,
  knownFor,
  type LinkAccount,
  type LinkedBox,
  linkAccountErrorText,
  linkBoxClaimUrl,
  linkNotice,
  linkWhombatLine,
  type PersonalSignIn,
  personalPasskeyProblem,
  WHOMBAT_NAME_MAX,
  whombatNameError,
  whombatUrl,
  type YourKeyHint,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import {
  ArrowRight,
  ChevronDown,
  ExternalLink,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Settings2,
  Smartphone,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { Input } from '../components/Input';
import { StatusDot } from '../components/StatusDot';
import unifiedStyles from '../features/unified/unified.module.css';
import { markAgentOf, WhombatMark, WhombatTag } from '../features/unified/WhombatMark';
import { HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import type { DirectEnvironment, ManagedEnvironment } from './connect';
import { AddHomeBox, FirstWhombat } from './FirstWhombat';
import { HomeOpenButton as OpenButton } from './HomeOpenButton';
import { HostedDirectEnroll, type HostedOpenIntent } from './HostedDirectEnroll';
import styles from './home.module.css';
import type { EndpointKey } from './keys';
import { readLastOpened, writeLastOpened } from './LinkAccount';
import m from './managed.module.css';
import { useManageReach, type WhombatReach } from './manageReach';
import { webAuthnExists } from './passkeyEnv';
import { ErrorLine } from './screens';
import {
  nameOfBox,
  openAllWithPersonalPasskey,
  usePreparedPersonalSignIn,
  WebPersonalResultScreen,
} from './WebPersonalSignIn';
import { useManageHomes, useOwnHomeBoxes, YourHomes } from './YourHomes';

/* The frame: the top bar with the logo and the account's menu, then one column ---------------------------- */

export interface AccountFrameProps {
  /** Null without an account: the top bar offers signing in. */
  session: ControlSession | null;
  onHome: () => void;
  onAccount: () => void;
  onPhone: () => void;
  onSignOut: () => void;
  children: ReactNode;
}

export function AccountFrame({
  session,
  onHome,
  onAccount,
  onPhone,
  onSignOut,
  children,
}: AccountFrameProps) {
  return (
    <div className={styles.page}>
      <header className={styles.top}>
        <a
          href="/"
          className={styles.home}
          aria-label="Whombat"
          onClick={(e) => {
            e.preventDefault();
            onHome();
          }}
        >
          <WhombatLogo variant="lockup" height={22} label="Whombat" />
        </a>
        {session ? (
          <AccountMenu session={session} onAccount={onAccount} onPhone={onPhone} onSignOut={onSignOut} />
        ) : (
          <Button variant="secondary" size="sm" onClick={onAccount}>
            {HOME_TEXT.menu.signIn}
          </Button>
        )}
      </header>
      <main className={styles.column}>{children}</main>
    </div>
  );
}

function initialOf(session: ControlSession): string {
  const from = session.account.name?.trim() || session.account.email;
  return (from[0] ?? '?').toUpperCase();
}

function AccountMenu({
  session,
  onAccount,
  onPhone,
  onSignOut,
}: Pick<AccountFrameProps, 'onAccount' | 'onPhone' | 'onSignOut'> & { session: ControlSession }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const { email, name } = session.account;
  const pick = (go: () => void) => () => {
    setOpen(false);
    go();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.accountMenu}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={cx(styles.accountButton, open && styles.accountButtonOpen)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={HOME_TEXT.menu.label(email)}
        onClick={() => setOpen((v) => !v)}
        data-testid="account-menu"
      >
        <span className={styles.avatar} aria-hidden="true">
          {initialOf(session)}
        </span>
        <span className={styles.accountEmail}>{email}</span>
        <Icon icon={ChevronDown} size={15} className={styles.chevron} />
      </button>
      {open && (
        <div id={menuId} className={styles.menu}>
          <div className={styles.menuHead}>
            <span className={styles.avatar} aria-hidden="true">
              {initialOf(session)}
            </span>
            <span className={styles.menuWho}>
              {name && <b>{name}</b>}
              <small>{email}</small>
            </span>
          </div>
          <hr className={styles.menuDivider} />
          <button type="button" className={styles.menuItem} onClick={pick(onAccount)}>
            <Icon icon={User} size={15} />
            {HOME_TEXT.menu.account}
          </button>
          <button type="button" className={styles.menuItem} onClick={pick(onPhone)}>
            <Icon icon={Smartphone} size={15} />
            {HOME_TEXT.menu.phone}
          </button>
          <hr className={styles.menuDivider} />
          <button type="button" className={styles.menuItem} onClick={pick(onSignOut)}>
            <Icon icon={LogOut} size={15} />
            {HOME_TEXT.menu.signOut}
          </button>
        </div>
      )}
    </div>
  );
}

/* The home and Manage your Whombats: the person's Whombats ------------------------------------------------- */

export interface HomeScreenProps extends Omit<AccountFrameProps, 'children' | 'onHome'> {
  /** Null while loading; `error` when Whombat Link couldn't be loaded. */
  account: LinkAccount | null | 'error';
  /** An older organization's Whombats (this site opens them), when the account has one; null while loading. */
  hosted?: readonly ApplianceSummary[] | null;
  /** What this browser keeps: the Whombats it is let in to, and retired ones it still remembers. */
  known?: readonly KnownAppliance[];
  /** What the page's own connection knows of a Whombat this browser is let in to. */
  reach?: (device: string) => WhombatReach | undefined;
  /** Opens a Whombat this browser is let in to inside `app.whombat.com` (optionally at a page of it). */
  onOpenBox?: (device: string, path?: string) => void;
  /** The person's Whombat Home boxes, after the Whombats as the name menu lists them; none: no section. */
  homes?: readonly ManageHomeRow[];
  /** Opens a Home box's pages, through a Whombat that reaches it, or in its own pages. */
  onOpenHome?: (home: ManageHomeRow) => void;
  /** Takes a home off the list; resolves to the Whombats that couldn't unlink it now. Absent: no Remove. */
  onRemoveHome?: (home: ManageHomeRow) => Promise<string[]>;
  /** The key of a Whombat Home box the account lists, from this browser's own list; null when it doesn't know it. */
  homeKeyOf?: (box: LinkedBox) => string | null;
  /** Opens a Whombat Home box's own pages (`/homebox/<key>`) in this tab; absent: its link loads the page. */
  onOpenHomeBox?: (box: string) => void;
  /** Opens the direct claim screen (`/add?claim=<device>`) for an unclaimed Whombat Home box. */
  onClaimHome?: (device: string) => void;
  /** One-touch “Open all with your passkey” when Link boxes aren't all open in this browser yet. */
  openAllPasskey?: {
    busy: boolean;
    error: string | null;
    run(): void;
  };
  /** Guided setup wizard (`/migrate`) for switching to one app and one `app.whombat.com` passkey. */
  onMigrate?: () => void;
  /** True when the account has no unified `app.whombat.com` passkey hint yet (highlights the guided setup banner). */
  needsMigration?: boolean;
  /** No passkey anywhere yet and no Whombat opened here before: the banner welcomes instead of speaking of older keys. */
  firstPasskey?: boolean;
  /** Why the page opened in place of a Whombat, or what a sign-in couldn't do. */
  notice?: string | null;
  lastOpened: string | null;
  onHome?: () => void;
  onRetry: () => void;
  /** A Whombat is being opened (at its own address, or here for an older organization's, which may let it in first). */
  onOpen: (row: HomeRow) => void;
  /** Open is pointed at or focused: the connection to a Whombat this site opens can start before the click. */
  onPrepare?: (row: HomeRow) => void;
  /** Resolves to why it failed, or null. */
  onRemove: (row: HomeRow) => Promise<string | null>;
  /** Names it; resolves to why it failed, or null. Absent: no Rename. */
  onRename?: (row: HomeRow, name: string) => Promise<string | null>;
  /** This browser forgets it. Absent: no Forget. */
  onForget?: (row: HomeRow) => void;
  /** Add a Whombat, with the code already typed on this page. */
  onAdd: (code?: string) => void;
  now?: number;
}

export function HomeScreen(props: HomeScreenProps) {
  const { account, hosted, known, lastOpened, onHome, onRetry, onAdd, onAccount, now, notice } = props;
  const [editing, setEditing] = useState<string | null>(null);
  const frame = (children: ReactNode) => (
    <AccountFrame {...props} onHome={onHome ?? (() => {})}>
      {children}
    </AccountFrame>
  );
  const noticeBox = notice ? (
    <div className={m.notice} role="status" data-testid="home-notice">
      <p>{notice}</p>
    </div>
  ) : null;
  if (account === 'error')
    return frame(
      <>
        <ErrorLine text={T.loadFailed} />
        <div className={m.actions}>
          <Button variant="primary" size="lg" onClick={onRetry}>
            {T.retry}
          </Button>
        </div>
      </>,
    );
  if (account === null || hosted === null)
    return frame(
      <p className={m.hint} role="status">
        {HOME_TEXT.loading}
      </p>,
    );
  const rows = homeRows({
    account,
    hosted: hosted ?? null,
    known: known ?? [],
    lastOpened,
    ...(now !== undefined && { now }),
    locale: currentLocale(),
    ...(props.homeKeyOf && { homeKeyOf: props.homeKeyOf }),
  });
  // A Home box the account lists shows once, as its row there.
  const listed = new Set(rows.flatMap((r) => (r.open?.kind === 'home' ? [r.open.box] : [])));
  const homes = (props.homes ?? []).filter((h) => !listed.has(h.box));
  const yourHomes = homes.length ? (
    <YourHomes homes={homes} onOpenHome={props.onOpenHome} onRemoveHome={props.onRemoveHome} />
  ) : null;
  if (rows.length === 0)
    return frame(
      <>
        {noticeBox}
        {/* Only a Home box so far: it opens from the top, and both ways to add stay under it. */}
        {yourHomes}
        <FirstWhombat onAdd={onAdd} offer={account.offer} />
        <AddHomeBox onPhone={props.onPhone} />
      </>,
    );
  const linkLine = linkNotice(account, undefined, currentLocale());
  const plan = props.session ? homePlanLine(account, undefined, currentLocale()) : null;
  const only = rows.length === 1 && rows[0] && !rows[0].retired ? rows[0] : null;
  const editingOf = (row: HomeRow) => ({
    editing: editing === row.device,
    onEdit: (on: boolean) => setEditing(on ? row.device : null),
  });
  return frame(
    <>
      <div className={styles.intro}>
        <h1 className={styles.title}>{HOME_TEXT.title(rows.length)}</h1>
        <p className={styles.sub}>{HOME_TEXT.sub(rows.length)}</p>
      </div>
      {noticeBox}
      {linkLine && (
        <div className={m.notice} role="status" data-testid="link-notice">
          <p>{linkLine}</p>
        </div>
      )}
      {props.needsMigration && props.onMigrate ? (
        <div className={styles.migrateCard} data-testid="home-migrate-banner">
          <div className={styles.migrateText}>
            <h2 className={styles.migrateTitle}>
              <Icon icon={props.firstPasskey ? KeyRound : Sparkles} size={16} />
              {props.firstPasskey
                ? unifiedWords(currentLocale()).passkeyBanner.setupTitle
                : unifiedWords(currentLocale()).signIn.migrateBannerTitle}
            </h2>
            <p className={styles.migrateBody}>
              {props.firstPasskey
                ? unifiedWords(currentLocale()).passkeyBanner.setupBody
                : unifiedWords(currentLocale()).signIn.migrateBannerBody}
            </p>
            {props.openAllPasskey?.error ? <ErrorLine text={props.openAllPasskey.error} /> : null}
          </div>
          <div className={styles.migrateActions}>
            <Button
              variant="primary"
              size="sm"
              iconEnd={<Icon icon={ArrowRight} size={15} />}
              onClick={props.onMigrate}
            >
              {props.firstPasskey
                ? unifiedWords(currentLocale()).passkeyBanner.setupAction
                : unifiedWords(currentLocale()).signIn.migrateBannerAction}
            </Button>
            {props.openAllPasskey ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={props.openAllPasskey.busy}
                iconStart={<Icon icon={KeyRound} size={15} />}
                onClick={props.openAllPasskey.run}
              >
                {props.openAllPasskey.busy
                  ? unifiedWords(currentLocale()).signIn.openAllBusy
                  : unifiedWords(currentLocale()).signIn.unlockWithPasskey}
              </Button>
            ) : null}
          </div>
        </div>
      ) : props.openAllPasskey ? (
        <div className={unifiedStyles.fleetPasskeyBar} data-testid="home-open-all-passkey">
          <div>
            <p className={unifiedStyles.fleetPasskeyText}>{HOME_TEXT.openAllHint}</p>
            {props.openAllPasskey.error ? <ErrorLine text={props.openAllPasskey.error} /> : null}
          </div>
          <div className={styles.migrateActions}>
            <Button
              variant="primary"
              size="sm"
              disabled={props.openAllPasskey.busy}
              iconStart={<Icon icon={KeyRound} size={15} />}
              onClick={props.openAllPasskey.run}
            >
              {props.openAllPasskey.busy
                ? unifiedWords(currentLocale()).signIn.openAllBusy
                : unifiedWords(currentLocale()).signIn.openAllPasskey}
            </Button>
            {props.onMigrate ? (
              <Button variant="link" size="sm" onClick={props.onMigrate}>
                {unifiedWords(currentLocale()).signIn.migrateLinkShort}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {only ? (
        <OnlyWhombat row={only} {...props} {...editingOf(only)} />
      ) : (
        <ul className={cx(m.card, styles.list)} aria-label={HOME_TEXT.title(rows.length)}>
          {rows.map((row, i) => (
            <WhombatRow key={row.device} row={row} lead={i === 0} {...props} {...editingOf(row)} />
          ))}
        </ul>
      )}
      <button type="button" className={styles.addRow} onClick={() => onAdd()}>
        <span className={styles.addTile} aria-hidden="true">
          <Icon icon={Plus} size={18} />
        </span>
        <span className={styles.addText}>
          <b>{HOME_TEXT.add}</b>
          <small>{HOME_TEXT.addHint}</small>
        </span>
      </button>
      {yourHomes}
      {props.session ? (
        <div className={styles.foot}>
          {plan ? (
            <span className={styles.footPlan}>
              <StatusDot tone={plan.tone} size={8} label={null} />
              {plan.text}
            </span>
          ) : (
            <span />
          )}
          <Button variant="link" onClick={onAccount} iconEnd={<Icon icon={ArrowRight} size={15} />}>
            {HOME_TEXT.account}
          </Button>
        </div>
      ) : null}
    </>,
  );
}

/** What a row shows and offers, from the lists, this browser's record and the page's own connection to it. */
function rowView(row: HomeRow, props: HomeScreenProps) {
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
  };
}

type RowProps = { row: HomeRow; editing: boolean; onEdit: (on: boolean) => void } & HomeScreenProps;

/** The Whombat's letter on its colour (as the name menu draws it), its state at the corner, its agent's head. */
function RowMark({ row, tone }: { row: HomeRow; tone: HomeRow['tone'] }) {
  // A Whombat Home box: the house on Home's wood tone, as Your homes and the name menu draw it.
  if (row.kind === 'homebox') return <WhombatMark large home name={row.name} online={tone !== 'mut'} />;
  const k = row.known;
  const accent =
    k?.purpose || k?.accent ? burrowAccentOf({ purpose: k.purpose ?? null, accent: k.accent ?? null }) : null;
  return (
    <WhombatMark
      large
      name={row.name}
      accent={accent}
      {...(!row.retired && {
        online: tone !== 'mut',
        health: tone === 'warn' ? ('warn' as const) : tone === 'bad' ? ('bad' as const) : ('ok' as const),
      })}
      agent={markAgentOf(
        k && { assistantName: k.assistantName ?? null, assistantLook: k.assistantLook ?? null },
      )}
    />
  );
}

function Line({ text, host }: { text: string | null; host: string | null }) {
  if (!text && !host) return null;
  return (
    <span className={styles.meta}>
      {text && <span>{text}</span>}
      {text && host && <span aria-hidden="true">·</span>}
      {host && <span className={styles.host}>{host}</span>}
    </span>
  );
}

/** Its purpose, in its colour, once this browser knows it. */
function Purpose({ known }: { known: KnownAppliance | null }) {
  if (!known?.purpose) return null;
  const accent = burrowAccentOf({ purpose: known.purpose, accent: known.accent ?? null });
  return (
    <div className={unifiedStyles.fleetFacts} data-fleet-facts={known.device}>
      <WhombatTag name={unifiedWords(currentLocale()).purposes[known.purpose].label} accent={accent} />
    </div>
  );
}

/** “Let this browser in”, in Open's place: opening an older organization's Whombat here lets this browser in first. */
function LetInButton({
  row,
  size,
  onOpen,
}: {
  row: HomeRow;
  size: 'sm' | 'xl';
  onOpen: (row: HomeRow) => void;
}) {
  const words = HOME_TEXT.device('browser');
  return (
    <Button
      variant={size === 'xl' ? 'primary' : 'secondary'}
      size={size}
      iconStart={<Icon icon={KeyRound} size={size === 'xl' ? 16 : 15} />}
      aria-label={words.letInName(row.name)}
      onClick={() => onOpen(row)}
      data-testid="home-let-in"
    >
      {words.letIn}
    </Button>
  );
}

function SettingsButton({
  row,
  variant,
  onOpenBox,
}: {
  row: HomeRow;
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
      aria-label={HOME_TEXT.settingsName(row.name)}
    >
      {unifiedWords(currentLocale()).switcher.fleetSettings}
    </Button>
  );
}

function OnlyWhombat(props: RowProps) {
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
            row={row}
            onSave={(name) => props.onRename?.(row, name) ?? Promise.resolve(null)}
            onDone={() => onEdit(false)}
          />
        ) : (
          <>
            <div className={styles.heroText}>
              <span className={styles.heroName}>{row.name}</span>
              <Line text={view.text} host={row.link ? null : row.host} />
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
          onOpenHomeBox={props.onOpenHomeBox}
          onClaimHome={props.onClaimHome}
          className={styles.heroOpen}
        />
      ) : null}
    </div>
  );
}

function WhombatRow(props: RowProps & { lead: boolean }) {
  const { row, lead, editing, onEdit, onOpen, onOpenBox, onForget } = props;
  const view = rowView(row, props);
  return (
    <li
      className={cx(styles.row, row.retired && styles.rowRetired)}
      data-whombat={row.device}
      data-kind={row.kind}
      data-link-state={row.link?.state}
      data-state={row.retired ? 'retired' : undefined}
    >
      <RowMark row={row} tone={view.tone} />
      {editing && props.onRename ? (
        <NameEditor
          row={row}
          onSave={(name) => props.onRename?.(row, name) ?? Promise.resolve(null)}
          onDone={() => onEdit(false)}
        />
      ) : (
        <>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>
              {row.name}
              {row.openedLast && <span className={styles.tag}>{HOME_TEXT.openedLast}</span>}
            </span>
            <Line text={view.text} host={row.link ? null : row.host} />
            <Purpose known={row.known} />
          </div>
          <div className={styles.rowEnd}>
            {row.retired ? (
              view.actions.forget && onForget ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onForget(row)}
                  aria-label={HOME_TEXT.forgetName(row.name)}
                >
                  {HOME_TEXT.forget}
                </Button>
              ) : null
            ) : (
              <>
                {view.actions.settings ? (
                  <SettingsButton row={row} variant="ghost" onOpenBox={onOpenBox} />
                ) : null}
                {view.actions.letIn ? (
                  <LetInButton row={row} size="sm" onOpen={onOpen} />
                ) : view.actions.open ? (
                  <OpenButton
                    row={row}
                    size="sm"
                    variant={lead ? 'primary' : 'secondary'}
                    label={HOME_TEXT.open}
                    onOpen={onOpen}
                    onPrepare={props.onPrepare}
                    onOpenBox={onOpenBox}
                    onOpenHomeBox={props.onOpenHomeBox}
                    onClaimHome={props.onClaimHome}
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

/** The name in the row's place: Enter saves, Esc and Cancel leave it as it was. */
function NameEditor({
  row,
  onSave,
  onDone,
}: {
  row: HomeRow;
  onSave: (name: string) => Promise<string | null>;
  onDone: () => void;
}) {
  const R = HOME_TEXT.rename;
  const id = useId();
  const [typed, setTyped] = useState(row.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const next = typed.trim();
    if (next === row.name) return onDone();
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
          aria-label={R.labelFor(row.name)}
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
 * ⋯ beside a Whombat: renaming it and its purpose and colour (its owner), forgetting it on this browser, and taking it
 * out of Whombat Link. Forgetting and removing ask first.
 */
function MoreMenu({
  row,
  actions,
  onEdit,
  onOpenBox,
  onForget,
  onRemove,
}: RowProps & { actions: HomeRowActions }) {
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<'remove' | 'forget' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuId = useId();
  const words = HOME_TEXT.device('browser');
  const directUrl = row.kind === 'whombat' && row.link && row.host ? whombatUrl(row.host) : null;
  const has = actions.rename || actions.look || actions.forget || actions.remove || directUrl !== null;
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
        className={styles.moreButton}
        label={HOME_TEXT.more(row.name)}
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
          {(actions.rename || actions.look) && (actions.forget || actions.remove) && (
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
              {HOME_TEXT.remove}
            </button>
          )}
        </div>
      )}
      {asking === 'remove' && (
        <div id={menuId} className={cx(styles.menu, styles.moreMenu, styles.confirm)} role="dialog">
          <p className={styles.confirmText}>{T.removeConfirm(row.name)}</p>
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
          <p className={styles.confirmText}>{words.forgetConfirm(row.name)}</p>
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

/** A Home box's own pages in this tab, as the managed app's own links go (it follows `whombat:navigate`). */
function goToPage(path: string) {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new Event('whombat:navigate'));
}

/**
 * `/` and `/whombats` (Manage your Whombats): loads the account's Whombat Link (and an older organization's list), holds
 * a connection to each Whombat this browser is let in to, and does what the rows offer: open, rename, forget, remove.
 * Without an account (a browser let in to Whombats on their own) only this browser's Whombats show.
 */
export function HomeFlow({
  control,
  session,
  hosted,
  env,
  keyPair,
  registry,
  notice,
  onHome,
  onOpenHere,
  onPrepareHere,
  onOpenAll,
  onOpenBox,
  onEnrolledChanged,
  onForget,
  onRenameHosted,
  onAdd,
  onAccount,
  onPhone,
  onSignOut,
  onMigrate,
  onOpenHomePage = goToPage,
}: {
  /** Absent without an account. */
  control?: ControlApi;
  session: ControlSession | null;
  /** An older organization's Whombats, loaded by the caller; undefined when the account has none. */
  hosted?: readonly ApplianceSummary[] | null;
  env?: ManagedEnvironment | DirectEnvironment;
  keyPair?: EndpointKey;
  registry?: ApplianceRegistry;
  /** Why the page opened in place of a Whombat, or what a sign-in couldn't do. */
  notice?: string | null;
  onHome?: () => void;
  /** Opens an older organization's Whombat on this site (letting this browser in first where it isn't). */
  onOpenHere?: (appliance: ApplianceSummary) => void;
  /** Its Open is pointed at: the connection to an older organization's Whombat can start before the click. */
  onPrepareHere?: (appliance: ApplianceSummary) => void;
  onOpenAll?: () => void;
  onOpenBox?: (device: string, path?: string) => void;
  onEnrolledChanged?: () => void;
  /** This browser forgets a Whombat: its record, its cache, its held links and its push handle. */
  onForget?: (device: string) => void;
  /** Names an older organization's Whombat in its directory; resolves to why it failed, or null. */
  onRenameHosted?: (appliance: ApplianceSummary, name: string) => Promise<string | null>;
  onAdd: (code?: string) => void;
  onAccount: () => void;
  onPhone: () => void;
  onSignOut: () => void;
  /** Opens the visual migration wizard (`/migrate`). */
  onMigrate?: () => void;
  /** Goes to a page of this site: a Whombat Home box's own pages (`/homebox/<key>`). Default: this tab, in place. */
  onOpenHomePage?: (path: string) => void;
}) {
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  /** How many passkeys the account has at app.whombat.com; null until known (or when it couldn't be asked). */
  const [accountPasskeys, setAccountPasskeys] = useState<number | null>(null);
  const [run, setRun] = useState(0);
  const [lastOpened, setLastOpened] = useState<string | null>(readLastOpened);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [unlockRow, setUnlockRow] = useState<HomeRow | null>(null);
  const [inlineEnroll, setInlineEnroll] = useState<HostedOpenIntent | null>(null);
  const [personalResult, setPersonalResult] = useState<{
    result: PersonalSignIn;
    openedCount: number;
    opened: string[];
    homes: string[];
    open: string | null;
    unlockedHome: string | null;
  } | null>(null);
  const [regEpoch, setRegEpoch] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `regEpoch` re-reads the registry after enrolling, renaming or forgetting.
  const known = useMemo(() => registry?.list() ?? [], [registry, regEpoch]);
  const enrolledList = useMemo(() => known.filter((a) => a.enrolled), [known]);
  const live = useManageReach({ env, keyPair, registry, known });
  const own = useOwnHomeBoxes();
  const homes = useManageHomes({ own: own.list });
  // A Home box opens on its own pages, never inside a Whombat's: it works without one.
  const openHome = (home: ManageHomeRow) => {
    if (home.opens) onOpenHomePage(homeBoxPath(home.box));
  };
  const homeKeyOf = (box: LinkedBox) => ownHomeBoxOfLinked(own.list, box)?.box ?? null;

  useEffect(() => {
    let live = true;
    const load = control?.linkAccount;
    if (!load) {
      // No Whombat Link here (no account, or a control without it): the other lists alone.
      setAccount(NO_LINK);
      return;
    }
    if (run >= 0) {
      load().then(
        (a) => live && setAccount(a),
        () => live && setAccount('error'),
      );
      void Promise.all([
        control?.yourKey ? control.yourKey().catch(() => null) : Promise.resolve(null),
        control?.passkeys
          ? control.passkeys().then(
              (list) => list.length,
              () => null,
            )
          : Promise.resolve(null),
      ]).then(([k, count]) => {
        if (!live) return;
        setYourKey(k);
        setAccountPasskeys(count);
      });
    }
    return () => {
      live = false;
    };
  }, [control, run]);

  const linkBoxes = account && account !== 'error' ? account.boxes : [];

  // A Home box found by its address alone keeps its device id from now on, so it is still found after the address
  // changes (the account's list names no Home box key).
  const { list: ownList, store: ownStore } = own;
  useEffect(() => {
    if (!account || account === 'error') return;
    for (const box of account.boxes) {
      if (box.kind !== 'homebox') continue;
      const rec = ownHomeBoxOfLinked(ownList, box);
      const host = ownLinkHostOf(box.host);
      if (rec && (!rec.device || (host && rec.host !== host))) {
        ownStore.put({ ...rec, device: box.device, ...(host ? { host } : {}) });
      }
    }
  }, [account, ownList, ownStore]);
  const accountEnv = useMemo(() => (env && control ? { ...env, control } : null), [env, control]);
  const hasUnenrolledLinkBox =
    Boolean(accountEnv && keyPair && registry && webAuthnExists()) &&
    linkBoxes.some((b) =>
      b.kind === 'homebox'
        ? !homeKeyOf(b) && !linkBoxClaimUrl(b) && linkWhombatLine(b).opens
        : !knownFor(enrolledList, b.device, b.host),
    );
  const preparedPersonal = usePreparedPersonalSignIn(
    accountEnv?.control,
    keyPair?.peerId,
    hasUnenrolledLinkBox,
  );
  const hasEnrolledHere = enrolledList.length > 0 || own.list.length > 0;
  const needsMigration =
    Boolean(session && onMigrate && linkBoxes.length > 0 && yourKey === null) &&
    (hasUnenrolledLinkBox || hasEnrolledHere);
  // Nothing older to replace: no passkey on the account and no Whombat opened in this browser the older way.
  const firstPasskey = needsMigration && accountPasskeys === 0 && !hasEnrolledHere;

  const runOpenAll = async () => {
    if (!accountEnv || !keyPair || !registry || passkeyBusy) return;
    const prepared = preparedPersonal.take();
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      // Pure discoverable `app.whombat.com` request (no `allowCredentials` filter) with pre-prepared options so
      // password managers like 1Password intercept synchronously inside the click gesture instead of Chrome falling
      // through to the OS passkey dialog.
      const { result, kept } = await openAllWithPersonalPasskey({
        env: accountEnv,
        keyPair,
        registry,
        linkBoxes,
        prepared,
      });
      const unlockedHome =
        unlockRow?.kind === 'homebox'
          ? (kept.homes.find((peer) => {
              const host = ownLinkHostOf(unlockRow.link?.host);
              const matched = result.outcomes.find((o) => o.appliance === peer);
              return host ? ownLinkHostOf(matched?.host) === host : true;
            }) ??
            kept.homes[0] ??
            null)
          : null;
      setUnlockRow(null);
      setRegEpoch((n) => n + 1);
      onEnrolledChanged?.();
      if (kept.needsResult) {
        preparedPersonal.refresh();
        setPersonalResult({
          result,
          openedCount: kept.opened.length + kept.homes.length,
          opened: kept.opened,
          homes: kept.homes,
          open: kept.open,
          unlockedHome,
        });
      } else if (unlockedHome) {
        onOpenHomePage(homeBoxPath(unlockedHome));
      } else if (kept.opened.length >= 2 && onOpenAll) {
        onOpenAll();
      } else if (kept.open && onOpenBox) {
        onOpenBox(kept.open);
      } else if (kept.homes.length === 1 && kept.homes[0]) {
        onOpenHomePage(homeBoxPath(kept.homes[0]));
      } else {
        onHome?.();
      }
    } catch (error) {
      preparedPersonal.refresh();
      setPasskeyError(personalPasskeyProblem(error, currentLocale()));
    } finally {
      setPasskeyBusy(false);
    }
  };

  // The unlock sheet is the browser's own modal dialog: it traps focus, Escape asks to close it (refused while a
  // passkey prompt runs) and the page behind it is inert. The focus goes back where it was when it closes.
  const unlockDialogRef = useRef<HTMLDialogElement>(null);
  const unlockPrevFocusRef = useRef<HTMLElement | null>(null);
  const unlockBackdropDownRef = useRef(false);
  const unlockOpen = Boolean(unlockRow && unlockRow.open?.kind === 'unlock');
  useEffect(() => {
    if (!unlockOpen) {
      unlockPrevFocusRef.current?.focus();
      unlockPrevFocusRef.current = null;
      return;
    }
    unlockPrevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = unlockDialogRef.current;
    if (!el) return;
    // A browser (or test page) without modal dialogs still shows it, as an open one.
    if (typeof el.showModal === 'function') {
      if (!el.open) el.showModal();
    } else {
      el.setAttribute('open', '');
    }
    return () => {
      if (typeof el.close === 'function' && el.open) el.close();
    };
  }, [unlockOpen]);
  const closeUnlock = () => {
    if (!passkeyBusy) setUnlockRow(null);
  };

  /**
   * A new name: on the box where this browser can reach it as its owner (the box gives it to its screen and its
   * account), and in an older organization's directory for one of its Whombats. Done when either took it.
   */
  const rename = async (row: HomeRow, name: string): Promise<string | null> => {
    const R = HOME_TEXT.rename;
    let done = false;
    let why: string | null = null;
    const device = row.known?.enrolled ? row.known.device : null;
    if (device) {
      const refused = await live.rename(device, name);
      if (refused === null) done = true;
      // An older organization's directory may still take it: say why only when nothing did.
      else why = refused === 'away' ? R.away(row.name) : refused === 'owners' ? R.owners : R.failed;
    }
    if (row.appliance && onRenameHosted) {
      const failed = await onRenameHosted(row.appliance, name);
      if (failed === null) done = true;
      else why ??= failed;
    }
    if (!done) return why ?? R.failed;
    // The name menu and the row show it at once; the account's list catches up when the box tells it.
    const record = device && registry ? registry.get(device) : undefined;
    if (record && registry) {
      try {
        registry.put({ ...record, name });
      } catch {
        // Another tab changed this record meanwhile: the box has the name, the next look shows it.
      }
    }
    setRegEpoch((n) => n + 1);
    onEnrolledChanged?.();
    return null;
  };

  if (inlineEnroll && env && keyPair && registry) {
    return (
      <HostedDirectEnroll
        env={accountEnv ?? env}
        keyPair={keyPair}
        registry={registry}
        intent={inlineEnroll}
        onEnrolled={(device) => {
          setInlineEnroll(null);
          setUnlockRow(null);
          setRegEpoch((n) => n + 1);
          onEnrolledChanged?.();
          onOpenBox?.(device);
        }}
        onBack={() => setInlineEnroll(null)}
      />
    );
  }

  if (personalResult && registry) {
    return (
      <WebPersonalResultScreen
        result={personalResult.result}
        openedCount={personalResult.openedCount}
        nameOf={(peer) => nameOfBox(registry, peer)}
        onContinue={
          personalResult.openedCount > 0
            ? () => {
                const { opened, homes: openedHomes, open, unlockedHome } = personalResult;
                setPersonalResult(null);
                if (unlockedHome) onOpenHomePage(homeBoxPath(unlockedHome));
                else if (opened.length >= 2 && onOpenAll) onOpenAll();
                else if (open && onOpenBox) onOpenBox(open);
                else if (opened.length === 0 && openedHomes.length === 1 && openedHomes[0])
                  onOpenHomePage(homeBoxPath(openedHomes[0]));
                else onHome?.();
              }
            : null
        }
        onTryAgain={() => {
          setPersonalResult(null);
          void runOpenAll();
        }}
        onOtherWay={() => setPersonalResult(null)}
        onSignInBox={(intent) => {
          setPersonalResult(null);
          setInlineEnroll(intent);
        }}
      />
    );
  }

  const signInWords = unifiedWords(currentLocale()).signIn;
  return (
    <>
      <HomeScreen
        session={session}
        account={account}
        {...(hosted !== undefined && { hosted })}
        known={known}
        reach={live.reach}
        homes={homes}
        onOpenHome={openHome}
        onRemoveHome={async (home) => {
          own.store.remove(home.box);
          return [];
        }}
        homeKeyOf={homeKeyOf}
        onOpenHomeBox={(box) => onOpenHomePage(homeBoxPath(box))}
        onClaimHome={(device) => onOpenHomePage(`/add?claim=${encodeURIComponent(device)}`)}
        {...(onOpenBox && { onOpenBox })}
        {...(onMigrate && { onMigrate })}
        needsMigration={needsMigration}
        firstPasskey={firstPasskey}
        {...(hasUnenrolledLinkBox && {
          openAllPasskey: {
            busy: passkeyBusy,
            error: passkeyError,
            run: () => void runOpenAll(),
          },
        })}
        {...(notice !== undefined && { notice })}
        {...(onHome && { onHome })}
        lastOpened={lastOpened}
        onRetry={() => {
          setAccount(null);
          setRun((n) => n + 1);
        }}
        onOpen={(row) => {
          setLastOpened(row.device);
          writeLastOpened(row.device);
          if (row.open?.kind === 'unlock') {
            setPasskeyError(null);
            setUnlockRow(row);
            return;
          }
          if (row.open?.kind === 'here' && row.appliance) onOpenHere?.(row.appliance);
        }}
        {...(onPrepareHere && {
          onPrepare: (row: HomeRow) => {
            if (row.open?.kind === 'here' && row.appliance) onPrepareHere(row.appliance);
          },
        })}
        onRemove={async (row) => {
          if (!control?.linkRemove) return T.errors.unavailable;
          try {
            setAccount(await control.linkRemove(row.device));
            return null;
          } catch (e) {
            return linkAccountErrorText(e, currentLocale());
          }
        }}
        onRename={rename}
        {...(onForget && {
          onForget: (row: HomeRow) => {
            if (!row.known) return;
            onForget(row.known.device);
            setRegEpoch((n) => n + 1);
            onEnrolledChanged?.();
          },
        })}
        onAdd={onAdd}
        onAccount={onAccount}
        onPhone={onPhone}
        onSignOut={onSignOut}
      />
      {unlockRow && unlockRow.open?.kind === 'unlock' ? (
        // biome-ignore lint/a11y/useKeyWithClickEvents: a click on the backdrop closes it; Escape is the dialog's own cancel
        <dialog
          ref={unlockDialogRef}
          className={styles.unlockDialog}
          aria-labelledby="unlock-whombat-title"
          data-testid="home-unlock-dialog"
          onCancel={(e) => {
            e.preventDefault();
            closeUnlock();
          }}
          onClose={() => {
            setUnlockRow(null);
          }}
          onPointerDown={(e) => {
            unlockBackdropDownRef.current = e.target === unlockDialogRef.current;
          }}
          onClick={(e) => {
            // Only close when both pointerdown and click landed on the backdrop, never when dragging out of the sheet.
            const wasBackdrop = unlockBackdropDownRef.current;
            unlockBackdropDownRef.current = false;
            if (wasBackdrop && e.target === unlockDialogRef.current) closeUnlock();
          }}
        >
          <div className={styles.unlockSheet}>
            <div className={styles.unlockHead}>
              <div className={styles.unlockHeadMain}>
                <RowMark row={unlockRow} tone={unlockRow.tone} />
                <div>
                  <h2 id="unlock-whombat-title" className={styles.unlockTitle}>
                    {signInWords.unlockSheetTitle(unlockRow.name)}
                  </h2>
                  <p className={styles.unlockSub}>{signInWords.unlockSheetSub}</p>
                </div>
              </div>
              <IconButton label={signInWords.unlockClose} disabled={passkeyBusy} onClick={closeUnlock}>
                <Icon icon={X} size={16} />
              </IconButton>
            </div>
            <ErrorLine text={passkeyError} />
            <div className={styles.unlockPrimary}>
              {accountEnv && webAuthnExists() ? (
                <Button
                  variant="primary"
                  size="lg"
                  disabled={passkeyBusy}
                  iconStart={<Icon icon={KeyRound} size={16} />}
                  onClick={() => void runOpenAll()}
                  data-testid="unlock-passkey-btn"
                >
                  {passkeyBusy ? signInWords.unlockBusy : signInWords.unlockWithPasskey}
                </Button>
              ) : null}
              {onMigrate ? (
                <Button
                  variant="secondary"
                  size="lg"
                  disabled={passkeyBusy}
                  iconStart={<Icon icon={Sparkles} size={16} />}
                  onClick={() => {
                    setUnlockRow(null);
                    onMigrate();
                  }}
                  data-testid="unlock-migrate-btn"
                >
                  {signInWords.unlockRunWizard}
                </Button>
              ) : null}
            </div>
            {unlockRow.kind !== 'homebox' && unlockRow.open.host ? (
              <div className={styles.unlockAlts}>
                <button
                  type="button"
                  className={styles.unlockAltBtn}
                  disabled={passkeyBusy}
                  onClick={() => {
                    const host = unlockRow.open?.kind === 'unlock' ? unlockRow.open.host : null;
                    if (!host) return;
                    setUnlockRow(null);
                    setInlineEnroll({ kind: 'open-need-pin', host, way: 'screen' });
                  }}
                  data-testid="unlock-screen-btn"
                >
                  <span>{signInWords.unlockWithScreen}</span>
                  <Icon icon={ArrowRight} size={15} />
                </button>
                <button
                  type="button"
                  className={styles.unlockAltBtn}
                  disabled={passkeyBusy}
                  onClick={() => {
                    const host = unlockRow.open?.kind === 'unlock' ? unlockRow.open.host : null;
                    if (!host) return;
                    setUnlockRow(null);
                    setInlineEnroll({ kind: 'open-need-pin', host, way: 'recover' });
                  }}
                  data-testid="unlock-kit-btn"
                >
                  <span>{signInWords.unlockWithKit}</span>
                  <Icon icon={ArrowRight} size={15} />
                </button>
              </div>
            ) : null}
          </div>
        </dialog>
      ) : null}
    </>
  );
}

/** What the page shows for Whombat Link where there is none. */
const NO_LINK: LinkAccount = {
  plan: {
    state: 'none',
    trialEndsAt: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialAvailable: false,
    boxes: 0,
  },
  boxes: [],
};

export { AccountFlow, AccountScreen, type AccountScreenProps } from './AccountPage';
