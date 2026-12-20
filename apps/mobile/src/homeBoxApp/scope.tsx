/**
 * A Home box's pages on the phone (docs/decisions/home.md): everything under `HomeBoxScope` talks to that one Home box
 * in the person's own sealed session, never through a Whombat's `homeBox.call`. Today's Home screens read the session
 * through the same `HomeBoxApi` they always had (`homeSessionApi`); People reads Home API 2's calls (`homeAppApi`). The
 * session tries the home network first, then each of the person's Whombats whose link is up. What the person may do
 * here follows their role on the Home box, never their role on a Whombat. The pages keep their own query cache.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeBoxEntry, homeV2Lang } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  EVERYDAY_AWAY_START,
  type EverydayAway,
  everydayAway,
  type HomeApiVersion,
  type HomeAppApi,
  type HomeConnection,
  homeBoxName,
  homeBoxStatus,
  homeConnectionApi,
  homeConnectionView,
  homePowers,
  homeRouteOpener,
  homeSessionApi,
  resolveHomePushTap,
} from '@whombat/client/home-box-app';
import { seedHomeAlert, useHomeConnectionState } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useI18n } from '../i18n';
import { HomeWidgetBridge } from '../live/HomeWidgetBridge';
import { notePhoneLastBox } from '../managed/lastBox';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeHeldReviewHere } from '../screens/homeBox/HeldReviewSheet';
import { HomeAppSensorsHere } from './appSensorsHere';
import type { HomeDevice } from './device';
import { useHomeDevice } from './device';
import { type HomeBoxes, useHomeBoxes } from './entries';
import { forgetHomeOnPhone } from './forget';
import { HomeAppChannel } from './HomeAppChannel';
import { type HeldHomeBox, holdHomeBox } from './held';
import { type HomeBoxHere, HomeBoxHereContext, type HomeRole } from './here';
import { HomeMoveAiDoneHere } from './moveAiDone';
import { currentHomeNetwork } from './network';
import { homePushRoute, subscribeHomePhoneTap, takeHomePhoneTap, useHomePhoneNotify } from './notify';

/**
 * The person's connection to one Home box: the demo's made-up one, or a sealed session over the ways its entry lists
 * (read at each try), with this phone's own key for Home.
 */
export function connectHomeBox(
  box: string,
  device: HomeDevice,
  latest: { current: { entry: HomeBoxEntry | null; locale: string } },
): HomeConnection {
  if (device.demo && device.demo.app.box === box) return device.demo.app.connection;
  return createHomeConnection({
    box,
    reach: () => latest.current.entry?.reach ?? [],
    openRoute: homeRouteOpener({
      ...(device.webSocket && { webSocket: device.webSocket }),
      ...((device.relaySocket || device.openRelays) && {
        ownLink: {
          ...(device.relaySocket && { relaySocket: device.relaySocket }),
          ...(device.openRelays && { openRelays: device.openRelays }),
        },
      }),
    }),
    network: currentHomeNetwork,
    identity: () => device.identity.get(),
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: () => homeV2Lang(latest.current.locale),
    keepaliveMs: 45_000,
    ...(device.openRelays && { openRelays: device.openRelays }),
    ...(device.crypto && { crypto: device.crypto }),
  });
}

/** The Home box's pages: its session, its cache and what the person may do there. */
export function HomeBoxScope({ box, children }: { box: string; children: ReactNode }) {
  const device = useHomeDevice();
  // A home of the person's opening is the box used last on this phone (never the demo world's made-up one).
  useEffect(() => {
    if (device && !device.demo) notePhoneLastBox({ kind: 'home', box });
  }, [device, box]);
  const boxes = useHomeBoxes();
  const { rawLocale } = useI18n();
  const entry = boxes.entries.find((e) => e.box === box) ?? null;
  const latest = useRef({ entry, boxes, locale: rawLocale });
  latest.current = { entry, boxes, locale: rawLocale };

  // Acquire the held Home box synchronously on render so warm/hydrated state paints on frame 0 without a null flash.
  const heldRef = useRef<{ box: string; device: HomeDevice; held: HeldHomeBox } | null>(null);
  if (device && (!heldRef.current || heldRef.current.box !== box || heldRef.current.device !== device)) {
    heldRef.current = {
      box,
      device,
      held: holdHomeBox(
        box,
        () => connectHomeBox(box, device, latest),
        // The demo's made-up homes stay in memory alone: nothing of them is kept on the phone.
        device.demo ? { device, idleMs: 0 } : { device },
      ),
    };
  }
  const held = device ? (heldRef.current?.held ?? null) : null;
  useEffect(() => {
    if (!held) return;
    return () => {
      held.release();
      if (heldRef.current?.held === held) heldRef.current = null;
    };
  }, [held]);

  if (!held || !device) return null;
  return (
    <Here key={held.box} held={held} entry={entry} boxes={boxes} device={device}>
      {children}
    </Here>
  );
}

/**
 * A tapped message from this Home box opens where it belongs once the session is up — and wakes an already-open box.
 * Each tap is taken once, and its answer opens a page only in the session it was asked in while these pages still show
 * it. React running the effect again for that session (Strict Mode, a new navigation or state) keeps it.
 */
export function useHomePhoneTaps(
  held: Pick<HeldHomeBox, 'box' | 'connection' | 'queryClient'>,
  app: HomeAppApi,
  open: { api: HomeApiVersion } | null,
): void {
  const { box, connection, queryClient } = held;
  const navigation = useAppNavigation();
  const latest = useRef({ navigation, app, api: open?.api ?? null });
  latest.current = { navigation, app, api: open?.api ?? null };
  const session = open ? connection.session() : null;
  const showing = useRef<{ session: object; box: string; shown: boolean } | null>(null);
  useEffect(() => {
    if (!session) return;
    const known = showing.current;
    const mine = known?.session === session && known.box === box ? known : { session, box, shown: true };
    mine.shown = true;
    showing.current = mine;
    const current = () => mine.shown && connection.session() === session;
    const consume = () => {
      // A tap that comes while the session changes waits for the next session's pages.
      if (!current()) return;
      const tap = takeHomePhoneTap(box);
      if (!tap) return;
      const { app: asker, api } = latest.current;
      // From 2.30 an automation's message may be an incident alert: opened once here, and its page reads what it said.
      void resolveHomePushTap(asker, tap, api).then(({ place, opened }) => {
        // A late answer opens nothing once the person left these pages or the session it was asked in ended.
        if (!current()) return;
        if (place.to === 'alert') seedHomeAlert(queryClient, place.ref, opened);
        const route = homePushRoute(box, place);
        const { navigation } = latest.current;
        if (route) (navigation.navigate as (name: string, params?: object) => void)(route.name, route.params);
      });
    };
    consume();
    const off = subscribeHomePhoneTap(box, consume);
    return () => {
      mine.shown = false;
      off();
    };
  }, [session, box, connection, queryClient]);
}

function Here({
  held,
  entry,
  boxes,
  device,
  children,
}: {
  held: HeldHomeBox;
  entry: HomeBoxEntry | null;
  boxes: HomeBoxes;
  device: HomeDevice;
  children: ReactNode;
}) {
  const { rawLocale } = useI18n();
  const state = useHomeConnectionState(held.connection);
  // Re-render when async encrypted start snapshot hydration updates `hadOpen()` / `lastApi()`.
  const subscribeMeta = useMemo(() => held.subscribeMeta ?? (() => () => {}), [held]);
  useSyncExternalStore(
    subscribeMeta,
    () => {
      const api = held.lastApi?.() ?? null;
      return `${held.hadOpen() ? 1 : 0}:${api?.major ?? 0}.${api?.minor ?? 0}`;
    },
    () => '0:0.0',
  );
  const latest = useRef({ entry });
  latest.current = { entry };

  // The list came after the first try found no way: try now rather than at the next turn.
  const ways = entry?.reach.length ?? 0;
  useEffect(() => {
    if (ways > 0 && held.connection.state().phase === 'closed') held.connection.retry();
  }, [ways, held]);

  // A read made while the session is being set up waits for it, so the screens don't show an error meanwhile.
  const app = useMemo(() => homeConnectionApi(held.connection), [held]);
  const api = useMemo(
    () =>
      homeSessionApi({
        app,
        status: () =>
          homeBoxStatus(
            latest.current.entry ?? { box: held.box, fingerprint: '', name: null },
            held.connection.state(),
            {
              openedAt: held.openedAt(),
            },
          ),
      }),
    [app, held],
  );

  const name = entry ? homeBoxName(entry) : homeBoxName({ name: null, fingerprint: held.box });
  const role: HomeRole | null = state.phase === 'open' ? state.you.role : null;
  const awayRef = useRef<EverydayAway>(EVERYDAY_AWAY_START);
  awayRef.current = everydayAway(awayRef.current, state);
  const view = homeConnectionView(
    state,
    { home: name, hadOpen: held.hadOpen(), ways, app: 'phone' },
    rawLocale,
  );
  const open = state.phase === 'open' ? state : null;
  const notify = useHomePhoneNotify({
    push: device.push,
    app,
    box: held.box,
    session: open,
    sessionKey: open ? (held.connection.session() ?? null) : null,
  });
  useHomePhoneTaps(held, app, open);
  const version = state.phase === 'open' ? state.api : (held.lastApi?.() ?? null);
  const value: HomeBoxHere = {
    box: held.box,
    entry,
    name,
    connection: held.connection,
    state,
    version,
    view,
    app,
    api,
    role,
    away: awayRef.current,
    powers: role ? homePowers(role) : { setUp: false, decide: false },
    forget: () => {
      forgetHomeOnPhone(held.box, { device, app });
      boxes.refresh();
    },
    notify,
  };
  return (
    <HomeBoxHereContext.Provider value={value}>
      {/* The phone's Home widget follows the favourites of the Home box open now; never the demo's made-up one. */}
      {device.demo ? null : (
        <HomeWidgetBridge box={held.box} connection={held.connection} name={name} locale={rawLocale} />
      )}
      <QueryClientProvider client={held.queryClient}>
        {device.demo ? null : <HomeAppChannel here={value} />}
        {children}
        <HomeMoveAiDoneHere here={value} />
        {/* Home's review of a control it held (Home API 2.46), on whichever Home page it was tapped. */}
        <HomeHeldReviewHere here={value} />
        {/* This phone's battery reports, only while its own sharing holds and the app is in front. */}
        {device.demo ? null : <HomeAppSensorsHere here={value} />}
      </QueryClientProvider>
    </HomeBoxHereContext.Provider>
  );
}
