/**
 * Zero-dependency cryptographic wipe and IndexedDB key/channel core for Whombat Home's encrypted start snapshot cache.
 *
 * Kept separate from `startCache.ts` so `managed/browserCacheWipe.ts` can wipe encrypted Home start snapshots on
 * sign-out or Forget even when the browser is offline and never loaded the Home app chunks.
 */

const KEY_DB = 'whombat-home-cache-keys';
const KEY_STORE = 'keys';
const KEY_ID = 'aes-gcm-v1';

export const HOME_CACHE_DATA_DB = 'whombat-home-cache-v1';
export const HOME_CACHE_SNAPSHOT_STORE = 'snapshots';
const WIPE_CHANNEL = 'whombat:home-start-cache';

type WipeEvent = ({ type: 'wipe_all' } | { type: 'clear_box'; box: string }) & { sender?: string };

const enc = new TextEncoder();
const TAB_ID =
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

let cachedKeyPromise: Promise<CryptoKey | null> | null = null;
let wipeAllEpoch = 0;
const clearBoxEpochs = new Map<string, number>();
const wipeListeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

export function homeStartCacheAvailable(): boolean {
  return typeof indexedDB !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

export function homeStartCacheWipeEpoch(): number {
  return wipeAllEpoch;
}

export function homeStartCacheBoxEpoch(box: string): number {
  return clearBoxEpochs.get(box) ?? 0;
}

export function homeStartCacheAad(box: string): Uint8Array<ArrayBuffer> {
  return enc.encode(`home-start/v1:${box}`);
}

export function ensureHomeStartCacheChannel(): void {
  if (channel || typeof BroadcastChannel === 'undefined') return;
  try {
    channel = new BroadcastChannel(WIPE_CHANNEL);
    channel.addEventListener('message', (event: MessageEvent<WipeEvent>) => {
      const msg = event.data;
      if (!msg || msg.sender === TAB_ID) return;
      if (msg.type === 'wipe_all') {
        wipeAllEpoch += 1;
        cachedKeyPromise = null;
        for (const fn of [...wipeListeners]) fn();
      } else if (msg.type === 'clear_box') {
        clearBoxEpochs.set(msg.box, (clearBoxEpochs.get(msg.box) ?? 0) + 1);
      }
    });
  } catch {
    // BroadcastChannel unavailable.
  }
}

function broadcast(msg: WipeEvent): void {
  ensureHomeStartCacheChannel();
  try {
    channel?.postMessage({ ...msg, sender: TAB_ID });
  } catch {
    // Best-effort cross-tab signal.
  }
}

function openDb(name: string, storeName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(storeName)) {
        req.result.createObjectStore(storeName);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`Failed to open ${name}`));
  });
}

export async function runHomeStartCacheTx<T>(
  name: string,
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb(name, storeName);
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = op(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error ?? req.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

export async function getHomeStartCacheKey(create: boolean): Promise<CryptoKey | null> {
  if (!homeStartCacheAvailable()) return null;
  if (cachedKeyPromise) {
    const k = await cachedKeyPromise;
    if (k || !create) return k;
  }
  const epoch = wipeAllEpoch;
  const p = (async (): Promise<CryptoKey | null> => {
    try {
      const existing = await runHomeStartCacheTx<CryptoKey | undefined>(KEY_DB, KEY_STORE, 'readonly', (s) =>
        s.get(KEY_ID),
      );
      if (existing) return existing;
      if (!create) return null;
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      if (epoch !== wipeAllEpoch) return null;
      await runHomeStartCacheTx(KEY_DB, KEY_STORE, 'readwrite', (s) => s.put(fresh, KEY_ID));
      return fresh;
    } catch {
      return null;
    }
  })();
  cachedKeyPromise = p;
  const result = await p;
  if (!result && cachedKeyPromise === p) cachedKeyPromise = null;
  return result;
}

/** Subscribes to full-cache wipe events (local or cross-tab sign-out / Forget this browser). */
export function onWebHomeCacheWipe(listener: () => void): () => void {
  ensureHomeStartCacheChannel();
  wipeListeners.add(listener);
  return () => {
    wipeListeners.delete(listener);
  };
}

/** Deletes a single Home box's encrypted snapshot (refusal, removal, or forget). */
export async function clearWebHomeStartSnapshot(box: string): Promise<void> {
  if (!box) return;
  clearBoxEpochs.set(box, (clearBoxEpochs.get(box) ?? 0) + 1);
  broadcast({ type: 'clear_box', box });
  if (!homeStartCacheAvailable()) return;
  try {
    await runHomeStartCacheTx(HOME_CACHE_DATA_DB, HOME_CACHE_SNAPSHOT_STORE, 'readwrite', (s) =>
      s.delete(box),
    );
  } catch {
    // Best-effort delete.
  }
}

/** Cryptographically wipes all encrypted Home start snapshots and deletes the AES-GCM key across tabs. */
export async function wipeAllWebHomeStartSnapshots(): Promise<void> {
  wipeAllEpoch += 1;
  cachedKeyPromise = null;
  for (const fn of [...wipeListeners]) {
    try {
      fn();
    } catch {
      // Never block wipe.
    }
  }
  broadcast({ type: 'wipe_all' });
  if (!homeStartCacheAvailable()) return;
  await Promise.allSettled([
    runHomeStartCacheTx(KEY_DB, KEY_STORE, 'readwrite', (s) => s.delete(KEY_ID)),
    runHomeStartCacheTx(HOME_CACHE_DATA_DB, HOME_CACHE_SNAPSHOT_STORE, 'readwrite', (s) => s.clear()),
  ]);
}
