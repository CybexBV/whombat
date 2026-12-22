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
  type HomeConnection,
  homeBoxName,
  homeBoxStatus,
  homeConnectionApi,
  homeConnectionView,
  homePowers,
  homeRouteOpener,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState } from '@whombat/client/home-box-app/react';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { PhonePlacesControl } from '../homePresence/PhonePlacesControl';
import { useI18n } from '../i18n';
import { HomeWidgetBridge } from '../live/HomeWidgetBridge';
import { HomeHeldReviewHere } from '../screens/homeBox/HeldReviewSheet';
import { HomeSafetyFrame } from '../screens/homeBox/HomeSafety';
import { HomeAppSensorsHere } from './appSensorsHere';
import type { HomeDevice } from './device';
import { useHomeDevice } from './device';
import { type HomeBoxes, useHomeBoxes } from './entries';
import { forgetHomeOnPhone } from './forget';
import { HomeAppChannel } from './HomeAppChannel';
import type { HomePlace } from './HomePlace';
import { type HeldHomeBox, holdHomeBox } from './held';
import { type HomeBoxHere, HomeBoxHereContext, type HomeRole } from './here';
import { HomeMoveAiDoneHere } from './moveAiDone';
import { currentHomeNetwork } from './network';
import { useHomePhoneNotify } from './notify';
import { noteHomeSeen } from './SwitchRows';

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

/** Only a real phone navigator supplies the component that remembers where the person was. */
export const HomePlaces = createContext<typeof HomePlace | null>(null);

/** The Home box's pages: its session, its cache and what the person may do there. */
export function HomeBoxScope({ box, children }: { box: string; children: ReactNode }) {
  const device = useHomeDevice();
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
  const Remember = useContext(HomePlaces);
  useEffect(() => {
    if (state.phase !== 'open') return;
    noteHomeSeen(held.box);
    return () => noteHomeSeen(held.box);
  }, [held.box, state.phase]);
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
      {Remember ? <Remember box={held.box} device={device} person={open?.you.person ?? null} /> : null}
      {/* The phone's Home widget follows the favourites of the Home box open now; never the demo's made-up one. */}
      {device.demo ? null : (
        <HomeWidgetBridge box={held.box} connection={held.connection} name={name} locale={rawLocale} />
      )}
      <QueryClientProvider client={held.queryClient}>
        {device.demo ? null : <HomeAppChannel here={value} />}
        <HomeSafetyFrame here={value}>{children}</HomeSafetyFrame>
        <HomeMoveAiDoneHere here={value} />
        {/* Home's review of a control it held (Home API 2.46), on whichever Home page it was tapped. */}
        <HomeHeldReviewHere here={value} />
        {/* This phone's battery reports, only while its own sharing holds and the app is in front. */}
        {device.demo ? null : <HomeAppSensorsHere here={value} />}
        {device.demo ? null : <PhonePlacesControl here={value} setup />}
      </QueryClientProvider>
    </HomeBoxHereContext.Provider>
  );
}
