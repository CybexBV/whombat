/**
 * Ephemeral Whombat House realtime frames (`house.update`, `house.reset`) applied to TanStack Query caches.
 *
 * - Room opening order: callers send `house.watch` first and read `house.room` only after it answers so
 *   the server seeds the session's watched-room state before frames arrive.
 * - Live frames carry changed devices by id across the whole watched room (unpaged); cached room pages
 *   patch only devices they already hold, never add devices to a page, and never alter unaffected pages.
 * - Outages on a room sheet come only from that room's read and `watchedRoom.sourcesNotAnswering`, never
 *   from the whole-house `sourcesNotAnswering`.
 * - Per-session `seq` gaps invalidate `house.overview` and `house.room`, and any frame arriving while a
 *   House read is in flight (no data yet or refetch running) invalidates that read so an older reply never
 *   overwrites a newer frame.
 */
import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/query-core';
import type {
  HouseOverview,
  HouseRoomDetail,
  HouseWatchedRoomUpdate,
  ProjectedHouseDevice,
  RealtimeEventOf,
} from '@whombat/core';
import type { CacheSyncState } from './apply';
import { endpointQueries, patchEndpoint } from './cache';
import { parseKey, queryKeys } from './keys';

export const HOUSE_READS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.settings',
  'house.devices',
] as const;

/** Per-QueryClient sync state → (burrowKey → last applied `house.update` sequence number). */
const houseSeqs = new WeakMap<CacheSyncState, Map<string, number>>();

function houseSeqMap(state: CacheSyncState): Map<string, number> {
  let map = houseSeqs.get(state);
  if (!map) {
    map = new Map();
    houseSeqs.set(state, map);
  }
  return map;
}

/** Resets expected `house.update` sequence numbers when a House subscription restarts or resyncs. */
export function resetHouseSeq(state: CacheSyncState, burrowId?: string): void {
  const map = houseSeqs.get(state);
  if (!map) return;
  if (burrowId !== undefined) {
    map.delete(burrowId);
    map.delete('');
  } else {
    map.clear();
  }
}

function patchRoomPage(
  page: HouseRoomDetail,
  watched: HouseWatchedRoomUpdate,
  changedById: ReadonlyMap<string, ProjectedHouseDevice>,
): HouseRoomDetail {
  let devicesChanged = false;
  const nextDevices = page.devices.map((existing) => {
    const replacement = changedById.get(existing.id);
    if (!replacement) return existing;
    devicesChanged = true;
    return replacement;
  });

  const roomChanged = JSON.stringify(page.room) !== JSON.stringify(watched.room);
  const sourcesChanged =
    watched.sourcesNotAnswering !== undefined &&
    JSON.stringify(page.sourcesNotAnswering) !== JSON.stringify(watched.sourcesNotAnswering);

  if (!devicesChanged && !roomChanged && !sourcesChanged) return page;
  return {
    ...page,
    room: roomChanged ? watched.room : page.room,
    devices: devicesChanged ? nextDevices : page.devices,
    sourcesNotAnswering:
      watched.sourcesNotAnswering !== undefined ? watched.sourcesNotAnswering : page.sourcesNotAnswering,
  };
}

/** Patches cached `house.overview` and watched `house.room` pages in place from a compact `house.update` frame. */
export function applyHouseUpdate(qc: QueryClient, e: RealtimeEventOf<'house.update'>): void {
  const byRoomId = new Map(e.rooms.map((r) => [r.id, r]));
  patchEndpoint<HouseOverview>(qc, 'house.overview', (d) => {
    if (d.revision > e.revision) return d;
    return {
      ...d,
      revision: e.revision,
      summary: e.summary,
      groups: d.groups.map((g) => ({
        ...g,
        rooms: g.rooms.map((r) => byRoomId.get(r.id) ?? r),
      })),
      ...(e.doors !== undefined ? { doors: e.doors } : {}),
      ...(e.technical !== undefined ? { technical: e.technical } : {}),
      ...(e.sourcesNotAnswering !== undefined ? { sourcesNotAnswering: e.sourcesNotAnswering } : {}),
    };
  });

  if (e.watchedRoom) {
    const watched = e.watchedRoom;
    const changedById = new Map(watched.devices.map((dev) => [dev.id, dev]));
    patchEndpoint<HouseRoomDetail | InfiniteData<HouseRoomDetail>>(qc, 'house.room', (d, key) => {
      if (key.params.roomId !== watched.room.id) return d;
      if ('pages' in d) {
        let anyChanged = false;
        const pages = d.pages.map((p) => {
          const next = patchRoomPage(p, watched, changedById);
          if (next !== p) anyChanged = true;
          return next;
        });
        return anyChanged ? { ...d, pages } : d;
      }
      return patchRoomPage(d, watched, changedById);
    });
  }
}

/** Collects House reads currently in flight (no data yet or refetch running). */
function collectInFlightHouseQueries(
  qc: QueryClient,
  e: RealtimeEventOf<'house.update'>,
): { queryKey: QueryKey; needsCancel: boolean }[] {
  const out: { queryKey: QueryKey; needsCancel: boolean }[] = [];
  const check = (q: ReturnType<typeof endpointQueries>[number]) => {
    const noData = q.state.data === undefined;
    const fetching = q.state.fetchStatus === 'fetching';
    if (noData || fetching) {
      // TanStack's `invalidateQueries({ cancelRefetch: true })` only cancels an in-flight fetch when
      // data is already present; an initial fetch (`data === undefined`) needs explicit silent cancel first.
      out.push({ queryKey: q.queryKey, needsCancel: noData && fetching });
    }
  };

  for (const q of endpointQueries(qc, 'house.overview')) check(q);

  const updatedRoomIds = new Set(e.rooms.map((r) => r.id));
  if (e.watchedRoom) updatedRoomIds.add(e.watchedRoom.room.id);
  for (const q of endpointQueries(qc, 'house.room')) {
    const parsed = parseKey(q.queryKey);
    const roomId = typeof parsed?.params.roomId === 'string' ? parsed.params.roomId : null;
    if (!roomId || updatedRoomIds.size === 0 || updatedRoomIds.has(roomId)) {
      check(q);
    }
  }
  for (const q of endpointQueries(qc, 'house.device')) check(q);
  return out;
}

/** Invalidates all House queries after a `house.reset` structure change frame. */
export function applyHouseReset(qc: QueryClient): void {
  for (const id of HOUSE_READS) {
    void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
  }
}

/** Realtime event handlers for `house.update` and `house.reset`, wired into `query/apply.ts`. */
export function houseAppliers<C extends { qc: QueryClient; state: CacheSyncState; burrowId: string | null }>(
  isFresh: (ctx: C, entity: string) => boolean,
) {
  return {
    'house.update': (ctx: C, e: RealtimeEventOf<'house.update'>): boolean => {
      if (!isFresh(ctx, 'house:update')) return false;
      const burrowKey = ctx.burrowId ?? '';
      const seqMap = houseSeqMap(ctx.state);
      const prevSeq = seqMap.get(burrowKey);
      const expectedSeq = prevSeq === undefined ? 1 : prevSeq + 1;
      const hasSeqGap = e.seq !== expectedSeq;
      seqMap.set(burrowKey, e.seq);

      const inFlight = collectInFlightHouseQueries(ctx.qc, e);
      applyHouseUpdate(ctx.qc, e);

      for (const item of inFlight) {
        if (item.needsCancel) {
          void ctx.qc.cancelQueries(
            { queryKey: item.queryKey, exact: true },
            { silent: true, revert: false },
          );
        }
      }
      if (hasSeqGap) {
        void ctx.qc.invalidateQueries({ queryKey: queryKeys.scope('house.overview') });
        void ctx.qc.invalidateQueries({ queryKey: queryKeys.scope('house.room') });
      }
      for (const item of inFlight) {
        if (hasSeqGap) {
          const parsed = parseKey(item.queryKey);
          if (parsed && (parsed.endpointId === 'house.overview' || parsed.endpointId === 'house.room')) {
            continue;
          }
        }
        void ctx.qc.invalidateQueries({ queryKey: item.queryKey, exact: true });
      }
      return true;
    },
    'house.reset': (ctx: C): boolean => {
      if (!isFresh(ctx, 'house:reset')) return false;
      applyHouseReset(ctx.qc);
      return true;
    },
  };
}
