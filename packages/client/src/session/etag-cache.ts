/**
 * Bounded per-session LRU cache for conditional read ETags (`secure.ts`).
 * Supports shrinking to smaller limits when a pooled Whombat moves to the background.
 */
import type { EtagEntry } from './secure-requests';
import type { PersistedEtagEntry } from './types';

const DEFAULT_MAX_ENTRIES = 128;
const DEFAULT_MAX_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 1024 * 1024;

export interface SessionEtagCache {
  readonly map: Map<string, EtagEntry>;
  remember(key: string, etag: string, value: unknown, knownBytes?: number): void;
  delete(key: string): void;
  clear(): void;
  /** Evicts oldest entries until both count and estimated byte totals fit within the given limits. */
  trim(maxEntries?: number, maxBytes?: number): void;
  exportEntries(): PersistedEtagEntry[];
  hydrate(entries: readonly PersistedEtagEntry[]): void;
}

export function createSessionEtagCache(
  options: { maxEntries?: number; maxBytes?: number; maxEntryBytes?: number } = {},
): SessionEtagCache {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const map = new Map<string, EtagEntry>();
  let totalBytes = 0;

  function clear() {
    map.clear();
    totalBytes = 0;
  }

  function del(key: string) {
    const prev = map.get(key);
    if (!prev) return;
    totalBytes = Math.max(0, totalBytes - prev.bytes);
    map.delete(key);
  }

  function estimateBytes(value: unknown): number {
    try {
      const s = JSON.stringify(value ?? null);
      return s ? s.length * 2 : 8;
    } catch {
      return maxEntryBytes + 1;
    }
  }

  function trim(targetEntries = maxEntries, targetBytes = maxBytes) {
    const entryLimit = Math.max(0, targetEntries);
    const byteLimit = Math.max(0, targetBytes);
    while ((map.size > entryLimit || totalBytes > byteLimit) && map.size > 0) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      del(oldest);
    }
  }

  function remember(key: string, etag: string, value: unknown, knownBytes?: number) {
    const bytes = knownBytes ?? estimateBytes(value);
    if (bytes > maxEntryBytes) {
      del(key);
      return;
    }
    del(key);
    while ((map.size >= maxEntries || totalBytes + bytes > maxBytes) && map.size > 0) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      del(oldest);
    }
    map.set(key, { etag, value, bytes });
    totalBytes += bytes;
  }

  return {
    map,
    remember,
    delete: del,
    clear,
    trim,
    exportEntries() {
      const out: PersistedEtagEntry[] = [];
      for (const [key, e] of map) out.push({ key, etag: e.etag, value: e.value, bytes: e.bytes });
      return out;
    },
    hydrate(entries) {
      for (const e of entries) {
        if (!e || typeof e.key !== 'string' || typeof e.etag !== 'string') continue;
        if (map.has(e.key)) continue;
        remember(e.key, e.etag, e.value, typeof e.bytes === 'number' && e.bytes > 0 ? e.bytes : undefined);
      }
    },
  };
}
