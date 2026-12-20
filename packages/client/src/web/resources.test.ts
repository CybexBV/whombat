import { describe, expect, it, vi } from 'vitest';
import { type ApplianceSession, type ResourceStream, StreamError } from '../session';
import { createObjectUrlCache, type ResourceBlobStore, type StoredResourceBlob } from './resources';

/** A session whose downloads fail with each error in `failures`, in turn, then succeed. */
function session(failures: Error[]) {
  let opens = 0;
  const bytes = new TextEncoder().encode('a photo');
  const s = {
    async openResource(): Promise<ResourceStream> {
      opens += 1;
      const failure = failures.shift();
      if (failure) throw failure;
      return {
        meta: { contentType: 'image/png', size: bytes.byteLength, name: 'a.png', sha256: null },
        chunks: (async function* () {
          yield bytes;
        })(),
        cancel() {},
      } as unknown as ResourceStream;
    },
  } as unknown as ApplianceSession;
  return { s, opens: () => opens };
}

const ref = { kind: 'attachment', burrow: 'b', attachmentId: 'att_1' } as const;

describe('object URL cache: a download whose connection dropped (open-speed.md AP-4403)', () => {
  it('is fetched once more, so the picture still comes', async () => {
    const { s, opens } = session([new StreamError('lost', 'The connection dropped (lost).')]);
    const cache = createObjectUrlCache(() => s);
    const entry = await cache.get(ref);
    expect(entry.size).toBe(7);
    expect(opens()).toBe(2);
  });

  it('is fetched only once more', async () => {
    const lost = () => new StreamError('lost', 'The connection dropped (lost).');
    const { s, opens } = session([lost(), lost()]);
    const cache = createObjectUrlCache(() => s);
    await expect(cache.get(ref)).rejects.toMatchObject({ code: 'lost' });
    expect(opens()).toBe(2);
  });

  it('is not fetched again for any other failure', async () => {
    const { s, opens } = session([new StreamError('not_found', 'Download failed (not_found).')]);
    const cache = createObjectUrlCache(() => s);
    await expect(cache.get(ref)).rejects.toMatchObject({ code: 'not_found' });
    expect(opens()).toBe(1);
  });
});

/** A session whose downloads wait until `finish()`; `cancelled()`: whether the first one was cancelled. */
function slowSession() {
  let finish = () => {};
  const done = new Promise<void>((r) => {
    finish = r;
  });
  const signals: (AbortSignal | undefined)[] = [];
  const bytes = new TextEncoder().encode('a photo');
  const s = {
    async openResource(_ref: unknown, options: { signal?: AbortSignal } = {}): Promise<ResourceStream> {
      const signal = options.signal;
      signals.push(signal);
      await done;
      if (signal?.aborted) throw new StreamError('cancelled', 'cancelled');
      return {
        meta: { contentType: 'image/png', size: bytes.byteLength, name: 'a.png', sha256: null },
        chunks: (async function* () {
          yield bytes;
        })(),
        cancel() {},
      } as unknown as ResourceStream;
    },
  } as unknown as ApplianceSession;
  return { s, finish, cancelled: () => !!signals[0]?.aborted, opens: () => signals.length };
}

describe('object URL cache: callers who stop waiting', () => {
  it('a caller who stops doesn’t cancel the download another caller waits for', async () => {
    const { s, finish, cancelled } = slowSession();
    const cache = createObjectUrlCache(() => s);
    const first = new AbortController();
    const one = cache.get(ref, { signal: first.signal });
    const two = cache.get(ref, { signal: new AbortController().signal });
    first.abort();
    await expect(one).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    expect((await two).size).toBe(7);
    expect(cancelled()).toBe(false);
    expect(cache.peek(ref)?.size).toBe(7);
  });

  it('the download is cancelled once nobody waits for it, and the next caller starts afresh', async () => {
    const { s, finish, cancelled, opens } = slowSession();
    const cache = createObjectUrlCache(() => s);
    const a = new AbortController();
    const b = new AbortController();
    const one = cache.get(ref, { signal: a.signal });
    const two = cache.get(ref, { signal: b.signal });
    a.abort();
    expect(cancelled()).toBe(false);
    b.abort();
    expect(cancelled()).toBe(true);
    await expect(Promise.all([one, two])).rejects.toMatchObject({ name: 'AbortError' });
    const again = cache.get(ref);
    finish();
    expect((await again).size).toBe(7);
    expect(opens()).toBe(2);
  });

  it('a caller already stopped gets nothing and starts nothing', async () => {
    const { s, opens } = session([]);
    const cache = createObjectUrlCache(() => s);
    const stopped = new AbortController();
    stopped.abort();
    await expect(cache.get(ref, { signal: stopped.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(opens()).toBe(0);
  });
});

describe('object URL cache: encrypted persistent raster image store', () => {
  it('serves cached raster attachments across reloads, preserves store on dispose(), and wipes on clear()', async () => {
    const backing = new Map<string, StoredResourceBlob>();
    const clearSpy = vi.fn(() => {
      backing.clear();
    });
    const store: ResourceBlobStore = {
      get: async (k) => backing.get(k) ?? null,
      put: async (k, v) => {
        backing.set(k, v);
      },
      clear: clearSpy,
    };

    const { s, opens } = session([]);
    const cache1 = createObjectUrlCache(() => s, { store });
    const first = await cache1.get(ref);
    expect(first.size).toBe(7);
    expect(opens()).toBe(1);
    // Allow background store write microtask to complete.
    await Promise.resolve();
    expect(backing.size).toBe(1);

    // dispose() drops in-memory URLs without clearing the persistent store.
    cache1.dispose();
    expect(cache1.peek(ref)).toBeUndefined();
    expect(clearSpy).not.toHaveBeenCalled();

    // A fresh cache instance (reload / 2nd tab) serves directly from store without calling openResource().
    const cache2 = createObjectUrlCache(() => s, { store });
    const second = await cache2.get(ref);
    expect(second.size).toBe(7);
    expect(opens()).toBe(1);

    // Security clear() wipes both memory and persistent store.
    await cache2.clear('revoked');
    expect(clearSpy).toHaveBeenCalledWith('revoked');
    expect(backing.size).toBe(0);
  });

  it('stays reusable on the same instance after demote dispose() and reloads from persistent store on re-promote', async () => {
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
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL');
    try {
      const { s, opens } = session([]);
      const cache = createObjectUrlCache(() => s, { store });

      const first = await cache.get(ref);
      expect(first.size).toBe(7);
      expect(cache.size()).toBe(7);
      expect(opens()).toBe(1);
      await Promise.resolve();
      expect(backing.size).toBe(1);

      // Demote: dispose revokes object URLs and drops in-memory bytes without touching the persistent store.
      cache.dispose();
      expect(cache.size()).toBe(0);
      expect(cache.peek(ref)).toBeUndefined();
      expect(revokeSpy).toHaveBeenCalledWith(first.url);

      // Re-promote: the same cache instance allocates a fresh object URL from the persistent store with zero network calls.
      const reloaded = await cache.get(ref);
      expect(reloaded.size).toBe(7);
      expect(reloaded.url).not.toBe(first.url);
      expect(cache.size()).toBe(7);
      expect(cache.peek(ref)).toBe(reloaded);
      expect(opens()).toBe(1);
    } finally {
      revokeSpy.mockRestore();
    }
  });

  it('aborts in-flight downloads on dispose() and allows fresh downloads afterwards', async () => {
    const { s, finish, cancelled, opens } = slowSession();
    const cache = createObjectUrlCache(() => s);
    const pending = cache.get(ref);
    cache.dispose();
    expect(cancelled()).toBe(true);
    finish();
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
    expect(cache.size()).toBe(0);

    const after = await cache.get(ref);
    expect(after.size).toBe(7);
    expect(opens()).toBe(2);
  });
});
