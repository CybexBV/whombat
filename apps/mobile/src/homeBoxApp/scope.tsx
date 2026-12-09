/**
 * A Home box's pages on the phone (docs/decisions/home.md): everything under `HomeBoxScope` talks to that one Home box
 * in the person's own sealed session, never through a Whombat's `homeBox.call`. Today's Home screens read the session
 * through the same `HomeBoxApi` they always had (`homeSessionApi`); People reads Home API 2's calls (`homeAppApi`). The
 * session tries the home network first, then each of the person's Whombats whose link is up. What the person may do
 * here follows their role on the Home box, never their role on a Whombat. The pages keep their own query cache.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { type HomeBoxEntry, homeV2Lang, whombatHomeApi } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  type HomeConnection,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeRouteOpener,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { HomeDevice } from './device';
import { useHomeDevice } from './device';
import { type HomeBoxes, useHomeBoxes } from './entries';
import { type HeldHomeBox, holdHomeBox } from './held';
import { type HomeBoxHere, HomeBoxHereContext, type HomeRole } from './here';

/**
 * The person's connection to one Home box: the demo's made-up one, or a sealed session over the ways its entry lists
 * (read at each try), with this phone's own key for Home.
 */
export function connectHomeBox(
  box: string,
  device: HomeDevice,
  latest: { current: { entry: HomeBoxEntry | null; boxes: HomeBoxes; locale: string } },
): HomeConnection {
  if (device.demo && device.demo.app.box === box) return device.demo.app.connection;
  return createHomeConnection({
    box,
    reach: () => latest.current.entry?.reach ?? [],
    openRoute: homeRouteOpener({
      whombat: (whombat) => latest.current.boxes.sessionOf(whombat),
      ...(device.webSocket && { webSocket: device.webSocket }),
      lang: () => latest.current.locale,
    }),
    identity: () => device.identity.get(),
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: () => homeV2Lang(latest.current.locale),
    ...(device.crypto && { crypto: device.crypto }),
  });
}

/** The Home box's pages: its session, its cache and what the person may do there. */
export function HomeBoxScope({ box, children }: { box: string; children: ReactNode }) {
  const device = useHomeDevice();
  const boxes = useHomeBoxes();
  const { rawLocale } = useI18n();
  const entry = boxes.entries.find((e) => e.box === box) ?? null;
  const latest = useRef({ entry, boxes, locale: rawLocale });
  latest.current = { entry, boxes, locale: rawLocale };

  const [held, setHeld] = useState<HeldHomeBox | null>(null);
  useEffect(() => {
    if (!device) return;
    const h = holdHomeBox(box, () => connectHomeBox(box, device, latest));
    setHeld(h);
    return () => {
      h.release();
      setHeld((cur) => (cur === h ? null : cur));
    };
  }, [box, device]);

  if (!held || !device) return null;
  return (
    <Here held={held} entry={entry} boxes={boxes} device={device}>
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
  const linked = boxes.linkedOf(held.box);
  const latest = useRef({ entry, boxes, linked });
  latest.current = { entry, boxes, linked };

  // The list came after the first try found no way: try now rather than at the next turn.
  const ways = entry?.reach.length ?? 0;
  useEffect(() => {
    if (ways > 0 && held.connection.state().phase === 'closed') held.connection.retry();
  }, [ways, held]);

  const app = useMemo(() => homeAppApi(() => held.connection.session()), [held]);
  const api = useMemo(
    () =>
      homeSessionApi({
        app,
        status: () =>
          homeBoxStatus(
            latest.current.entry ?? { box: held.box, fingerprint: '', you: null, name: null },
            held.connection.state(),
            {
              openedAt: held.openedAt(),
              version: latest.current.linked?.state === 'linked' ? latest.current.linked.version : null,
            },
          ),
        // The Whombat that keeps the Home box's sealed backups: the first of the person's that has the job and answers.
        backups: () => {
          const { entry: e, boxes: b } = latest.current;
          for (const via of e?.via ?? []) {
            if (!via.jobs.includes('backups')) continue;
            const session = b.sessionOf(via.device);
            if (session) return { api: whombatHomeApi(session), box: held.box };
          }
          return null;
        },
      }),
    [app, held],
  );

  const name = entry
    ? homeBoxName(entry)
    : linked?.state === 'linked'
      ? linked.name
      : homeBoxName({ name: null, fingerprint: linked?.fingerprint ?? held.box });
  const role: HomeRole | null = state.phase === 'open' ? state.you.role : (entry?.you?.role ?? null);
  const view = homeConnectionView(
    state,
    { home: name, viaName: boxes.nameOf, hadOpen: held.hadOpen(), ways, app: 'phone' },
    rawLocale,
  );
  const own = device.own;
  const value: HomeBoxHere = {
    box: held.box,
    entry,
    linked,
    name,
    connection: held.connection,
    state,
    view,
    app,
    api,
    role,
    powers: role ? homePowers(role) : { setUp: false, decide: false },
    viaName: boxes.nameOf,
    forget: () => {
      own.remove(held.box);
      boxes.refresh();
    },
  };
  return (
    <HomeBoxHereContext.Provider value={value}>
      <QueryClientProvider client={held.queryClient}>{children}</QueryClientProvider>
    </HomeBoxHereContext.Provider>
  );
}
