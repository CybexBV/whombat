/**
 * The account page (`/account` and `/billing`): Whombat Link subscription, Link Backup, email, phone app,
 * sign-out, and account deletion. Split out of `Home.tsx` to keep both files focused and well under the size cap.
 */
import {
  type ControlApi,
  ControlError,
  type ControlSession,
  type LinkAccount,
  type LinkBackupAccount,
  type LinkBackupSetBody,
  type LinkInterval,
  linkBackupLinkRuns,
  linkCheckoutInput,
  linkNotice,
  linkSubscribed,
  pollLinkCheckout,
} from '@whombat/client/managed';
import { ArrowLeft, ArrowRight, LogOut, Smartphone } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { cx } from '../components/cx';
import { Icon } from '../components/Icon';
import { FROM_HOME, openedFromHome } from '../features/homeBoxApp/homeOnlyPath';
import { ACCOUNT_TEXT, HOME_TEXT, WHOMBAT_LINK_TEXT as T } from '../i18n/clientWords/managed';
import { liveT } from '../i18n/live';
import { currentLocale } from '../i18n/provider';
import { AccountFrame, type AccountFrameProps } from './Home';
import styles from './home.module.css';
import {
  goToStripe,
  keepOpenPage,
  type LinkPlanChoice,
  PlanCard,
  readOpenPage,
  toCheckout,
} from './LinkAccount';
import { LinkBackupCard } from './LinkBackupCard';
import m from './managed.module.css';
import { ErrorLine } from './screens';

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
  /** The account's Link Backup (control 4.25); absent: no card. */
  linkBackup?: (() => Promise<LinkBackupAccount>) | undefined;
  linkBackupSet?: ((body: LinkBackupSetBody) => Promise<LinkBackupAccount>) | undefined;
  /** Your passkey, set up and managed here for all your boxes; absent where this page can't reach them. */
  passkey?: ReactNode;
  /** Which product the site opens with, for someone who uses both. */
  start?: ReactNode;
}

export function AccountScreen(props: AccountScreenProps) {
  const { session, account, checkout, onRetry, onHome, onPhone, onSignOut, onDeleteAccount } = props;
  // Opened from Whombat Home: the same account, in Home's words where they differ.
  const home = props.brand === 'home';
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
        <p className={styles.about}>{home ? liveT('pe.account.linkAbout') : ACCOUNT_TEXT.linkAbout}</p>
        <LinkBackupCard
          load={props.linkBackup}
          set={props.linkBackupSet}
          linkRuns={linkBackupLinkRuns(account)}
          {...(home && { product: 'home' as const })}
        />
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
          {home ? liveT('pe.home.back') : ACCOUNT_TEXT.back}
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
              <span className={m.rowMeta}>
                {home ? liveT('pe.account.phoneMeta') : ACCOUNT_TEXT.phoneMeta}
              </span>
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
      {props.start}
      {props.passkey}
      <div className={styles.foot}>
        <span className={styles.footNote}>
          {home ? liveT('pe.account.keepsWorking') : ACCOUNT_TEXT.keepsWorking}
        </span>
        <Button variant="link" className={styles.danger} onClick={onDeleteAccount}>
          {ACCOUNT_TEXT.delete}
        </Button>
      </div>
    </AccountFrame>
  );
}

/**
 * The account page's address once back from Checkout: the same page, still Whombat Home's when Home opened it, and
 * nothing else the address carried (the payment page may add its own parameters, and a reload must not wait again).
 */
export function addressAfterCheckout(loc: Pick<Location, 'pathname' | 'search'>): string {
  return openedFromHome(loc.search) ? `${loc.pathname}?${FROM_HOME}` : loc.pathname;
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
  passkey,
  start,
  brand,
}: {
  control: ControlApi;
  session: ControlSession;
  billingRedirectOrigins?: readonly string[];
  onHome: () => void;
  onPhone: () => void;
  onSignOut: () => void;
  onWhombats?: () => void;
  onDeleteAccount: () => void;
  passkey?: ReactNode;
  /** Which product the site opens with, for someone who uses both. */
  start?: ReactNode;
  /** Opened from Whombat Home: its brand, and the way back leads there. */
  brand?: 'home';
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
        window.history.replaceState(null, '', addressAfterCheckout(window.location));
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
      linkBackup={control.linkBackup}
      linkBackupSet={control.linkBackupSet}
      passkey={passkey}
      start={start}
      {...(brand && { brand })}
    />
  );
}
