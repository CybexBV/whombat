/**
 * What the Inbox's home check uses on a real phone (`homeIssues.ts`): your passkey and the signed list it opens, a
 * route to a home's own Link only (Whombat's relay by the home's PeerId, or its own address; no home network, no
 * ticketed relay, no tunnel through a Whombat), with no web origin on its sockets, the phone's own cipher for the
 * sealed channel, the hosted app's address for the web fallback, and the person's choice in a file of its own. Nothing
 * here is Whombat Home's: no Home key, no Home session, no Home list.
 */
import type { HomeRouteOpener } from '@whombat/client/home-box/v2';
import { homeRouteOpener } from '@whombat/client/home-box-app';
import type { PasskeyPlatform, PersonalPasskeyListStore } from '@whombat/client/managed';
import type { InitiatorOptions, WebSocketLike } from '@whombat/secure-channel';
import { UI_ORIGINS } from '../managed/config';
import { nativeSocket, openRelayBook } from '../managed/env';
import { documentTextFile } from '../managed/expoStores';
import { checkedNativeCrypto } from '../managed/nativeCrypto';
import { openSignInPage } from '../managed/openSignInPage';
import { PASSKEYS, PERSONAL_LIST } from '../managed/passkeyEnv';
import { preloadedStorage } from '../managed/stores';
import { type HomeInboxChoice, homeInboxChoice } from './homeIssues';

export interface HomeInboxEnv {
  passkeys: Pick<PasskeyPlatform, 'get'> | null;
  list: Pick<PersonalPasskeyListStore, 'get' | 'unlinked'>;
  openRoute: HomeRouteOpener;
  crypto?: InitiatorOptions['crypto'];
  choice: HomeInboxChoice;
  /** The hosted app, where an older home shows on the web. */
  uiOrigin: string | null;
  /** Opens a web page in the in-app browser. */
  openWeb(url: string): void;
}

let storage: ReturnType<typeof preloadedStorage> | null = null;
let made: HomeInboxEnv | null = null;

export function homeInboxEnv(): HomeInboxEnv {
  if (made) return made;
  const crypto = checkedNativeCrypto();
  made = {
    passkeys: PASSKEYS,
    list: PERSONAL_LIST,
    openRoute: homeRouteOpener({
      ownLink: {
        ownAddressSocket: (url) => nativeSocket(url) as unknown as WebSocketLike,
        relaySocket: nativeSocket,
        openRelays: openRelayBook(),
      },
    }),
    ...(crypto ? { crypto } : {}),
    choice: homeInboxChoice(() => {
      storage ??= preloadedStorage(documentTextFile('whombat-home-inbox.json'));
      return storage;
    }),
    uiOrigin: UI_ORIGINS[0] ?? null,
    openWeb: (url) => void openSignInPage(url).catch(() => {}),
  };
  return made;
}
