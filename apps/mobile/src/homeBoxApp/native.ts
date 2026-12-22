/**
 * This phone's part of Whombat Home on a real phone (docs/decisions/home.md): its key for Home and its own list of Home
 * boxes in the secure store, what it calls itself, React Native's WebSocket for the home network (with no web origin,
 * as every socket of the app), its passkeys and the list your passkey opens, and the phone's own AEAD for the sealed
 * session when it checked out. One for the app's life.
 */
import type { WebSocketLike } from '@whombat/secure-channel';
import Constants from 'expo-constants';
import { deviceLocale } from '../i18n/locale';
import { nativeSocket, openRelayBook, phoneLabel } from '../managed/env';
import { checkedNativeCrypto } from '../managed/nativeCrypto';
import { PASSKEYS, PERSONAL_LIST } from '../managed/passkeyEnv';
import { secureStore } from '../managed/secureStore';
import type { HomeDevice } from './device';
import { type HomePhonePush, secretHomePhonePushStore } from './notify';
import { prefetchHomeStartSnapshot } from './startCache';
import { secretHomeIdentityStore, secretOwnHomeBoxStore } from './stores';

let made: HomeDevice | null = null;
let prewarmed = false;

export function nativeHomeDevice(): HomeDevice {
  if (made) return made;
  const crypto = checkedNativeCrypto();
  made = {
    own: secretOwnHomeBoxStore(secureStore),
    identity: secretHomeIdentityStore(secureStore),
    appVersion: Constants.expoConfig?.version ?? '0.0.0',
    // Named in the app's language; the phone's own when the caller has none.
    phoneName: (locale) => phoneLabel(locale ?? deviceLocale()),
    webSocket: (url) => nativeSocket(url) as unknown as WebSocketLike,
    relaySocket: nativeSocket,
    openRelays: openRelayBook(),
    ...(crypto ? { crypto } : {}),
    passkeys: PASSKEYS ? { platform: PASSKEYS, list: PERSONAL_LIST } : null,
    push: nativeHomePush(),
    demo: null,
  };
  return made;
}

/**
 * Eagerly warms the phone's Home identity key, known Home box list, and encrypted start-page snapshots at app startup
 * so navigating to a Home box never blocks on Keychain reads or disk I/O.
 */
export function prewarmHomeDevice(): void {
  if (prewarmed) return;
  prewarmed = true;
  try {
    const dev = nativeHomeDevice();
    void dev.identity.get().catch(() => {});
    for (const box of dev.own.list()) {
      prefetchHomeStartSnapshot(box.box);
    }
  } catch {
    // Best-effort startup prewarm only.
  }
}

/** Whombat's own push token and permission code, for messages from a Home box. */
function nativeHomePush(): HomePhonePush {
  const { expoNativePush, onPushTokenChanged, readPushFacts } =
    require('../managed/nativePush') as typeof import('../managed/nativePush');
  const { pushStart } = require('../push/autoOn') as typeof import('../push/autoOn');
  const { phoneNotifications } =
    require('../push/phoneNotifications') as typeof import('../push/phoneNotifications');
  const { pushPrompt } = require('../push/promptStore') as typeof import('../push/promptStore');
  const { Linking } = require('react-native') as typeof import('react-native');
  return {
    native: expoNativePush,
    start: async () => pushStart(await readPushFacts(await pushPrompt.notNowKept())),
    onToken: onPushTokenChanged,
    onArrived: (listener) => phoneNotifications.onPush((push) => listener(push.ref)),
    openSettings: () => void Linking.openSettings(),
    store: secretHomePhonePushStore(secureStore),
  };
}
