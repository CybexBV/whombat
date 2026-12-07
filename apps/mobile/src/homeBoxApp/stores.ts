/**
 * Where the phone keeps what is its own for Whombat Home (docs/decisions/home.md): its own key for Home, made once and
 * never a key a Whombat knows, and the Home boxes it joined itself. Both live in the phone's secure store (Keystore or
 * Keychain, this device only), each under a name of its own beside the phone's Whombat key. The list is read once and
 * kept in memory after that, so the screens read it at once; each change is written back.
 */

import type { OwnHomeBox } from '@whombat/client/home-box/v2';
import {
  type HomeIdentityStore,
  type OwnHomeBoxStore,
  readOwnHomeBoxes,
  withOwnHomeBox,
  writeOwnHomeBoxes,
} from '@whombat/client/home-box-app';
import {
  deserializeIdentity,
  generateIdentity,
  type Identity,
  serializeIdentity,
} from '@whombat/secure-channel';
import type { SecretStore } from '../managed/keys';

const HOME_KEY = 'whombat.home-key.v1';
const HOME_BOXES = 'whombat.home-boxes.v1';

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The phone's key for Home: read from the store, or made and kept the first time it is asked for. */
export function secretHomeIdentityStore(store: SecretStore): HomeIdentityStore {
  let made: Promise<Identity> | null = null;
  const load = async () => {
    const saved = await store.get(HOME_KEY);
    if (saved) return deserializeIdentity(fromBase64(saved));
    const identity = await generateIdentity();
    await store.set(HOME_KEY, toBase64(serializeIdentity(identity)));
    return identity;
  };
  return {
    get() {
      // A failed read is tried again at the next ask (the phone was locked, say).
      made ??= load().catch((error: unknown) => {
        made = null;
        throw error;
      });
      return made;
    },
  };
}

/** A key for Home that lives as long as the app: the demo world's, and the tests'. */
export function memoryHomeIdentityStore(): HomeIdentityStore {
  let made: Promise<Identity> | null = null;
  return {
    get() {
      made ??= generateIdentity();
      return made;
    },
  };
}

/**
 * The Home boxes this phone joined, over the secure store. Empty until the first read answers; the screens hear it
 * then. A list that can't be read is dropped rather than trusted.
 */
export function secretOwnHomeBoxStore(store: SecretStore): OwnHomeBoxStore & { ready: Promise<void> } {
  let list: OwnHomeBox[] = [];
  let changedBeforeRead = false;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const save = () => {
    let text: string;
    try {
      text = JSON.stringify(writeOwnHomeBoxes(list));
    } catch {
      // A Home box the contract doesn't take stays in memory only; the next good list is written whole.
      return;
    }
    void store.set(HOME_BOXES, text).catch(() => {});
  };
  const ready = store.get(HOME_BOXES).then(
    (text) => {
      if (changedBeforeRead || !text) return;
      try {
        list = readOwnHomeBoxes(JSON.parse(text));
      } catch {
        list = [];
      }
      changed();
    },
    () => {},
  );
  return {
    ready,
    list: () => list,
    put(box) {
      changedBeforeRead = true;
      list = withOwnHomeBox(list, box);
      save();
      changed();
    },
    remove(box) {
      const next = list.filter((b) => b.box !== box);
      if (next.length === list.length) return;
      changedBeforeRead = true;
      list = next;
      save();
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
