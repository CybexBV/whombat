/**
 * The assistant each person picked for each home, in this browser (`@whombat/client/home-box-app` `agentLink`,
 * docs/decisions/product-apps.md): kept in the page's storage beside this browser's Home list, ids and names only.
 * Connecting a Whombat from a Home page is `agentConnect.ts`.
 */
import {
  createHomeAgentLinkStore,
  type HomeAgentLinkStore,
  memoryHomeAgentLinkStore,
} from '@whombat/client/home-box-app';

const AGENT_LINKS_KEY = 'whombat:home-agent-links';

let store: HomeAgentLinkStore | null = null;

/** The choices of this browser, one store per page, told when another tab changes them. */
export function webHomeAgentLinks(): HomeAgentLinkStore {
  if (store) return store;
  let storage: Storage | null = null;
  try {
    storage = typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    storage = null;
  }
  if (!storage) {
    store = memoryHomeAgentLinkStore();
    return store;
  }
  store = createHomeAgentLinkStore(storage, (changed) => {
    if (typeof window === 'undefined') return () => {};
    const onStorage = (e: StorageEvent) => {
      if (e.key === AGENT_LINKS_KEY || e.key === null) changed();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  });
  return store;
}
