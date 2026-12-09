/**
 * The account site's own pages once signed in (docs/app/decisions/account-home.md): the home at `/` (the person's
 * Whombats, each opening at its own address; one leads with one big Open; none shows how to add the first), and the
 * account at `/account` (Whombat Link, email, the phone app, signing out, deleting the account). Both under one top bar
 * with the logo and the account's menu. The containers talk to control; the screens only show what they are given.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import {
  homeBoxAppWords,
  homeBoxPath,
  type ManageHomeRow,
  manageHomeRows,
} from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  type ControlApi,
  ControlError,
  type ControlSession,
  DOWNLOAD_URL,
  type HomeRow,
  type HomeRowActions,
  homePlanLine,
  homeRowActions,
  homeRowLine,
  homeRows,
  type KnownAppliance,
  knownFor,
  type LinkAccount,
  type LinkInterval,
  linkAccountErrorText,
  linkCheckoutInput,
  linkNotice,
  linkSubscribed,
  type PersonalSignIn,
  personalPasskeyProblem,
  pollLinkCheckout,
  WHOMBAT_NAME_MAX,
  whombatLinkText,
  whombatNameError,
} from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import { normalizeLinkCode } from '@whombat/protocol';
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Download,
  KeyRound,
  LogOut,
  MoreHorizontal,
  Palette,
  Pencil,
  Plus,
  Settings2,
  Smartphone,
  Trash2,
  User,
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
  useSyncExternalStore,
} from 'react';
import { Button, ButtonLink, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { Input } from '../components/Input';
import { StatusDot } from '../components/StatusDot';
import { HomeRowMark } from '../features/homeBoxApp/HomeBoxMenuRows';
import { webOwnHomeBoxes } from '../features/homeBoxApp/stores';
import unifiedStyles from '../features/unified/unified.module.css';
import { markAgentOf, WhombatMark, WhombatTag } from '../features/unified/WhombatMark';
import { ACCOUNT_TEXT, HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { currentLocale } from '../i18n/provider';
import type { DirectEnvironment, ManagedEnvironment } from './connect';
import styles from './home.module.css';
import type { EndpointKey } from './keys';
import {
  goToStripe,
  keepOpenPage,
  type LinkPlanChoice,
  PlanCard,
  readLastOpened,
  readOpenPage,
  toCheckout,
  typedLinkCode,
  writeLastOpened,
} from './LinkAccount';
import m from './managed.module.css';
import { useManageReach, type WhombatReach } from './manageReach';
import { webAuthnExists } from './passkeyEnv';
import { ErrorLine } from './screens';
import { openAllWithPersonalPasskey, WebPersonalResultScreen } from './WebPersonalSignIn';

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
  /** Opens a Home box's pages, through a Whombat that reaches it. */
  onOpenHome?: (home: ManageHomeRow) => void;
  /** One-touch “Open all with your passkey” when Link boxes aren't all open in this browser yet. */
  openAllPasskey?: {
    busy: boolean;
    error: string | null;
    run(): void;
  };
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
  });
  if (rows.length === 0)
    return frame(
      <>
        {noticeBox}
        <FirstWhombat onAdd={onAdd} />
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
      {props.openAllPasskey ? (
        <div className={unifiedStyles.fleetPasskeyBar} data-testid="home-open-all-passkey">
          <div>
            <p className={unifiedStyles.fleetPasskeyText}>{HOME_TEXT.openAllHint}</p>
            {props.openAllPasskey.error ? <ErrorLine text={props.openAllPasskey.error} /> : null}
          </div>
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
      {props.homes?.length ? <YourHomes homes={props.homes} onOpenHome={props.onOpenHome} /> : null}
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
  return {
    actions,
    tone: line.tone,
    // Not let in here: that's what matters about it now.
    text: row.letIn ? HOME_TEXT.device('browser').notLetIn : line.text,
  };
}

type RowProps = { row: HomeRow; editing: boolean; onEdit: (on: boolean) => void } & HomeScreenProps;

/** The Whombat's letter on its colour (as the name menu draws it), its state at the corner, its agent's head. */
function RowMark({ row, tone }: { row: HomeRow; tone: HomeRow['tone'] }) {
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

function OpenButton({
  row,
  size,
  variant,
  label,
  onOpen,
  onPrepare,
  onOpenBox,
  className,
}: {
  row: HomeRow;
  size: 'sm' | 'xl';
  variant: 'primary' | 'secondary';
  label: string;
  onOpen: (row: HomeRow) => void;
  onPrepare?: ((row: HomeRow) => void) | undefined;
  onOpenBox?: ((device: string, path?: string) => void) | undefined;
  className?: string;
}) {
  const end = <Icon icon={ArrowRight} size={size === 'xl' ? 16 : 15} />;
  // An older organization's Whombat opens through this site's own way (below): it checks the Whombat is still the one
  // the directory names, and uses the connection started while Open was pointed at.
  const known = row.known?.enrolled && row.open?.kind !== 'here' ? row.known : null;
  if (known && onOpenBox)
    return (
      <Button
        variant={variant}
        size={size}
        iconEnd={end}
        className={className}
        aria-label={HOME_TEXT.openName(row.name)}
        onClick={() => {
          onOpen(row);
          onOpenBox(known.device);
        }}
        data-testid="home-open"
      >
        {label}
      </Button>
    );
  if (!row.open) return null;
  if (row.open.kind === 'url')
    return (
      <ButtonLink
        variant={variant}
        size={size}
        href={row.open.url}
        iconEnd={end}
        className={className}
        aria-label={HOME_TEXT.openName(row.name)}
        onClick={() => onOpen(row)}
        data-testid="home-open"
      >
        {label}
      </ButtonLink>
    );
  return (
    <Button
      variant={variant}
      size={size}
      iconEnd={end}
      className={className}
      aria-label={HOME_TEXT.openName(row.name)}
      onPointerEnter={() => onPrepare?.(row)}
      onFocus={() => onPrepare?.(row)}
      onClick={() => onOpen(row)}
      data-testid="home-open"
    >
      {label}
    </Button>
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
              <Line text={view.text} host={row.host} />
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

function WhombatRow(props: RowProps & { lead: boolean }) {
  const { row, lead, editing, onEdit, onOpen, onOpenBox, onForget } = props;
  const view = rowView(row, props);
  return (
    <li
      className={cx(styles.row, row.retired && styles.rowRetired)}
      data-whombat={row.device}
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
            <Line text={view.text} host={row.host} />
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
  const has = actions.rename || actions.look || actions.forget || actions.remove;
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

/**
 * The person's Whombat Home boxes, in a section of their own after the Whombats, as the name menu lists them: each with
 * its house, how it opens now, and Open; a join still waiting for the owner's yes says so and doesn't open.
 */
function YourHomes({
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
              <Line text={home.line} host={null} />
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

/** No Whombat yet: the three steps, with the code field right here. */
function FirstWhombat({ onAdd }: { onAdd: (code?: string) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const normal = normalizeLinkCode(code);
    if (!normal) return setError(T.errors.badCode);
    onAdd(normal);
  };
  return (
    <>
      <div className={styles.intro}>
        <h1 className={styles.title}>{HOME_TEXT.emptyTitle}</h1>
        <p className={styles.sub}>{HOME_TEXT.emptySub}</p>
      </div>
      <ol className={styles.steps}>
        {HOME_TEXT.steps.map((step, i) => (
          <li key={step.t} className={cx(styles.step, i === 2 && styles.stepNow)}>
            <span className={styles.stepDot} aria-hidden="true">
              {i + 1}
            </span>
            <b>{step.t}</b>
            <span className={styles.stepText}>{step.d}</span>
            {i === 0 && (
              <ButtonLink
                variant="link"
                href={DOWNLOAD_URL}
                iconStart={<Icon icon={Download} size={15} />}
                className={styles.stepLink}
              >
                {HOME_TEXT.download}
              </ButtonLink>
            )}
          </li>
        ))}
      </ol>
      <form className={styles.codeForm} onSubmit={submit}>
        <label htmlFor={id} className={styles.codeLabel}>
          {T.code}
        </label>
        <div className={styles.codeRow}>
          <Input
            id={id}
            size="lg"
            className={styles.codeInput}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            placeholder="ABCD-EFGH"
            value={code}
            onChange={(e) => {
              setError(null);
              setCode(typedLinkCode(e.target.value));
            }}
          />
          <Button variant="primary" size="xl" type="submit" disabled={!code}>
            {T.find}
          </Button>
        </div>
        <ErrorLine text={error} />
      </form>
      <p className={styles.offer}>{HOME_TEXT.offer}</p>
    </>
  );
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
}) {
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [run, setRun] = useState(0);
  const [lastOpened, setLastOpened] = useState<string | null>(readLastOpened);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState<string | null>(null);
  const [personalResult, setPersonalResult] = useState<{
    result: PersonalSignIn;
    openedCount: number;
  } | null>(null);
  const [regEpoch, setRegEpoch] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `regEpoch` re-reads the registry after enrolling, renaming or forgetting.
  const known = useMemo(() => registry?.list() ?? [], [registry, regEpoch]);
  const enrolledList = useMemo(() => known.filter((a) => a.enrolled), [known]);
  const live = useManageReach({ env, keyPair, registry, known });
  // The person's Whombat Home boxes: those the Whombats they own link, and those this browser joined itself.
  const ownHomes = useMemo(() => webOwnHomeBoxes(), []);
  const ownHomeList = useSyncExternalStore(ownHomes.subscribe, ownHomes.list, ownHomes.list);
  const homes = manageHomeRows({
    whombats: known
      .filter((k) => k.enrolled)
      .map((k) => {
        const reach = live.reach(k.device);
        return {
          device: k.device,
          name: k.name ?? whombatLinkText(currentLocale()).yourWhombatTitle,
          online: reach?.open === true,
          boxes: reach?.homes ?? null,
        };
      }),
    own: ownHomeList,
    app: 'web',
    prefer: registry?.lastUsed() ?? null,
    locale: currentLocale(),
  });
  const openHome = (home: ManageHomeRow) => {
    if (home.openIn) onOpenBox?.(home.openIn, homeBoxPath(home.box));
  };

  useEffect(() => {
    let live = true;
    const load = control?.linkAccount;
    if (!load) {
      // No Whombat Link here (no account, or a control without it): the other lists alone.
      setAccount(NO_LINK);
      return;
    }
    if (run >= 0)
      load().then(
        (a) => live && setAccount(a),
        () => live && setAccount('error'),
      );
    return () => {
      live = false;
    };
  }, [control, run]);

  const linkBoxes = account && account !== 'error' ? account.boxes : [];
  const accountEnv = env && control ? { ...env, control } : null;
  const hasUnenrolledLinkBox =
    Boolean(accountEnv && keyPair && registry && webAuthnExists()) &&
    linkBoxes.some((b) => !knownFor(enrolledList, b.device, b.host));

  const runOpenAll = async () => {
    if (!accountEnv || !keyPair || !registry || passkeyBusy) return;
    setPasskeyBusy(true);
    setPasskeyError(null);
    try {
      const { result, kept } = await openAllWithPersonalPasskey({
        env: accountEnv,
        keyPair,
        registry,
        linkBoxes,
      });
      setRegEpoch((n) => n + 1);
      onEnrolledChanged?.();
      if (kept.needsResult) {
        setPersonalResult({ result, openedCount: kept.opened.length });
      } else if (kept.opened.length >= 2 && onOpenAll) {
        onOpenAll();
      } else if (kept.open && onOpenBox) {
        onOpenBox(kept.open);
      } else {
        onHome?.();
      }
    } catch (error) {
      setPasskeyError(personalPasskeyProblem(error, currentLocale()));
    } finally {
      setPasskeyBusy(false);
    }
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

  if (personalResult && registry) {
    return (
      <WebPersonalResultScreen
        result={personalResult.result}
        openedCount={personalResult.openedCount}
        nameOf={(peer) => registry.list().find((a) => a.peerId === peer)?.name}
        onContinue={
          personalResult.openedCount > 0
            ? () => {
                const count = personalResult.openedCount;
                setPersonalResult(null);
                if (count >= 2 && onOpenAll) onOpenAll();
                else onHome?.();
              }
            : null
        }
        onTryAgain={() => {
          setPersonalResult(null);
          void runOpenAll();
        }}
        onOtherWay={() => setPersonalResult(null)}
      />
    );
  }

  return (
    <HomeScreen
      session={session}
      account={account}
      {...(hosted !== undefined && { hosted })}
      known={known}
      reach={live.reach}
      homes={homes}
      {...(onOpenBox && { onOpenBox, onOpenHome: openHome })}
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

/* The account: Whombat Link, you, and deleting the account ------------------------------------------------- */

export interface AccountScreenProps extends Omit<AccountFrameProps, 'children' | 'session'> {
  session: ControlSession;
  account: LinkAccount | null | 'error';
  /** Back from Stripe Checkout: waiting for the subscription, waited a minute, or it shows. */
  checkout: 'waiting' | 'slow' | 'done' | null;
  onRetry: () => void;
  onPlan: (choice: LinkPlanChoice) => Promise<void>;
  openPage?: LinkInterval | null;
  onWhombats?: () => void;
  onDeleteAccount: () => void;
}

export function AccountScreen(props: AccountScreenProps) {
  const { session, account, checkout, onRetry, onHome, onPhone, onSignOut, onDeleteAccount } = props;
  let link: ReactNode;
  if (checkout === 'waiting' || checkout === 'slow')
    link = (
      <>
        <p className={m.status} role="status">
          {checkout === 'waiting' ? T.settingUp : T.slow}
        </p>
        {checkout === 'slow' && (
          <div className={m.actions}>
            <Button variant="primary" size="sm" onClick={onRetry}>
              {T.checkAgain}
            </Button>
          </div>
        )}
      </>
    );
  else if (account === 'error')
    link = (
      <>
        <ErrorLine text={T.loadFailed} />
        <div className={m.actions}>
          <Button variant="primary" size="sm" onClick={onRetry}>
            {T.retry}
          </Button>
        </div>
      </>
    );
  else if (account === null)
    link = (
      <p className={m.hint} role="status">
        {HOME_TEXT.loading}
      </p>
    );
  else {
    const notice =
      checkout === 'done' && linkSubscribed(account.plan)
        ? T.subscribed
        : linkNotice(account, undefined, currentLocale());
    link = (
      <>
        {notice && (
          <div className={m.notice} role="status" data-testid="link-notice">
            <p>{notice}</p>
          </div>
        )}
        <PlanCard account={account} onPlan={props.onPlan} openPage={props.openPage ?? null} />
        <p className={styles.about}>{ACCOUNT_TEXT.linkAbout}</p>
      </>
    );
  }
  return (
    <AccountFrame {...props}>
      <div className={styles.intro}>
        <Button
          variant="link"
          className={styles.back}
          onClick={onHome}
          iconStart={<Icon icon={ArrowLeft} size={15} />}
        >
          {ACCOUNT_TEXT.back}
        </Button>
        <h1 className={styles.title}>{ACCOUNT_TEXT.title}</h1>
      </div>
      <section className={styles.section} aria-labelledby="account-link">
        <h2 id="account-link" className={styles.sectionLabel}>
          {ACCOUNT_TEXT.link}
        </h2>
        {link}
      </section>
      <section className={styles.section} aria-labelledby="account-you">
        <h2 id="account-you" className={styles.sectionLabel}>
          {ACCOUNT_TEXT.you}
        </h2>
        <ul className={m.card}>
          <li className={m.row}>
            <div className={m.rowMain}>
              <span className={m.rowTitle}>{ACCOUNT_TEXT.email}</span>
              <span className={cx(m.rowMeta, styles.host)}>{session.account.email}</span>
            </div>
          </li>
          {props.onWhombats && (
            <li className={m.row}>
              <div className={m.rowMain}>
                <span className={m.rowTitle}>{HOME_TEXT.title(2)}</span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={props.onWhombats}
                iconEnd={<Icon icon={ArrowRight} size={15} />}
              >
                {HOME_TEXT.open}
              </Button>
            </li>
          )}
          <li className={m.row}>
            <div className={m.rowMain}>
              <span className={m.rowTitle}>{ACCOUNT_TEXT.phone}</span>
              <span className={m.rowMeta}>{ACCOUNT_TEXT.phoneMeta}</span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={onPhone}
              iconStart={<Icon icon={Smartphone} size={15} />}
            >
              {ACCOUNT_TEXT.phoneGet}
            </Button>
          </li>
          <li className={m.row}>
            <div className={m.rowMain}>
              <span className={m.rowTitle}>{ACCOUNT_TEXT.signOut}</span>
              <span className={m.rowMeta}>{ACCOUNT_TEXT.signOutMeta}</span>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={onSignOut}
              iconStart={<Icon icon={LogOut} size={15} />}
            >
              {ACCOUNT_TEXT.signOut}
            </Button>
          </li>
        </ul>
      </section>
      <div className={styles.foot}>
        <span className={styles.footNote}>{ACCOUNT_TEXT.keepsWorking}</span>
        <Button variant="link" className={styles.danger} onClick={onDeleteAccount}>
          {ACCOUNT_TEXT.delete}
        </Button>
      </div>
    </AccountFrame>
  );
}

/**
 * `/account` and `/billing`: loads the account's Link, sends the browser to Stripe, and back from Checkout
 * (`?checkout=done`) asks every 2 s for up to a minute until the subscription shows (webhooks can lag).
 */
export function AccountFlow({
  control,
  session,
  billingRedirectOrigins,
  onHome,
  onPhone,
  onSignOut,
  onWhombats,
  onDeleteAccount,
}: {
  control: ControlApi;
  session: ControlSession;
  billingRedirectOrigins?: readonly string[];
  onHome: () => void;
  onPhone: () => void;
  onSignOut: () => void;
  onWhombats?: () => void;
  onDeleteAccount: () => void;
}) {
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [checkout, setCheckout] = useState<'waiting' | 'slow' | 'done' | null>(() =>
    new URLSearchParams(window.location.search).get('checkout') === 'done' ? 'waiting' : null,
  );
  const [run, setRun] = useState(0);
  const [openPage] = useState<LinkInterval | null>(readOpenPage);
  const checkoutNow = useRef(checkout);
  checkoutNow.current = checkout;
  useEffect(() => {
    let live = true;
    const load = control.linkAccount;
    if (!load) {
      setAccount('error');
      return;
    }
    if (run >= 0 && (checkoutNow.current === 'waiting' || checkoutNow.current === 'slow')) {
      setCheckout('waiting');
      void pollLinkCheckout({ load: () => load(), onAccount: setAccount, live: () => live }).then((out) => {
        if (!live || out === 'stopped') return;
        if (out === 'timeout') return setCheckout('slow');
        setCheckout('done');
        // The address no longer says it came back from Checkout (a reload doesn't wait again).
        window.history.replaceState(null, '', window.location.pathname);
      });
    } else
      load().then(
        (a) => live && setAccount(a),
        () => live && setAccount('error'),
      );
    return () => {
      live = false;
    };
  }, [control, run]);
  const plan = async (choice: LinkPlanChoice) => {
    if (account === null || account === 'error') return;
    if (choice.via === 'portal') {
      if (!control.linkPortal) throw new ControlError('unavailable', 'No Link here.');
      goToStripe((await control.linkPortal(choice.terms)).url, billingRedirectOrigins);
    } else
      await toCheckout(control, billingRedirectOrigins, linkCheckoutInput(account.plan, choice), () =>
        keepOpenPage(choice.interval),
      );
  };
  return (
    <AccountScreen
      session={session}
      account={account}
      checkout={checkout}
      onRetry={() => {
        if (checkout !== 'slow') setAccount(null);
        setRun((n) => n + 1);
      }}
      onPlan={plan}
      openPage={openPage}
      onHome={onHome}
      onAccount={() => {}}
      onPhone={onPhone}
      onSignOut={onSignOut}
      {...(onWhombats && { onWhombats })}
      onDeleteAccount={onDeleteAccount}
    />
  );
}
