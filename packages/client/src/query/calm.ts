/**
 * Reads that many realtime frames ask to refetch at once (Home's overview: every turn of the assistant, every approval,
 * every widget's new points) are fetched at most once a window. The first frame refetches at once, so a single change
 * shows as fast as before; frames inside the window only mark the read out of date (a screen that opens meanwhile reads
 * it fresh) and one refetch follows at the end of the window. While a fetch is still on its way that one waits for it,
 * instead of cancelling it and starting over: on a slow connection a steady stream of frames would otherwise never
 * let an answer land.
 */
import type { Query, QueryClient, QueryFilters } from '@tanstack/query-core';
import { endpointQueries, invalidateAfterFetch } from './cache';
import { type Params, queryKeys } from './keys';

/** At most one refetch of a calm read per this long. */
export const CALM_REFETCH_MS = 1000;

interface Slot {
  /** When the last refetch was asked for. */
  last: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface CalmRefetches {
  slots: Map<string, Slot>;
  now: () => number;
  windowMs: number;
  dispose: () => void;
}

export function createCalmRefetches(now: () => number = Date.now, windowMs = CALM_REFETCH_MS): CalmRefetches {
  const slots = new Map<string, Slot>();
  return {
    slots,
    now,
    windowMs,
    dispose() {
      for (const slot of slots.values()) {
        if (slot.timer) {
          clearTimeout(slot.timer);
          slot.timer = null;
        }
      }
      slots.clear();
    },
  };
}

function invalidateSlotCalmly(
  qc: QueryClient,
  calm: CalmRefetches,
  slotKey: string,
  filters: QueryFilters,
  queries: () => ReturnType<typeof endpointQueries>,
): void {
  let slot = calm.slots.get(slotKey);
  if (!slot) {
    slot = { last: Number.NEGATIVE_INFINITY, timer: null };
    calm.slots.set(slotKey, slot);
  }
  const now = calm.now();
  if (!slot.timer && now - slot.last >= calm.windowMs) {
    slot.last = now;
    invalidateAfterFetch(qc, queries());
    return;
  }
  // Marked out of date only; the refetch comes at the end of the window.
  void qc.invalidateQueries({ ...filters, refetchType: 'none' });
  if (slot.timer) return;
  const s = slot;
  const fire = () => {
    // Still fetching: let that answer land, then read once more.
    if (qc.isFetching(filters) > 0) {
      s.timer = setTimeout(fire, calm.windowMs);
      return;
    }
    s.timer = null;
    s.last = calm.now();
    invalidateAfterFetch(qc, queries());
  };
  s.timer = setTimeout(fire, Math.max(0, s.last + calm.windowMs - now));
}

/** Invalidate every cached call of `endpointId` (optionally narrowed by `params`), refetching what is on screen at most once a window. */
export function invalidateCalmly(
  qc: QueryClient,
  calm: CalmRefetches,
  endpointId: string,
  params?: Params,
): void {
  const queryKey = queryKeys.scope(endpointId, params);
  const slotKey = params ? `${endpointId}:${JSON.stringify(params)}` : endpointId;
  invalidateSlotCalmly(qc, calm, slotKey, { queryKey }, () => endpointQueries(qc, endpointId, params));
}

/** Invalidate every cached query matching `predicate`, refetching what is on screen at most once a window. */
export function invalidatePredicateCalmly(
  qc: QueryClient,
  calm: CalmRefetches,
  slotKey: string,
  predicate: (query: Query) => boolean,
): void {
  const filters: QueryFilters = { predicate };
  invalidateSlotCalmly(qc, calm, slotKey, filters, () => qc.getQueryCache().findAll(filters));
}
