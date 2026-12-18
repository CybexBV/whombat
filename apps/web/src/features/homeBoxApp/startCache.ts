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
  type HomeApiVersion,
  type HomeStartSnapshot,
  readHomeStartSnapshot,
  serializeHomeStartSnapshot,
} from '@whombat/client/home-box-app';
import {
  clearWebHomeStartSnapshot,
  ensureHomeStartCacheChannel,
  getHomeStartCacheKey,
  HOME_CACHE_DATA_DB,
  HOME_CACHE_SNAPSHOT_STORE,
  homeStartCacheAad,
  homeStartCacheAvailable,
  homeStartCacheBoxEpoch,
  homeStartCacheWipeEpoch,
  onWebHomeCacheWipe,
  runHomeStartCacheTx,
  wipeAllWebHomeStartSnapshots,
} from './startCacheWipe';

export { clearWebHomeStartSnapshot, onWebHomeCacheWipe, wipeAllWebHomeStartSnapshots };

interface EncryptedRecord {
  iv: Uint8Array;
  ct: ArrayBuffer;
  savedAt: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Loads and decrypts a Home box's start snapshot from IndexedDB, deleting invalid or expired entries. */
export async function loadWebHomeStartSnapshot(
  box: string,
  nowMs = Date.now(),
): Promise<HomeStartSnapshot | null> {
  if (!box || !homeStartCacheAvailable()) return null;
  ensureHomeStartCacheChannel();
  const wEpoch = homeStartCacheWipeEpoch();
  const bEpoch = homeStartCacheBoxEpoch(box);
  try {
    const key = await getHomeStartCacheKey(false);
    if (!key || wEpoch !== homeStartCacheWipeEpoch() || homeStartCacheBoxEpoch(box) !== bEpoch) return null;
    const rec = await runHomeStartCacheTx<EncryptedRecord | undefined>(
      HOME_CACHE_DATA_DB,
      HOME_CACHE_SNAPSHOT_STORE,
      'readonly',
      (s) => s.get(box),
    );
    if (!rec || wEpoch !== homeStartCacheWipeEpoch() || homeStartCacheBoxEpoch(box) !== bEpoch) return null;
    const iv = rec.iv instanceof Uint8Array ? rec.iv : new Uint8Array(rec.iv);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: homeStartCacheAad(box) },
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
  if (!box || !homeStartCacheAvailable()) return;
  ensureHomeStartCacheChannel();
  const snapshot = extractHomeStartSnapshot(qc, box, options);
  if (!snapshot) return;
  const json = serializeHomeStartSnapshot(snapshot);
  if (!json) return;
  const wEpoch = homeStartCacheWipeEpoch();
  const bEpoch = homeStartCacheBoxEpoch(box);
  try {
    const key = await getHomeStartCacheKey(true);
    if (!key || wEpoch !== homeStartCacheWipeEpoch() || homeStartCacheBoxEpoch(box) !== bEpoch) return;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: homeStartCacheAad(box) },
      key,
      enc.encode(json),
    );
    if (wEpoch !== homeStartCacheWipeEpoch() || homeStartCacheBoxEpoch(box) !== bEpoch) return;
    await runHomeStartCacheTx(HOME_CACHE_DATA_DB, HOME_CACHE_SNAPSHOT_STORE, 'readwrite', (s) =>
      s.put({ iv, ct, savedAt: snapshot.savedAt } satisfies EncryptedRecord, box),
    );
  } catch {
    // Non-fatal: next live update will retry.
  }
}
