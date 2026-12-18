/**
 * The Home boxes of a sign-in with your passkey at the account, in the Whombat Home app (docs/decisions/home.md, “Your
 * passkey on a Home box”; docs/decisions/product-apps.md): the touch that names this phone's key lets it in at the
 * list's Home boxes, with this phone's own key for Home. In the Home app the touch names that same Home key, so the
 * proof is the Home key's own. A Home box that lets it in goes into the phone's own Home list, the one the Home screens
 * read, so it shows at once. The Whombat app opens no home.
 */
import { homeV2Lang } from '@whombat/client/home-box/v2';
import { homePersonalSignIn, homeRouteOpener } from '@whombat/client/home-box-app';
import type { PersonalHomeSignIn } from '@whombat/client/managed';
import type { Identity } from '@whombat/secure-channel';
import type { HomeDevice } from './device';

/**
 * The sign-in's Home part from this phone's Home stores: its own list once read (so the Home boxes it is on already
 * count as such), its key for Home, and the ways a Home box answers at its own address.
 */
export async function phoneHomeSignIn(
  device: Pick<
    HomeDevice,
    'own' | 'identity' | 'appVersion' | 'phoneName' | 'webSocket' | 'relaySocket' | 'openRelays' | 'crypto'
  >,
  /** The key the touch names: the Home app's own Home key. */
  endpointKey: Pick<Identity, 'peerId' | 'privateKey'>,
  locale: string,
): Promise<PersonalHomeSignIn> {
  // The secure store's list is read once at the start; a sign-in waits for it rather than take an empty list.
  const ready = (device.own as { ready?: Promise<void> }).ready;
  await ready?.catch(() => {});
  return homePersonalSignIn({
    own: device.own,
    identity: device.identity,
    endpointKey,
    openRoute: homeRouteOpener({
      ...(device.webSocket && { webSocket: device.webSocket }),
      ...((device.relaySocket || device.openRelays) && {
        ownLink: {
          ...(device.relaySocket && { relaySocket: device.relaySocket }),
          ...(device.openRelays && { openRelays: device.openRelays }),
        },
      }),
      lang: () => locale,
    }),
    ...(device.openRelays && { openRelays: device.openRelays }),
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: () => homeV2Lang(locale),
    device: () => device.phoneName(locale),
    ...(device.crypto && { crypto: device.crypto }),
  });
}
