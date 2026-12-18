/**
 * The web's way to Manage your boxes' own sessions to the person's homes (the shared `useManageHomeReach` holds them
 * while the page shows): straight at each home's own address through its own Link, since a browser never reaches a home
 * network, with this browser's own key for Home.
 */
import { homeBoxEntries, homeV2Lang } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  type HomeConnection,
  homeRouteOpener,
  type OwnHomeBox,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import type { HeldHomeSession } from '@whombat/client/managed/react';
import { holdWarmWebHomeConnection } from '../features/homeBoxApp/warmPool';
import { webHubBasics } from '../features/homeBoxApp/webHub';
import { currentLocale } from '../i18n/provider';
import { webOpenRelays } from './openRelays';

export type { HomeReach } from '@whombat/client/managed/react';

/** The person's own sealed session to a home this browser keeps. */
export function webHomeConnection(home: OwnHomeBox): HomeConnection {
  const basics = webHubBasics();
  const openRelays = basics.openRelays ?? webOpenRelays();
  return createHomeConnection({
    box: home.box as PeerIdString,
    reach: () => homeBoxEntries({ own: [home], app: 'web' })[0]?.reach ?? [],
    openRoute: homeRouteOpener({ ownLink: { openRelays } }),
    openRelays,
    identity: () => basics.identity.get(),
    appKind: 'browser',
    appVersion: basics.appVersion,
    lang: () => homeV2Lang(currentLocale()),
    keepaliveMs: 45_000,
  });
}

/**
 * Manage holds a session to each home and keeps it warm briefly on unmount so navigating straight from Manage into a
 * Home box adopts the already-open sealed session in 0 ms.
 */
export function holdWebHome(home: OwnHomeBox): HeldHomeSession {
  return holdWarmWebHomeConnection(home.box, () => webHomeConnection(home));
}
