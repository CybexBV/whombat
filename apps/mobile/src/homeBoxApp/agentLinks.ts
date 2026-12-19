/**
 * The assistant each person picked for each home, on this phone (`@whombat/client/home-box-app` `agentLink`,
 * docs/decisions/product-apps.md). The Home app never holds a session with a Whombat: it finds the person's Whombats
 * only in the signed passkey list it keeps, shows each as not connected here, and hands Ask and connecting to the
 * website (`homeWebHandoff`, the home's `agent` page). What it keeps is the person's word on this phone (skipped or
 * off), so the app doesn't offer what they put off or turned off. Ids and names only, in a small file of its own.
 */
import {
  createHomeAgentLinkStore,
  type HomeAgentLinkStore,
  memoryHomeAgentLinkStore,
} from '@whombat/client/home-box-app';
import type { HomeAgentLinkProps } from '@whombat/client/home-box-app/react';
import { documentTextFile } from '../managed/expoStores';
import { preloadedStorage } from '../managed/stores';
import type { HomeDevice } from './device';

let store: HomeAgentLinkStore | null = null;

/** This phone's choices, read from their file the first time they are asked for. */
export function phoneHomeAgentLinks(): HomeAgentLinkStore {
  if (store) return store;
  try {
    const storage = preloadedStorage(documentTextFile('whombat-home-agent-links.json'));
    store = createHomeAgentLinkStore(storage);
  } catch {
    store = memoryHomeAgentLinkStore();
  }
  return store;
}

const NO_SOURCES: readonly never[] = [];

/**
 * What `useHomeAgentLink` reads on the phone: no Whombat sessions (so nothing is read or opened), the passkey list's
 * Whombats as `closed`, the phone's own homes left out, and no `connect`: Connect opens the website instead.
 */
export function phoneHomeAgentInputs(
  device: Pick<HomeDevice, 'own' | 'passkeys'>,
): Pick<HomeAgentLinkProps, 'store' | 'sources' | 'subscribe' | 'known' | 'passkey' | 'homes'> {
  return {
    store: phoneHomeAgentLinks(),
    sources: () => NO_SOURCES,
    subscribe: (listener) => device.own.subscribe(listener),
    known: () => true,
    passkey: () => device.passkeys?.list.get() ?? null,
    homes: () => device.own.list().map((b) => b.box),
  };
}
