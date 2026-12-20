/**
 * Whombat Home's own pages on app.whombat.com (docs/decisions/product-apps.md): its front door `/homebox`, which opens
 * the home used last, else Your homes for someone signed in, else the welcome; Your homes (`/homebox/homes`), its homes
 * alone; Add a home (`/homebox/add`); and the welcome (`/homebox/welcome`): sign in, join a home, or set one up. Home's
 * sign-in asks for a link back to Home's pages and lets a passkey open homes only, never a Whombat.
 */
import { readHomeInviteLink } from '@whombat/client/home-box-app';
import {
  type ApplianceRegistry,
  ControlError,
  type ControlSession,
  createRegistry,
  linkPagePath,
  PersonalPasskeyListMissing,
  PersonalPasskeyUnusable,
  passkeyErrorText,
  signInErrorText,
} from '@whombat/client/managed';
import { normalizeLinkCode } from '@whombat/protocol';
import { ArrowLeft, ArrowRight, Download } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { Input } from '../components/Input';
import {
  HOME_ACCOUNT_PATH,
  HOME_ADD_PATH,
  HOME_ASSISTANT_RETURN,
  HOME_ENTRY_PATH,
  HOME_JOIN_PATH,
  HOME_LIST_PATH,
  HOME_MOBILE_PATH,
  HOME_WELCOME_PATH,
  type HomeEntryPage,
  isHomeBoxPagePath,
  withFromHome,
} from '../features/homeBoxApp/homeOnlyPath';
import { PASSKEY_COPY, WHOMBAT_LINK_TEXT } from '../i18n/clientWords/managed';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import type { ManagedEnvironment } from './connect';
import { AccountFrame, HomeFlow } from './Home';
import own from './HomeEntry.module.css';
import styles from './home.module.css';
import type { EndpointKey } from './keys';
import { typedLinkCode } from './LinkAccount';
import { homeEntryTarget, whombatStartPath } from './lastBox';
import m from './managed.module.css';
import pageStyles from './ProductSwitch.module.css';
import { webAuthnExists } from './passkeyEnv';
import { ErrorLine } from './screens';
import { openAllWithPersonalPasskey, usePreparedPersonalSignIn, useWebHomeKey } from './WebPersonalSignIn';

/** Adding a home by the code on its screen: the account site's own adding page, which comes back to Home. */
export function homeAddCodePath(code: string | null): string {
  return withFromHome(linkPagePath(code));
}

/** An invite as typed or pasted: the whole link or its part after `#`; the part a join page reads, when valid. */
export function homeInviteOf(text: string): string | null {
  const typed = text.trim();
  const hash = typed.indexOf('#');
  const fragment = hash >= 0 ? typed.slice(hash + 1) : typed;
  return fragment && readHomeInviteLink(fragment) ? fragment : null;
}

export interface HomeEntryProps {
  page: HomeEntryPage;
  env: ManagedEnvironment;
  /** Null when nobody is signed in. */
  session: ControlSession | null;
  keyPair: EndpointKey;
  search: string;
  navigate: (to: string) => void;
  /** Signs out of the account; absent when nobody is signed in. */
  signOut?: () => void;
}

/** One of Home's own pages, by the address. */
export function HomeEntry(props: HomeEntryProps) {
  switch (props.page) {
    case 'entry':
      return <HomeFrontDoor signedIn={Boolean(props.session)} search={props.search} />;
    case 'homes':
      return <HomeList {...props} />;
    case 'add':
      return <HomeAdd {...props} />;
    default:
      return props.session ? (
        <Replace
          to={props.search === HOME_ASSISTANT_RETURN ? homeAfterSignIn(true, props.search) : HOME_LIST_PATH}
        />
      ) : (
        <HomeWelcome {...props} />
      );
  }
}

/** Only return to Assistant for a home this browser already keeps. Never follow a supplied destination. */
function homeAfterSignIn(signedIn: boolean, search: string): string {
  const target = homeEntryTarget(signedIn);
  return search === HOME_ASSISTANT_RETURN && isHomeBoxPagePath(target) ? `${target}/assistant` : target;
}

/** Goes to `to` in place of this address: Home's front door is never a page to come back to. */
function Replace({ to }: { to: string }) {
  useEffect(() => {
    window.history.replaceState(null, '', to);
    window.dispatchEvent(new Event('whombat:navigate'));
  }, [to]);
  return null;
}

/**
 * `/homebox`: the home to open, Your homes or the welcome. A tapped message's address (`?push=…`) was read before the app
 * started; when that couldn't happen yet (its code was still loading), it is read here first, so the tap still opens
 * its home.
 */
function HomeFrontDoor({ signedIn, search }: { signedIn: boolean; search: string }) {
  const tapped = /[?&]push=/.test(search);
  const [unmatched, setUnmatched] = useState<string | null>(null);
  useEffect(() => {
    if (!tapped) return;
    let live = true;
    void import('../features/homeBoxApp/homeNotify')
      .then(
        (n) => live && window.location.search === search && n.openHomePushTap(),
        () => false,
      )
      .then((opened) => {
        if (!live) return;
        if (opened) window.dispatchEvent(new Event('whombat:navigate'));
        else setUnmatched(search);
      });
    return () => {
      live = false;
    };
  }, [tapped, search]);
  // The last home may be someone else's. A tap never picks a home by recency.
  if (tapped) return unmatched === search ? <Replace to={HOME_LIST_PATH} /> : null;
  return <Replace to={homeAfterSignIn(signedIn, search)} />;
}

/** The registry of the Whombats this browser is let in to: the account's, or this browser's own without one. */
function useRegistry(session: ControlSession | null): ApplianceRegistry {
  const scope = session ? session.account.accountId : 'direct';
  return useMemo(() => createRegistry(scope), [scope]);
}

/** Your homes: the homes alone, Home's brand, and the switch to Whombat for someone who uses both. */
function HomeList({ env, session, keyPair, navigate, signOut }: HomeEntryProps) {
  const registry = useRegistry(session);
  return (
    <div className={pageStyles.page} data-testid="home-entry-list">
      <HomeFlow
        product="home"
        {...(session && { control: env.control })}
        session={session}
        env={env}
        keyPair={keyPair}
        registry={registry}
        onHome={() => navigate(HOME_LIST_PATH)}
        onAdd={() => navigate(HOME_ADD_PATH)}
        onAccount={() => navigate(session ? HOME_ACCOUNT_PATH : HOME_WELCOME_PATH)}
        onPhone={() => navigate(HOME_MOBILE_PATH)}
        onSignOut={signOut ?? (() => navigate(HOME_ENTRY_PATH))}
        products={{
          current: 'home',
          onWhombat: () => navigate(whombatStartPath(registry)),
          onHome: () => navigate(HOME_ENTRY_PATH),
        }}
      />
    </div>
  );
}

/** Home's frame for its own pages: its brand, the account menu or Sign in. */
function HomeFrame({
  session,
  navigate,
  signOut,
  children,
  noSignIn,
  testId,
}: Pick<HomeEntryProps, 'session' | 'navigate' | 'signOut'> & {
  children: ReactNode;
  noSignIn?: boolean;
  testId: string;
}) {
  return (
    <div className={pageStyles.page} data-testid={testId}>
      <AccountFrame
        brand="home"
        noSignIn={noSignIn ?? false}
        session={session}
        onHome={() => navigate(HOME_LIST_PATH)}
        onAccount={() => navigate(session ? HOME_ACCOUNT_PATH : HOME_WELCOME_PATH)}
        onPhone={() => navigate(HOME_MOBILE_PATH)}
        onSignOut={signOut ?? (() => navigate(HOME_ENTRY_PATH))}
      >
        {children}
      </AccountFrame>
    </div>
  );
}

/** A labelled part of Home's pages: its mono label over its content. */
function Part({ label, testId, children }: { label: string; testId: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id} data-testid={testId}>
      <h2 id={id} className={styles.sectionLabel}>
        {label}
      </h2>
      {children}
    </section>
  );
}

/** Join a home: the invite link someone sent, opened on Home's join page (the invite stays in the fragment). */
function JoinPart({ navigate }: { navigate: (to: string) => void }) {
  const { t } = useWebI18n();
  const id = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const invite = homeInviteOf(text);
    if (!invite) return setError(t('pe.home.joinBad'));
    navigate(`${HOME_JOIN_PATH}#${invite}`);
  };
  return (
    <Part label={t('pe.home.joinLabel')} testId="home-entry-join">
      <form className={styles.codeForm} onSubmit={submit}>
        <label htmlFor={id} className={styles.about}>
          {t('pe.home.joinLine')}
        </label>
        <div className={styles.codeRow}>
          <Input
            id={id}
            size="lg"
            className={own.field}
            autoComplete="off"
            spellCheck={false}
            placeholder={t('pe.home.joinPlaceholder')}
            value={text}
            onChange={(e) => {
              setError(null);
              setText(e.target.value);
            }}
          />
          <Button variant="secondary" size="xl" type="submit" disabled={!text.trim()}>
            {t('pe.home.join')}
          </Button>
        </div>
        <ErrorLine text={error} />
      </form>
    </Part>
  );
}

/** Set up a new home: with the Whombat Home app on a phone on the home's Wi-Fi. */
function SetUpPart({ navigate }: { navigate: (to: string) => void }) {
  const { t } = useWebI18n();
  return (
    <Part label={t('pe.home.setUpLabel')} testId="home-entry-setup">
      <p className={styles.about}>{t('pe.home.setUpLine')}</p>
      <div className={m.actions}>
        <Button
          variant="secondary"
          size="sm"
          iconStart={<Icon icon={Download} size={15} />}
          onClick={() => navigate(HOME_MOBILE_PATH)}
        >
          {t('pe.home.getApp')}
        </Button>
      </div>
    </Part>
  );
}

/** “Looking for Whombat?”: the way to Whombat's own pages. */
function WhombatFoot({ navigate }: { navigate: (to: string) => void }) {
  const { t } = useWebI18n();
  return (
    <div className={styles.foot}>
      <span className={styles.footNote}>{t('pe.home.whombatLine')}</span>
      <Button variant="link" onClick={() => navigate('/')} iconEnd={<Icon icon={ArrowRight} size={15} />}>
        {t('pe.home.whombatOpen')}
      </Button>
    </div>
  );
}

/** The welcome: Home's sign-in (an emailed link back to Home, or a passkey for homes), joining, setting one up. */
function HomeWelcome({ env, keyPair, navigate, search }: HomeEntryProps) {
  const { t, tag } = useWebI18n();
  const id = useId();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passkeys = webAuthnExists();
  const homeKey = useWebHomeKey(passkeys);
  const prepared = usePreparedPersonalSignIn(env.control, homeKey?.peerId, passkeys && Boolean(homeKey));
  const registry = useRegistry(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const address = email.trim();
    if (!address) return;
    setBusy(true);
    setError(null);
    try {
      // The link comes back to Home's own page, and signs in to Home.
      const next =
        search === HOME_ASSISTANT_RETURN ? HOME_ENTRY_PATH + HOME_ASSISTANT_RETURN : HOME_ENTRY_PATH;
      await env.control.requestSignInLink(address, next, undefined, { app: 'home' });
      setSent(address);
    } catch (err) {
      setError(signInErrorText(err));
    } finally {
      setBusy(false);
    }
  };
  const withPasskey = async () => {
    if (!homeKey || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { kept } = await openAllWithPersonalPasskey({
        env,
        keyPair,
        registry,
        prepared: prepared.take(),
        scope: { app: 'home' },
        homeKey,
      });
      if (kept.homes.length === 0) {
        prepared.refresh();
        setError(t('pe.home.passkeyNone'));
        return;
      }
      navigate(homeAfterSignIn(false, search));
    } catch (err) {
      prepared.refresh();
      const reason = err instanceof PersonalPasskeyUnusable ? err.cause : err;
      const missing =
        reason instanceof PersonalPasskeyListMissing ||
        (reason instanceof ControlError && reason.reason === 'passkey_unknown');
      setError(missing ? t('pe.home.passkeyMissing') : passkeyErrorText(reason, tag));
    } finally {
      setBusy(false);
    }
  };
  return (
    <HomeFrame session={null} navigate={navigate} noSignIn testId="home-entry-welcome">
      <div className={styles.intro}>
        <h1 className={styles.title}>{t('pe.home.welcomeTitle')}</h1>
        <p className={styles.sub}>{t('pe.home.welcomeSub')}</p>
      </div>
      <Part label={t('pe.home.signInLabel')} testId="home-entry-signin">
        {sent ? (
          <div role="status">
            <p className={styles.about}>
              <b>{COPY.signIn.sentTitle}</b> {COPY.signIn.sent(sent)}
            </p>
            <div className={m.actions}>
              <Button variant="link" onClick={() => setSent(null)}>
                {COPY.signIn.again}
              </Button>
            </div>
          </div>
        ) : (
          <form className={styles.codeForm} onSubmit={send}>
            <label htmlFor={id} className={styles.about}>
              {t('pe.home.signInLine')}
            </label>
            <div className={styles.codeRow}>
              <Input
                id={id}
                type="email"
                size="lg"
                className={own.field}
                autoComplete="email"
                required
                placeholder={COPY.signIn.email}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Button variant="primary" size="xl" type="submit" disabled={busy || !email.trim()}>
                {COPY.signIn.send}
              </Button>
            </div>
            <ErrorLine text={error} />
            {passkeys && (
              <div className={m.actions}>
                <Button
                  variant="link"
                  disabled={busy || !homeKey}
                  onClick={() => void withPasskey()}
                  data-testid="home-entry-passkey"
                >
                  {PASSKEY_COPY.signIn}
                </Button>
              </div>
            )}
          </form>
        )}
      </Part>
      <JoinPart navigate={navigate} />
      <SetUpPart navigate={navigate} />
      <WhombatFoot navigate={navigate} />
    </HomeFrame>
  );
}

/** Add a home: set one up with the phone app, join one, or type the code on its screen (a home with Whombat Link). */
function HomeAdd({ session, navigate, signOut }: HomeEntryProps) {
  const { t } = useWebI18n();
  const id = useId();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const normal = normalizeLinkCode(code);
    if (!normal) return setError(WHOMBAT_LINK_TEXT.errors.badCode);
    navigate(homeAddCodePath(normal));
  };
  return (
    <HomeFrame session={session} navigate={navigate} testId="home-entry-add" {...(signOut && { signOut })}>
      <div className={styles.intro}>
        <Button
          variant="link"
          className={styles.back}
          onClick={() => navigate(HOME_LIST_PATH)}
          iconStart={<Icon icon={ArrowLeft} size={15} />}
        >
          {t('pe.home.back')}
        </Button>
        <h1 className={styles.title}>{t('pe.home.addTitle')}</h1>
        <p className={styles.sub}>{t('pe.home.addSub')}</p>
      </div>
      <SetUpPart navigate={navigate} />
      <JoinPart navigate={navigate} />
      <Part label={t('pe.home.codeLabel')} testId="home-entry-code">
        <form className={styles.codeForm} onSubmit={submit}>
          <label htmlFor={id} className={styles.about}>
            {t('pe.home.codeLine')}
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
              {WHOMBAT_LINK_TEXT.find}
            </Button>
          </div>
          <ErrorLine text={error} />
        </form>
      </Part>
    </HomeFrame>
  );
}
