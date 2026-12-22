/**
 * Whombat Home as an app of its own (docs/decisions/home.md), drawn by App.tsx inside the common providers in a Home
 * build. A home works without Whombat and without an account: the app starts in the home used last (or the phone's
 * only home), else on its own first screen, which lists the phone's homes and adds one on this Wi-Fi or with an
 * invite. The person's Whombat account is optional, for Link and for the account page: signed in with the link control
 * mails to Home, the computer's sign-in code or your passkey, which lets this phone in at your homes only. Signed in,
 * the first screen lists the homes of the account's Whombat Link too: an unclaimed one is claimed at its own address,
 * and a Home box's code of eight letters adds one to the account first; only Home boxes, never a Whombat. Links and
 * tapped notifications open a home's pages where the link says (a dashboard and its page, a room, an alert, …), from a
 * cold start or while the app runs; Home's front door leaves the app as it is, its list and welcome open the first
 * screen, and a page only the hosted app has (the wall screen) opens there in the app's own browser. Whombat's links
 * open nothing here. The pop-up for a newer app is Home's own. Presence and the widget's taps are App.tsx's.
 */
import type { OwnHomeBox } from '@whombat/client/home-box-app';
import {
  type ControlApi,
  type ControlSession,
  linkAccountErrorText,
  type PhoneSignInLink,
  type SyncStorage,
  whombatLinkText,
} from '@whombat/client/managed';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, Linking } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { forgetAllLive } from '../homePresence/live';
import { useI18n } from '../i18n';
import { AppUpdatePrompt } from '../managed/AppUpdatePrompt';
import { awaitSession, type CloudSessionStore, cloudSessionStore } from '../managed/cloudSession';
import { CONTROL_URL, UI_ORIGINS } from '../managed/config';
import { managedCopy } from '../managed/copy';
import { createMobileEnvironment, type ManagedEnvironment, PHONE_PLATFORM } from '../managed/env';
import { documentTextFile } from '../managed/expoStores';
import { HomeOnlyPages } from '../managed/HomeOnlyPages';
import { lastHomeStart, useOnlyHomesStart } from '../managed/homeStart';
import { homeAppUrl } from '../managed/incomingHome';
import { keepPhoneLastBoxIn, notePhoneLastBox } from '../managed/lastBox';
import { PhoneProgressScreen } from '../managed/PhoneSignInScreens';
import { PASSKEYS } from '../managed/passkeyEnv';
import { type PhoneFrame, PhoneFrameContext } from '../managed/phoneFrame';
import { type PhoneSignInError, redeemErrorOf, redeemPhoneToken } from '../managed/phoneSignIn';
import { SignInScreen, VerifyScreen } from '../managed/screens';
import { secureStore } from '../managed/secureStore';
import { requestProductSignInLink, verifyProductSignIn } from '../managed/signInProduct';
import { preloadedStorage } from '../managed/stores';
import { watchAppUpdates } from '../managed/watchAppUpdates';
import { useHomePasskeySignIn } from '../managed/YourPasskeySignInHome';
import { refreshWhombatNames } from '../managed/yourPasskeyHome';
import { phoneNotifications } from '../push/phoneNotifications';
import { initialNotificationUrl, onNotificationTap } from '../push/taps';
import { pushAddress } from '../push/useElsewhere';
import { PhoneAssistantConnect } from './agentLinks';
import { phoneAssistantConnect } from './assistantConnect';
import { HomeLinkClaim } from './HomeLinkClaim';
import { HomeLinkCode } from './HomeLinkCode';
import { HomeWelcome } from './HomeWelcome';
import {
  firstHomeView,
  firstOwnHomeView,
  type HomeView,
  homeAccountLine,
  homeAppUrlOf,
  linkedHomeView,
  listedHomeView,
  openedHomeView,
  WELCOME,
} from './homeEntry';
import { ownHomesFromLink, useHomeLinkAccount } from './homeLinkAccount';
import type { HomeOnlyStart } from './homeOnly';
import { openHomeWebPage } from './homeWebPage';
import { nativeHomeDevice } from './native';
import { type HomePhoneTap, homePhoneTap } from './notify';
import { holdPhoneHome, tidyPhoneHome } from './phoneHomes';

/** Home's own file in the app's documents: the home used last and the app's update channel. */
const HOME_APP_FILE = 'whombat-home.json';

/** What the app starts before its first screen (`startHomeProductApp`). */
interface HomeStart {
  env: ManagedEnvironment;
  storage: SyncStorage;
  /** The account session kept for the next start. */
  kept: CloudSessionStore;
  /** Control's answer about the account session: null is signed out; a rejection is no answer. */
  check: Promise<ControlSession | null>;
  /** The kept session, and once it is read, `keptNow`. */
  cached: Promise<ControlSession | null>;
  keptNow?: ControlSession | null;
}

let started: HomeStart | null = null;

/**
 * Starts what the first screen needs, once per process: the record of the home used last, control's answer about the
 * account and the session kept from the last run, and the background check for a newer Home app. App.tsx may call it
 * while the fonts load; the app calls it itself otherwise.
 */
export function startHomeProductApp(): HomeStart {
  if (started) return started;
  const env = createMobileEnvironment();
  const storage = preloadedStorage(documentTextFile(HOME_APP_FILE));
  keepPhoneLastBoxIn(storage);
  watchAppUpdates(storage, CONTROL_URL, nativeHomeDevice().own);
  const kept = cloudSessionStore(secureStore);
  const check = env.control.session();
  // Handled where it is awaited.
  check.catch(() => {});
  const s: HomeStart = { env, storage, kept, check, cached: kept.get() };
  void s.cached.then(
    (cloud) => {
      s.keptNow = cloud;
    },
    () => {},
  );
  started = s;
  return s;
}

type Cloud = ControlSession | null | 'loading' | 'unreachable';

/** The way to Home's first screen, whatever opened. */
const toWelcome = (): HomeView => WELCOME;

export function HomeProductApp() {
  const { rawLocale } = useI18n();
  const start = useMemo(() => startHomeProductApp(), []);
  const { env } = start;
  const [cloud, setCloud] = useState<Cloud>(() => start.keptNow ?? 'loading');
  const [view, setView] = useState<HomeView>(() => firstHomeView(lastHomeStart()));
  const [firstView] = useState(view);
  const [notification, setNotification] = useState<HomePhoneTap | null>(null);
  const sequence = useRef(0);
  const lastTap = useRef<{ key: string; until: number } | null>(null);
  /** The account's sign-in, over whatever shows: by the computer's code first, or by email. */
  const [signIn, setSignIn] = useState<{ email: boolean } | null>(null);
  /** The account page, opened from the first screen. */
  const [accountOpen, setAccountOpen] = useState(false);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  /** A scanned (or opened) sign-in code while its token is exchanged, or what went wrong. */
  const [phone, setPhone] = useState<{
    link: PhoneSignInLink;
    attempt: number;
    error: PhoneSignInError | null;
  } | null>(null);

  /** Bumped when a sign-in sets the session: an older answer from control mustn't undo it. */
  const cloudEpoch = useRef(0);
  /** Control didn't answer last time: asked again when the app comes back. */
  const noAnswer = useRef(false);
  const askCloud = useCallback((answer: Promise<ControlSession | null>) => {
    const epoch = ++cloudEpoch.current;
    return awaitSession(answer, {
      answered(s) {
        if (epoch !== cloudEpoch.current) return;
        noAnswer.current = false;
        setCloud(s);
      },
      unreachable() {
        if (epoch !== cloudEpoch.current) return;
        noAnswer.current = true;
        // A session already shown stays: no answer is not a sign-out.
        setCloud((c) => (c && typeof c === 'object' ? c : 'unreachable'));
      },
    });
  }, []);
  useEffect(() => {
    const stop = askCloud(start.check);
    const epoch = cloudEpoch.current;
    void start.cached.then((c) => {
      if (c && epoch === cloudEpoch.current)
        setCloud((now) => (now === 'loading' || now === 'unreachable' ? c : now));
    });
    return stop;
  }, [start, askCloud]);
  // Kept for the next start while signed in, forgotten on a definite sign-out.
  useEffect(() => {
    if (cloud === null) void start.kept.clear();
    else if (typeof cloud === 'object') void start.kept.set(cloud);
  }, [cloud, start]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && noAnswer.current) askCloud(env.control.session());
    });
    return () => sub.remove();
  }, [env, askCloud]);

  // The account's Link, while signed in: its homes join this phone's own on the first screen. Asked again whenever the
  // first screen shows again and when the app comes back, so a home claimed or removed elsewhere shows as it is.
  const account = cloud !== null && typeof cloud === 'object' ? cloud : null;
  const link = useHomeLinkAccount(account ? env.control : null, account?.account.accountId ?? null);
  const onWelcome = view.name === 'welcome';
  const reloadLink = link.reload;
  const wasWelcome = useRef(onWelcome);
  useEffect(() => {
    if (onWelcome && !wasWelcome.current) reloadLink();
    wasWelcome.current = onWelcome;
  }, [onWelcome, reloadLink]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') reloadLink();
    });
    return () => sub.remove();
  }, [reloadLink]);
  // A home found by its address alone keeps its device id from now on, so it is still found after a rename.
  const linkList = link.list;
  useEffect(() => {
    if (typeof linkList !== 'object') return;
    const own = nativeHomeDevice().own;
    for (const rec of ownHomesFromLink(own.list(), linkList.boxes)) own.put(rec);
  }, [linkList]);
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const holdHome = useCallback((home: OwnHomeBox) => holdPhoneHome(home, () => locale.current), []);
  const setLink = link.set;
  const removeFromLink = useCallback(
    async (device: string): Promise<string | null> => {
      if (!env.control.linkRemove) return whombatLinkText(locale.current).errors.unavailable;
      try {
        setLink(await env.control.linkRemove(device));
        return null;
      } catch (e) {
        return linkAccountErrorText(e, locale.current);
      }
    },
    [env, setLink],
  );

  /** A home's pages, from a link, a notification or the first screen; the sign-in in the way goes. */
  const open = useCallback((at: HomeOnlyStart) => {
    sequence.current++;
    setNotification(null);
    setSignIn(null);
    setAccountOpen(false);
    setView((now) => openedHomeView(now, at));
  }, []);
  /** Links opened so far: a link opens its page afresh, also when those pages already show. */
  const links = useRef(0);
  const startPhone = useCallback((link: PhoneSignInLink) => {
    setPhone((p) => ({ link, attempt: (p?.attempt ?? 0) + 1, error: null }));
  }, []);

  // Links and tapped notifications, from a cold start and while the app runs.
  const onUrl = useCallback(
    (url: string | null) => {
      if (!url) return;
      const got = homeAppUrlOf(homeAppUrl(url, UI_ORIGINS));
      if (!got) return;
      if (got.kind !== 'tap') {
        sequence.current++;
        setNotification(null);
      }
      if (got.kind === 'magic') {
        setVerifyError(null);
        setVerifying(got.token);
      } else if (got.kind === 'phone') startPhone(got.link);
      else if (got.kind === 'home') {
        setSignIn(null);
        setAccountOpen(false);
        setView(linkedHomeView(got.start, ++links.current));
      } else if (got.kind === 'list') {
        // Home's list and its welcome are the first screen, which the next start opens too.
        notePhoneLastBox(null);
        setSignIn(null);
        setAccountOpen(false);
        setView(listedHomeView());
      } else if (got.kind === 'web') openHomeWebPage(got.url);
      // Home's front door: the app as it is, or where it starts.
      else if (got.kind === 'entry') return;
      else {
        const { tap } = got;
        const key = `${tap.from}/${tap.ref}`;
        if (lastTap.current?.key === key && lastTap.current.until > Date.now()) return;
        lastTap.current = { key, until: Infinity };
        const current = ++sequence.current;
        void homePhoneTap(nativeHomeDevice(), tap, pushAddress.get())
          .then((target) => {
            if (!target || sequence.current !== current) return;
            setSignIn(null);
            setAccountOpen(false);
            // Keep the entire stack beneath the temporary alert, including an editor or another home's list.
            setView((now) =>
              now.name === 'homes' ? now : openedHomeView(now, { screen: 'box', box: target.box }),
            );
            setNotification(target);
          })
          .catch(() => {})
          .finally(() => {
            if (lastTap.current?.key === key) lastTap.current.until = Date.now() + 2000;
          });
      }
    },
    [startPhone],
  );
  useEffect(() => {
    phoneNotifications.showWhileOpen();
    void Linking.getInitialURL().then(onUrl);
    onUrl(WhombatLive.launchPushTap());
    void initialNotificationUrl().then(onUrl);
    const sub = Linking.addEventListener('url', ({ url }) => onUrl(url));
    const offFcm = WhombatLive.onPushTap(onUrl);
    const offIos = onNotificationTap(onUrl);
    return () => {
      sub.remove();
      offFcm();
      offIos();
    };
  }, [onUrl]);

  // No home used last: the phone's first home opens by itself, once per run, unless something else opened meanwhile.
  useOnlyHomesStart(true, firstView.name === 'welcome', (box) =>
    setView((now) => firstOwnHomeView(now, firstView, box)),
  );

  // The emailed link's token, exchanged once however often this runs.
  useEffect(() => {
    if (!verifying) return;
    let live = true;
    verifyProductSignIn(env, verifying, 'home').then(
      (s) => {
        if (!live) return;
        cloudEpoch.current++;
        noAnswer.current = false;
        setCloud(s);
        setVerifying(null);
        setSignIn(null);
      },
      () => live && setVerifyError(managedCopy(rawLocale).signIn.badLink),
    );
    return () => {
      live = false;
    };
  }, [verifying, env, rawLocale]);

  // The computer's code becomes this phone's account session. Home lets the phone in at no Whombat: the computer is
  // told it is signed in, and stops waiting.
  const redeeming = phone && !phone.error ? phone : null;
  useEffect(() => {
    if (!redeeming) return;
    let live = true;
    redeemPhoneToken(env.control, redeeming.link.token, 'home').then(
      ({ session, handoffId }) => {
        if (!live) return;
        cloudEpoch.current++;
        noAnswer.current = false;
        void env.control.reportPhoneHandoff(handoffId, { kind: 'signed_in' }).catch(() => {});
        setVerifying(null);
        setCloud(session);
        setPhone(null);
        setSignIn(null);
      },
      (e) => live && setPhone((p) => (p === redeeming ? { ...p, error: redeemErrorOf(e) } : p)),
    );
    return () => {
      live = false;
    };
  }, [redeeming, env]);

  // Signing out of the account leaves the homes: this phone opens them with its own key, and their alerts stay.
  const signOut = useCallback(async () => {
    // End location updates on this phone even though its separate keys still open the homes.
    forgetAllLive();
    const capped = (work: Promise<void>) =>
      Promise.race([work.catch(() => {}), new Promise<void>((ok) => setTimeout(ok, 3000))]);
    // Forgotten here first, so a process ended halfway never reopens signed in.
    await capped(start.kept.clear());
    const detached = env.detachControl
      ? await Promise.race([
          env.detachControl().catch(() => env.control),
          new Promise<ControlApi>((ok) => setTimeout(() => ok(env.control), 3000)),
        ])
      : env.control;
    cloudEpoch.current++;
    setCloud(null);
    if (detached) await capped(detached.signOut());
  }, [env, start]);

  const signedIn = cloud !== null && typeof cloud === 'object';
  const frame = useMemo<PhoneFrame>(
    () => ({
      account: signedIn
        ? {
            email: cloud.account.email,
            control: env.control,
            signOut: () => void signOut(),
            // Deleted at control: this phone signs out as Sign out does. The homes, their alerts and this phone's
            // keys stay; they were never the account's.
            afterDelete: signOut,
          }
        : null,
      onSignIn: () => setSignIn({ email: false }),
      refreshWhombatNames: (signal) =>
        refreshWhombatNames(
          { control: env.control, device: nativeHomeDevice(), locale: rawLocale, platform: PHONE_PLATFORM },
          signal,
        ),
    }),
    [signedIn, cloud, env, signOut, rawLocale],
  );

  // Android's back from the account's sign-in goes back to where it was asked from.
  const signingIn = signIn !== null;
  useEffect(() => {
    if (!signingIn) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSignIn(null);
      return true;
    });
    return () => sub.remove();
  }, [signingIn]);
  // … and from a Link code or a claim, to the first screen.
  const linkStep = view.name === 'code' || view.name === 'claim';
  useEffect(() => {
    if (!linkStep || signingIn) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView(toWelcome);
      return true;
    });
    return () => sub.remove();
  }, [linkStep, signingIn]);

  const connectAssistant = useMemo(
    () => phoneAssistantConnect(env, nativeHomeDevice(), rawLocale),
    [env, rawLocale],
  );
  const passkey = useHomePasskeySignIn({ env, onOpenHome: (box) => open({ screen: 'box', box }) });

  const body = (() => {
    if (phone)
      return (
        <PhoneProgressScreen
          view={
            phone.error
              ? { kind: 'failed', stage: 'signingIn', error: phone.error }
              : { kind: 'working', stage: 'signingIn' }
          }
          signedIn={signedIn}
          onLink={startPhone}
          onAction={(action) => {
            if (action === 'retry') return setPhone({ ...phone, attempt: phone.attempt + 1, error: null });
            setPhone(null);
            // Signed in already: back where the person was. Otherwise the sign-in, by email when they asked.
            if (!signedIn) setSignIn({ email: action === 'email' });
          }}
        />
      );
    if (verifying && (!signedIn || verifyError))
      return (
        <VerifyScreen
          error={verifyError}
          onBack={() => {
            setVerifying(null);
            setVerifyError(null);
          }}
        />
      );
    if (passkey.screen) return passkey.screen;
    if (signIn)
      return (
        <SignInScreen
          key={signIn.email ? 'email' : 'scan'}
          onBack={() => setSignIn(null)}
          initialMode={signIn.email ? 'email' : 'scan'}
          onSend={(email) => requestProductSignInLink(env.control, { email, next: '/homebox' }, 'home')}
          onPhoneLink={startPhone}
          {...(PASSKEYS && { onPasskey: passkey.run })}
        />
      );
    if (accountOpen) {
      const { HomeAccountRoot } = require('./HomeAccountRoot') as typeof import('./HomeAccountRoot');
      return <HomeAccountRoot onBack={() => setAccountOpen(false)} />;
    }
    if (view.name === 'code')
      return (
        <HomeLinkCode
          control={signedIn ? env.control : null}
          onSignIn={() => setSignIn({ email: false })}
          onClaim={(target) => setView({ name: 'claim', target })}
          onListed={() => setView(toWelcome)}
          onBack={() => setView(toWelcome)}
        />
      );
    if (view.name === 'claim')
      return (
        <HomeLinkClaim
          key={view.target.device}
          target={view.target}
          defaultName={signedIn ? (cloud.account.name ?? '') : ''}
          // A newly claimed home opens at its assistant, the optional last step of setting it up.
          onOpen={(box) => open({ screen: 'box', box, page: { at: 'assistant', setup: true } })}
          onBack={() => setView(toWelcome)}
        />
      );
    if (view.name === 'homes')
      return (
        <HomeOnlyPages
          key={view.link ?? 0}
          start={view.start}
          notification={notification}
          resume={view.link === undefined}
          onTaken={() => setNotification(null)}
          control={signedIn ? env.control : null}
          name={signedIn ? (cloud.account.name ?? null) : null}
          onBack={() => setView(toWelcome)}
        />
      );
    return (
      <HomeWelcome
        own={nativeHomeDevice().own}
        control={env.control}
        account={homeAccountLine(cloud)}
        link={link.list}
        holdHome={holdHome}
        tidyHome={tidyPhoneHome}
        onOpen={(box, page) => open(page ? { screen: 'box', box, page } : { screen: 'box', box })}
        onAdd={() => open({ screen: 'add' })}
        onCode={() => setView({ name: 'code' })}
        onClaim={(target) => setView({ name: 'claim', target })}
        onRemove={removeFromLink}
        onSignIn={() => setSignIn({ email: false })}
        onSignOut={() => void signOut()}
        onPasskey={PASSKEYS ? passkey.run : undefined}
        onAccount={() => setAccountOpen(true)}
      />
    );
  })();

  return (
    <>
      <PhoneFrameContext.Provider value={frame}>
        <PhoneAssistantConnect.Provider value={connectAssistant}>{body}</PhoneAssistantConnect.Provider>
      </PhoneFrameContext.Provider>
      {/* A newer Home app, said once per version over whatever screen is open. */}
      <AppUpdatePrompt control={env.control} />
    </>
  );
}
