/**
 * Encrypted, scope-bound browser cache for instant reopening and second tabs.
 *
 * Which reads are kept, and in what form, is the shared saved-read policy (`@whombat/client/query`,
 * `savedReads.ts`), the same the phone applies, checked again on restore: only safe startup/navigation
 * reads (Chat threads, Home overview, bootstrap, rooms, channels, recent messages) answered by the box,
 * the ETags of exactly those reads, and immutable raster image attachments are stored. Vault items,
 * secrets, API keys, settings, devices, finance documents, mail content, search results, Home box data,
 * archived lists, failed refreshes, mutations, and optimistic messages are never written to disk.
 *
 * Every entry is sealed with a non-extractable AES-GCM-256 WebCrypto key stored in IndexedDB,
 * authenticated with additional data binding the record kind and Whombat storage scope. On
 * sign-out or Forget this browser, the key itself is deleted and all stores are cleared across
 * every open tab; on revocation, permission change, or account mismatch, the affected Whombat's
 * entries are wiped immediately.
 */

import { type DehydratedState, hydrate, type Query, type QueryClient } from '@tanstack/react-query';
import {
  changesUnconfirmed,
  collectSavedReads,
  etagEndpoint,
  parseKey,
  restorableSavedReads,
  SAVED_CONVERSATIONS,
  SAVED_WIDGET_POINTS,
  type SavedReadPart,
  savedReadEtagKey,
  savedReadKey,
  savedReadPolicy,
  savedReadsSize,
  savedReadVerdict,
  shouldSaveRead,
  trimSavedReads,
} from '@whombat/client/query';
import {
  type ApplianceSession,
  type CacheScope,
  type ClearReason,
  type PersistedEtagEntry,
  previewKind,
  type ResourceMeta,
  type ScopedCache,
} from '@whombat/client/session';
import type { ResourceBlobStore, StoredResourceBlob } from '@whombat/client/web';
import { wipeAllWebHomeStartSnapshots } from '../features/homeBoxApp/startCache';

const KEY_DB = 'whombat-cache-keys';
const KEY_STORE = 'keys';
const KEY_ID = 'aes-gcm-v1';

const DATA_DB = 'whombat-cache-v1';
const SNAPSHOT_STORE = 'snapshots';
const BLOB_STORE = 'blobs';
const WIPE_CHANNEL = 'whombat:browser-cache';

/** Maximum age of a persisted snapshot or image blob before it is ignored and discarded. */
export const BROWSER_CACHE_MAX_AGE_MS = 7 * 24 * 3600_000;
/** Upper bound on serialized snapshot JSON characters before trimming lower-priority queries. */
export const BROWSER_CACHE_MAX_CHARS = 450_000;
/** Number of recent conversations/threads whose newest page of messages is persisted. */
export const BROWSER_CACHE_KEPT_CONVERSATIONS = SAVED_CONVERSATIONS;
/** Maximum widget readings retained per widget inside a persisted overview snapshot. */
export const BROWSER_CACHE_WIDGET_POINTS = SAVED_WIDGET_POINTS;
/** Maximum conditional ETag entries persisted per Whombat. */
export const BROWSER_CACHE_MAX_ETAGS = 48;
/** Maximum aggregate bytes of persisted ETag values per Whombat. */
export const BROWSER_CACHE_MAX_ETAG_BYTES = 750 * 1024;
/** Maximum total encrypted image blob bytes stored across all Whombats in this browser profile. */
export const BROWSER_CACHE_MAX_BLOB_BYTES = 32 * 1024 * 1024;

/**
 * Allowlist of read endpoints safe to persist encrypted on disk for instant startup.
 * Vault, secrets, settings, tokens, devices, finance, mail, and search are intentionally excluded.
 * The shared policy never keeps more than its `SAVED_READ_ENDPOINTS`, whatever this list names.
 */
export const PERSISTED_WEB_ENDPOINTS: ReadonlySet<string> = new Set([
  'me.get',
  'burrows.get',
  'conversations.bootstrap',
  'conversations.list',
  'conversations.get',
  'messages.list',
  'messages.thread',
  'notifications.inbox',
  'agent.get',
  'chats.list',
  'chats.threads',
  'chats.unread',
  'channels.list',
  'home.overview',
  'hosts.status',
  'codeProjects.list',
]);

const POLICY = savedReadPolicy(PERSISTED_WEB_ENDPOINTS);

type DehydratedQuery = DehydratedState['queries'][number];

export interface PersistedWebSnapshot {
  v: 1;
  savedAt: number;
  scope: CacheScope;
  locale?: string;
  state: DehydratedState;
  etags: PersistedEtagEntry[];
}

export interface HydratedBrowserCache {
  scope: CacheScope;
  locale?: string;
}

interface EncryptedSnapshotRecord {
  iv: Uint8Array;
  ct: ArrayBuffer;
  savedAt: number;
}

interface EncryptedBlobRecord {
  scope: string;
  iv: Uint8Array;
  ct: ArrayBuffer;
  bytes: number;
  savedAt: number;
}

type WipeMessage = (
  | { type: 'wipe_all' }
  | { type: 'clear_box'; storageScope: string }
  | { type: 'refused_read'; storageScope: string; endpoint: string }
) & { sender?: string };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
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

/**
 * Start loading the non-extractable AES-GCM cache key in the background so `hydrateBrowserSnapshot`
 * does not wait for a separate IndexedDB open after the endpoint key resolves. Never creates a key.
 */
export function warmBrowserCacheKey(): void {
  void getOrCreateCacheKey(false);
}

let cachedKeyPromise: Promise<CryptoKey | null> | null = null;
let activeWipeListener: BroadcastChannel | null = null;
/** Monotonic epochs incremented on any local or cross-tab wipe so in-flight writes/hydrations abort safely. */
let wipeAllEpoch = 0;
const clearBoxEpochs = new Map<string, number>();
/** Synchronous same-tab listeners invoked on `wipeAllBrowserCache()` so active savers stop immediately. */
const localWipeAllListeners = new Set<() => void>();
// Only the endpoint name crosses tabs. Keep query arguments and answers private.
const refusalListeners = new Set<(scope: string, endpoint: string) => void>();
const awaitingRefresh = new WeakSet<Query>();
let pendingWipe: Promise<void> = Promise.resolve();
/** Short-lived one-shot handoff so `readBrowserCachedScope` and `hydrateBrowserSnapshot` don't decrypt twice. */
const PREFETCH_TTL_MS = 5_000;
const prefetchedSnapshots = new Map<
  string,
  {
    parsed: PersistedWebSnapshot;
    wipeEpoch: number;
    boxEpoch: number;
    at: number;
    timer: ReturnType<typeof setTimeout>;
  }
>();

function putPrefetchedSnapshot(
  storageScope: string,
  entry: { parsed: PersistedWebSnapshot; wipeEpoch: number; boxEpoch: number; at: number },
): void {
  const prev = prefetchedSnapshots.get(storageScope);
  if (prev) clearTimeout(prev.timer);
  const timer = setTimeout(() => {
    const cur = prefetchedSnapshots.get(storageScope);
    if (cur?.timer === timer) prefetchedSnapshots.delete(storageScope);
  }, PREFETCH_TTL_MS);
  prefetchedSnapshots.set(storageScope, { ...entry, timer });
}

function deletePrefetchedSnapshot(storageScope: string): void {
  const prev = prefetchedSnapshots.get(storageScope);
  if (!prev) return;
  clearTimeout(prev.timer);
  prefetchedSnapshots.delete(storageScope);
}

/**
 * The reads each Whombat's stored snapshot holds as this tab last wrote or restored them (by storage scope, then query
 * hash): a read whose refresh can't reach the box keeps that version in the next snapshot instead of leaving it.
 */
const heldReads = new Map<string, Map<string, DehydratedQuery>>();

/** Forget every decrypted snapshot this tab holds in memory (a full wipe). */
function clearDecryptedState(): void {
  for (const entry of prefetchedSnapshots.values()) clearTimeout(entry.timer);
  prefetchedSnapshots.clear();
  heldReads.clear();
}

function boxEpoch(storageScope: string): number {
  return clearBoxEpochs.get(storageScope) ?? 0;
}

function bumpBoxEpoch(storageScope: string): void {
  clearBoxEpochs.set(storageScope, boxEpoch(storageScope) + 1);
  deletePrefetchedSnapshot(storageScope);
  heldReads.delete(storageScope);
}

function ensureKeyInvalidationListener(): void {
  if (activeWipeListener || typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(WIPE_CHANNEL);
    ch.onmessage = (ev: MessageEvent<WipeMessage>) => {
      if (!ev.data || ev.data.sender === TAB_SENDER_ID) return;
      if (ev.data.type === 'wipe_all') {
        wipeAllEpoch += 1;
        cachedKeyPromise = null;
        clearDecryptedState();
      } else if (ev.data.type === 'clear_box' && typeof ev.data.storageScope === 'string') {
        bumpBoxEpoch(ev.data.storageScope);
      } else if (
        ev.data.type === 'refused_read' &&
        typeof ev.data.storageScope === 'string' &&
        POLICY.endpoints.has(ev.data.endpoint)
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

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(KEY_DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(KEY_STORE)) req.result.createObjectStore(KEY_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openDataDb(): Promise<IDBDatabase> {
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

function runTx<T>(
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
async function getOrCreateCacheKey(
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

async function sealBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  aadText: string,
): Promise<{ iv: Uint8Array; ct: ArrayBuffer }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(aadText) },
    key,
    plaintext as BufferSource,
  );
  return { iv, ct };
}

async function openBytes(
  key: CryptoKey,
  iv: Uint8Array,
  ct: ArrayBuffer,
  aadText: string,
): Promise<Uint8Array | null> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: encoder.encode(aadText) },
      key,
      ct,
    );
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

function broadcastWipe(msg: WipeMessage): void {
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
        clearDecryptedState();
        onWipe({ type: 'wipe_all' });
      } else if (ev.data.type === 'clear_box' && typeof ev.data.storageScope === 'string') {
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
  clearDecryptedState();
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
async function deleteLocalBoxBrowserCache(storageScope: string): Promise<void> {
  deletePrefetchedSnapshot(storageScope);
  heldReads.delete(storageScope);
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
  bumpBoxEpoch(storageScope);
  broadcastWipe({ type: 'clear_box', storageScope });
  await deleteLocalBoxBrowserCache(storageScope);
}

/** Wait for all in-flight asynchronous wipes started by this tab to finish (for deterministic tests). */
export function whenBrowserCacheWipesSettled(): Promise<void> {
  return pendingWipe;
}

/** Reset cached key promise in tests that delete IndexedDB databases directly. */
export function resetBrowserCacheKeyForTests(): void {
  cachedKeyPromise = null;
  clearDecryptedState();
}

/* Query & ETag allowlist / trimming ------------------------------------------------------------------ */

/** True for a read the shared saved-read policy lets this browser write from the cache as it is now. */
export function shouldPersistWebQuery(query: Pick<Query, 'queryKey' | 'state'>): boolean {
  return shouldSaveRead(POLICY, query);
}

/** True for an ETag entry of an endpoint this browser may keep (its read must also be in the snapshot). */
export function isPersistedEtagKey(etagKey: string): boolean {
  return POLICY.endpoints.has(etagEndpoint(etagKey));
}

/** The session's ETag entries of the snapshot's reads, most recently used first, within the ETag budgets. */
function selectAllowedEtags(
  session: ApplianceSession | undefined,
  reads: ReadonlySet<string>,
): PersistedEtagEntry[] {
  const raw = session?.exportEtags?.() ?? [];
  const out: PersistedEtagEntry[] = [];
  let bytes = 0;
  // Prefer most recently used entries (Map insertion order puts MRU last).
  for (let i = raw.length - 1; i >= 0; i--) {
    const e = raw[i];
    if (!e || !isPersistedEtagKey(e.key) || !reads.has(e.key)) continue;
    if (e.bytes > 256 * 1024) continue;
    if (out.length >= BROWSER_CACHE_MAX_ETAGS || bytes + e.bytes > BROWSER_CACHE_MAX_ETAG_BYTES) continue;
    out.push(e);
    bytes += e.bytes;
  }
  return out.reverse();
}

/** The ETag keys of the reads a snapshot holds: an answer kept with its ETag is always one of them. */
function etagKeysOf(queries: readonly { queryKey: readonly unknown[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const q of queries) {
    const k = savedReadEtagKey(q.queryKey);
    if (k) keys.add(k);
  }
  return keys;
}

function buildWebSnapshot(input: {
  queryClient: QueryClient;
  session?: ApplianceSession;
  scope: CacheScope;
  now?: number;
  locale?: string;
  previous?: ReadonlyMap<string, DehydratedQuery>;
}): { json: string | null; kept: Map<string, DehydratedQuery> } {
  const none = { json: null, kept: new Map<string, DehydratedQuery>() };
  const now = input.now ?? Date.now();
  const parts = collectSavedReads(input.queryClient, POLICY, { previous: input.previous, awaitingRefresh });
  if (parts.length === 0) return none;
  // The snapshot around its reads: `{"v":1,…,"state":{"mutations":[],"queries":[` … `]},"etags":` … `}`.
  const meta = JSON.stringify({
    v: 1,
    savedAt: now,
    scope: input.scope,
    ...(input.locale ? { locale: input.locale } : {}),
  } satisfies Omit<PersistedWebSnapshot, 'state' | 'etags'>);
  const head = `${meta.slice(0, -1)},"state":{"mutations":[],"queries":[`;
  const middle = ']},"etags":';
  const tail = '}';
  const shellChars = head.length + middle.length + tail.length;

  // ETags go first when over budget, then lower-priority tab reads, then the least important conversations.
  let etags = selectAllowedEtags(input.session, etagKeysOf(parts.map((p) => p.entry)));
  let kept: SavedReadPart[] | null = parts;
  if (shellChars + savedReadsSize(parts) + JSON.stringify(etags).length > BROWSER_CACHE_MAX_CHARS) {
    etags = [];
    kept = trimSavedReads(parts, BROWSER_CACHE_MAX_CHARS - shellChars - 2);
  }
  if (!kept?.length) return none;
  const serialized = `${head}${kept.map((p) => p.json).join(',')}${middle}${JSON.stringify(etags)}${tail}`;
  if (serialized.length > BROWSER_CACHE_MAX_CHARS) return none;
  return { json: serialized, kept: new Map(kept.map((p) => [p.hash, p.entry])) };
}

/**
 * The snapshot JSON the shared saved-read policy writes for this cache now, or null when there is nothing to keep (or
 * it is too large). `previous` holds the entries the stored snapshot has: a read whose refresh couldn't reach the box
 * keeps that version.
 */
export function buildWebSnapshotJson(input: {
  queryClient: QueryClient;
  session?: ApplianceSession;
  scope: CacheScope;
  now?: number;
  locale?: string;
  previous?: ReadonlyMap<string, DehydratedQuery>;
}): string | null {
  return buildWebSnapshot(input).json;
}

/** Delete one Whombat's stored snapshot (not its images) unless a wipe started since `startWipe`/`startBox`. */
async function removeStoredSnapshot(
  storageScope: string,
  startWipe: number,
  startBox: number,
): Promise<boolean> {
  const current = () => wipeAllEpoch === startWipe && boxEpoch(storageScope) === startBox;
  if (!current() || typeof indexedDB === 'undefined') return false;
  try {
    await runTx(openDataDb, SNAPSHOT_STORE, 'readwrite', (s) => s.delete(storageScope));
  } catch {
    return false;
  }
  if (!current()) return false;
  deletePrefetchedSnapshot(storageScope);
  heldReads.delete(storageScope);
  return true;
}

/**
 * Encrypt and write the current snapshot of the reads the saved-read policy keeps to IndexedDB. With nothing to keep
 * (every read left out, or too large) the stored snapshot is removed, rather than opening every start with older data.
 * Waits (false) while a change made here waits for the box: it would be saved as if confirmed.
 */
export async function saveBrowserSnapshot(input: {
  storageScope: string;
  queryClient: QueryClient;
  session?: ApplianceSession;
  scope: CacheScope;
  locale?: string;
  now?: number;
  expectedWipeEpoch?: number;
}): Promise<boolean> {
  const startWipe = input.expectedWipeEpoch ?? wipeAllEpoch;
  if (wipeAllEpoch !== startWipe) return false;
  if (changesUnconfirmed(input.queryClient)) return false;
  const startBox = boxEpoch(input.storageScope);
  const { json, kept } = buildWebSnapshot({ ...input, previous: heldReads.get(input.storageScope) });
  if (!json) return removeStoredSnapshot(input.storageScope, startWipe, startBox);
  const key = await getOrCreateCacheKey(true, startWipe);
  if (!key || wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return false;
  const savedAt = input.now ?? Date.now();
  const aad = `whombat:snapshot:v1:${input.storageScope}`;
  const { iv, ct } = await sealBytes(key, encoder.encode(json), aad);
  if (wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return false;
  const rec: EncryptedSnapshotRecord = { iv, ct, savedAt };
  try {
    return await openDataDb().then(
      (db) =>
        new Promise<boolean>((resolve, reject) => {
          if (wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) {
            db.close();
            resolve(false);
            return;
          }
          const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
          tx.objectStore(SNAPSHOT_STORE).put(rec, input.storageScope);
          tx.oncomplete = () => {
            db.close();
            if (wipeAllEpoch === startWipe && boxEpoch(input.storageScope) === startBox)
              heldReads.set(input.storageScope, kept);
            resolve(true);
          };
          tx.onabort = tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('snapshot put failed'));
          };
        }),
    );
  } catch {
    return false;
  }
}

/** Race an IndexedDB hydration promise against a short timeout so a wedged store never blocks connecting. */
export function withHydrationTimeout<T>(promise: Promise<T>, timeoutMs = 750): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/**
 * Decrypt and verify only the stored scope metadata (`accountId`, `authzGeneration`) for a Whombat so
 * pooled sessions can send `cachedAccountId`/`cachedAuthzGeneration` on their very first `hello`.
 */
export async function readBrowserCachedScope(input: {
  storageScope: string;
  expectedOrgId: string;
  expectedAccountId?: string | null;
  now?: number;
}): Promise<CacheScope | null> {
  const startWipe = wipeAllEpoch;
  const startBox = boxEpoch(input.storageScope);
  const [key, rec] = await Promise.all([
    getOrCreateCacheKey(false),
    runTx<EncryptedSnapshotRecord | undefined>(openDataDb, SNAPSHOT_STORE, 'readonly', (s) =>
      s.get(input.storageScope),
    ).catch(() => undefined),
  ]);
  if (!key || !rec || wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return null;
  const now = input.now ?? Date.now();
  if (now - rec.savedAt > BROWSER_CACHE_MAX_AGE_MS || rec.savedAt > now + 60_000) return null;
  const aad = `whombat:snapshot:v1:${input.storageScope}`;
  const plain = await openBytes(key, rec.iv, rec.ct, aad);
  if (!plain || wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return null;
  try {
    const parsed = JSON.parse(decoder.decode(plain)) as PersistedWebSnapshot;
    if (
      parsed.v !== 1 ||
      !parsed.scope ||
      parsed.scope.orgId !== input.expectedOrgId ||
      typeof parsed.scope.applianceId !== 'string' ||
      typeof parsed.scope.accountId !== 'string' ||
      typeof parsed.scope.authzGeneration !== 'number' ||
      now - parsed.savedAt > BROWSER_CACHE_MAX_AGE_MS
    ) {
      return null;
    }
    if (input.expectedAccountId && parsed.scope.accountId !== input.expectedAccountId) return null;
    // Hand off the decrypted snapshot once so `hydrateBrowserSnapshot` doesn't decrypt it a second time.
    putPrefetchedSnapshot(input.storageScope, {
      parsed,
      wipeEpoch: startWipe,
      boxEpoch: startBox,
      at: now,
    });
    return parsed.scope;
  } catch {
    return null;
  }
}

/**
 * Decrypt, scope-verify, and hydrate an allowlisted snapshot into `queryClient` and `session`.
 * Every hydrated query is marked immediately stale (`dataUpdatedAt: 1`) so active queries still
 * revalidate fresh server state as soon as the encrypted session opens.
 */
export async function hydrateBrowserSnapshot(input: {
  storageScope: string;
  expectedOrgId: string;
  expectedAccountId?: string | null;
  expectedAuthzGeneration?: number;
  /**
   * Evaluated after decryption and before mutating `queryClient` or `session`:
   * - `'apply'`: safe to hydrate
   * - `'skip'`: abort without deleting storage (e.g. caller unmounted or live session already closed/wiped)
   * - `'stale'`: snapshot scope disagrees with live session's account/authz; delete local record and abort
   */
  validateScope?: (scope: CacheScope) => 'apply' | 'skip' | 'stale';
  queryClient: QueryClient;
  session?: ApplianceSession;
  now?: number;
}): Promise<HydratedBrowserCache | null> {
  const startWipe = wipeAllEpoch;
  const startBox = boxEpoch(input.storageScope);
  const now = input.now ?? Date.now();
  let parsed: PersistedWebSnapshot | null = null;
  const handed = prefetchedSnapshots.get(input.storageScope);
  if (handed) {
    deletePrefetchedSnapshot(input.storageScope);
    if (handed.wipeEpoch === startWipe && handed.boxEpoch === startBox && now - handed.at < PREFETCH_TTL_MS) {
      parsed = handed.parsed;
    }
  }
  if (!parsed) {
    const [key, rec] = await Promise.all([
      getOrCreateCacheKey(false),
      runTx<EncryptedSnapshotRecord | undefined>(openDataDb, SNAPSHOT_STORE, 'readonly', (s) =>
        s.get(input.storageScope),
      ).catch(() => undefined),
    ]);
    if (!key || !rec || wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return null;
    if (now - rec.savedAt > BROWSER_CACHE_MAX_AGE_MS || rec.savedAt > now + 60_000) {
      void deleteLocalBoxBrowserCache(input.storageScope);
      return null;
    }
    const aad = `whombat:snapshot:v1:${input.storageScope}`;
    const plain = await openBytes(key, rec.iv, rec.ct, aad);
    if (!plain) {
      void deleteLocalBoxBrowserCache(input.storageScope);
      return null;
    }
    if (wipeAllEpoch !== startWipe || boxEpoch(input.storageScope) !== startBox) return null;
    try {
      parsed = JSON.parse(decoder.decode(plain)) as PersistedWebSnapshot;
    } catch {
      void deleteLocalBoxBrowserCache(input.storageScope);
      return null;
    }
  }
  if (
    parsed.v !== 1 ||
    !parsed.scope ||
    parsed.scope.orgId !== input.expectedOrgId ||
    typeof parsed.scope.applianceId !== 'string' ||
    typeof parsed.scope.accountId !== 'string' ||
    typeof parsed.scope.authzGeneration !== 'number' ||
    now - parsed.savedAt > BROWSER_CACHE_MAX_AGE_MS
  ) {
    void deleteLocalBoxBrowserCache(input.storageScope);
    return null;
  }
  if (input.expectedAccountId && parsed.scope.accountId !== input.expectedAccountId) {
    void deleteLocalBoxBrowserCache(input.storageScope);
    return null;
  }
  if (
    input.expectedAuthzGeneration !== undefined &&
    parsed.scope.authzGeneration !== input.expectedAuthzGeneration
  ) {
    void deleteLocalBoxBrowserCache(input.storageScope);
    return null;
  }
  if (input.validateScope) {
    const verdict = input.validateScope(parsed.scope);
    if (verdict === 'stale') {
      void deleteLocalBoxBrowserCache(input.storageScope);
      return null;
    }
    if (verdict === 'skip') return null;
  }

  // The shared saved-read policy again, whatever version wrote the snapshot: an earlier one's archived, unsent, failed
  // or no longer allowed reads stay unread. Each read is marked stale (`dataUpdatedAt: 1`, no failure since) so fresh
  // data is always fetched once the live session connects.
  const allowed = restorableSavedReads(POLICY, parsed.state?.queries ?? []);
  // A live refusal can arrive before this tab starts persisting. Never hydrate over it.
  const refused = allowed.some((entry) => {
    const current = input.queryClient.getQueryCache().get(entry.queryHash);
    return (
      current &&
      current.state.status !== 'pending' &&
      (awaitingRefresh.has(current) || savedReadVerdict(POLICY, current) === 'drop')
    );
  });
  if (refused || !allowed.length) {
    await removeStoredSnapshot(input.storageScope, startWipe, startBox);
    return null;
  }
  const kept = allowed;
  hydrate(input.queryClient, {
    mutations: [],
    queries: kept.map((q) => ({ ...q, state: { ...q.state, dataUpdatedAt: 1, errorUpdatedAt: 0 } })),
  });
  heldReads.set(input.storageScope, new Map(kept.map((q) => [q.queryHash, q])));

  if (Array.isArray(parsed.etags) && parsed.etags.length > 0 && input.session?.hydrateEtags) {
    // Only the answers of the reads just restored.
    const reads = etagKeysOf(kept);
    const safeEtags = parsed.etags.filter(
      (e) => e && typeof e.key === 'string' && isPersistedEtagKey(e.key) && reads.has(e.key),
    );
    input.session.hydrateEtags(safeEtags);
  }

  return {
    scope: parsed.scope,
    ...(parsed.locale ? { locale: parsed.locale } : {}),
  };
}

/* Encrypted immutable raster image blob store -------------------------------------------------------- */

interface BlobEnvelopeHeader {
  v: 1;
  scope: CacheScope;
  meta: ResourceMeta;
}

function packBlobPayload(scope: CacheScope, value: StoredResourceBlob): Uint8Array {
  const headerBytes = encoder.encode(
    JSON.stringify({ v: 1, scope, meta: value.meta } satisfies BlobEnvelopeHeader),
  );
  const out = new Uint8Array(4 + headerBytes.byteLength + value.bytes.byteLength);
  new DataView(out.buffer).setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  out.set(value.bytes, 4 + headerBytes.byteLength);
  return out;
}

function unpackBlobPayload(buf: Uint8Array): { header: BlobEnvelopeHeader; bytes: Uint8Array } | null {
  if (buf.byteLength < 4) return null;
  const headerLen = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, false);
  if (headerLen === 0 || 4 + headerLen > buf.byteLength) return null;
  try {
    const header = JSON.parse(decoder.decode(buf.subarray(4, 4 + headerLen))) as BlobEnvelopeHeader;
    if (header.v !== 1 || !header.scope || !header.meta) return null;
    const bytes = buf.slice(4 + headerLen);
    return { header, bytes };
  } catch {
    return null;
  }
}

async function evictBlobsIfOverLimit(maxBytes: number): Promise<void> {
  try {
    await openDataDb().then(
      (db) =>
        new Promise<void>((resolve, reject) => {
          const tx = db.transaction(BLOB_STORE, 'readwrite');
          const store = tx.objectStore(BLOB_STORE);
          const idx = store.index('by_saved');
          const items: { key: IDBValidKey; bytes: number }[] = [];
          let total = 0;
          const req = idx.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              const rec = cursor.value as EncryptedBlobRecord;
              const b = typeof rec.bytes === 'number' ? rec.bytes : 0;
              total += b;
              items.push({ key: cursor.primaryKey, bytes: b });
              cursor.continue();
              return;
            }
            for (const item of items) {
              if (total <= maxBytes) break;
              store.delete(item.key);
              total -= item.bytes;
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = tx.onerror = () => {
            db.close();
            reject(tx.error ?? new Error('evict failed'));
          };
        }),
    );
  } catch {
    // Eviction failure is non-fatal; next write retries.
  }
}

let blobEvictTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleBlobEviction(maxBytes: number): void {
  if (blobEvictTimer) return;
  blobEvictTimer = setTimeout(() => {
    blobEvictTimer = null;
    void evictBlobsIfOverLimit(maxBytes);
  }, 500);
}

/**
 * Encrypted IndexedDB backing store for `createObjectUrlCache`, storing only immutable raster image
 * attachments under the current Whombat scope and wiping on any security clear reason.
 */
export function createBrowserBlobStore(input: {
  storageScope: string;
  getScope: () => CacheScope | null;
  maxTotalBytes?: number;
  now?: () => number;
}): ResourceBlobStore {
  const { storageScope, getScope } = input;
  const maxTotalBytes = input.maxTotalBytes ?? BROWSER_CACHE_MAX_BLOB_BYTES;
  const now = input.now ?? Date.now;
  // Tie this blob store instance to the wipe epoch at mount so a full wipe during sign-out or Forget
  // permanently prevents in-flight or late image responses from recreating the cache key or writing blobs.
  const createdWipeEpoch = wipeAllEpoch;

  return {
    async get(resourceKey: string): Promise<StoredResourceBlob | null> {
      if (wipeAllEpoch !== createdWipeEpoch) return null;
      const activeScope = getScope();
      if (!activeScope) return null;
      const dbKey = `${storageScope}\n${resourceKey}`;
      const [key, rec] = await Promise.all([
        getOrCreateCacheKey(false, createdWipeEpoch),
        runTx<EncryptedBlobRecord | undefined>(openDataDb, BLOB_STORE, 'readonly', (s) => s.get(dbKey)).catch(
          () => undefined,
        ),
      ]);
      if (!key || !rec || wipeAllEpoch !== createdWipeEpoch) return null;
      const t = now();
      if (t - rec.savedAt > BROWSER_CACHE_MAX_AGE_MS || rec.savedAt > t + 60_000) {
        void runTx(openDataDb, BLOB_STORE, 'readwrite', (s) => s.delete(dbKey)).catch(() => {});
        return null;
      }
      const aad = `whombat:blob:v1:${storageScope}:${resourceKey}`;
      const plain = await openBytes(key, rec.iv, rec.ct, aad);
      if (!plain || wipeAllEpoch !== createdWipeEpoch) return null;
      const unpacked = unpackBlobPayload(plain);
      if (!unpacked) return null;
      const s = unpacked.header.scope;
      if (
        s.orgId !== activeScope.orgId ||
        s.applianceId !== activeScope.applianceId ||
        s.accountId !== activeScope.accountId ||
        s.authzGeneration !== activeScope.authzGeneration
      ) {
        return null;
      }
      if (previewKind(unpacked.header.meta.contentType) !== 'image') return null;
      return { bytes: unpacked.bytes, meta: unpacked.header.meta };
    },

    async put(resourceKey: string, value: StoredResourceBlob): Promise<void> {
      const startWipe = createdWipeEpoch;
      if (wipeAllEpoch !== startWipe) return;
      const startBox = boxEpoch(storageScope);
      const activeScope = getScope();
      if (!activeScope) return;
      if (previewKind(value.meta.contentType) !== 'image') return;
      const key = await getOrCreateCacheKey(true, startWipe);
      if (!key || wipeAllEpoch !== startWipe || boxEpoch(storageScope) !== startBox) return;
      const payload = packBlobPayload(activeScope, value);
      const aad = `whombat:blob:v1:${storageScope}:${resourceKey}`;
      const { iv, ct } = await sealBytes(key, payload, aad);
      if (wipeAllEpoch !== startWipe || boxEpoch(storageScope) !== startBox) return;
      const rec: EncryptedBlobRecord = {
        scope: storageScope,
        iv,
        ct,
        bytes: value.bytes.byteLength,
        savedAt: now(),
      };
      const dbKey = `${storageScope}\n${resourceKey}`;
      try {
        const written = await openDataDb().then(
          (db) =>
            new Promise<boolean>((resolve, reject) => {
              if (wipeAllEpoch !== startWipe || boxEpoch(storageScope) !== startBox) {
                db.close();
                resolve(false);
                return;
              }
              const tx = db.transaction(BLOB_STORE, 'readwrite');
              tx.objectStore(BLOB_STORE).put(rec, dbKey);
              tx.oncomplete = () => {
                db.close();
                resolve(true);
              };
              tx.onabort = tx.onerror = () => {
                db.close();
                reject(tx.error ?? new Error('blob put failed'));
              };
            }),
        );
        if (written) scheduleBlobEviction(maxTotalBytes);
      } catch {
        // Quota or transient IDB error never breaks image display.
      }
    },

    clear(reason: ClearReason) {
      if (reason === 'signed_out') return wipeAllBrowserCache();
      return clearBoxBrowserCache(storageScope);
    },
  };
}

/**
 * Registers a `ScopedCache` wrapper for the snapshot store on `ScopeGuard` so revocation,
 * permission changes, account switches, and sign-out wipe encrypted persistence automatically.
 */
export function persistedSnapshotCache(storageScope: string): ScopedCache {
  return {
    clear(reason: ClearReason) {
      if (reason === 'signed_out') return wipeAllBrowserCache();
      return clearBoxBrowserCache(storageScope);
    },
  };
}

/**
 * Schedules encrypted snapshot persistence for a live `QueryClient` + `ApplianceSession`.
 * Saves once quickly (~250 ms idle) after initial allowlisted queries arrive, then throttles
 * subsequent saves to at most once every 5 seconds and flushes on `visibilitychange`/`pagehide`.
 */
const PRIMARY_BOOT_ENDPOINTS: ReadonlySet<string> = new Set([
  'chats.threads',
  'home.overview',
  'messages.thread',
]);

export function startBrowserSnapshotPersistence(input: {
  storageScope: string;
  queryClient: QueryClient;
  session: ApplianceSession;
  getScope: () => CacheScope | null;
  getLocale: () => string | undefined;
}): () => void {
  const createdWipeEpoch = wipeAllEpoch;
  let firstSuccessAt: number | null = null;
  const savedPrimaryEndpoints = new Set<string>();
  let pendingPrimary = false;
  let dirtyRev = 0;
  let savedRev = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let stopped = false;

  const isBootWindow = () => firstSuccessAt === null || Date.now() - firstSuccessAt < 3_000;

  const flush = () => {
    if (stopped || wipeAllEpoch !== createdWipeEpoch || inFlight || dirtyRev === savedRev) return;
    const scope = input.getScope();
    if (!scope) return;
    // A change made here still waits for the box: saved once it is answered (`offChanges`), not as if confirmed.
    if (changesUnconfirmed(input.queryClient)) return;
    const targetRev = dirtyRev;
    pendingPrimary = false;
    inFlight = true;
    void saveBrowserSnapshot({
      storageScope: input.storageScope,
      queryClient: input.queryClient,
      session: input.session,
      scope,
      locale: input.getLocale(),
      expectedWipeEpoch: createdWipeEpoch,
    })
      .then((ok) => {
        if (ok && firstSuccessAt === null) firstSuccessAt = Date.now();
        // Advance `savedRev` even when saving failed (oversized snapshot, quota full, unavailable IndexedDB) so
        // persistence only tries again when new query data arrives instead of spinning in a timer loop.
        savedRev = Math.max(savedRev, targetRev);
      })
      .finally(() => {
        inFlight = false;
        if (!stopped && wipeAllEpoch === createdWipeEpoch && dirtyRev !== savedRev && !timer) {
          schedule(pendingPrimary ? 15 : isBootWindow() ? 40 : 5_000, false);
        }
      });
  };

  const schedule = (delayMs: number, resetExisting: boolean) => {
    if (stopped || wipeAllEpoch !== createdWipeEpoch) return;
    if (timer) {
      if (!resetExisting) return;
      clearTimeout(timer);
      timer = null;
    }
    timer = setTimeout(() => {
      timer = null;
      if (delayMs <= 25) {
        flush();
      } else if (typeof requestIdleCallback === 'function') {
        requestIdleCallback(() => flush(), { timeout: 120 });
      } else {
        flush();
      }
    }, delayMs);
  };

  // If a write is already underway or an edit prevents a safe rewrite, remove the old
  // snapshot immediately. An in-flight transaction finishes before the queued deletion.
  const forgetStoredRead = (cold: boolean) => {
    dirtyRev += 1;
    if (!cold && !inFlight && !changesUnconfirmed(input.queryClient) && input.getScope()) {
      flush();
      return;
    }
    const scope = input.storageScope;
    bumpBoxEpoch(scope);
    const removed = removeStoredSnapshot(scope, createdWipeEpoch, boxEpoch(scope));
    pendingWipe = pendingWipe.then(async () => {
      await removed;
    });
  };

  ensureKeyInvalidationListener();
  const onRefusal = (scope: string, endpoint: string) => {
    if (scope !== input.storageScope || wipeAllEpoch !== createdWipeEpoch) return;
    let affected = false;
    for (const q of input.queryClient.getQueryCache().getAll()) {
      if (parseKey(q.queryKey)?.endpointId !== endpoint) continue;
      awaitingRefresh.add(q);
      affected = true;
    }
    input.session.clearEtags?.();
    if (affected || inFlight) forgetStoredRead(false);
  };
  refusalListeners.add(onRefusal);

  const offCache = input.queryClient.getQueryCache().subscribe((ev) => {
    if (stopped || wipeAllEpoch !== createdWipeEpoch) return;
    if (ev.type !== 'updated' || (ev.action.type !== 'success' && ev.action.type !== 'error')) return;
    if (ev.action.type === 'success' && !ev.action.manual) awaitingRefresh.delete(ev.query);
    const verdict = savedReadVerdict(POLICY, ev.query);
    if (verdict === 'drop') {
      const key = savedReadKey(POLICY, ev.query.queryKey);
      if (!key) return;
      const scope = input.storageScope;
      const held = heldReads.get(scope)?.delete(ev.query.queryHash);
      // A refused answer may live only in another tab. An archived answer that was
      // never saved here does not revoke anyone's access to the rest of that endpoint.
      if (ev.action.type === 'error') {
        awaitingRefresh.add(ev.query);
        broadcastWipe({ type: 'refused_read', storageScope: scope, endpoint: key.endpointId });
      } else if (!held && !inFlight) {
        return;
      }
      forgetStoredRead(!held);
      return;
    }
    if (verdict !== 'answer') return;
    if (firstSuccessAt === null) firstSuccessAt = Date.now();
    dirtyRev += 1;
    const ep = parseKey(ev.query.queryKey)?.endpointId ?? '';
    // Flush promptly once each primary screen query (Chat threads, Inbox, open thread) first lands so even
    // a quick tab close or reload preserves the full boot snapshot in encrypted IndexedDB.
    if (PRIMARY_BOOT_ENDPOINTS.has(ep) && !savedPrimaryEndpoints.has(ep)) {
      savedPrimaryEndpoints.add(ep);
      pendingPrimary = true;
      schedule(15, true);
    } else if (isBootWindow()) {
      schedule(120, true);
    } else {
      schedule(5_000, false);
    }
  });

  // A save that waited for the box to answer a change made here goes once every such change is answered.
  const offChanges = input.queryClient.getMutationCache().subscribe((ev) => {
    if (stopped || wipeAllEpoch !== createdWipeEpoch || ev.type !== 'updated') return;
    if (dirtyRev !== savedRev && !changesUnconfirmed(input.queryClient))
      schedule(isBootWindow() ? 40 : 5_000, false);
  });

  const onHide = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  const onPageHide = () => flush();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onHide);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    localWipeAllListeners.delete(stop);
    refusalListeners.delete(onRefusal);
    offCache();
    offChanges();
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onHide);
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
  };
  localWipeAllListeners.add(stop);

  return stop;
}
