/**
 * Encrypted, per-box start-page snapshot cache for Whombat Home in the browser.
 *
 * Mirrors `managed/browserCache.ts`: every snapshot is sealed with a non-extractable AES-GCM-256 WebCrypto key kept in
 * IndexedDB, authenticated with additional data binding the Home box peer id. Stores only allowlisted start-screen
 * reads (`dashboards`, start `dashboard` page 1, `overview`, `pause`, `mode`, `presence`, `favourites`). Wiped
 * immediately across all open tabs on sign-out / Forget this browser, refusal, removal, or forget.
 */
import type { QueryClient } from '@tanstack/react-query';
import {
  extractHomeStartSnapshot,
  HOME_START_CACHE_MAX_CHARS,
  type HomeApiVersion,
  type HomeStartSnapshot,
  readHomeStartSnapshot,
} from '@whombat/client/home-box-app';

const KEY_DB = 'whombat-home-cache-keys';
const KEY_STORE = 'keys';
const KEY_ID = 'aes-gcm-v1';

const DATA_DB = 'whombat-home-cache-v1';
const SNAPSHOT_STORE = 'snapshots';
const WIPE_CHANNEL = 'whombat:home-start-cache';

interface EncryptedRecord {
  iv: Uint8Array;
  ct: ArrayBuffer;
  savedAt: number;
}

type WipeEvent = ({ type: 'wipe_all' } | { type: 'clear_box'; box: string }) & { sender?: string };

const enc = new TextEncoder();
const dec = new TextDecoder();
const TAB_ID =
  typeof globalThis.crypto?.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

let cachedKeyPromise: Promise<CryptoKey | null> | null = null;
let wipeAllEpoch = 0;
const clearBoxEpochs = new Map<string, number>();
const wipeListeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;

function available(): boolean {
  return typeof indexedDB !== 'undefined' && Boolean(globalThis.crypto?.subtle);
}

function ensureChannel(): void {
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
  ensureChannel();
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

async function runTx<T>(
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

async function getKey(create: boolean): Promise<CryptoKey | null> {
  if (!available()) return null;
  if (cachedKeyPromise) {
    const k = await cachedKeyPromise;
    if (k || !create) return k;
  }
  const epoch = wipeAllEpoch;
  const p = (async (): Promise<CryptoKey | null> => {
    try {
      const existing = await runTx<CryptoKey | undefined>(KEY_DB, KEY_STORE, 'readonly', (s) =>
        s.get(KEY_ID),
      );
      if (existing) return existing;
      if (!create) return null;
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      if (epoch !== wipeAllEpoch) return null;
      await runTx(KEY_DB, KEY_STORE, 'readwrite', (s) => s.put(fresh, KEY_ID));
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

const aadFor = (box: string) => enc.encode(`home-start/v1:${box}`);

/** Subscribes to full-cache wipe events (local or cross-tab sign-out / Forget this browser). */
export function onWebHomeCacheWipe(listener: () => void): () => void {
  ensureChannel();
  wipeListeners.add(listener);
  return () => {
    wipeListeners.delete(listener);
  };
}

/** Loads and decrypts a Home box's start snapshot from IndexedDB, deleting invalid or expired entries. */
export async function loadWebHomeStartSnapshot(
  box: string,
  nowMs = Date.now(),
): Promise<HomeStartSnapshot | null> {
  if (!box || !available()) return null;
  ensureChannel();
  const wEpoch = wipeAllEpoch;
  const bEpoch = clearBoxEpochs.get(box) ?? 0;
  try {
    const key = await getKey(false);
    if (!key || wEpoch !== wipeAllEpoch || (clearBoxEpochs.get(box) ?? 0) !== bEpoch) return null;
    const rec = await runTx<EncryptedRecord | undefined>(DATA_DB, SNAPSHOT_STORE, 'readonly', (s) =>
      s.get(box),
    );
    if (!rec || wEpoch !== wipeAllEpoch || (clearBoxEpochs.get(box) ?? 0) !== bEpoch) return null;
    const iv = rec.iv instanceof Uint8Array ? rec.iv : new Uint8Array(rec.iv);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: aadFor(box) },
      key,
      rec.ct,
    );
    const parsed = readHomeStartSnapshot(JSON.parse(dec.decode(plain)), box, nowMs);
    if (!parsed) {
      void clearWebHomeStartSnapshot(box);
      return null;
    }
    return parsed;
  } catch {
    void clearWebHomeStartSnapshot(box);
    return null;
  }
}

/** Encrypts and stores the allowlisted live start-screen queries for `box` in IndexedDB. */
export async function saveWebHomeStartSnapshot(
  box: string,
  qc: QueryClient,
  options: { api?: HomeApiVersion; nowMs?: number } = {},
): Promise<void> {
  if (!box || !available()) return;
  ensureChannel();
  const snapshot = extractHomeStartSnapshot(qc, box, options);
  if (!snapshot) return;
  const json = JSON.stringify(snapshot);
  if (json.length > HOME_START_CACHE_MAX_CHARS) return;
  const wEpoch = wipeAllEpoch;
  const bEpoch = clearBoxEpochs.get(box) ?? 0;
  try {
    const key = await getKey(true);
    if (!key || wEpoch !== wipeAllEpoch || (clearBoxEpochs.get(box) ?? 0) !== bEpoch) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aadFor(box) },
      key,
      enc.encode(json),
    );
    if (wEpoch !== wipeAllEpoch || (clearBoxEpochs.get(box) ?? 0) !== bEpoch) return;
    await runTx(DATA_DB, SNAPSHOT_STORE, 'readwrite', (s) =>
      s.put({ iv, ct, savedAt: snapshot.savedAt } satisfies EncryptedRecord, box),
    );
  } catch {
    // Non-fatal: next live update will retry.
  }
}

/** Deletes a single Home box's encrypted snapshot (refusal, removal, or forget). */
export async function clearWebHomeStartSnapshot(box: string): Promise<void> {
  if (!box) return;
  clearBoxEpochs.set(box, (clearBoxEpochs.get(box) ?? 0) + 1);
  broadcast({ type: 'clear_box', box });
  if (!available()) return;
  try {
    await runTx(DATA_DB, SNAPSHOT_STORE, 'readwrite', (s) => s.delete(box));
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
  if (!available()) return;
  await Promise.allSettled([
    runTx(KEY_DB, KEY_STORE, 'readwrite', (s) => s.delete(KEY_ID)),
    runTx(DATA_DB, SNAPSHOT_STORE, 'readwrite', (s) => s.clear()),
  ]);
}
