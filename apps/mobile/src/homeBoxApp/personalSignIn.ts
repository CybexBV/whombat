/**
 * The Home boxes of a sign-in with your passkey at the account, on the phone (docs/decisions/home.md, “Your passkey on a
 * Home box”): the touch that lets this phone in at the Whombats of the person's list lets it in at the list's Home boxes
 * too, with this phone's own key for Home and the proof of its Whombat key, which the touch names. A Home box that lets it
 * in goes into the phone's own Home list, the one the Home screens read, so it shows at once.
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
  device: HomeDevice,
  /** This phone's Whombat key: the one the touch names. */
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
      whombat: () => null,
      ...(device.webSocket && { webSocket: device.webSocket }),
      lang: () => locale,
    }),
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: () => homeV2Lang(locale),
    device: () => device.phoneName(locale),
    ...(device.crypto && { crypto: device.crypto }),
  });
}
