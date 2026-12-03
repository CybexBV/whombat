/**
 * Ephemeral Whombat House realtime frames (`house.update`, `house.reset`) applied to TanStack Query caches.
 *
 * - Versions, not cancelling: every House read reply (`house.overview`, `house.room`, `house.device`) and
 *   every `house.update` frame carries a monotonic per-house `liveVersion`. The client never cancels a House
 *   read when live frames arrive; instead, each patched part is stamped with its `liveVersion`, and when a
 *   read reply lands, any cached part whose stamp is newer than the reply's `liveVersion` wins.
 * - Pre-first-page and next-page buffer: watched-room patches (room summary, changed devices, room outages)
 *   are kept in a small bounded per-room buffer (dropped on unwatch) so frames arriving before a room's first
 *   page or while a subsequent page loads are merged cleanly into every arriving page.
 * - Sequence gaps and `house.reset` re-read House queries with `cancelRefetch: false` so an in-flight read
 *   finishes instead of looping in a busy house.
 */
import type { InfiniteData, QueryClient } from '@tanstack/query-core';
import type {
  HouseDeviceDetail,
  HouseDoorSummary,
  HouseOverview,
  HouseRoomDetail,
  HouseRoomSummary,
  HouseSourceNotAnswering,
  HouseSummaryLine,
  HouseTechnicalDevice,
  HouseWatchedRoomUpdate,
  ProjectedHouseDevice,
  RealtimeEventOf,
} from '@whombat/core';
import type { CacheSyncState } from './apply';
import { onQueryCacheUpdated, patchEndpoint } from './cache';
import { parseKey, queryKeys } from './keys';

export const HOUSE_READS = [
  'house.status',
  'house.overview',
  'house.room',
  'house.device',
  'house.settings',
  'house.devices',
] as const;

const MAX_BUFFERED_ROOMS = 8;
const MAX_BUFFERED_DEVICES_PER_ROOM = 250;
const MAX_STAMPED_DEVICES = 250;

interface Stamped<T> {
  version: number;
  revision?: number;
  value: T;
}

interface OverviewStamps {
  summary?: Stamped<HouseSummaryLine>;
  rooms: Map<string, Stamped<HouseRoomSummary>>;
  doors?: Stamped<HouseDoorSummary[] | null>;
  technical?: Stamped<HouseTechnicalDevice[] | null>;
  sourcesNotAnswering?: Stamped<HouseSourceNotAnswering[]>;
}

interface RoomBuffer {
  room?: Stamped<HouseRoomSummary>;
  devices: Map<string, Stamped<ProjectedHouseDevice>>;
  sourcesNotAnswering?: Stamped<HouseSourceNotAnswering[]>;
}

interface HouseVersionStore {
  overview: OverviewStamps;
  rooms: Map<string, RoomBuffer>;
  devices: Map<string, Stamped<ProjectedHouseDevice>>;
  minRevision: number;
  merging: boolean;
  refCount: number;
  unsubscribe: (() => void) | null;
}

const versionStores = new WeakMap<QueryClient, HouseVersionStore>();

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

/** Resets expected `house.update` sequence numbers when the `house` topic is newly granted or resynced. */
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

function versionStore(qc: QueryClient): HouseVersionStore {
  let store = versionStores.get(qc);
  if (!store) {
    store = {
      overview: { rooms: new Map() },
      rooms: new Map(),
      devices: new Map(),
      minRevision: 0,
      merging: false,
      refCount: 0,
      unsubscribe: null,
    };
    versionStores.set(qc, store);
  }
  return store;
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getOrCreateRoomBuffer(store: HouseVersionStore, roomId: string): RoomBuffer {
  const existing = store.rooms.get(roomId);
  if (existing) {
    // Refresh LRU order.
    store.rooms.delete(roomId);
    store.rooms.set(roomId, existing);
    return existing;
  }
  const buf: RoomBuffer = { devices: new Map() };
  setBounded(store.rooms, roomId, buf, MAX_BUFFERED_ROOMS);
  return buf;
}

/** Drops the buffered live patches for an unwatched room (or all rooms when `roomId` is omitted). */
export function clearHouseRoomBuffer(qc: QueryClient, roomId?: string): void {
  const store = versionStores.get(qc);
  if (!store) return;
  if (roomId !== undefined) {
    store.rooms.delete(roomId);
  } else {
    store.rooms.clear();
  }
}

function shouldKeepStamp<T>(
  stamp: Stamped<T> | undefined,
  replyVersion: number,
  replyRevision?: number,
): stamp is Stamped<T> {
  if (!stamp) return false;
  if (replyRevision !== undefined && stamp.revision !== undefined && stamp.revision < replyRevision) {
    return false;
  }
  return stamp.version > replyVersion;
}

function acceptIncoming<T>(
  current: Stamped<T> | undefined,
  incomingVersion: number,
  incomingRevision?: number,
): boolean {
  if (!current) return true;
  if (
    incomingRevision !== undefined &&
    current.revision !== undefined &&
    incomingRevision > current.revision
  ) {
    return true;
  }
  if (
    incomingRevision !== undefined &&
    current.revision !== undefined &&
    incomingRevision < current.revision
  ) {
    return false;
  }
  return incomingVersion >= current.version;
}

function mergeOverviewReply(store: HouseVersionStore, reply: HouseOverview): HouseOverview {
  const v = reply.liveVersion;
  const rev = reply.revision;
  const ov = store.overview;
  let changed = false;

  let summary = reply.summary;
  if (shouldKeepStamp(ov.summary, v, rev)) {
    summary = ov.summary.value;
    changed = true;
  } else if (acceptIncoming(ov.summary, v, rev)) {
    ov.summary = { version: v, revision: rev, value: reply.summary };
  }

  let groupsChanged = false;
  const groups = reply.groups.map((g) => {
    let roomsChanged = false;
    const rooms = g.rooms.map((r) => {
      const stamp = ov.rooms.get(r.id);
      if (shouldKeepStamp(stamp, v, rev)) {
        roomsChanged = true;
        return stamp.value;
      }
      if (acceptIncoming(stamp, v, rev)) {
        ov.rooms.set(r.id, { version: v, revision: rev, value: r });
      }
      return r;
    });
    if (!roomsChanged) return g;
    groupsChanged = true;
    return { ...g, rooms };
  });
  if (groupsChanged) changed = true;

  let doors = reply.doors;
  if (shouldKeepStamp(ov.doors, v, rev)) {
    doors = ov.doors.value;
    changed = true;
  } else if (acceptIncoming(ov.doors, v, rev)) {
    ov.doors = { version: v, revision: rev, value: reply.doors };
  }

  let technical = reply.technical;
  if (shouldKeepStamp(ov.technical, v, rev)) {
    technical = ov.technical.value;
    changed = true;
  } else if (acceptIncoming(ov.technical, v, rev)) {
    ov.technical = { version: v, revision: rev, value: reply.technical };
  }

  let sourcesNotAnswering = reply.sourcesNotAnswering;
  if (shouldKeepStamp(ov.sourcesNotAnswering, v, rev)) {
    sourcesNotAnswering = ov.sourcesNotAnswering.value;
    changed = true;
  } else if (acceptIncoming(ov.sourcesNotAnswering, v, rev)) {
    ov.sourcesNotAnswering = { version: v, revision: rev, value: reply.sourcesNotAnswering };
  }

  if (!changed) return reply;
  return {
    ...reply,
    summary,
    groups,
    doors,
    technical,
    sourcesNotAnswering,
  };
}

function absorbRoomPageStamps(store: HouseVersionStore, roomId: string, page: HouseRoomDetail): void {
  const v = page.liveVersion;
  const buf = getOrCreateRoomBuffer(store, roomId);
  if (acceptIncoming(buf.room, v)) {
    buf.room = { version: v, value: page.room };
  }
  if (acceptIncoming(buf.sourcesNotAnswering, v)) {
    buf.sourcesNotAnswering = { version: v, value: page.sourcesNotAnswering };
  }
  for (const dev of page.devices) {
    const existing = buf.devices.get(dev.id);
    if (acceptIncoming(existing, v)) {
      setBounded(buf.devices, dev.id, { version: v, value: dev }, MAX_BUFFERED_DEVICES_PER_ROOM);
    }
    const globalExisting = store.devices.get(dev.id);
    if (acceptIncoming(globalExisting, v)) {
      setBounded(store.devices, dev.id, { version: v, value: dev }, MAX_STAMPED_DEVICES);
    }
  }
}

function applyRoomBufferToPage(buf: RoomBuffer | undefined, page: HouseRoomDetail): HouseRoomDetail {
  if (!buf) return page;
  const v = page.liveVersion;
  let changed = false;

  let room = page.room;
  if (shouldKeepStamp(buf.room, v)) {
    room = buf.room.value;
    if (room !== page.room) changed = true;
  }

  let devicesChanged = false;
  const devices = page.devices.map((dev) => {
    const stamp = buf.devices.get(dev.id);
    if (shouldKeepStamp(stamp, v)) {
      if (stamp.value !== dev) devicesChanged = true;
      return stamp.value;
    }
    return dev;
  });
  if (devicesChanged) changed = true;

  let sourcesNotAnswering = page.sourcesNotAnswering;
  if (shouldKeepStamp(buf.sourcesNotAnswering, v)) {
    sourcesNotAnswering = buf.sourcesNotAnswering.value;
    if (sourcesNotAnswering !== page.sourcesNotAnswering) changed = true;
  }

  if (!changed) return page;
  return {
    ...page,
    room,
    devices: devicesChanged ? devices : page.devices,
    sourcesNotAnswering,
  };
}

function mergeRoomReply(
  store: HouseVersionStore,
  roomId: string,
  reply: HouseRoomDetail | InfiniteData<HouseRoomDetail>,
): HouseRoomDetail | InfiniteData<HouseRoomDetail> {
  if ('pages' in reply) {
    // Two passes: first absorb newer stamps from every page (e.g. a fresh page 2), then merge every page
    // against the room buffer so TanStack's pre-fetch `oldPages` snapshot never clobbers live patches.
    for (const page of reply.pages) absorbRoomPageStamps(store, roomId, page);
    const buf = store.rooms.get(roomId);
    let anyChanged = false;
    const pages = reply.pages.map((page) => {
      const next = applyRoomBufferToPage(buf, page);
      if (next !== page) anyChanged = true;
      return next;
    });
    return anyChanged ? { ...reply, pages } : reply;
  }
  absorbRoomPageStamps(store, roomId, reply);
  return applyRoomBufferToPage(store.rooms.get(roomId), reply);
}

function patchDeviceDetailWithProjected(
  detail: HouseDeviceDetail,
  replacement: ProjectedHouseDevice,
): HouseDeviceDetail {
  const byCapId = new Map(replacement.capabilities.map((c) => [c.id, c]));
  let readingsChanged = false;
  const allReadings = detail.allReadings.map((existing) => {
    const updated = byCapId.get(existing.id);
    if (!updated) return existing;
    readingsChanged = true;
    return updated;
  });
  return {
    ...detail,
    device: replacement,
    allReadings: readingsChanged ? allReadings : detail.allReadings,
  };
}

function mergeDeviceReply(store: HouseVersionStore, reply: HouseDeviceDetail): HouseDeviceDetail {
  const v = reply.liveVersion;
  const stamp = store.devices.get(reply.device.id);
  if (shouldKeepStamp(stamp, v)) {
    return patchDeviceDetailWithProjected(reply, stamp.value);
  }
  if (acceptIncoming(stamp, v)) {
    setBounded(store.devices, reply.device.id, { version: v, value: reply.device }, MAX_STAMPED_DEVICES);
  }
  return reply;
}

/**
 * Installs a QueryCache listener on `qc` so every House read reply (`house.overview`, `house.room`,
 * `house.device`) merges newer version-stamped parts from live frames and per-room buffers without ever
 * cancelling in-flight reads. Reference-counted; returns an unsubscribe function.
 */
export function installHouseLiveMerge(qc: QueryClient): () => void {
  const store = versionStore(qc);
  store.refCount += 1;
  if (!store.unsubscribe) {
    store.unsubscribe = onQueryCacheUpdated(qc, (event) => {
      if (store.merging) return;
      if (event.type !== 'updated' || event.action.type !== 'success' || event.action.manual) return;
      const parsed = parseKey(event.query.queryKey);
      if (!parsed) return;
      const data = event.query.state.data;
      if (!data || typeof data !== 'object') return;

      if (parsed.endpointId === 'house.overview') {
        const reply = data as HouseOverview;
        const merged = mergeOverviewReply(store, reply);
        if (merged !== reply) {
          store.merging = true;
          try {
            qc.setQueryData(event.query.queryKey, merged);
          } finally {
            store.merging = false;
          }
        }
        if (store.minRevision > reply.revision) {
          queueMicrotask(() => {
            void qc.invalidateQueries(
              { queryKey: event.query.queryKey, exact: true },
              { cancelRefetch: false },
            );
          });
        }
      } else if (parsed.endpointId === 'house.room') {
        const roomId = typeof parsed.params.roomId === 'string' ? parsed.params.roomId : null;
        if (!roomId) return;
        const reply = data as HouseRoomDetail | InfiniteData<HouseRoomDetail>;
        const merged = mergeRoomReply(store, roomId, reply);
        if (merged !== reply) {
          store.merging = true;
          try {
            qc.setQueryData(event.query.queryKey, merged);
          } finally {
            store.merging = false;
          }
        }
      } else if (parsed.endpointId === 'house.device') {
        const reply = data as HouseDeviceDetail;
        const merged = mergeDeviceReply(store, reply);
        if (merged !== reply) {
          store.merging = true;
          try {
            qc.setQueryData(event.query.queryKey, merged);
          } finally {
            store.merging = false;
          }
        }
      }
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    store.refCount = Math.max(0, store.refCount - 1);
    if (store.refCount === 0 && store.unsubscribe) {
      store.unsubscribe();
      store.unsubscribe = null;
    }
  };
}

function ensureHouseMergeListener(qc: QueryClient): HouseVersionStore {
  const store = versionStore(qc);
  if (!store.unsubscribe) {
    // Keep one lightweight listener alive on the QueryClient even for direct `applyHouseUpdate` callers.
    installHouseLiveMerge(qc);
  }
  return store;
}

function patchRoomPage(
  page: HouseRoomDetail,
  watched: HouseWatchedRoomUpdate,
  changedById: ReadonlyMap<string, ProjectedHouseDevice>,
  frameVersion: number,
  buf: RoomBuffer,
): HouseRoomDetail {
  if (frameVersion < page.liveVersion) return page;

  let devicesChanged = false;
  const nextDevices = page.devices.map((existing) => {
    const replacement = changedById.get(existing.id);
    if (!replacement) return existing;
    const stamp = buf.devices.get(existing.id);
    if (stamp && stamp.version > frameVersion) return existing;
    devicesChanged = true;
    return replacement;
  });

  const canPatchRoom = !buf.room || frameVersion >= buf.room.version;
  const roomChanged = canPatchRoom && JSON.stringify(page.room) !== JSON.stringify(watched.room);
  const canPatchSources =
    watched.sourcesNotAnswering !== undefined &&
    (!buf.sourcesNotAnswering || frameVersion >= buf.sourcesNotAnswering.version);
  const sourcesChanged =
    canPatchSources &&
    JSON.stringify(page.sourcesNotAnswering) !== JSON.stringify(watched.sourcesNotAnswering);

  if (!devicesChanged && !roomChanged && !sourcesChanged) return page;
  return {
    ...page,
    room: roomChanged ? watched.room : page.room,
    devices: devicesChanged ? nextDevices : page.devices,
    sourcesNotAnswering:
      sourcesChanged && watched.sourcesNotAnswering !== undefined
        ? watched.sourcesNotAnswering
        : page.sourcesNotAnswering,
  };
}

/**
 * Patches cached `house.overview`, watched `house.room` pages, and open `house.device` details from a
 * `house.update` frame, stamping every patched part with `e.liveVersion` and buffering watched-room
 * patches for pages not yet loaded. Never cancels in-flight House reads.
 */
export function applyHouseUpdate(qc: QueryClient, e: RealtimeEventOf<'house.update'>): void {
  const store = ensureHouseMergeListener(qc);
  const v = e.liveVersion;
  const rev = e.revision;
  const ov = store.overview;

  if (acceptIncoming(ov.summary, v, rev)) {
    ov.summary = { version: v, revision: rev, value: e.summary };
  }
  for (const r of e.rooms) {
    if (acceptIncoming(ov.rooms.get(r.id), v, rev)) {
      ov.rooms.set(r.id, { version: v, revision: rev, value: r });
    }
  }
  if (e.doors !== undefined && acceptIncoming(ov.doors, v, rev)) {
    ov.doors = { version: v, revision: rev, value: e.doors };
  }
  if (e.technical !== undefined && acceptIncoming(ov.technical, v, rev)) {
    ov.technical = { version: v, revision: rev, value: e.technical };
  }
  if (e.sourcesNotAnswering !== undefined && acceptIncoming(ov.sourcesNotAnswering, v, rev)) {
    ov.sourcesNotAnswering = { version: v, revision: rev, value: e.sourcesNotAnswering };
  }

  const byRoomId = new Map(e.rooms.map((r) => [r.id, r]));
  store.merging = true;
  try {
    patchEndpoint<HouseOverview>(qc, 'house.overview', (d) => {
      if (d.revision > rev) return d;
      if (v < d.liveVersion && rev === d.revision) return d;
      const canSummary = !ov.summary || v >= ov.summary.version;
      const canDoors = e.doors !== undefined && (!ov.doors || v >= ov.doors.version);
      const canTech = e.technical !== undefined && (!ov.technical || v >= ov.technical.version);
      const canSources =
        e.sourcesNotAnswering !== undefined &&
        (!ov.sourcesNotAnswering || v >= ov.sourcesNotAnswering.version);
      return {
        ...d,
        revision: rev,
        ...(canSummary ? { summary: e.summary } : {}),
        groups: d.groups.map((g) => ({
          ...g,
          rooms: g.rooms.map((r) => {
            const nextRoom = byRoomId.get(r.id);
            if (!nextRoom) return r;
            const stamp = ov.rooms.get(r.id);
            if (stamp && stamp.version > v) return r;
            return nextRoom;
          }),
        })),
        ...(canDoors ? { doors: e.doors } : {}),
        ...(canTech ? { technical: e.technical } : {}),
        ...(canSources ? { sourcesNotAnswering: e.sourcesNotAnswering } : {}),
      };
    });

    if (e.watchedRoom) {
      const watched = e.watchedRoom;
      const buf = getOrCreateRoomBuffer(store, watched.room.id);
      if (acceptIncoming(buf.room, v)) {
        buf.room = { version: v, value: watched.room };
      }
      if (watched.sourcesNotAnswering !== undefined && acceptIncoming(buf.sourcesNotAnswering, v)) {
        buf.sourcesNotAnswering = { version: v, value: watched.sourcesNotAnswering };
      }
      const changedById = new Map<string, ProjectedHouseDevice>();
      for (const dev of watched.devices) {
        changedById.set(dev.id, dev);
        if (acceptIncoming(buf.devices.get(dev.id), v)) {
          setBounded(buf.devices, dev.id, { version: v, value: dev }, MAX_BUFFERED_DEVICES_PER_ROOM);
        }
        if (acceptIncoming(store.devices.get(dev.id), v)) {
          setBounded(store.devices, dev.id, { version: v, value: dev }, MAX_STAMPED_DEVICES);
        }
      }

      patchEndpoint<HouseRoomDetail | InfiniteData<HouseRoomDetail>>(qc, 'house.room', (d, key) => {
        if (key.params.roomId !== watched.room.id) return d;
        if ('pages' in d) {
          let anyChanged = false;
          const pages = d.pages.map((p) => {
            const next = patchRoomPage(p, watched, changedById, v, buf);
            if (next !== p) anyChanged = true;
            return next;
          });
          return anyChanged ? { ...d, pages } : d;
        }
        return patchRoomPage(d, watched, changedById, v, buf);
      });

      if (changedById.size > 0) {
        patchEndpoint<HouseDeviceDetail>(qc, 'house.device', (d, key) => {
          const deviceId = typeof key.params.deviceId === 'string' ? key.params.deviceId : d.device.id;
          const replacement = changedById.get(deviceId);
          if (!replacement) return d;
          if (v < d.liveVersion) return d;
          const stamp = store.devices.get(deviceId);
          if (stamp && stamp.version > v) return d;
          return patchDeviceDetailWithProjected(d, replacement);
        });
      }
    }
  } finally {
    store.merging = false;
  }
}

/** Re-reads House queries without cancelling any in-flight read (`cancelRefetch: false`). */
export function invalidateHouseQueries(
  qc: QueryClient,
  endpoints: readonly (typeof HOUSE_READS)[number][] = HOUSE_READS,
): void {
  for (const id of endpoints) {
    void qc.invalidateQueries({ queryKey: queryKeys.scope(id) }, { cancelRefetch: false });
  }
}

/** Invalidates all House queries after a `house.reset` structure change frame without cancelling reads. */
export function applyHouseReset(qc: QueryClient, revision?: number): void {
  const store = ensureHouseMergeListener(qc);
  if (revision !== undefined && revision > store.minRevision) {
    store.minRevision = revision;
  }
  invalidateHouseQueries(qc, HOUSE_READS);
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

      applyHouseUpdate(ctx.qc, e);

      if (hasSeqGap) {
        invalidateHouseQueries(ctx.qc, ['house.overview', 'house.room']);
      }
      return true;
    },
    'house.reset': (ctx: C, e: RealtimeEventOf<'house.reset'>): boolean => {
      if (!isFresh(ctx, 'house:reset')) return false;
      applyHouseReset(ctx.qc, e.revision);
      return true;
    },
  };
}
