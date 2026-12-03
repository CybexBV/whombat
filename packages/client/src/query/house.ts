/**
 * Ephemeral Whombat House realtime frames (`house.update`, `house.reset`) applied to TanStack Query caches.
 */
import type { QueryClient } from '@tanstack/query-core';
import type { HouseOverview, HouseRoomDetail, RealtimeEventOf } from '@whombat/core';
import { patchEndpoint } from './cache';
import { queryKeys } from './keys';

export const HOUSE_READS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.settings',
  'house.devices',
] as const;

/** Patches cached `house.overview` and watched `house.room` in place from a compact `house.update` frame. */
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
    const removed = new Set(watched.removedDeviceIds ?? []);
    const changedById = new Map(watched.devices.map((dev) => [dev.id, dev]));
    patchEndpoint<HouseRoomDetail>(qc, 'house.room', (d, key) => {
      if (key.params.roomId !== watched.room.id) return d;
      let nextDevices: HouseRoomDetail['devices'];
      if (watched.full) {
        nextDevices = watched.devices;
      } else {
        const seen = new Set<string>();
        nextDevices = [];
        for (const existing of d.devices) {
          if (removed.has(existing.id)) continue;
          const patched = changedById.get(existing.id) ?? existing;
          seen.add(existing.id);
          nextDevices.push(patched);
        }
        for (const dev of watched.devices) {
          if (!seen.has(dev.id) && !removed.has(dev.id)) {
            nextDevices.push(dev);
          }
        }
      }
      return {
        ...d,
        room: watched.room,
        devices: nextDevices,
        ...(e.sourcesNotAnswering !== undefined ? { sourcesNotAnswering: e.sourcesNotAnswering } : {}),
      };
    });
  }
}

/** Invalidates all House queries after a `house.reset` structure change frame. */
export function applyHouseReset(qc: QueryClient): void {
  for (const id of HOUSE_READS) {
    void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
  }
}

/** Realtime event handlers for `house.update` and `house.reset`, wired into `query/apply.ts`. */
export function houseAppliers<C extends { qc: QueryClient }>(isFresh: (ctx: C, entity: string) => boolean) {
  return {
    'house.update': (ctx: C, e: RealtimeEventOf<'house.update'>): boolean => {
      if (!isFresh(ctx, 'house:update')) return false;
      applyHouseUpdate(ctx.qc, e);
      return true;
    },
    'house.reset': (ctx: C): boolean => {
      if (!isFresh(ctx, 'house:reset')) return false;
      applyHouseReset(ctx.qc);
      return true;
    },
  };
}
