// @vitest-environment node
import 'fake-indexeddb/auto';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { ApiError, NetworkError } from '@whombat/client';
import { savedReadEtagKey } from '@whombat/client/query';
import type { ApplianceSession, CacheScope, PersistedEtagEntry } from '@whombat/client/session';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_CACHE_MAX_AGE_MS,
  browserStorageScope,
  buildWebSnapshotJson,
  clearBoxBrowserCache,
  createBrowserBlobStore,
  hydrateBrowserSnapshot,
  isPersistedEtagKey,
  readBrowserCachedScope,
  resetBrowserCacheKeyForTests,
  saveBrowserSnapshot,
  startBrowserSnapshotPersistence,
  watchBrowserCacheWipe,
  whenBrowserCacheWipesSettled,
  wipeAllBrowserCache,
  withHydrationTimeout,
} from './browserCache';
import {
  clearCachedCloudSessionLocally,
  loadCachedCloudSession,
  watchCrossTabCloudSignOut,
  writeCachedCloudSession,
} from './lazyManaged';

const SCOPE_A: CacheScope = {
  orgId: 'org_1',
  applianceId: '12D3KooWBoxA',
  accountId: 'acc_mara',
  authzGeneration: 3,
};

const SCOPE_B: CacheScope = {
  orgId: 'org_1',
  applianceId: '12D3KooWBoxB',
  accountId: 'acc_mara',
  authzGeneration: 1,
};

const STORAGE_A = browserStorageScope(SCOPE_A.orgId, SCOPE_A.applianceId, '12D3KooWDev1');
const STORAGE_B = browserStorageScope(SCOPE_B.orgId, SCOPE_B.applianceId, '12D3KooWDev1');

const ME_KEY = ['whombat', 'me.get', {}, {}];
/** The session's ETag entry key of the read cached under `queryKey` (`<op>\n<params and query>`). */
const etagKey = (queryKey: unknown[]) => savedReadEtagKey(queryKey) as string;

function readRawRecord(dbName: string, storeName: string, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.close();
        resolve(undefined);
        return;
      }
      const tx = db.transaction(storeName, 'readonly');
      const getReq = tx.objectStore(storeName).get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(getReq.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

function writeRawRecord(dbName: string, storeName: string, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(storeName, 'readwrite');
      tx.objectStore(storeName).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
  });
}

function fakeSessionWithEtags(initial: PersistedEtagEntry[] = []) {
  let etags = [...initial];
  const session = {
    exportEtags: () => [...etags],
    hydrateEtags: (next: readonly PersistedEtagEntry[]) => {
      etags = [...next];
    },
  } as unknown as ApplianceSession;
  return { session, readEtags: () => etags };
}

/** Flush queued BroadcastChannel messages deterministically via a sentinel round-trip (no fixed sleeps). */
function flushBroadcastChannel(): Promise<void> {
  return new Promise((resolve) => {
    const rx = new BroadcastChannel('whombat:browser-cache');
    const tx = new BroadcastChannel('whombat:browser-cache');
    rx.onmessage = (ev) => {
      if ((ev.data as { sentinel?: boolean } | null)?.sentinel) {
        rx.close();
        tx.close();
        resolve();
      }
    };
    tx.postMessage({ sentinel: true });
  });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  resetBrowserCacheKeyForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('encrypted browserCache security and allowlist', () => {
  it('seals snapshots with a non-extractable AES-GCM-256 key and stores zero plaintext in IndexedDB', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whombat', 'me.get', {}, {}], {
      accountId: 'acc_mara',
      name: 'Mara Okafor',
      memberships: [{ burrowSlug: 'burrow-hq', role: 'owner' }],
    });
    qc.setQueryData(['whombat', 'chats.threads', { burrow: 'burrow-hq' }, { room: 'chat', state: 'open' }], {
      pages: [
        {
          threads: [
            { rootId: 'msg_1', title: 'Top secret quarterly review title' },
            { rootId: 'msg_local-thread-1', title: 'Optimistic local thread row' },
            { id: 'msg_local-pending', text: 'Optimistic unsent draft' },
          ],
          next: null,
        },
      ],
      pageParams: [undefined],
    });
    // Optimistic local thread query and errored (403) query must NEVER be persisted:
    qc.setQueryData(
      ['whombat', 'messages.thread', { burrow: 'burrow-hq', messageId: 'msg_local-thread-1' }, {}],
      { messages: [{ id: 'msg_local-thread-1', text: 'Optimistic body' }] },
    );
    qc.setQueryData(
      ['whombat', 'messages.list', { burrow: 'burrow-hq', conversationId: 'conv_revoked' }, {}],
      {
        messages: [{ id: 'msg_old', text: 'Revoked channel secret' }],
      },
    );
    const revokedQuery = qc.getQueryCache().find({
      queryKey: ['whombat', 'messages.list', { burrow: 'burrow-hq', conversationId: 'conv_revoked' }, {}],
    });
    revokedQuery?.setState({
      ...revokedQuery.state,
      status: 'error',
      error: new Error('403 forbidden'),
    });
    // Disallowed endpoints that must NEVER reach disk:
    qc.setQueryData(['whombat', 'vault.list', { burrow: 'burrow-hq' }, {}], {
      items: [{ id: 'v_1', secret: 'VAULT-PASSWORD-9999' }],
    });
    qc.setQueryData(['whombat', 'settings.ai', { burrow: 'burrow-hq' }, {}], {
      apiKey: 'sk-never-persist',
    });
    qc.setQueryData(['whombat', 'finance.overview', { burrow: 'burrow-hq' }, {}], {
      iban: 'NL00BANK0123456789',
    });
    qc.setQueryData(['whombat', 'search.query', { burrow: 'burrow-hq' }, { q: 'secret' }], {
      results: [{ id: 'sr_1', snippet: 'search hit' }],
    });
    qc.setQueryData(
      ['whombat', 'chats.threads', { burrow: 'burrow-hq' }, { room: 'chat', state: 'settled' }],
      {
        pages: [{ threads: [{ rootId: 'msg_settled' }], next: null }],
        pageParams: [undefined],
      },
    );

    const { session } = fakeSessionWithEtags([
      { key: etagKey(ME_KEY), etag: '"e1"', value: { accountId: 'acc_mara' }, bytes: 64 },
      { key: 'vault.list\n{}', etag: '"e2"', value: { secret: 'VAULT-ETAG-LEAK' }, bytes: 64 },
      // The answer of a read the snapshot doesn't hold (settled threads): not kept either.
      {
        key: etagKey([
          'whombat',
          'chats.threads',
          { burrow: 'burrow-hq' },
          { room: 'chat', state: 'settled' },
        ]),
        etag: '"e3"',
        value: { threads: [{ rootId: 'msg_settled_etag' }] },
        bytes: 64,
      },
    ]);

    const rawJson = buildWebSnapshotJson({ queryClient: qc, session, scope: SCOPE_A });
    expect(rawJson).toBeTruthy();
    expect(rawJson).toContain('Top secret quarterly review title');
    expect(rawJson).not.toContain('VAULT-PASSWORD-9999');
    expect(rawJson).not.toContain('sk-never-persist');
    expect(rawJson).not.toContain('NL00BANK0123456789');
    expect(rawJson).not.toContain('search hit');
    expect(rawJson).not.toContain('msg_settled');
    expect(rawJson).not.toContain('msg_local-pending');
    expect(rawJson).not.toContain('msg_local-thread-1');
    expect(rawJson).not.toContain('Optimistic body');
    expect(rawJson).not.toContain('Revoked channel secret');
    expect(rawJson).not.toContain('VAULT-ETAG-LEAK');
    expect(rawJson).not.toContain('msg_settled_etag');
    expect(isPersistedEtagKey('vault.list\n{}')).toBe(false);
    expect(isPersistedEtagKey('me.get\n{}')).toBe(true);

    const saved = await saveBrowserSnapshot({
      storageScope: STORAGE_A,
      queryClient: qc,
      session,
      scope: SCOPE_A,
      locale: 'nl-NL',
    });
    expect(saved).toBe(true);

    // Verify stored WebCrypto key is non-extractable.
    const storedKey = (await readRawRecord('whombat-cache-keys', 'keys', 'aes-gcm-v1')) as CryptoKey;
    expect(storedKey).toBeDefined();
    expect(storedKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', storedKey)).rejects.toThrow();

    // Verify IndexedDB snapshot ciphertext contains no plaintext.
    const rawRec = (await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)) as {
      iv: Uint8Array;
      ct: ArrayBuffer;
    };
    expect(rawRec).toBeDefined();
    const ctText = new TextDecoder().decode(new Uint8Array(rawRec.ct));
    expect(ctText).not.toContain('Top secret quarterly review title');
    expect(ctText).not.toContain('Mara Okafor');

    // Hydrate into a fresh QueryClient and verify stale-on-hydrate (dataUpdatedAt === 1) + allowlisted ETags.
    const qc2 = new QueryClient();
    const s2 = fakeSessionWithEtags();
    const hydrated = await hydrateBrowserSnapshot({
      storageScope: STORAGE_A,
      expectedOrgId: SCOPE_A.orgId,
      expectedAccountId: SCOPE_A.accountId,
      queryClient: qc2,
      session: s2.session,
    });
    expect(hydrated).toEqual({ scope: SCOPE_A, locale: 'nl-NL' });
    const meState = qc2.getQueryState(['whombat', 'me.get', {}, {}]);
    expect(meState?.data).toMatchObject({ accountId: 'acc_mara' });
    expect(meState?.dataUpdatedAt).toBe(1);
    expect(s2.readEtags().map((e) => e.key)).toEqual([etagKey(ME_KEY)]);
  });

  it('rejects cross-scope ciphertext replay (AAD tamper), account mismatch, and expired snapshots', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_mara' });
    await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A, now: 1_000_000 });

    // Tamper: copy Box A's raw ciphertext into Box B's storage key. AAD must fail decryption!
    const recA = await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A);
    await writeRawRecord('whombat-cache-v1', 'snapshots', STORAGE_B, recA);

    const qcReplay = new QueryClient();
    expect(
      await hydrateBrowserSnapshot({
        storageScope: STORAGE_B,
        expectedOrgId: SCOPE_B.orgId,
        expectedAccountId: SCOPE_B.accountId,
        queryClient: qcReplay,
        now: 1_000_500,
      }),
    ).toBeNull();

    // Account mismatch rejects and deletes Box A's snapshot.
    const qcWrongAcc = new QueryClient();
    expect(
      await hydrateBrowserSnapshot({
        storageScope: STORAGE_A,
        expectedOrgId: SCOPE_A.orgId,
        expectedAccountId: 'acc_someone_else',
        queryClient: qcWrongAcc,
        now: 1_000_500,
      }),
    ).toBeNull();
    expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();

    // Expired snapshot (> 7 days) is discarded.
    await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A, now: 1_000_000 });
    const qcExpired = new QueryClient();
    expect(
      await hydrateBrowserSnapshot({
        storageScope: STORAGE_A,
        expectedOrgId: SCOPE_A.orgId,
        expectedAccountId: SCOPE_A.accountId,
        queryClient: qcExpired,
        now: 1_000_000 + BROWSER_CACHE_MAX_AGE_MS + 1000,
      }),
    ).toBeNull();
  });

  it('encrypts raster image blobs, refuses non-images, enforces authzGeneration, and supports per-box vs full wipe', async () => {
    let scopeA: CacheScope | null = SCOPE_A;
    const scopeB: CacheScope | null = SCOPE_B;
    const storeA = createBrowserBlobStore({ storageScope: STORAGE_A, getScope: () => scopeA });
    const storeB = createBrowserBlobStore({ storageScope: STORAGE_B, getScope: () => scopeB });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    await storeA.put('att:img1', {
      bytes: pngBytes,
      meta: { contentType: 'image/png', size: pngBytes.byteLength, name: 'photo.png', sha256: null },
    });
    await storeB.put('att:imgB', {
      bytes: pngBytes,
      meta: { contentType: 'image/png', size: pngBytes.byteLength, name: 'boxb.png', sha256: null },
    });
    // SVG / HTML must never be persisted.
    await storeA.put('att:svg1', {
      bytes: new TextEncoder().encode('<svg/>'),
      meta: { contentType: 'image/svg+xml', size: 6, name: 'vec.svg', sha256: null },
    });

    const hitA = await storeA.get('att:img1');
    expect(hitA?.bytes).toEqual(pngBytes);
    expect(await storeA.get('att:svg1')).toBeNull();

    // Changing authzGeneration refuses cached blob.
    scopeA = { ...SCOPE_A, authzGeneration: SCOPE_A.authzGeneration + 1 };
    expect(await storeA.get('att:img1')).toBeNull();
    scopeA = SCOPE_A;

    // Per-box wipe deletes Box A only; Box B survives.
    await clearBoxBrowserCache(STORAGE_A);
    expect(await storeA.get('att:img1')).toBeNull();
    expect((await storeB.get('att:imgB'))?.bytes).toEqual(pngBytes);

    // Full cryptographic wipe deletes the AES-GCM key and all stores, without echoing back into the same tab.
    const notified: unknown[] = [];
    const off = watchBrowserCacheWipe((msg) => notified.push(msg));
    await wipeAllBrowserCache();
    await flushBroadcastChannel();
    expect(await readRawRecord('whombat-cache-keys', 'keys', 'aes-gcm-v1')).toBeUndefined();
    expect(await storeB.get('att:imgB')).toBeNull();
    // Same-tab wipe must NOT echo back to this tab's watcher (prevents self-clobber on authz_changed).
    expect(notified).toEqual([]);

    // A wipe broadcast from ANOTHER tab (different sender id) IS delivered to this tab's watcher.
    const otherTab = new BroadcastChannel('whombat:browser-cache');
    otherTab.postMessage({ type: 'wipe_all', sender: 'other-tab-id' });
    await flushBroadcastChannel();
    otherTab.close();
    off();
    expect(notified).toEqual([{ type: 'wipe_all' }]);
  });

  it('refuses stale authzGeneration before mutating QueryClient or session ETags, and avoids double decrypt via one-shot handoff', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_mara', name: 'Mara' });
    const { session: srcSession } = fakeSessionWithEtags([
      { key: 'me.get\n{}', etag: '"e1"', value: { accountId: 'acc_mara' }, bytes: 64 },
    ]);
    await saveBrowserSnapshot({
      storageScope: STORAGE_A,
      queryClient: qc,
      session: srcSession,
      scope: SCOPE_A,
    });

    const decryptSpy = vi.spyOn(crypto.subtle, 'decrypt');
    const preRead = await readBrowserCachedScope({
      storageScope: STORAGE_A,
      expectedOrgId: SCOPE_A.orgId,
      expectedAccountId: SCOPE_A.accountId,
    });
    expect(preRead).toEqual(SCOPE_A);
    expect(decryptSpy).toHaveBeenCalledTimes(1);

    const targetQc = new QueryClient();
    const { session: targetSession, readEtags } = fakeSessionWithEtags([]);
    const notified: unknown[] = [];
    const off = watchBrowserCacheWipe((m) => notified.push(m));
    const hydrated = await hydrateBrowserSnapshot({
      storageScope: STORAGE_A,
      expectedOrgId: SCOPE_A.orgId,
      expectedAccountId: SCOPE_A.accountId,
      validateScope: (sc) => (sc.authzGeneration === SCOPE_A.authzGeneration + 1 ? 'apply' : 'stale'),
      queryClient: targetQc,
      session: targetSession,
    });
    await whenBrowserCacheWipesSettled();
    await flushBroadcastChannel();
    off();
    // Consumed the prefetched decrypted snapshot without decrypting a second time.
    expect(decryptSpy).toHaveBeenCalledTimes(1);
    expect(hydrated).toBeNull();
    // Neither QueryClient nor session ETags were mutated, and local cleanup did not broadcast a cross-tab wipe.
    expect(targetQc.getQueryData(['whombat', 'me.get', {}, {}])).toBeUndefined();
    expect(readEtags()).toEqual([]);
    expect(notified).toEqual([]);
    expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
  });

  it('prevents existing savers and blob stores from recreating the cache key or writing after wipeAllBrowserCache', async () => {
    const qc = new QueryClient();
    const { session } = fakeSessionWithEtags([]);
    const listeners = new Map<string, Set<() => void>>();
    vi.stubGlobal('window', {
      addEventListener: (ev: string, fn: () => void) => {
        const set = listeners.get(ev) ?? new Set();
        set.add(fn);
        listeners.set(ev, set);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    });
    try {
      const stop = startBrowserSnapshotPersistence({
        storageScope: STORAGE_A,
        queryClient: qc,
        session,
        getScope: () => SCOPE_A,
        getLocale: () => 'en-US',
      });
      const blobStore = createBrowserBlobStore({ storageScope: STORAGE_A, getScope: () => SCOPE_A });
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);

      // Seed disk before sign-out wipe, then dirty the query cache to simulate pending writes.
      qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_mara', name: 'Mara' });
      await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, session, scope: SCOPE_A });
      await blobStore.put('att:before', {
        bytes: pngBytes,
        meta: { contentType: 'image/png', size: pngBytes.byteLength, name: 'a.png', sha256: null },
      });
      expect(await readRawRecord('whombat-cache-keys', 'keys', 'aes-gcm-v1')).toBeDefined();

      qc.setQueryData(['whombat', 'chats.threads', { burrow: 'hq' }, { room: 'chat', state: 'open' }], {
        pages: [{ threads: [{ rootId: 'msg_1', title: 'Private chat after wipe' }], next: null }],
        pageParams: [undefined],
      });

      // Sign-out wipes before control.signOut() returns and before React unmounts the bundle.
      await wipeAllBrowserCache();
      // Late pagehide flush, late query update, and late image put must all be no-ops and never create a key.
      for (const fn of listeners.get('pagehide') ?? []) fn();
      qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_mara', name: 'Mara 2' });
      await blobStore.put('att:after', {
        bytes: pngBytes,
        meta: { contentType: 'image/png', size: pngBytes.byteLength, name: 'b.png', sha256: null },
      });
      await whenBrowserCacheWipesSettled();
      stop();

      expect(await readRawRecord('whombat-cache-keys', 'keys', 'aes-gcm-v1')).toBeUndefined();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
      expect(await readRawRecord('whombat-cache-v1', 'blobs', `${STORAGE_A}\natt:after`)).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('writeCachedCloudSession, loadCachedCloudSession, and watchCrossTabCloudSignOut guard direct-door, boot races, account switches, and rekey', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    });
    try {
      const qc = new QueryClient();
      qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_direct', name: 'Direct' });
      await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });

      // 1. Account-free / direct-door boot: no prior cloud account, Control resolves null → cache MUST survive!
      writeCachedCloudSession(null);
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeDefined();

      // 2. Signed-in cloud account A → resolved null (401) → MUST wipe browser cache!
      const sessionA = {
        account: { accountId: 'acc_a', email: 'a@example.com', name: 'A' },
        orgs: [],
      } as never;
      const sessionB = {
        account: { accountId: 'acc_b', email: 'b@example.com', name: 'B' },
        orgs: [],
      } as never;
      store.set('whombat:cloud-token', 'tok_a');
      writeCachedCloudSession(sessionA);
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeDefined();
      writeCachedCloudSession(null);
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();

      // 3. Account A → Account B switch wipes A's cache and cross-tab listener does NOT delete B's CLOUD_META_KEY.
      await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });
      writeCachedCloudSession(sessionA);
      let tab2SignedOut = 0;
      const offTab2 = watchCrossTabCloudSignOut(
        () => 'acc_a',
        () => {
          tab2SignedOut += 1;
        },
      );
      store.set('whombat:cloud-token', 'tok_b');
      writeCachedCloudSession(sessionB);
      // Simulate another tab receiving the wipe_all after B was written.
      const otherTab = new BroadcastChannel('whombat:browser-cache');
      otherTab.postMessage({ type: 'wipe_all', sender: 'tab-1-sender' });
      await flushBroadcastChannel();
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
      expect(tab2SignedOut).toBe(1);
      expect(JSON.parse(store.get('whombat:cloud-session-meta') ?? '{}').account?.accountId).toBe('acc_b');
      offTab2();

      // 4. Same-account rekey() wipe_all must NOT sign out another tab on the same cloud account.
      let rekeySignedOut = 0;
      const offRekey = watchCrossTabCloudSignOut(
        () => 'acc_b',
        () => {
          rekeySignedOut += 1;
        },
      );
      otherTab.postMessage({ type: 'wipe_all', sender: 'tab-1-rekey' });
      await flushBroadcastChannel();
      expect(rekeySignedOut).toBe(0);
      offRekey();
      otherTab.close();

      // 5. Boot control.session() race: sign-out before boot resolves ignores late 200 OK for Account A.
      let resolveBoot!: (v: typeof sessionA | null) => void;
      let cloudState: unknown = sessionA;
      const cancelBoot = loadCachedCloudSession(
        () =>
          new Promise((r) => {
            resolveBoot = r;
          }),
        (updater) => {
          cloudState = updater(cloudState as never);
        },
      );
      clearCachedCloudSessionLocally();
      cloudState = null;
      resolveBoot(sessionA);
      await Promise.resolve();
      await Promise.resolve();
      cancelBoot();
      expect(cloudState).toBeNull();
      expect(store.get('whombat:cloud-session-meta')).toBeUndefined();

      // 6. Transient control.session() rejection preserves cached session (only clears 'loading').
      let rejectBoot!: (e: Error) => void;
      let cachedCloud: unknown = sessionB;
      const cancelErr = loadCachedCloudSession(
        () =>
          new Promise((_, rej) => {
            rejectBoot = rej;
          }),
        (updater) => {
          cachedCloud = updater(cachedCloud as never);
        },
      );
      rejectBoot(new Error('503 service unavailable'));
      await Promise.resolve();
      await Promise.resolve();
      cancelErr();
      expect(cachedCloud).toBe(sessionB);

      // 7. Local-only clear removes metadata without wiping storage.
      await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });
      clearCachedCloudSessionLocally();
      await whenBrowserCacheWipesSettled();
      expect(store.get('whombat:cloud-session-meta')).toBeUndefined();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeDefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('aborts an in-flight snapshot write when wipeAllBrowserCache fires concurrently', async () => {
    const qc = new QueryClient();
    qc.setQueryData(['whombat', 'me.get', {}, {}], { accountId: 'acc_mara', name: 'Mara' });
    // Intercept encrypt to trigger a concurrent full wipe mid-flight.
    const realEncrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      const res = await realEncrypt(...args);
      await wipeAllBrowserCache();
      return res;
    });

    const saved = await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });
    expect(saved).toBe(false);
    expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
    expect(await withHydrationTimeout(new Promise(() => {}), 10)).toBeNull();
  });
});

describe('the shared saved-read policy on the web', () => {
  const THREADS_KEY = [
    'whombat',
    'chats.threads',
    { burrow: 'hq' },
    { room: 'chat', state: 'open' },
    'infinite',
  ];
  const AGENT_KEY = ['whombat', 'agent.get', { burrow: 'hq' }, {}];
  const fail = (qc: QueryClient, queryKey: unknown[], error: unknown) =>
    qc.fetchQuery({ queryKey, queryFn: () => Promise.reject(error), retry: false }).catch(() => {});
  const refused = () => new ApiError(403, 'forbidden', 'Not yours.', null, 'me.get');
  const restore = async (session?: ApplianceSession) => {
    const qc = new QueryClient();
    const hydrated = await hydrateBrowserSnapshot({
      storageScope: STORAGE_A,
      expectedOrgId: SCOPE_A.orgId,
      expectedAccountId: SCOPE_A.accountId,
      queryClient: qc,
      ...(session && { session }),
    });
    return { qc, hydrated };
  };

  it('a refresh that failed keeps the stored version offline, and leaves when refused; nothing left removes the snapshot', async () => {
    const qc = new QueryClient();
    qc.setQueryData(ME_KEY, { accountId: 'acc_mara', name: 'Held' });
    qc.setQueryData(AGENT_KEY, { agent: { handle: 'neo' } });
    await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });
    // Changed here, then its refresh couldn't reach the box: the snapshot keeps what it stored.
    qc.setQueryData(ME_KEY, { accountId: 'acc_mara', name: 'Since' });
    await fail(qc, ME_KEY, new NetworkError('me.get', null));
    expect(await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A })).toBe(
      true,
    );
    const offline = await restore();
    expect(offline.qc.getQueryData(ME_KEY)).toMatchObject({ name: 'Held' });
    expect(offline.qc.getQueryState(ME_KEY)?.dataUpdatedAt).toBe(1);
    // The box refuses both now: nothing is left to keep, and the stored snapshot goes.
    await fail(qc, ME_KEY, refused());
    await fail(qc, AGENT_KEY, refused());
    expect(await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A })).toBe(
      true,
    );
    expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
  });

  it('an earlier version’s snapshot: what this one leaves out, and its ETags, stay unread', async () => {
    const qc = new QueryClient();
    qc.setQueryData(ME_KEY, { accountId: 'acc_mara' });
    await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A });
    const cryptoKey = (await readRawRecord('whombat-cache-keys', 'keys', 'aes-gcm-v1')) as CryptoKey;
    const writeOlder = async (queries: unknown[], etags: PersistedEtagEntry[]) => {
      const older = { v: 1, savedAt: Date.now(), scope: SCOPE_A, state: { mutations: [], queries }, etags };
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(`whombat:snapshot:v1:${STORAGE_A}`) },
        cryptoKey,
        new TextEncoder().encode(JSON.stringify(older)),
      );
      await writeRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A, { iv, ct, savedAt: Date.now() });
      resetBrowserCacheKeyForTests();
    };
    const entry = (queryKey: unknown[], data: unknown, state: object = {}) => ({
      queryKey,
      queryHash: JSON.stringify(queryKey),
      state: {
        data,
        dataUpdatedAt: 100,
        errorUpdatedAt: 0,
        status: 'success',
        fetchStatus: 'idle',
        ...state,
      },
    });
    const settled = ['whombat', 'chats.threads', { burrow: 'hq' }, { room: 'chat', state: 'settled' }];
    await writeOlder(
      [
        entry(ME_KEY, { accountId: 'acc_mara', name: 'Kept' }),
        entry(settled, { threads: ['settled-row'] }),
        entry(['whombat', 'channels.list', { burrow: 'hq' }, { archived: true }], {
          channels: ['archived-row'],
        }),
        entry(['whombat', 'messages.thread', { burrow: 'hq', messageId: 'msg_local-1' }, {}], {
          messages: [],
        }),
        entry(['whombat', 'homeBox', { call: 'overview' }, {}], { rooms: ['home-box-row'] }),
        entry(AGENT_KEY, { agent: 'refresh failed' }, { errorUpdatedAt: 500 }),
      ],
      [
        { key: etagKey(ME_KEY), etag: '"m"', value: { accountId: 'acc_mara' }, bytes: 10 },
        { key: etagKey(settled), etag: '"t"', value: { threads: ['settled-etag'] }, bytes: 10 },
      ],
    );
    const s2 = fakeSessionWithEtags();
    const { qc: restored, hydrated } = await restore(s2.session);
    expect(hydrated?.scope).toEqual(SCOPE_A);
    expect(
      restored
        .getQueryCache()
        .getAll()
        .map((q) => q.queryKey[1]),
    ).toEqual(['me.get']);
    expect(s2.readEtags().map((e) => e.key)).toEqual([etagKey(ME_KEY)]);

    // Nothing in it is kept any more: it goes.
    await writeOlder([entry(['whombat', 'homeBox', { call: 'overview' }, {}], { rooms: [] })], []);
    expect((await restore()).hydrated).toBeNull();
    expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
  });

  it('drops another tab’s snapshot on refusal even without a local copy, but keeps it on a timeout', async () => {
    const other = new QueryClient();
    other.setQueryData(ME_KEY, { accountId: 'acc_mara' });
    expect(await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: other, scope: SCOPE_A })).toBe(
      true,
    );
    resetBrowserCacheKeyForTests();
    const qc = new QueryClient();
    const stop = startBrowserSnapshotPersistence({
      storageScope: STORAGE_A,
      queryClient: qc,
      session: fakeSessionWithEtags().session,
      getScope: () => SCOPE_A,
      getLocale: () => undefined,
    });
    try {
      await fail(qc, ME_KEY, new NetworkError('me.get', null));
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeDefined();
      await fail(qc, ME_KEY, refused());
      await whenBrowserCacheWipesSettled();
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
    } finally {
      stop();
    }
  });

  it('does not wipe another tab’s copy for an archived answer it never saved', async () => {
    const other = new QueryClient();
    other.setQueryData(ME_KEY, { accountId: 'acc_mara' });
    await saveBrowserSnapshot({ storageScope: STORAGE_A, queryClient: other, scope: SCOPE_A });
    resetBrowserCacheKeyForTests();
    const qc = new QueryClient();
    const stop = startBrowserSnapshotPersistence({
      storageScope: STORAGE_A,
      queryClient: qc,
      session: fakeSessionWithEtags().session,
      getScope: () => SCOPE_A,
      getLocale: () => undefined,
    });
    try {
      qc.setQueryData(['whombat', 'conversations.get', { burrow: 'hq', conversationId: 'conv_hidden' }, {}], {
        conversation: { id: 'conv_hidden', archived: true },
      });
      await whenBrowserCacheWipesSettled();
      expect((await restore()).qc.getQueryData(ME_KEY)).toBeDefined();
    } finally {
      stop();
    }
  });

  it('does not save the stale in-memory answer again after a refusal arrives from a second tab', async () => {
    const qc = new QueryClient();
    const session = fakeSessionWithEtags().session;
    const input = { storageScope: STORAGE_A, queryClient: qc, scope: SCOPE_A };
    qc.setQueryData(ME_KEY, { accountId: 'acc_mara' });
    qc.setQueryData(AGENT_KEY, { agent: 'allowed' });
    const stop = startBrowserSnapshotPersistence({
      ...input,
      session,
      getScope: () => SCOPE_A,
      getLocale: () => undefined,
    });
    await saveBrowserSnapshot(input);
    const second = new BroadcastChannel('whombat:browser-cache');
    try {
      second.postMessage({ type: 'refused_read', storageScope: STORAGE_A, endpoint: 'me.get' });
      await flushBroadcastChannel();
      // The receiving tab must replace any late write without needing another query event.
      await expect.poll(async () => (await restore()).qc.getQueryData(ME_KEY)).toBeUndefined();
      const stored = (await restore()).qc;
      expect(stored.getQueryData(ME_KEY)).toBeUndefined();
      expect(stored.getQueryData(AGENT_KEY)).toBeDefined();
      await qc.fetchQuery({
        queryKey: ME_KEY,
        queryFn: async () => ({ accountId: 'acc_mara', name: 'New answer' }),
      });
      await saveBrowserSnapshot(input);
      expect((await restore()).qc.getQueryData(ME_KEY)).toMatchObject({ name: 'New answer' });
    } finally {
      second.close();
      stop();
    }
  });

  it('saving waits for a change made here to be answered; a stored read the box refuses leaves soon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // The stores exist before the test reads them raw (a raw read would create an empty database).
      await clearBoxBrowserCache(STORAGE_A);
      const qc = new QueryClient();
      const { session } = fakeSessionWithEtags();
      const stop = startBrowserSnapshotPersistence({
        storageScope: STORAGE_A,
        queryClient: qc,
        session,
        getScope: () => SCOPE_A,
        getLocale: () => undefined,
      });
      let answer: () => void = () => {};
      const answered = new Promise<void>((ok) => (answer = ok));
      const done = new MutationObserver(qc, { mutationFn: () => answered }).mutate();
      const threads = (title: string) => ({
        pages: [{ threads: [{ rootId: 'msg_1', title }], next: null }],
        pageParams: [undefined],
      });
      qc.setQueryData(THREADS_KEY, threads('Shown before the box answered'));
      await vi.advanceTimersByTimeAsync(200);
      expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined();
      qc.setQueryData(THREADS_KEY, threads('Confirmed'));
      answer();
      await done;
      await vi.waitFor(async () =>
        expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeDefined(),
      );
      expect(JSON.stringify((await restore()).qc.getQueryData(THREADS_KEY))).toContain('Confirmed');

      let confirmChange: () => void = () => {};
      const pending = new Promise<void>((ok) => (confirmChange = ok));
      const second = new MutationObserver(qc, { mutationFn: () => pending }).mutate();
      try {
        await fail(qc, THREADS_KEY, refused());
        await vi.waitFor(async () =>
          expect(await readRawRecord('whombat-cache-v1', 'snapshots', STORAGE_A)).toBeUndefined(),
        );
      } finally {
        confirmChange();
        await second;
      }
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
