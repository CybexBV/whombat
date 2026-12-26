/**
 * The account site's own pages once signed in (docs/app/decisions/account-home.md): the home at `/` and Manage your
 * boxes at `/whombats` (the person's Whombats, one leading with one big Open, then their homes; none shows how to add the
 * first), and the account at `/account` (Whombat Link, email, the phone app, signing out, deleting the account). Both
 * under one top bar with the logo and the account's menu. The containers talk to control and hold the page's own
 * sessions to the boxes; the screens only show what they are given.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import {
  homeBoxPath,
  type OwnHomeBox,
  ownHomeBoxOfLinked,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  type ControlApi,
  type ControlSession,
  type HomeRow,
  homePlanLine,
  homeRows,
  type KnownAppliance,
  knownFor,
  type LinkAccount,
  type LinkedBox,
  linkAccountErrorText,
  linkBoxClaimUrl,
  linkNotice,
  linkWhombatLine,
  type ManageHome,
  manageHomes,
  type OwnPage,
  type PersonalSignIn,
  personalPasskeyProblem,
  type YourKeyHint,
} from '@whombat/client/managed';
import { useManageHomeReach } from '@whombat/client/managed/react';
import { unifiedWords, whombatNames } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import { ArrowRight, ChevronDown, KeyRound, LogOut, Plus, Smartphone, Sparkles, User, X } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { StatusDot } from '../components/StatusDot';
import { forgetHomeKept } from '../features/homeBoxApp/homeKept';
import { disableHomeWebPush } from '../features/homeBoxApp/homeNotify';
import { HOME_LIST_PATH } from '../features/homeBoxApp/homeOnlyPath';
import { dropWarmWebHome } from '../features/homeBoxApp/warmPool';
import unifiedStyles from '../features/unified/unified.module.css';
import { HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { liveT } from '../i18n/live';
import { currentLocale } from '../i18n/provider';
import { pushHomeNames, syncPreviewMarks } from '../push/previewMarks';
import type { DirectEnvironment, ManagedEnvironment } from './connect';
import { AddHomeBox, FirstWhombat } from './FirstWhombat';
import { HostedDirectEnroll, type HostedOpenIntent } from './HostedDirectEnroll';
import styles from './home.module.css';
import type { EndpointKey } from './keys';
import { readLastOpened, writeLastOpened } from './LinkAccount';
import { homeEntryTarget, webStartAt } from './lastBox';
import { OnlyWhombat, RowMark, WhombatRow } from './ManageRows';
import m from './managed.module.css';
import { type HomeReach, holdWebHome } from './manageHomeReach';
import { useManageReach, type WhombatReach } from './manageReach';
import { OwnPages, useOwnPages } from './OwnPages';
import { HomeBrand, ProductSwitch, type ProductSwitchProps, useBothProducts } from './ProductSwitch';
import { webAuthnExists } from './passkeyEnv';
import { ErrorLine } from './screens';
import {
  nameOfBox,
  openAllWithPersonalPasskey,
  usePreparedPersonalSignIn,
  useWebHomeKey,
  WebPersonalResultScreen,
} from './WebPersonalSignIn';
import { watchPushRegistration } from './webPush';
import { useOwnHomeBoxes, YourHomes } from './YourHomes';

/* The frame: the top bar with the logo and the account's menu, then one column ---------------------------- */

export interface AccountFrameProps {
  /** Null without an account: the top bar offers signing in. */
  session: ControlSession | null;
  onHome: () => void;
  onAccount: () => void;
  onPhone: () => void;
  onSignOut: () => void;
  /** Whombat Home's own pages carry its name in the top bar; absent: Whombat's logo. */
  brand?: 'home';
  /** The switch between Whombat and Whombat Home, for someone who uses both. */
  products?: ProductSwitchProps | null;
  /** A page that is itself the sign-in: no Sign in button in its top bar. */
  noSignIn?: boolean;
  children: ReactNode;
}

export function AccountFrame({
  session,
  onHome,
  onAccount,
  onPhone,
  onSignOut,
  brand,
  products,
  noSignIn,
  children,
}: AccountFrameProps) {
  const home = brand === 'home';
  const signIn = !session && !noSignIn;
  return (
    <div className={styles.page}>
      <header
        className={cx(
          styles.top,
          products && styles.topProducts,
          products && home && styles.topProductsHome,
          products && signIn && styles.topProductsSignIn,
        )}
      >
        <a
          href={home ? HOME_LIST_PATH : '/'}
          className={styles.home}
          aria-label={home ? liveT('pe.home.homeLink') : 'Whombat'}
          onClick={(e) => {
            e.preventDefault();
            onHome();
          }}
        >
          {home ? (
            <HomeBrand height={22} className={styles.brandLockup} />
          ) : (
            <span className={styles.brandLockup}>
              <WhombatLogo variant="lockup" height={22} label="Whombat" />
            </span>
          )}
          {/* Beside the switch, which names both products, a narrow bar keeps only the symbol; the link keeps its name. */}
          {products ? (
            <span className={styles.brandSymbol}>
              <WhombatLogo product={home ? 'home' : 'whombat'} height={22} />
            </span>
          ) : null}
        </a>
        {products ? <ProductSwitch {...products} /> : null}
        {session ? (
          <AccountMenu session={session} onAccount={onAccount} onPhone={onPhone} onSignOut={onSignOut} />
        ) : signIn ? (
          <Button variant="secondary" size="sm" onClick={onAccount}>
            {HOME_TEXT.menu.signIn}
          </Button>
        ) : null}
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

/* The home and Manage your boxes: the person's Whombats and homes ------------------------------------------- */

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
  /**
   * The homes this browser keeps itself; with the ones the account's Link lists they make Your homes, each once. None and
   * no home in the Link: no section.
   */
  ownHomes?: readonly OwnHomeBox[];
  /** The account's own pages, after the boxes. */
  ownPages?: readonly OwnPage[];
  /** What the page's own session to a home this browser keeps says now. */
  homeReach?: (box: string) => HomeReach | undefined;
  /** Opens a home's own pages (`/homebox/<key>`; `rest` a page under them, `/settings`). */
  onOpenHome?: (box: string, rest?: string) => void;
  /** Names a home over the page's session to it; resolves to why it failed, or null. Absent: no Rename. */
  onRenameHome?: (home: ManageHome, name: string) => Promise<string | null>;
  /** This browser forgets a home (the person stays on it). Absent: no Forget. */
  onForgetHome?: (home: ManageHome) => void;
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
  /** Add a box, with the code already typed on this page. */
  onAdd: (code?: string) => void;
  now?: number;
}

function namesForRows(rows: readonly HomeRow[]) {
  return whombatNames(rows.map(({ device, name, known }) => ({ device, name, peerId: known?.peerId })));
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
  const locale = currentLocale();
  // Whombat Home's own list: its homes alone, in Home's words.
  const homeOnly = props.brand === 'home';
  const rows = homeOnly
    ? []
    : homeRows({
        account,
        hosted: hosted ?? null,
        known: known ?? [],
        lastOpened,
        ...(now !== undefined && { now }),
        locale,
      });
  // Every home once, whether the account's Link lists it, this browser keeps it, or both.
  const homes = manageHomes({
    account,
    own: props.ownHomes ?? [],
    ...(now !== undefined && { now }),
    locale,
  });
  // One way to add, of either kind (Whombat Home's: a home): a quiet row under the boxes.
  const addRow = (
    <button type="button" className={styles.addRow} onClick={() => onAdd()}>
      <span className={styles.addTile} aria-hidden="true">
        <Icon icon={Plus} size={18} />
      </span>
      <span className={styles.addText}>
        <b>{homeOnly ? liveT('pe.home.add') : HOME_TEXT.add}</b>
        <small>
          {homeOnly
            ? liveT('pe.home.addHint')
            : rows.filter((r) => !r.retired).length === 0
              ? HOME_TEXT.addHintHomes
              : HOME_TEXT.addHint}
        </small>
      </span>
    </button>
  );
  if (homeOnly && homes.length === 0)
    return frame(
      <>
        <div className={styles.intro}>
          {/* No home yet: the page is still Your homes, as its ways back call it. */}
          <h1 className={styles.title}>{HOME_TEXT.titleHomes(0)}</h1>
          <p className={styles.sub}>{liveT('pe.home.listEmpty')}</p>
        </div>
        {noticeBox}
        {addRow}
      </>,
    );
  if (rows.length === 0 && homes.length === 0)
    return frame(
      <>
        {noticeBox}
        <FirstWhombat onAdd={onAdd} offer={account.offer} />
        <AddHomeBox onPhone={props.onPhone} />
        <OwnPages pages={props.ownPages ?? []} />
      </>,
    );
  const counts = { whombats: rows.filter((r) => !r.retired).length, homes: homes.length };
  const both = rows.length > 0 && homes.length > 0;
  const linkLine = linkNotice(account, undefined, locale);
  const plan = props.session ? homePlanLine(account, undefined, locale) : null;
  // One Whombat and nothing else leads with one big Open.
  const only = rows.length === 1 && homes.length === 0 && rows[0] && !rows[0].retired ? rows[0] : null;
  const names = namesForRows(rows);
  const editingOf = (row: HomeRow) => ({
    editing: editing === row.device,
    onEdit: (on: boolean) => setEditing(on ? row.device : null),
  });
  const whombats = only ? (
    <OnlyWhombat row={only} {...props} {...editingOf(only)} />
  ) : rows.length > 0 ? (
    <ul className={cx(m.card, styles.list)} aria-label={HOME_TEXT.title(rows.length)}>
      {rows.map((row, i) => (
        <WhombatRow
          key={row.device}
          row={row}
          display={names.get(row.device)}
          lead={i === 0}
          {...props}
          {...editingOf(row)}
        />
      ))}
    </ul>
  ) : null;
  return frame(
    <>
      <div className={styles.intro}>
        <h1 className={styles.title}>{HOME_TEXT.titleFor(counts)}</h1>
        <p className={styles.sub}>{HOME_TEXT.subFor(counts)}</p>
      </div>
      {noticeBox}
      {linkLine && (
        <div className={m.notice} role="status" data-testid="link-notice">
          <p>{linkLine}</p>
        </div>
      )}
      {homeOnly ? null : <PasskeyBars {...props} />}
      {both ? (
        <section className={styles.section} aria-label={HOME_TEXT.whombats}>
          <h2 className={styles.sectionLabel}>{HOME_TEXT.whombats}</h2>
          {whombats}
        </section>
      ) : (
        whombats
      )}
      <YourHomes
        homes={homes}
        labelled={rows.length > 0}
        reach={props.homeReach}
        onOpenHome={(box, rest) => props.onOpenHome?.(box, rest)}
        onOpenLink={props.onOpen}
        onClaimHome={props.onClaimHome}
        onRename={props.onRenameHome}
        onForget={props.onForgetHome}
        onRemove={(home) => (home.link ? props.onRemove(home.link) : Promise.resolve(null))}
      />
      {homeOnly ? null : <OwnPages pages={props.ownPages ?? []} />}
      {addRow}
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

/** The passkey's calm banner (the guided setup), or the bar that lets this browser in to every box at once. */
function PasskeyBars(props: HomeScreenProps) {
  return (
    <>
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
    </>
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
  product,
  products,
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
  /**
   * Whombat Home's own list (`/homebox/homes`): its homes alone, and your passkey opens only homes here, never a
   * Whombat. Absent: Manage your boxes, both kinds.
   */
  product?: 'home';
  /** The switch between Whombat and Whombat Home: shown when this browser holds both, a Whombat and a home. */
  products?: ProductSwitchProps | null;
}) {
  const homeOnly = product === 'home';
  const [account, setAccount] = useState<LinkAccount | null | 'error'>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  /** How many passkeys the account has at app.whombat.com; null until known (or when it couldn't be asked). */
  const [accountPasskeys, setAccountPasskeys] = useState<number | null>(null);
  const [run, setRun] = useState(0);
  const ownPages = useOwnPages(homeOnly ? undefined : control, run);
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
  const bothProducts = useBothProducts(enrolledList.length);
  const live = useManageReach({ env, keyPair, registry, known });
  const own = useOwnHomeBoxes();
  // The page's own session to each home this browser keeps (where the page can open one: the real app's environment).
  const homeReach = useManageHomeReach({ own: own.list, hold: env ? holdWebHome : undefined });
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

  const { list: ownList, store: ownStore } = own;
  const rows = useMemo(
    () =>
      homeOnly
        ? []
        : homeRows({
            account: account === 'error' ? null : account,
            hosted: hosted ?? null,
            known,
            lastOpened: null,
            locale: currentLocale(),
          }),
    [homeOnly, account, hosted, known],
  );
  // A direct visit to Manage has no session pool. Only the browser's own enrolled pins
  // may identify a sender, never a directory entry alone.
  useEffect(() => {
    if (homeOnly || !registry) return;
    const boxes = rows.flatMap(({ known: appliance, retired, name }) => {
      if (!appliance?.enrolled || retired) return [];
      const accent = burrowAccentOf(appliance);
      return [{ device: appliance.device, appliance, name, accent }];
    });
    syncPreviewMarks(boxes, registry, pushHomeNames(ownList));
  }, [homeOnly, registry, ownList, rows]);

  const registryAccount = session?.account.accountId ?? 'direct';
  useEffect(() => {
    if (homeOnly || !registry) return;
    return watchPushRegistration(() => setRegEpoch((n) => n + 1), registryAccount);
  }, [homeOnly, registry, registryAccount]);

  // A Home box found by its address alone keeps its device id from now on, so it is still found after the address
  // changes (the account's list names no Home box key).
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
        : !homeOnly && !knownFor(enrolledList, b.device, b.host),
    );
  // Whombat Home's touch names this browser's Home key, so a Home box learns no Whombat key of the person's.
  const homeKey = useWebHomeKey(homeOnly && hasUnenrolledLinkBox);
  const preparedPersonal = usePreparedPersonalSignIn(
    accountEnv?.control,
    homeOnly ? homeKey?.peerId : keyPair?.peerId,
    hasUnenrolledLinkBox,
  );
  const hasEnrolledHere = enrolledList.length > 0 || own.list.length > 0;
  const needsMigration =
    !homeOnly &&
    Boolean(session && onMigrate && linkBoxes.length > 0 && yourKey === null) &&
    (hasUnenrolledLinkBox || hasEnrolledHere);
  // Nothing older to replace: no passkey on the account and no Whombat opened in this browser the older way.
  const firstPasskey = needsMigration && accountPasskeys === 0 && !hasEnrolledHere;

  const runOpenAll = async () => {
    if (!accountEnv || !keyPair || !registry || passkeyBusy) return;
    if (homeOnly && !homeKey) return;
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
        // Whombat Home's list lets this browser in at homes only.
        ...(homeOnly && homeKey && { scope: { app: 'home' as const }, homeKey }),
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
      } else if (homeOnly) {
        onOpenHomePage(homeEntryTarget(Boolean(session)));
      } else {
        // Every sign-in lands by the same rule: All Whombats with two or more, else the box used last.
        const at = webStartAt(registry);
        if (at.kind === 'all' && onOpenAll) onOpenAll();
        else if (at.kind === 'whombat' && onOpenBox) onOpenBox(at.device);
        else if (at.kind === 'home') onOpenHomePage(homeBoxPath(at.box));
        else onHome?.();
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

  /** A home's new name: on the home itself (owners and admins), then in this browser's list, so every list says it. */
  const renameHome = async (home: ManageHome, name: string): Promise<string | null> => {
    const R = HOME_TEXT.rename;
    if (!home.box || !home.kept) return R.failed;
    const done = await homeReach.rename(home.box, name);
    if ('refused' in done)
      return done.refused === 'away'
        ? R.away(home.name)
        : done.refused === 'owners'
          ? HOME_TEXT.homeRow.owners
          : R.failed;
    own.store.rename(home.box, done.name);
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
  const unlockLabel = unlockRow?.kind === 'whombat' ? namesForRows(rows).get(unlockRow.device)?.label : null;
  return (
    <>
      <HomeScreen
        session={session}
        account={account}
        {...(homeOnly && { brand: 'home' as const })}
        {...(products && bothProducts && { products })}
        {...(hosted !== undefined && { hosted })}
        known={known}
        reach={live.reach}
        ownHomes={own.list}
        ownPages={ownPages}
        homeReach={homeReach.reach}
        // A home opens on its own pages, never inside a Whombat's: it works without one.
        onOpenHome={(box, rest) => onOpenHomePage(homeBoxPath(box, rest))}
        onRenameHome={renameHome}
        onForgetHome={(home) => {
          const box = home.box;
          if (box)
            homeReach.forget(box, {
              remove: () => {
                own.store.remove(box);
                forgetHomeKept(box);
              },
              // Its answers in memory, the saved start page and a session held for its pages go last: the messages stop over it.
              tidy: (api) => disableHomeWebPush(api, box).finally(() => dropWarmWebHome(box)),
            });
        }}
        onClaimHome={(device) => onOpenHomePage(`/add?claim=${encodeURIComponent(device)}`)}
        {...(onOpenBox && { onOpenBox })}
        {...(onMigrate && !homeOnly && { onMigrate })}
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
                  <h2
                    id="unlock-whombat-title"
                    className={cx(
                      styles.unlockTitle,
                      unlockLabel && unlockLabel !== unlockRow.name && styles.duplicateName,
                    )}
                  >
                    {signInWords.unlockSheetTitle(unlockLabel ?? unlockRow.name)}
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
              {onMigrate && !homeOnly ? (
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
