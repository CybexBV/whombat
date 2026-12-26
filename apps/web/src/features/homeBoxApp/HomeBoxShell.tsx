/**
 * A shared Home box's frame in the web app (docs/decisions/home.md): the sidebar with the name's menu (the Home box
 * ticked), its places, Home, People and Settings, and at its foot the person as this Home box knows them, and the
 * page. From Home API 2.13 the places are Home, Rooms, Routines, Energy and Activity before People and Settings, and on
 * a narrow screen the five are tabs at the bottom with Settings in the top bar (docs/design-handoff/home-everywhere/),
 * except while a dashboard's own bar of pages is there (docs/design-handoff/home-dashboards/ decision 3). The page reads the Home box over this browser's own sealed session, which goes straight to the Home box's own
 * address, and through one of the person's Whombats only as the last way in; while it isn't open the page says why in
 * one line, and the last values stay where the session was open before. On app.whombat.com it is never inside a
 * Whombat's pages: a Whombat's router that lands here hands the address to the app, which opens the Home box's own.
 */

import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Outlet, useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  fillWords,
  type HomeApiVersion,
  type HomeBoxAppWords,
  type HomeConnection,
  type HomeConnectionState,
  homeBoxAppWords,
  homeBoxName,
  homeBoxPath,
  homeConnectionView,
  homeHouseholdWords,
  homeNotifySpoken,
  homeSpeechWords,
  householdSpoken,
  localDialogueAllowed,
} from '@whombat/client/home-box-app';
import {
  useHomeConnectionState,
  useHomeJoins,
  useHomeMe,
  useHomePasskeySignIn,
} from '@whombat/client/home-box-app/react';
import { PasskeyCancelled } from '@whombat/client/managed';
import { PeerIdString } from '@whombat/protocol/session';
import {
  Armchair,
  CalendarClock,
  History,
  House,
  type LucideIcon,
  Mic,
  RotateCw,
  Settings,
  Users,
  Zap,
} from 'lucide-react';
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { preloadModule } from 'react-dom';
import { useManaged } from '../../app/appServicesContext';
import side from '../../app/shell/AssistantSidebar.module.css';
import { ShellFrame } from '../../app/shell/ShellFrame';
import { WhombatSwitcher } from '../../app/shell/WhombatSwitcher';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { StatusDot } from '../../components/StatusDot';
import { useWebI18n } from '../../i18n/provider';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import { HomeSafetyWarningsHere } from '../homeBox/HomeSafety';
import { HomeSpeech } from '../homeBox/HomeSpeech';
import { browserStart, startKey } from './browserStart';
import {
  HomeBoxProvider,
  homeBoxOpener,
  useHomeAppApi,
  useHomeBoxEntries,
  useHomeBoxHere,
  useHomeHub,
} from './context';
import { useHomeFrameAccount } from './frameAccount';
import { HomeBoxMeMenu } from './HomeBoxMeMenu';
import styles from './HomeBoxShell.module.css';
import { HomeLanButton } from './HomeLanConnect';
import { HomeMoveAiDoneHere } from './HomeMoveAiDone';
import { HomeNotifyBackground } from './HomeNotifyParts';
import { HomeNameKept } from './HomeRename';
import { prepareHomeLan } from './homeLanSocket';
import { HOME_LIST_PATH, homeWelcomeFrom } from './homeOnlyPath';
import type { HomeBoxHub } from './hub';
import { ensureHomeBoxHubReady, getReadyHomeBoxHub } from './lazyHub';
import { pageHomePasskeyRpId } from './passkey';
import { useHomeAssistantSources } from './useHomeAssistantSources';
import { useWarmWebHomeQueryClient } from './warmPool';

export function HomeBoxShell() {
  const { box } = useParams({ strict: false }) as { box: string };
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const entry = entries.find((e) => e.box === box) ?? null;
  const managed = useManaged();
  const { tag } = useWebI18n();
  const w = homeBoxAppWords(tag);
  // Inside a Whombat's pages on app.whombat.com: the app opens the Home box's own pages at this address instead.
  const handOver = homeBoxOpener(managed) === 'app';
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    if (!handOver) return;
    const base = homeBoxPath(box);
    const rest = (pathname.startsWith(base) ? pathname.slice(base.length) : '') + window.location.search;
    if (hub && managed?.unified) hub.open(box, rest);
    else window.dispatchEvent(new Event('whombat:navigate'));
  }, [handOver, hub, box, pathname, managed]);

  const syncReady = getReadyHomeBoxHub(hub);
  const [loadedHub, setLoadedHub] = useState<{ forHub: HomeBoxHub; ready: HomeBoxHub } | null>(null);
  const [failedHub, setFailedHub] = useState<HomeBoxHub | null>(null);
  const readyHub = syncReady ?? (loadedHub?.forHub === hub ? loadedHub.ready : null);
  const hubLoading = !handOver && Boolean(hub && !readyHub && failedHub !== hub);

  useEffect(() => {
    if (handOver || !hub || syncReady) return;
    let live = true;
    void ensureHomeBoxHubReady(hub).then(
      (resolved) => {
        if (!live) return;
        if (resolved) setLoadedHub({ forHub: hub, ready: resolved });
        else setFailedHub(hub);
      },
      () => {
        if (live) setFailedHub(hub);
      },
    );
    return () => {
      live = false;
    };
  }, [handOver, hub, syncReady]);

  const connection = useMemo(
    () => (readyHub && entry ? readyHub.connection(entry.box) : null),
    [readyHub, entry],
  );

  useEffect(() => {
    if (handOver || typeof document === 'undefined') return;
    const icon = document.createElement('link');
    icon.rel = 'icon';
    icon.type = 'image/svg+xml';
    icon.href = '/home-favicon.svg';
    document.head.append(icon);
    return () => icon.remove();
  }, [handOver]);
  // While Home is open the shared buttons give a finger 44px, on its pages and in its dialogs (Button.module.css).
  useEffect(() => {
    if (handOver || typeof document === 'undefined') return;
    const root = document.documentElement;
    root.setAttribute('data-finger', '');
    return () => root.removeAttribute('data-finger');
  }, [handOver]);
  const name = entry ? homeBoxName(entry) : w.nav.home;
  // The Home box's own answers, shared by the page and the frame's foot (kept warm across quick navigation per hub).
  const client = useWarmWebHomeQueryClient(box, readyHub);
  const [hydratedApi, setHydratedApi] = useState<{ box: string; api: HomeApiVersion | null }>({
    box,
    api: null,
  });
  const handleHydrated = useCallback(
    (api: HomeApiVersion | null) => {
      setHydratedApi({ box, api });
    },
    [box],
  );
  const state = useHomeConnectionState(connection);
  const household = useHouseholdFrame(connection, state, hydratedApi.box === box ? hydratedApi.api : null);
  const [speech, setSpeech] = useState<{ state: HomeConnectionState; path: string } | null>(null);
  const closeSpeech = useCallback(() => setSpeech(null), []);
  // Keep the request tied to the page and session that opened it, including over a fast reconnect.
  useEffect(() => {
    if (speech && (speech.state !== state || speech.path !== pathname)) closeSpeech();
  }, [speech, state, pathname, closeSpeech]);
  const ask =
    entry?.state === 'ready' && localDialogueAllowed(state) ? (
      <button
        type="button"
        className={styles.ask}
        data-home-speech=""
        aria-haspopup="dialog"
        aria-label={homeSpeechWords(tag).title}
        onClick={() => setSpeech({ state, path: pathname })}
      >
        <Icon icon={Mic} size={19} />
        <span>{homeSpeechWords(tag).title}</span>
      </button>
    ) : null;
  const base = homeBoxPath(box);

  if (handOver || hubLoading) return null;
  // The wall screen fills the tablet: the Home box's session and page, without the menu around them.
  if (pathname.replace(/\/+$/, '') === `${homeBoxPath(box)}/wall`)
    return readyHub && entry && connection ? (
      <HomeBoxProvider
        key={entry.box}
        hub={readyHub}
        entry={entry}
        connection={connection}
        client={client}
        onHydrated={handleHydrated}
      >
        <HomeBoxPage key={entry.box} entry={entry} hub={readyHub} w={w} />
      </HomeBoxProvider>
    ) : (
      <Notice tone="bad" line={w.session.notFound} />
    );
  return (
    <ShellFrame
      sidebar={
        <HomeBoxSidebar
          box={box}
          name={name}
          w={w}
          household={household}
          ask={ask}
          here={entry && connection ? { entry, connection, client } : null}
        />
      }
      navKey={pathname}
      barEnd={
        household ? (
          <>
            {ask}
            <HouseholdSettingsLink base={base} pathname={pathname} />
          </>
        ) : undefined
      }
    >
      {readyHub && entry && connection ? (
        <HomeBoxProvider
          key={entry.box}
          hub={readyHub}
          entry={entry}
          connection={connection}
          client={client}
          onHydrated={handleHydrated}
        >
          <HomeBoxPage key={entry.box} entry={entry} hub={readyHub} w={w} />
          {ask && speech?.state === state && speech.path === pathname ? (
            <SpeechHere onClose={closeSpeech} />
          ) : null}
          <BrowserStartHere />
          <HomeNotifyHere />
          <HomeNameKept />
          <HomeMoveAiDoneHere />
        </HomeBoxProvider>
      ) : readyHub && !entry && PeerIdString.safeParse(box).success ? (
        <MissingHome key={box} box={box} w={w} pathname={pathname} />
      ) : (
        <Notice tone="bad" line={w.session.notFound} />
      )}
      {household ? <HouseholdTabs base={base} pathname={pathname} /> : null}
    </ShellFrame>
  );
}

function SpeechHere({ onClose }: { onClose: () => void }) {
  const here = useHomeBoxHere();
  return here ? <HomeSpeech here={here} onClose={onClose} /> : null;
}

/** Local absence says nothing about ownership. Keep the requested page while this browser joins just that home. */
function MissingHome({ box, w, pathname }: { box: string; w: HomeBoxAppWords; pathname: string }) {
  const account = useHomeFrameAccount();
  const frame = account?.whombats;
  const prepare = webAuthnExists() ? frame?.prepareHomeUnlock : undefined;
  const [unlock, setUnlock] = useState<Awaited<ReturnType<NonNullable<typeof prepare>>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh a consumed challenge, including after cancellation
  useEffect(() => {
    if (!prepare) return;
    let live = true;
    setUnlock(null);
    void prepare(box).then(
      (action) => {
        if (live) setUnlock(() => action);
      },
      () => {
        if (live) setProblem(w.session.passkey);
      },
    );
    return () => {
      live = false;
    };
  }, [prepare, box, attempt, w.session.passkey]);
  if (!account) return <Notice tone="bad" line={w.session.notFound} />;
  const run = async () => {
    if (busy) return;
    setProblem(null);
    if (!unlock) {
      setAttempt((n) => n + 1);
      return;
    }
    setBusy(true);
    try {
      const result = await unlock();
      if (result !== 'open')
        setProblem(
          result === 'missing'
            ? w.session.missingPasskey
            : result === 'offline'
              ? w.session.homeOffline
              : w.session.passkey,
        );
    } catch (error) {
      if (!(error instanceof PasskeyCancelled)) setProblem(w.session.passkey);
    } finally {
      setBusy(false);
      setUnlock(null);
      setAttempt((n) => n + 1);
    }
  };
  return (
    <Notice
      tone="wait"
      line={w.session.newBrowser}
      detail={prepare ? w.session.unlockHome : w.session.notYoursDo.web}
      action={
        <div className={styles.noticePasskey}>
          {prepare ? (
            <Button
              variant="primary"
              size="lg"
              iconStart={<Icon name="key" size={15} />}
              disabled={busy || (!unlock && !problem)}
              onClick={() => void run()}
            >
              {busy ? w.passkey.signingIn : !unlock && problem ? w.session.retry : w.passkey.signIn}
            </Button>
          ) : null}
          {problem ? (
            <p role="alert" className={styles.noticeProblem}>
              {problem}
            </p>
          ) : null}
          <a
            className={styles.noticeButton}
            href={account.signedIn ? HOME_LIST_PATH : homeWelcomeFrom(pathname)}
          >
            {account.signedIn ? w.menu.homes : w.session.signInHome}
          </a>
        </div>
      }
    />
  );
}

/** Phone messages beside the pages, from 2.8: this browser given again, and a tapped message opened. */
function HomeNotifyHere() {
  const here = useHomeBoxHere();
  if (!here || !homeNotifySpoken(here.version)) return null;
  return <HomeNotifyBackground here={here} />;
}

/**
 * Whether the Home box spoke Home API 2.13 or later in its last open session (the frame sits outside the page's
 * provider, so it keeps its own note of it): its places are then the household's. Null while that isn't known yet: the
 * session is being set up and the saved start (which says the Home API the Home box spoke) isn't read, or there is none.
 */
function useHouseholdFrame(
  connection: HomeConnection | null,
  state: HomeConnectionState,
  hydratedApi: HomeApiVersion | null,
): boolean | null {
  const spoke = useRef<{ connection: HomeConnection | null; api: HomeApiVersion | null }>({
    connection,
    api: null,
  });
  if (spoke.current.connection !== connection) spoke.current = { connection, api: null };
  if (state.phase === 'open') spoke.current.api = state.api;
  const api = spoke.current.api ?? hydratedApi;
  if (!api && connection && state.phase === 'connecting') return null;
  return householdSpoken(api?.major === 2 ? api.minor : null);
}

type HouseholdPlace = 'home' | 'rooms' | 'routines' | 'energy' | 'activity';

interface Place {
  id: HouseholdPlace | 'people' | 'settings';
  href: string;
  label: string;
  icon: LucideIcon;
}

/** The household's five places under a Home box's pages (`base`), in the design's order. */
function householdPlaces(base: string, tag: string | undefined): Place[] {
  const nav = homeHouseholdWords(tag).nav;
  return [
    { id: 'home', href: base, label: nav.home, icon: House },
    { id: 'rooms', href: `${base}/rooms`, label: nav.rooms, icon: Armchair },
    { id: 'routines', href: `${base}/routines`, label: nav.routines, icon: CalendarClock },
    { id: 'energy', href: `${base}/energy`, label: nav.energy, icon: Zap },
    { id: 'activity', href: `${base}/activity`, label: nav.activity, icon: History },
  ];
}

function under(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Settings and the person's assistant for the home, which opens from Settings. */
function settingsAt(pathname: string, base: string): boolean {
  return (
    under(pathname, `${base}/settings`) ||
    under(pathname, `${base}/assistant`) ||
    under(pathname, `${base}/connectors`)
  );
}

/** An alert opened from its notification: a page of its own that belongs to none of the places. */
function placeless(pathname: string, base: string): boolean {
  return under(pathname.replace(/\/+$/, ''), `${base}/alerts`);
}

/**
 * Which place a page of a Home box at Home API 2.13 belongs to: Home is the start, the dashboards and the move from Home
 * Assistant. Automations and their editors open from Routines, the person's assistant from Settings. Rooms includes
 * devices and Compare. An alert belongs to none (null), so no place says it is the current page.
 */
function householdPlaceOf(pathname: string, base: string): Place['id'] | null {
  const path = pathname.replace(/\/+$/, '');
  if (placeless(path, base)) return null;
  // A dashboard is Home's own place, whichever one is open.
  if (path === base || under(path, `${base}/dashboards`) || under(path, `${base}/migrate`)) return 'home';
  if (under(path, `${base}/automations`)) return 'routines';
  if (settingsAt(path, base)) return 'settings';
  for (const id of ['routines', 'energy', 'activity', 'people'] as const)
    if (under(path, `${base}/${id}`)) return id;
  return 'rooms';
}

function HomeBoxSidebar({
  box,
  name,
  w,
  household,
  ask,
  here,
}: {
  box: string;
  name: string;
  w: HomeBoxAppWords;
  /** Null while it isn't known yet which Home API the Home box speaks: then no places, rather than the wrong ones. */
  household: boolean | null;
  ask: ReactNode;
  here: FootProps['here'] | null;
}) {
  const { tag } = useWebI18n();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const base = homeBoxPath(box);
  const places: Place[] = [
    { id: 'people', href: `${base}/people`, label: w.nav.people, icon: Users },
    { id: 'settings', href: `${base}/settings`, label: w.nav.settings, icon: Settings },
  ];
  const elsewhere =
    places.some((p) => under(pathname, p.href)) || settingsAt(pathname, base) || placeless(pathname, base);
  const current = household ? householdPlaceOf(pathname, base) : null;
  const rows: Place[] =
    household === null
      ? []
      : household
        ? [...householdPlaces(base, tag), ...places]
        : [{ id: 'home', href: base, label: w.nav.home, icon: House }, ...places];
  return (
    <aside className={side.side} aria-label={w.nav.label}>
      <WhombatSwitcher burrowName={name} homeBox={box} />
      {ask ? <div className={styles.askSide}>{ask}</div> : null}
      <div className={side.lists}>
        <nav className={side.nav} aria-label={w.nav.label}>
          {rows.map((row) => {
            const on = household
              ? row.id === current
              : row.id === 'home'
                ? !elsewhere
                : row.id === 'settings'
                  ? settingsAt(pathname, base)
                  : under(pathname, row.href);
            return (
              <Link
                key={row.id}
                to={row.href as never}
                // The place is this page's choice: left to the router, Home (the box's own path) is current everywhere.
                activeOptions={{ exact: true }}
                className={cx(
                  side.navRow,
                  on && side.on,
                  row.id === 'people' && household && styles.navAfter,
                )}
                aria-current={on ? 'page' : undefined}
                data-nav={row.id}
              >
                <Icon icon={row.icon} size={20} />
                <span className={side.navLabel}>{row.label}</span>
                {row.id === 'people' && here ? <JoinCount here={here} w={w} /> : null}
              </Link>
            );
          })}
        </nav>
      </div>
      {here ? <HomeBoxMe here={here} home={name} base={base} w={w} /> : null}
    </aside>
  );
}

/** The household's five places as tabs at the bottom of a narrow screen (the sidebar is a drawer there). */
function HouseholdTabs({ base, pathname }: { base: string; pathname: string }) {
  const { tag } = useWebI18n();
  const current = householdPlaceOf(pathname, base);
  return (
    <nav className={styles.tabs} aria-label={homeHouseholdWords(tag).nav.label} data-household-tabs="">
      {householdPlaces(base, tag).map((place) => (
        <Link
          key={place.id}
          to={place.href as never}
          activeOptions={{ exact: true }}
          className={styles.tab}
          aria-current={place.id === current ? 'page' : undefined}
          data-household-tab={place.id}
        >
          <Icon icon={place.icon} size={20} />
          <span>{place.label}</span>
        </Link>
      ))}
    </nav>
  );
}

/** Settings in a narrow screen's top bar, beside the household's tabs. */
function HouseholdSettingsLink({ base, pathname }: { base: string; pathname: string }) {
  const { tag } = useWebI18n();
  const href = `${base}/settings`;
  return (
    <Link
      to={href as never}
      className={styles.barSettings}
      aria-current={settingsAt(pathname, base) ? 'page' : undefined}
      data-household-settings=""
    >
      <Icon icon={Settings} size={18} />
      <span>{homeHouseholdWords(tag).nav.settings}</span>
    </Link>
  );
}

interface FootProps {
  here: { entry: HomeBoxEntry; connection: HomeConnection; client: QueryClient };
  w: HomeBoxAppWords;
}

/** Who the person is here: their name and role as the Home box knows them, the session's when it's open. */
function useYouHere({ connection }: FootProps['here']) {
  const app = useHomeAppApi(connection);
  const state = useHomeConnectionState(connection);
  const open = state.phase === 'open';
  const me = useHomeMe(app, open);
  const you = me.data ?? (open ? state.you : null);
  return { app, open, you };
}

/** People's red count of joins waiting, for the owner only: no one else decides on them. */
function JoinCount({ here, w }: FootProps) {
  return (
    <QueryClientProvider client={here.client}>
      <JoinCountIn here={here} w={w} />
    </QueryClientProvider>
  );
}

function JoinCountIn({ here, w }: FootProps) {
  const { app, open, you } = useYouHere(here);
  const joins = useHomeJoins(app, open && you?.role === 'owner');
  const count = you?.role === 'owner' ? (joins.data?.joins.length ?? 0) : 0;
  if (count === 0) return null;
  return (
    <span className={cx(side.count, side.badge, styles.joinCount)} data-home-join-count={count}>
      <span aria-hidden="true">{count}</span>
      <span className={styles.srOnly}>{w.nav.waiting(count)}</span>
    </span>
  );
}

/**
 * The frame's foot: the person's face, the name they have on this Home box and their role there; opens their menu
 * (People, the theme, the language, the account and signing out).
 */
function HomeBoxMe({ here, home, base, w }: FootProps & { home: string; base: string }) {
  return (
    <QueryClientProvider client={here.client}>
      <HomeBoxMeIn here={here} home={home} base={base} w={w} />
    </QueryClientProvider>
  );
}

function HomeBoxMeIn({ here, home, base, w }: FootProps & { home: string; base: string }) {
  const { you } = useYouHere(here);
  if (!you) return null;
  return <HomeBoxMeMenu you={you} home={home} base={base} w={w} />;
}

/** The page, or why the Home box can't be read now. */
function HomeBoxPage({ entry, hub, w }: { entry: HomeBoxEntry; hub: HomeBoxHub; w: HomeBoxAppWords }) {
  const { tag } = useWebI18n();
  const here = useHomeBoxHere();
  const connection = hub.connection(entry.box);
  const state = useHomeConnectionState(connection);
  const wall = useRouterState({ select: (s) => s.location.pathname.replace(/\/+$/, '').endsWith('/wall') });
  const personal = !wall && entry.state === 'ready' && !!hub.connectLocal;
  useEffect(() => {
    if (!personal || !prepareHomeLan()) return;
    // Let the browser cache the recorder script while online, without starting audio or asking for a mic.
    if (typeof AudioWorkletNode === 'function')
      preloadModule(new URL('../voice/captureWorklet.js', import.meta.url).href, {
        as: 'script',
        crossOrigin: 'anonymous',
      });
  }, [personal]);
  const hadOpen = useRef(false);
  if (state.phase === 'open') hadOpen.current = true;
  if (state.phase === 'refused' || (state.phase === 'closed' && state.why === 'removed')) {
    hadOpen.current = false;
  }
  const home = homeBoxName(entry);

  if (entry.state === 'waiting')
    return <Notice tone="wait" line={w.join.waitingTitle} detail={w.join.waitingLeave} />;

  const view = homeConnectionView(
    state,
    {
      home,
      hadOpen: hadOpen.current || Boolean(here?.hydrated),
      ways: entry.reach.length,
      app: 'web',
    },
    tag,
  );
  const retry = view.retry ? () => connection?.retry() : null;
  const local =
    personal &&
    here &&
    (state.phase === 'connecting' || (state.phase === 'closed' && state.why !== 'removed')) ? (
      <HomeLanButton here={here} />
    ) : null;
  if (!view.readable)
    return (
      <Notice
        tone={view.tone}
        line={view.line}
        detail={view.detail}
        onRetry={retry}
        retryLabel={w.session.retry}
        action={
          view.notYours && webAuthnExists() ? (
            <PasskeySignIn connection={connection} home={home} w={w} />
          ) : (
            local
          )
        }
      />
    );
  return (
    <>
      {state.phase === 'open' ? null : (
        <div className={styles.bar} role="status" data-home-connection={state.phase}>
          <StatusDot
            tone={view.tone === 'wait' ? 'mut' : view.tone === 'bad' ? 'bad' : 'warn'}
            size={8}
            label={null}
          />
          <span>{view.line}</span>
          {local}
          {retry ? (
            <button type="button" className={styles.barButton} onClick={retry}>
              <Icon icon={RotateCw} size={14} />
              {w.session.retry}
            </button>
          ) : null}
        </div>
      )}
      {/* A detector that goes off shows on every page of the home, whatever the person was looking at. */}
      <HomeSafetyWarningsHere />
      <BringLaterHere />
      <Outlet />
    </>
  );
}

/**
 * “Sign in with your passkey” on a Home box that doesn't know this browser yet: the person's own passkey, checked by the
 * Home box itself over its own challenge. Once it lets the browser in, the connection opens and the pages show.
 */
function PasskeySignIn({
  connection,
  home,
  w,
}: {
  connection: HomeConnection | null;
  home: string;
  w: HomeBoxAppWords;
}) {
  const { tag } = useWebI18n();
  const signIn = useHomePasskeySignIn({
    connection,
    platform: PASSKEYS,
    home,
    rpIds: [pageHomePasskeyRpId()],
    locale: tag,
  });
  return (
    <div className={styles.noticePasskey} data-home-passkey-sign-in="">
      <Button
        variant="primary"
        size="lg"
        iconStart={<Icon name="key" size={15} />}
        disabled={signIn.busy || !connection}
        onClick={() => void signIn.run()}
      >
        {signIn.busy ? w.passkey.signingIn : w.passkey.signIn}
      </Button>
      <p className={styles.noticeDetail}>{fillWords(w.passkey.signInLine, { home })}</p>
      {signIn.problem ? (
        <p className={styles.noticeProblem} role="alert">
          {signIn.problem}
        </p>
      ) : null}
    </div>
  );
}

function Notice({
  tone,
  line,
  detail,
  onRetry,
  retryLabel,
  action,
}: {
  tone: 'ok' | 'wait' | 'warn' | 'bad';
  line: string;
  detail?: ReactNode;
  onRetry?: (() => void) | null;
  retryLabel?: string;
  /** What the person can do about it, under the line. */
  action?: ReactNode;
}) {
  return (
    <div className={styles.notice} data-home-connection={tone}>
      <div className={styles.noticeCard} role={tone === 'bad' ? 'alert' : 'status'}>
        <span className={styles.noticeMark} aria-hidden="true">
          <WhombatLogo product="home" height={22} />
        </span>
        <p className={styles.noticeLine}>{line}</p>
        {detail ? <p className={styles.noticeDetail}>{detail}</p> : null}
        {action}
        {onRetry && retryLabel ? (
          <button type="button" className={styles.noticeButton} onClick={onRetry}>
            {retryLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}

// A quiet extra: when it doesn't load, Home is the page it always was.
const LazyBringLater = lazy(() =>
  import('./connect/BringLater').then(
    (m) => ({ default: m.BringLater }),
    () => ({ default: () => null }),
  ),
);

/** What came along from the owner's Whombat since last time, on the pages Home opens on, and nowhere someone is busy. */
function BringLaterHere() {
  const here = useHomeBoxHere();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const known = useHomeAssistantSources(here?.hub ?? NO_HUB).sources().length > 0;
  if (here?.role !== 'owner' || here.state.phase !== 'open' || !known) return null;
  const rest = pathname.replace(/\/+$/, '').slice(here.base.length);
  if (rest && !/^\/(?:rooms|energy|routines|activity|dashboards\/[^/]+)$/.test(rest)) return null;
  return (
    <Suspense fallback={null}>
      <LazyBringLater here={here} />
    </Suspense>
  );
}
const NO_HUB = { subscribe: () => () => {} } as unknown as HomeBoxHub;

// A browser may have different landing pages for different people on the same Home box.
function BrowserStartHere() {
  const here = useHomeBoxHere();
  const { pathname, searchStr, hash } = useRouterState({ select: (s) => s.location });
  const navigate = useNavigate();
  const initial = useRef(true);
  useEffect(() => {
    if (!initial.current || !here) return;
    if (pathname !== here.base || searchStr || hash) {
      initial.current = false;
      return;
    }
    if (here.state.phase !== 'open') return;
    initial.current = false;
    if (!householdSpoken(here.state.api.minor)) return;
    const page = browserStart(startKey(here.box, here.state.you.person));
    if (page !== 'home') void navigate({ to: `${here.base}/${page}` as never, replace: true });
  }, [here, pathname, searchStr, hash, navigate]);
  return null;
}
