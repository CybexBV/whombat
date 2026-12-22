/** Home keeps its local choices here. A selection can open a one-use Whombat session on an explicit tap. */

import {
  createHomeAgentLinkStore,
  type HomeAgentLinkStore,
  homeAgentLinkDirectory,
  memoryHomeAgentLinkStore,
} from '@whombat/client/home-box-app';
import type { HomeAgentLinkProps } from '@whombat/client/home-box-app/react';
import type { ControlApi } from '@whombat/client/managed';
import { createContext } from 'react';
import { documentTextFile } from '../managed/expoStores';
import { preloadedStorage } from '../managed/stores';
import type { HomeDevice } from './device';

export const PhoneAssistantConnect = createContext<HomeAgentLinkProps['connectForPick']>(undefined);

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

/** Discovery uses the account and passkey lists alone, without opening sessions. */
export function phoneHomeAgentInputs(
  device: Pick<HomeDevice, 'own' | 'passkeys'>,
  control?: Pick<ControlApi, 'linkAccount'> | null,
): Pick<HomeAgentLinkProps, 'directory' | 'store' | 'sources' | 'subscribe' | 'known' | 'passkey' | 'homes'> {
  const link = control?.linkAccount?.bind(control);
  return {
    ...(link && { directory: async () => homeAgentLinkDirectory((await link()).boxes) }),
    store: phoneHomeAgentLinks(),
    sources: () => NO_SOURCES,
    subscribe: (listener) => device.own.subscribe(listener),
    known: () => true,
    passkey: () => device.passkeys?.list.get() ?? null,
    homes: () => device.own.list().map((b) => b.box),
  };
}
