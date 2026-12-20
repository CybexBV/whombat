import type { ApplianceSession, ResourceStream } from '@whombat/client/session';
import { createObjectUrlCache, type ResourceBlobStore, type StoredResourceBlob } from '@whombat/client/web';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKGROUND_ETAG_MAX_BYTES,
  BACKGROUND_ETAG_MAX_ENTRIES,
  type ManagedBundleMemoryEntry,
  trimDemotedBundles,
} from './bundleMemory';

function fakeSessionWithResources() {
  let opens = 0;
  const trimEtags = vi.fn();
  const bytes = new TextEncoder().encode('photo-bytes');
  const session = {
    trimEtags,
    async openResource(): Promise<ResourceStream> {
      opens += 1;
      return {
        meta: { contentType: 'image/png', size: bytes.byteLength, name: 'pic.png', sha256: null },
        chunks: (async function* () {
          yield bytes;
        })(),
        cancel() {},
      } as unknown as ResourceStream;
    },
  } as unknown as ApplianceSession;
  return { session, trimEtags, opens: () => opens };
}

describe('pooled Whombat demotion memory cleanup', () => {
  let nextUrl = 0;
  let revoked: string[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    nextUrl = 0;
    revoked = [];
    URL.createObjectURL = vi.fn(() => `blob:test-${++nextUrl}`);
    URL.revokeObjectURL = vi.fn((url: string) => {
      revoked.push(url);
    });
  });

  afterEach(() => {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  });

  it('disposes object URLs and trims ETag cache on demote, and reloads from persistent store on re-promote', async () => {
    const backing = new Map<string, StoredResourceBlob>();
    const store: ResourceBlobStore = {
      get: async (k) => backing.get(k) ?? null,
      put: async (k, v) => {
        backing.set(k, v);
      },
      clear: () => {
        backing.clear();
      },
    };
    const a = fakeSessionWithResources();
    const b = fakeSessionWithResources();
    const cacheA = createObjectUrlCache(() => a.session, { store });
    const cacheB = createObjectUrlCache(() => b.session);
    const ref = { kind: 'attachment', burrow: 'main', attachmentId: 'att_1' } as const;

    const first = await cacheA.get(ref);
    await Promise.resolve();
    expect(cacheA.size()).toBe(first.size);
    expect(a.opens()).toBe(1);

    const bundles = new Map<ApplianceSession, ManagedBundleMemoryEntry>([
      [a.session, { device: 'box-a', services: { resources: cacheA } }],
      [b.session, { device: 'box-b', services: { resources: cacheB } }],
    ]);

    // While box-a is focused, box-a stays untouched and box-b is demoted.
    trimDemotedBundles(bundles, { kind: 'box', device: 'box-a' });
    expect(cacheA.peek(ref)).toBe(first);
    expect(revoked).toEqual([]);
    expect(a.trimEtags).not.toHaveBeenCalled();
    expect(b.trimEtags).toHaveBeenCalledWith(BACKGROUND_ETAG_MAX_ENTRIES, BACKGROUND_ETAG_MAX_BYTES);

    // Demote box-a by focusing box-b: box-a disposes its blob URLs and trims ETags once.
    trimDemotedBundles(bundles, { kind: 'box', device: 'box-b' });
    expect(cacheA.size()).toBe(0);
    expect(cacheA.peek(ref)).toBeUndefined();
    expect(revoked).toEqual([first.url]);
    expect(a.trimEtags).toHaveBeenCalledTimes(1);
    expect(a.trimEtags).toHaveBeenCalledWith(BACKGROUND_ETAG_MAX_ENTRIES, BACKGROUND_ETAG_MAX_BYTES);

    // Calling again while still demoted does not re-dispose or re-trim.
    trimDemotedBundles(bundles, { kind: 'box', device: 'box-b' });
    expect(a.trimEtags).toHaveBeenCalledTimes(1);

    // Re-promote box-a: object URL reloads cleanly from IndexedDB backing store without a network fetch.
    trimDemotedBundles(bundles, { kind: 'box', device: 'box-a' });
    const reloaded = await cacheA.get(ref);
    expect(reloaded.size).toBe(first.size);
    expect(reloaded.url).not.toBe(first.url);
    expect(a.opens()).toBe(1);

    // All Whombats keeps every box rendered, so neither box is demoted.
    trimDemotedBundles(bundles, { kind: 'all' });
    expect(cacheA.peek(ref)).toBe(reloaded);
    expect(a.trimEtags).toHaveBeenCalledTimes(1);

    // Switching to Home demotes all Whombats.
    trimDemotedBundles(bundles, { kind: 'home' });
    expect(cacheA.size()).toBe(0);
    expect(revoked).toEqual([first.url, reloaded.url]);
    expect(a.trimEtags).toHaveBeenCalledTimes(2);
  });
});
