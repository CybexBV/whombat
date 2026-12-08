/**
 * Bounded ordering state shared by every realtime event applied to one QueryClient (`apply.ts`).
 * FIFO insertion-order eviction caps each tracking table so long-running screens never grow unbounded.
 */
import type { QueryClient } from '@tanstack/query-core';
import { type CalmRefetches, createCalmRefetches } from './calm';

/** Maximum entries kept per sync-state table so long-running screens never grow unbounded. */
export const SYNC_STATE_CAP = 10_000;

export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, cap: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > cap) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function addBounded<K>(set: Set<K>, key: K, cap: number): void {
  if (set.has(key)) set.delete(key);
  set.add(key);
  while (set.size > cap) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
}

/** Ordering state shared by every event applied to one QueryClient. */
export interface CacheSyncState {
  versions: Map<string, number>;
  tombstones: Set<string>;
  applied: Set<string>;
  now: () => number;
  /** Reads refetched at most once a window, however many frames ask (`calm.ts`); on the wall clock. */
  calm: CalmRefetches;
  /** Optional FIFO cap on each tracking table (defaults to `SYNC_STATE_CAP`). */
  cap?: number;
}

export function createCacheSyncState(
  now: () => number = Date.now,
  calm: CalmRefetches = createCalmRefetches(),
  cap = SYNC_STATE_CAP,
): CacheSyncState {
  return { versions: new Map(), tombstones: new Set(), applied: new Set(), now, calm, cap };
}

const states = new WeakMap<QueryClient, CacheSyncState>();

/** The sync state used for a QueryClient when none is passed explicitly. */
export function cacheSyncState(qc: QueryClient): CacheSyncState {
  let s = states.get(qc);
  if (!s) {
    s = createCacheSyncState();
    states.set(qc, s);
  }
  return s;
}
