/**
 * What this browser keeps for its Home boxes (docs/decisions/home.md): its own key for Home, made once and never one a
 * Whombat knows, kept non-extractable in IndexedDB beside the browser's Whombat key; and the Home boxes it joined
 * itself, in the page's storage (their keys and names only, nothing of the home).
 */
import {
  type HomeIdentityStore,
  memoryOwnHomeBoxStore,
  type OwnHomeBox,
  type OwnHomeBoxStore,
  readOwnHomeBoxes,
  withOwnHomeBox,
  withOwnHomeBoxName,
  writeOwnHomeBoxes,
} from '@whombat/client/home-box-app';
import { type EndpointKey, loadOrCreateEndpointKey } from '../../managed/keys';

/** The key's slot in the browser's key store: apart from the one it uses with its Whombats. */
export const HOME_KEY_SLOT = 'home';

/** Where the Home boxes this browser joined are listed. */
export const OWN_HOME_BOXES_KEY = 'whombat:home-boxes';

/**
 * Told on this page when one of its lists changed the stored one: the browser's `storage` event reaches only its other
 * tabs, and a sign-in at the account keeps a Home box in a list of its own that the name's menu must see at once.
 */
const SAME_PAGE_EVENT = 'whombat:home-boxes-changed';

/** This browser's own key for Home, made the first time it is asked for. */
export function webHomeIdentity(
  load: () => Promise<EndpointKey> = () => loadOrCreateEndpointKey({ slot: HOME_KEY_SLOT }),
): HomeIdentityStore {
  let made: Promise<EndpointKey> | null = null;
  return {
    get() {
      made ??= load().catch((error) => {
        // A failure isn't kept: the next ask tries again.
        made = null;
        throw error;
      });
      return made.then((key) => key.identity);
    },
  };
}

function readStorage(storage: Storage): OwnHomeBox[] {
  try {
    const raw = storage.getItem(OWN_HOME_BOXES_KEY);
    return raw ? readOwnHomeBoxes(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

/** The Home boxes this browser joined, as stored now (one read, nothing kept in step). */
export function readWebOwnHomeBoxes(storage: Storage | null = pageStorage()): OwnHomeBox[] {
  return storage ? readStorage(storage) : [];
}

const storeByStorage = new WeakMap<Storage, OwnHomeBoxStore>();

/** The Home boxes this browser joined, kept in `storage` and in step with its other tabs. */
export function webOwnHomeBoxes(storage: Storage | null = pageStorage()): OwnHomeBoxStore {
  if (!storage) return memoryOwnHomeBoxStore();
  const existing = storeByStorage.get(storage);
  if (existing) return existing;
  let lastRaw: string | null | undefined;
  let list: OwnHomeBox[] = [];
  const sync = (): OwnHomeBox[] => {
    let raw: string | null;
    try {
      raw = storage.getItem(OWN_HOME_BOXES_KEY);
    } catch {
      return list;
    }
    if (raw === lastRaw) return list;
    lastRaw = raw;
    list = readStorage(storage);
    return list;
  };
  sync();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const l of [...listeners]) l();
  };
  const self = {};
  const save = (next: OwnHomeBox[]) => {
    list = next;
    try {
      const serialized = JSON.stringify(writeOwnHomeBoxes(next));
      storage.setItem(OWN_HOME_BOXES_KEY, serialized);
      lastRaw = serialized;
    } catch {
      // A full or blocked storage keeps the list for this page only.
    }
    changed();
    if (typeof window !== 'undefined')
      window.dispatchEvent(new CustomEvent(SAME_PAGE_EVENT, { detail: { from: self, storage } }));
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key !== OWN_HOME_BOXES_KEY) return;
      lastRaw = undefined;
      sync();
      changed();
    });
    window.addEventListener(SAME_PAGE_EVENT, (event) => {
      const said = (event as CustomEvent<{ from: object; storage: Storage }>).detail;
      if (said.from === self || said.storage !== storage) return;
      lastRaw = undefined;
      sync();
      changed();
    });
  }
  const store: OwnHomeBoxStore = {
    list: () => sync(),
    put: (box) => save(withOwnHomeBox(sync(), box)),
    rename(box, name) {
      const cur = sync();
      const next = withOwnHomeBoxName(cur, box, name);
      if (next !== cur) save([...next]);
    },
    remove(box) {
      const cur = sync();
      if (!cur.some((b) => b.box === box)) return;
      save(cur.filter((b) => b.box !== box));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  storeByStorage.set(storage, store);
  return store;
}

function pageStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
