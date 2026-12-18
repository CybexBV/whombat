/**
 * The Home boxes service in the web app (docs/decisions/home.md): each Home box works independently through its own
 * Whombat Link address, kept in this browser's own key and list.
 */
import { homeV2Lang } from '@whombat/client/home-box/v2';
import { homePersonalSignIn, homeRouteOpener } from '@whombat/client/home-box-app';
import type { PersonalHomeSignIn } from '@whombat/client/managed';
import type { Identity } from '@whombat/secure-channel';
import { currentLocale } from '../../i18n/provider';
import { browserLabel } from '../../managed/keys';
import { webOpenRelays } from '../../managed/openRelays';
import { syncHomePushCodes } from './homeNotify';
import { createHomeBoxHub, type HomeBoxHub, type HomeBoxHubOptions } from './hub';
import { webHomeIdentity, webOwnHomeBoxes } from './stores';

let homesTold = false;

/** What every web app's hub shares: this browser's key and list, its name, the app's version and language. */
export function webHubBasics(): Pick<
  HomeBoxHubOptions,
  'identity' | 'own' | 'appVersion' | 'deviceName' | 'lang' | 'openRelays'
> {
  // A new worker may take over after this page opens, including the first time someone enables push.
  if (!homesTold) {
    homesTold = true;
    syncHomePushCodes();
    navigator.serviceWorker?.addEventListener?.('controllerchange', () => syncHomePushCodes());
  }
  return {
    identity: webHomeIdentity(),
    own: webOwnHomeBoxes(),
    appVersion: import.meta.env.VITE_WHOMBAT_VERSION || '0.0.0',
    deviceName: () => browserLabel(),
    lang: currentLocale,
    openRelays: webOpenRelays(),
  };
}

/**
 * The Home boxes of a passkey sign-in at the account (docs/decisions/home.md, “Your passkey on a Home box”): this
 * browser's own Home list and key, and each Home box reached straight at its own address (a browser never reaches the
 * home network). One that lets the browser in joins its own list, which the name's menu reads.
 */
export function webHomePersonalSignIn(
  endpointKey: Pick<Identity, 'peerId' | 'privateKey'>,
): PersonalHomeSignIn {
  const basics = webHubBasics();
  const openRelays = basics.openRelays ?? webOpenRelays();
  return homePersonalSignIn({
    own: basics.own ?? webOwnHomeBoxes(),
    identity: basics.identity,
    endpointKey,
    openRoute: homeRouteOpener({ ownLink: { openRelays } }),
    openRelays,
    appKind: 'browser',
    appVersion: basics.appVersion,
    lang: () => homeV2Lang(currentLocale()),
    device: () => browserLabel(),
  });
}

/** The hub on a page holding one Whombat: reads this browser's own Home boxes directly. */
export function singleWhombatHomeBoxHub(): HomeBoxHub {
  return createHomeBoxHub({
    ...webHubBasics(),
    open: () => {},
    openWhombat: () => {},
  });
}
