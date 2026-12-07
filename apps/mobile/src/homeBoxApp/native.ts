/**
 * This phone's part of Whombat Home on a real phone (docs/decisions/home.md): its key for Home and its own list of Home
 * boxes in the secure store, what it calls itself, React Native's WebSocket for the home network, and the phone's own
 * AEAD for the sealed session when it checked out. One for the app's life.
 */
import type { WebSocketLike } from '@whombat/secure-channel';
import Constants from 'expo-constants';
import { phoneLabel } from '../managed/env';
import { checkedNativeCrypto } from '../managed/nativeCrypto';
import { secureStore } from '../managed/secureStore';
import type { HomeDevice } from './device';
import { secretHomeIdentityStore, secretOwnHomeBoxStore } from './stores';

let made: HomeDevice | null = null;

export function nativeHomeDevice(): HomeDevice {
  if (made) return made;
  const crypto = checkedNativeCrypto();
  made = {
    own: secretOwnHomeBoxStore(secureStore),
    identity: secretHomeIdentityStore(secureStore),
    appVersion: Constants.expoConfig?.version ?? '0.0.0',
    phoneName: () => phoneLabel(),
    webSocket: (url) => new WebSocket(url) as unknown as WebSocketLike,
    ...(crypto ? { crypto } : {}),
    demo: null,
  };
  return made;
}
