/**
 * This phone's presence-only keys, one per house it reports for. With one, a locked iPhone still tells the box Home or
 * Away, and nothing else: the box lets such a key send only that report, only on a direct connection.
 *
 * The phone's own key is readable only while the phone is unlocked. These are readable once the phone was unlocked
 * after it started (`AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`): never synced, never in a backup. A key is made and given to
 * the box over the phone's own session while it is unlocked, and deleted when the house isn't watched any more (sharing
 * off, the Whombat forgotten, signed out, set up again) or the box no longer has it.
 */
import { bytesToHex, hexToBytes } from '@whombat/core';
import {
  deserializeIdentity,
  generateIdentity,
  type Identity,
  serializeIdentity,
} from '@whombat/secure-channel';
import * as SecureStore from 'expo-secure-store';
import type { SecretStore } from '../managed/keys';
import type { PresenceReporterKeys } from './engine';

const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const PREFIX = 'whombat.presence-key.v1.';

const afterFirstUnlock: SecretStore = {
  get: (key) => SecureStore.getItemAsync(key, OPTIONS),
  set: (key, value) => SecureStore.setItemAsync(key, value, OPTIONS),
  remove: (key) => SecureStore.deleteItemAsync(key, OPTIONS),
};

export interface PresenceKeyStore extends PresenceReporterKeys {
  /** This house's key, made when there is none: its raw public key (hex) and peer id, or null when it can't be kept. */
  ensure(key: string): Promise<{ publicKey: string; peerId: string } | null>;
  /** This house's key, or null when there is none (or the keystore can't be read now). */
  read(key: string): Promise<Identity | null>;
}

/** A target's key as the keystore names it: only letters, digits, `.`, `-` and `_` are allowed there. */
function slot(key: string): string {
  return `${PREFIX}${bytesToHex(new TextEncoder().encode(key))}`;
}

export function createPresenceKeyStore(store: SecretStore = afterFirstUnlock): PresenceKeyStore {
  const read = async (key: string): Promise<Identity | null> => {
    const saved = await store.get(slot(key)).catch(() => null);
    if (!saved) return null;
    try {
      return deserializeIdentity(hexToBytes(saved));
    } catch {
      return null;
    }
  };
  return {
    read,
    async ensure(key) {
      try {
        let identity = await read(key);
        if (!identity) {
          identity = await generateIdentity();
          await store.set(slot(key), bytesToHex(serializeIdentity(identity)));
        }
        return { publicKey: bytesToHex(identity.publicKey), peerId: identity.peerId };
      } catch {
        return null;
      }
    },
    async remove(key) {
      await store.remove(slot(key)).catch(() => {});
    },
  };
}
