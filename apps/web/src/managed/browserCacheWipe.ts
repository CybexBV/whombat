/**
 * Cryptographic wipe, IndexedDB key/store primitives, and cross-tab BroadcastChannel coordination for the
 * encrypted browser cache.
 *
 * Kept free of `@whombat/client/query`, `@whombat/client/session`, and `@tanstack/react-query` so hosted
 * boot, `keys.ts`, and Whombat Home can call `wipeAllBrowserCache`, `watchBrowserCacheWipe`, and
 * `clearBoxBrowserCache` without pulling Work's query appliers or Home's snapshot serializer.
 */

import { wipeAllWebHomeStartSnapshots } from '../features/homeBoxApp/startCacheWipe';
import { forgetAllWhombatIdentities } from './identityStorage';
import { forgetPlaces } from './placeStorage';

export const KEY_DB = 'whombat-cache-keys';
export const KEY_STORE = 'keys';
export const KEY_ID = 'aes-gcm-v1';

export const DATA_DB = 'whombat-cache-v1';
export const SNAPSHOT_STORE = 'snapshots';
export const BLOB_STORE = 'blobs';
export const TAB_SEND_PREFIX = 'whombat:pending-send:';

/** A wipe also reaches sends for boxes that aren't open in this tab right now. */
export function clearTabSends(storageScope?: string): void {
  const prefix = storageScope ? `${TAB_SEND_PREFIX}${storageScope}:` : TAB_SEND_PREFIX;
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) sessionStorage.removeItem(key);
    }
  } catch {
    // Tab storage is unavailable.
  }
}

const WIPE_CHANNEL = 'whombat:browser-cache';

export type WipeMessage = (
  | { type: 'wipe_all' }
  | { type: 'clear_box'; storageScope: string }
  | { type: 'refused_read'; storageScope: string; endpoint: string }
) & { sender?: string };

/** Per-tab sender identifier so BroadcastChannel messages never echo back asynchronously into the same tab. */
const TAB_SENDER_ID =
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Stable per-Whombat storage namespace binding org, appliance identity, and this browser's key. */
export function browserStorageScope(orgId: string, appliancePeerId: string, devicePeerId: string): string {
  return [orgId, appliancePeerId, devicePeerId].map((p) => encodeURIComponent(p)).join('/');
}

function cryptoAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

/** Whether this environment supports encrypted IndexedDB browser caching. */
export function browserCacheAvailable(): boolean {
  return cryptoAvailable();
}

let cachedKeyPromise: Promise<CryptoKey | null> | null = null;
let activeWipeListener: BroadcastChannel | null = null;
/** Monotonic epochs incremented on any local or cross-tab wipe so in-flight writes/hydrations abort safely. */
let wipeAllEpoch = 0;
const clearBoxEpochs = new Map<string, number>();
/** Synchronous same-tab listeners invoked on `wipeAllBrowserCache()` so active savers stop immediately. */
const localWipeAllListeners = new Set<() => void>();
/** Listeners invoked whenever all decrypted in-memory state in this tab must be cleared. */
const clearAllMemoryListeners = new Set<() => void>();
/** Listeners invoked whenever one Whombat scope's in-memory state in this tab must be cleared. */
const clearBoxMemoryListeners = new Set<(storageScope: string) => void>();
// Only the endpoint name crosses tabs. Keep query arguments and answers private.
const refusalListeners = new Set<(scope: string, endpoint: string) => void>();
let refusalEndpointFilter: ((endpoint: string) => boolean) | null = null;
let pendingWipe: Promise<void> = Promise.resolve();

export function getWipeAllEpoch(): number {
  return wipeAllEpoch;
}

export function boxEpoch(storageScope: string): number {
  return clearBoxEpochs.get(storageScope) ?? 0;
}

export function clearAllBrowserCacheMemory(): void {
  for (const fn of [...clearAllMemoryListeners]) fn();
}

export function bumpBoxEpoch(storageScope: string): void {
  clearBoxEpochs.set(storageScope, boxEpoch(storageScope) + 1);
  for (const fn of [...clearBoxMemoryListeners]) fn(storageScope);
}

export function registerBrowserCacheMemoryHooks(hooks: {
  clearAll: () => void;
  clearBox: (storageScope: string) => void;
  isRefusalEndpoint: (endpoint: string) => boolean;
}): void {
  clearAllMemoryListeners.add(hooks.clearAll);
  clearBoxMemoryListeners.add(hooks.clearBox);
  refusalEndpointFilter = hooks.isRefusalEndpoint;
}

export function addLocalWipeAllListener(fn: () => void): () => void {
  localWipeAllListeners.add(fn);
  return () => localWipeAllListeners.delete(fn);
}

export function addRefusalListener(fn: (scope: string, endpoint: string) => void): () => void {
  refusalListeners.add(fn);
  return () => refusalListeners.delete(fn);
}

export function queueBrowserCacheWipe(task: () => Promise<void>): void {
  pendingWipe = pendingWipe.then(task);
}

export function ensureKeyInvalidationListener(): void {
  if (activeWipeListener || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(WIPE_CHANNEL);
    ch.onmessage = (ev: MessageEvent<WipeMessage>) => {
      if (!ev.data || ev.data.sender === TAB_SENDER_ID) return;
      if (ev.data.type === 'wipe_all') {
        wipeAllEpoch += 1;
        cachedKeyPromise = null;
        clearTabSends();
        forgetPlaces();
        clearAllBrowserCacheMemory();
      } else if (ev.data.type === 'clear_box' && typeof ev.data.storageScope === 'string') {
        clearTabSends(ev.data.storageScope);
        forgetPlaces(ev.data.storageScope);
        bumpBoxEpoch(ev.data.storageScope);
      } else if (
        ev.data.type === 'refused_read' &&
        typeof ev.data.storageScope === 'string' &&
        (!refusalEndpointFilter || refusalEndpointFilter(ev.data.endpoint))
      ) {
        bumpBoxEpoch(ev.data.storageScope);
        for (const listener of refusalListeners) listener(ev.data.storageScope, ev.data.endpoint);
      }
    };
    activeWipeListener = ch;
  } catch {
    // Environments without BroadcastChannel still wipe on the active tab.
  }
}

export function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEY_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEY_STORE)) req.result.createObjectStore(KEY_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function openDataDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DATA_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) db.createObjectStore(SNAPSHOT_STORE);
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        const blobs = db.createObjectStore(BLOB_STORE);
        blobs.createIndex('by_scope', 'scope', { unique: false });
        blobs.createIndex('by_saved', 'savedAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function runTx<T>(
  openDb: () => Promise<IDBDatabase>,
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        let req: IDBRequest<T>;
        try {
          req = fn(tx.objectStore(storeName));
        } catch (err) {
          db.close();
          reject(err);
          return;
        }
        tx.oncomplete = () => {
          db.close();
          resolve(req.result);
        };
        tx.onabort = tx.onerror = () => {
          db.close();
          reject(tx.error ?? new Error('IndexedDB transaction failed'));
        };
      }),
  );
}

/** Load or generate the non-extractable AES-GCM-256 key used to seal all browser cache records. */
export async function getOrCreateCacheKey(
  createIfMissing: boolean,
  expectedWipeEpoch?: number,
): Promise<CryptoKey | null> {
  if (!cryptoAvailable()) return null;
  ensureKeyInvalidationListener();
  const startWipe = expectedWipeEpoch ?? wipeAllEpoch;
  if (wipeAllEpoch !== startWipe) return null;
  if (cachedKeyPromise) {
    const existing = await cachedKeyPromise;
    if (wipeAllEpoch !== startWipe) return null;
    if (existing || !createIfMissing) return existing;
    cachedKeyPromise = null;
  }
  const load = (async (): Promise<CryptoKey | null> => {
    try {
      const existing = await runTx<CryptoKey | undefined>(openKeyDb, KEY_STORE, 'readonly', (s) =>
        s.get(KEY_ID),
      );
      if (wipeAllEpoch !== startWipe) return null;
      if (existing) return existing;
      if (!createIfMissing) return null;
      const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      if (wipeAllEpoch !== startWipe) return null;
      // Race-safe write: if another tab generated a key concurrently, adopt the stored key.
      const winner = await runTx<CryptoKey | undefined>(openKeyDb, KEY_STORE, 'readwrite', (s) => {
        const req = s.get(KEY_ID);
        req.onsuccess = () => {
          if (!req.result && wipeAllEpoch === startWipe) s.put(generated, KEY_ID);
        };
        return req;
      });
      if (wipeAllEpoch !== startWipe) return null;
      return winner ?? generated;
    } catch {
      return null;
    }
  })();
  cachedKeyPromise = load;
  const key = await load;
  if (!key || wipeAllEpoch !== startWipe) {
    if (cachedKeyPromise === load) cachedKeyPromise = null;
    return null;
  }
  return key;
}

/**
 * Start loading the non-extractable AES-GCM cache key in the background so `hydrateBrowserSnapshot`
 * does not wait for a separate IndexedDB open after the endpoint key resolves. Never creates a key.
 */
export function warmBrowserCacheKey(): void {
  void getOrCreateCacheKey(false);
}

export function broadcastWipe(msg: WipeMessage): void {
  try {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(WIPE_CHANNEL);
    ch.postMessage({ ...msg, sender: TAB_SENDER_ID } satisfies WipeMessage);
    ch.close();
  } catch {
    // Local deletion still completed even if BroadcastChannel is unavailable.
  }
}

/**
 * Listen for cache wipes triggered by another tab (sign-out, Forget, revocation, or permission change).
 * Ignores messages sent by this same tab so local clears never echo back asynchronously.
 * Returns an unsubscribe cleanup function.
 */
export function watchBrowserCacheWipe(
  onWipe: (msg: { type: 'wipe_all' } | { type: 'clear_box'; storageScope: string }) => void,
): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const ch = new BroadcastChannel(WIPE_CHANNEL);
    ch.onmessage = (ev: MessageEvent<WipeMessage>) => {
      if (!ev.data || ev.data.sender === TAB_SENDER_ID) return;
      if (ev.data.type === 'wipe_all') {
        wipeAllEpoch += 1;
        cachedKeyPromise = null;
        clearTabSends();
        forgetPlaces();
        clearAllBrowserCacheMemory();
        onWipe({ type: 'wipe_all' });
      } else if (ev.data.type === 'clear_box' && typeof ev.data.storageScope === 'string') {
        clearTabSends(ev.data.storageScope);
        forgetPlaces(ev.data.storageScope);
        bumpBoxEpoch(ev.data.storageScope);
        onWipe({ type: 'clear_box', storageScope: ev.data.storageScope });
      }
    };
    return () => ch.close();
  } catch {
    return () => {};
  }
}

/**
 * Cryptographically wipe the entire browser cache across all Whombats: deletes the non-extractable
 * AES-GCM key, clears every IndexedDB store, stops same-tab savers immediately, and notifies other tabs.
 * Used on sign-out and Forget.
 */
export async function wipeAllBrowserCache(): Promise<void> {
  wipeAllEpoch += 1;
  cachedKeyPromise = null;
  clearTabSends();
  forgetAllWhombatIdentities();
  forgetPlaces();
  clearAllBrowserCacheMemory();
  for (const fn of [...localWipeAllListeners]) {
    try {
      fn();
    } catch {
      // Never let a listener prevent the cryptographic wipe.
    }
  }
  broadcastWipe({ type: 'wipe_all' });
  void wipeAllWebHomeStartSnapshots();
  if (typeof indexedDB === 'undefined') return;
  const run = Promise.allSettled([
    runTx(openKeyDb, KEY_STORE, 'readwrite', (s) => s.delete(KEY_ID)),
    openDataDb().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction([SNAPSHOT_STORE, BLOB_STORE], 'readwrite');
          tx.objectStore(SNAPSHOT_STORE).clear();
          tx.objectStore(BLOB_STORE).clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('clear failed'));
          };
        }),
    ),
  ]).then(() => {});
  pendingWipe = pendingWipe.then(() => run);
  await run;
}

/** Delete persisted snapshot and image blob entries for one scope locally without wiping other healthy tabs. */
export async function deleteLocalBoxBrowserCache(storageScope: string): Promise<void> {
  for (const fn of [...clearBoxMemoryListeners]) fn(storageScope);
  if (typeof indexedDB === 'undefined') return;
  const run = openDataDb()
    .then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction([SNAPSHOT_STORE, BLOB_STORE], 'readwrite');
          tx.objectStore(SNAPSHOT_STORE).delete(storageScope);
          const idx = tx.objectStore(BLOB_STORE).index('by_scope');
          const curReq = idx.openCursor(IDBKeyRange.only(storageScope));
          curReq.onsuccess = () => {
            const cursor = curReq.result;
            if (!cursor) return;
            cursor.delete();
            cursor.continue();
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('clear box failed'));
          };
        }),
    )
    .catch(() => {});
  pendingWipe = pendingWipe.then(() => run);
  await run;
}

/**
 * Delete all persisted snapshot and image blob entries for one Whombat storage scope and notify other tabs.
 * Used on per-box revocation, permission change, account mismatch, or Forget.
 */
export async function clearBoxBrowserCache(storageScope: string): Promise<void> {
  clearTabSends(storageScope);
  forgetPlaces(storageScope);
  bumpBoxEpoch(storageScope);
  broadcastWipe({ type: 'clear_box', storageScope });
  await deleteLocalBoxBrowserCache(storageScope);
}

/** Wait for all in-flight asynchronous wipes started by this tab to finish (for deterministic tests). */
export function whenBrowserCacheWipesSettled(): Promise<void> {
  return pendingWipe;
}

/** Reset cached key promise and decrypted memory in tests that delete IndexedDB databases directly. */
export function resetBrowserCacheKeyForTests(): void {
  cachedKeyPromise = null;
  clearAllBrowserCacheMemory();
}
