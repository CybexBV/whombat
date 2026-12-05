/**
 * Ephemeral Whombat House realtime frames (`house.update`, `house.reset`) and permission change
 * notices (`house.changed`) applied to TanStack Query caches.
 *
 * - Versions, not cancelling: every House read reply (`house.overview`, `house.room`, `house.device`) and
 *   every `house.update` frame carries a monotonic per-house `liveVersion` and a `serverStartId`. The client
 *   never cancels a House read when live frames arrive; instead, each patched part is stamped with its
 *   `liveVersion` inside a per-house store, and when a read reply lands, any cached part whose stamp is newer
 *   than the reply's `liveVersion` wins. When `serverStartId` changes, the house's version store clears so a
 *   server restart with its clock behind can never freeze the UI.
 * - Pre-first-page and next-page buffer: watched-room patches (room summary, changed devices, room outages)
 *   are kept in a small bounded per-room buffer (dropped on unwatch) so frames arriving before a room's first
 *   page or while a subsequent page loads are merged cleanly into every arriving page.
 * - Resets cancel in-flight reads (`cancelRefetch: true`) so a structural change like a rename is never
 *   swallowed by an older read; sequence gaps and reconnects keep `cancelRefetch: false`.
 */
import type { InfiniteData, QueryClient } from '@tanstack/query-core';
import type {
  HouseAlert,
  HouseDeviceDetail,
  HouseDoorSummary,
  HouseOverview,
  HousePersonPresence,
  HousePresenceResponse,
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
  'house.scenes',
  'house.settings',
  'house.devices',
  'house.alarm.get',
  'house.inventory.read',
  'house.haAutomations.read',
  'house.haAutomations.detail',
  'house.automations.helpers',
  'house.automations.sequences',
  'house.presence',
  'house.history',
  'house.energy',
  'house.energy.picks',
  'house.energy.candidates',
  'house.history.imports',
  'house.ha.needs',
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
  people?: Stamped<HousePersonPresence[]>;
  alerts?: Stamped<HouseAlert[] | null>;
  sourcesNotAnswering?: Stamped<HouseSourceNotAnswering[]>;
}

interface RoomBuffer {
  room?: Stamped<HouseRoomSummary>;
  devices: Map<string, Stamped<ProjectedHouseDevice>>;
  sourcesNotAnswering?: Stamped<HouseSourceNotAnswering[]>;
}

interface HouseBucket {
  serverStartId: string | null;
  overview: OverviewStamps;
  rooms: Map<string, RoomBuffer>;
  devices: Map<string, Stamped<ProjectedHouseDevice>>;
  minRevision: number;
  /** Last revision seen for this house (from frames, resets, or overview replies) to notice lost resets without an overview. */
  lastRevision: number | null;
}

interface HouseClientStore {
  houses: Map<string, HouseBucket>;
  merging: boolean;
  refCount: number;
  unsubscribe: (() => void) | null;
}

const versionStores = new WeakMap<QueryClient, HouseClientStore>();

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

function clientStore(qc: QueryClient): HouseClientStore {
  let store = versionStores.get(qc);
  if (!store) {
    store = {
      houses: new Map(),
      merging: false,
      refCount: 0,
      unsubscribe: null,
    };
    versionStores.set(qc, store);
  }
  return store;
}

function getOrCreateBucket(store: HouseClientStore, houseId: string): HouseBucket {
  let bucket = store.houses.get(houseId);
  if (!bucket) {
    bucket = {
      serverStartId: null,
      overview: { rooms: new Map() },
      rooms: new Map(),
      devices: new Map(),
      minRevision: 0,
      lastRevision: null,
    };
    store.houses.set(houseId, bucket);
  }
  return bucket;
}

function clearBucket(bucket: HouseBucket): void {
  bucket.overview = { rooms: new Map() };
  bucket.rooms.clear();
  bucket.devices.clear();
  bucket.minRevision = 0;
  bucket.lastRevision = null;
}

function syncServerStartId(bucket: HouseBucket, serverStartId: string): boolean {
  if (bucket.serverStartId !== null && bucket.serverStartId !== serverStartId) {
    clearBucket(bucket);
    bucket.serverStartId = serverStartId;
    return true;
  }
  bucket.serverStartId = serverStartId;
  return false;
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

function getOrCreateRoomBuffer(bucket: HouseBucket, roomId: string): RoomBuffer {
  const existing = bucket.rooms.get(roomId);
  if (existing) {
    // Refresh LRU order.
    bucket.rooms.delete(roomId);
    bucket.rooms.set(roomId, existing);
    return existing;
  }
  const buf: RoomBuffer = { devices: new Map() };
  setBounded(bucket.rooms, roomId, buf, MAX_BUFFERED_ROOMS);
  return buf;
}

/** Drops the buffered live patches for an unwatched room (or all rooms when `roomId` is omitted). */
export function clearHouseRoomBuffer(qc: QueryClient, roomId?: string, houseId?: string): void {
  const store = versionStores.get(qc);
  if (!store) return;
  if (houseId !== undefined) {
    const bucket = store.houses.get(houseId);
    if (!bucket) return;
    if (roomId !== undefined) bucket.rooms.delete(roomId);
    else bucket.rooms.clear();
    return;
  }
  for (const bucket of store.houses.values()) {
    if (roomId !== undefined) bucket.rooms.delete(roomId);
    else bucket.rooms.clear();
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

function mergeOverviewReply(bucket: HouseBucket, reply: HouseOverview): HouseOverview {
  syncServerStartId(bucket, reply.serverStartId);
  const v = reply.liveVersion;
  const rev = reply.revision;
  if (rev >= bucket.minRevision && (bucket.lastRevision === null || rev > bucket.lastRevision)) {
    bucket.lastRevision = rev;
  }
  const ov = bucket.overview;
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

  let people = reply.people;
  if (shouldKeepStamp(ov.people, v, rev)) {
    people = ov.people.value;
    changed = true;
  } else if (reply.people !== undefined && acceptIncoming(ov.people, v, rev)) {
    ov.people = { version: v, revision: rev, value: reply.people };
  }

  let alerts = reply.alerts;
  if (shouldKeepStamp(ov.alerts, v, rev)) {
    alerts = ov.alerts.value;
    changed = true;
  } else if (reply.alerts !== undefined && acceptIncoming(ov.alerts, v, rev)) {
    ov.alerts = { version: v, revision: rev, value: reply.alerts };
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
    ...(people !== undefined ? { people } : {}),
    ...(alerts !== undefined ? { alerts } : {}),
    sourcesNotAnswering,
  };
}

function absorbRoomPageStamps(bucket: HouseBucket, roomId: string, page: HouseRoomDetail): void {
  const v = page.liveVersion;
  const buf = getOrCreateRoomBuffer(bucket, roomId);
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
    const globalExisting = bucket.devices.get(dev.id);
    if (acceptIncoming(globalExisting, v)) {
      setBounded(bucket.devices, dev.id, { version: v, value: dev }, MAX_STAMPED_DEVICES);
    }
  }
}

function nextRoomDetailAlerts(
  currentAlerts: HouseRoomDetail['alerts'],
  nextRoom: HouseRoomSummary,
): Partial<Pick<HouseRoomDetail, 'alerts'>> {
  if (currentAlerts === null) return { alerts: null };
  if (nextRoom.alerts !== undefined) return { alerts: nextRoom.alerts };
  if (currentAlerts !== undefined) return { alerts: [] };
  return {};
}

function applyRoomBufferToPage(
  buf: RoomBuffer | undefined,
  page: HouseRoomDetail,
  currentStartId: string | null,
): HouseRoomDetail {
  if (!buf) return page;
  const sameStart = currentStartId === null || page.serverStartId === currentStartId;
  const v = sameStart ? page.liveVersion : -1;
  let changed = false;

  let roomChanged = false;
  let room = page.room;
  if (shouldKeepStamp(buf.room, v)) {
    room = buf.room.value;
    if (room !== page.room) {
      changed = true;
      roomChanged = true;
    }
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

  if (sameStart && !changed) return page;
  return {
    ...page,
    ...(currentStartId !== null && !sameStart
      ? { serverStartId: currentStartId, liveVersion: buf.room?.version ?? 0 }
      : {}),
    room,
    ...(roomChanged ? nextRoomDetailAlerts(page.alerts, room) : {}),
    devices: devicesChanged ? devices : page.devices,
    sourcesNotAnswering,
  };
}

function mergeRoomReply(
  store: HouseClientStore,
  roomId: string,
  reply: HouseRoomDetail | InfiniteData<HouseRoomDetail>,
): HouseRoomDetail | InfiniteData<HouseRoomDetail> {
  if ('pages' in reply) {
    const newestPage = reply.pages.at(-1);
    if (!newestPage) return reply;
    const bucket = getOrCreateBucket(store, newestPage.houseId);
    syncServerStartId(bucket, newestPage.serverStartId);
    // Two passes: first absorb newer stamps from every page of the current server start, then merge every
    // page against the room buffer so TanStack's pre-fetch `oldPages` snapshot never clobbers live patches.
    for (const page of reply.pages) {
      if (page.houseId !== newestPage.houseId || page.serverStartId !== newestPage.serverStartId) continue;
      absorbRoomPageStamps(bucket, roomId, page);
    }
    const buf = bucket.rooms.get(roomId);
    let anyChanged = false;
    const pages = reply.pages.map((page) => {
      if (page.houseId !== newestPage.houseId) return page;
      const next = applyRoomBufferToPage(buf, page, bucket.serverStartId);
      if (next !== page) anyChanged = true;
      return next;
    });
    return anyChanged ? { ...reply, pages } : reply;
  }
  const bucket = getOrCreateBucket(store, reply.houseId);
  syncServerStartId(bucket, reply.serverStartId);
  absorbRoomPageStamps(bucket, roomId, reply);
  return applyRoomBufferToPage(bucket.rooms.get(roomId), reply, bucket.serverStartId);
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

function absorbDevicePageStamp(bucket: HouseBucket, page: HouseDeviceDetail): void {
  const stamp = bucket.devices.get(page.device.id);
  if (acceptIncoming(stamp, page.liveVersion)) {
    setBounded(
      bucket.devices,
      page.device.id,
      { version: page.liveVersion, value: page.device },
      MAX_STAMPED_DEVICES,
    );
  }
}

function applyDeviceStampToPage(bucket: HouseBucket, page: HouseDeviceDetail): HouseDeviceDetail {
  const sameStart = bucket.serverStartId === null || page.serverStartId === bucket.serverStartId;
  const v = sameStart ? page.liveVersion : -1;
  const stamp = bucket.devices.get(page.device.id);
  if (shouldKeepStamp(stamp, v)) {
    const patched = patchDeviceDetailWithProjected(page, stamp.value);
    if (sameStart || bucket.serverStartId === null) return patched;
    return { ...patched, serverStartId: bucket.serverStartId, liveVersion: stamp.version };
  }
  return page;
}

function mergeDeviceReply(
  store: HouseClientStore,
  reply: HouseDeviceDetail | InfiniteData<HouseDeviceDetail>,
): HouseDeviceDetail | InfiniteData<HouseDeviceDetail> {
  if ('pages' in reply) {
    const newestPage = reply.pages.at(-1);
    if (!newestPage) return reply;
    const bucket = getOrCreateBucket(store, newestPage.houseId);
    syncServerStartId(bucket, newestPage.serverStartId);
    for (const page of reply.pages) {
      if (page.houseId !== newestPage.houseId || page.serverStartId !== newestPage.serverStartId) continue;
      absorbDevicePageStamp(bucket, page);
    }
    let anyChanged = false;
    const pages = reply.pages.map((page) => {
      if (page.houseId !== newestPage.houseId) return page;
      const next = applyDeviceStampToPage(bucket, page);
      if (next !== page) anyChanged = true;
      return next;
    });
    return anyChanged ? { ...reply, pages } : reply;
  }
  const bucket = getOrCreateBucket(store, reply.houseId);
  syncServerStartId(bucket, reply.serverStartId);
  absorbDevicePageStamp(bucket, reply);
  return applyDeviceStampToPage(bucket, reply);
}

/**
 * Installs a QueryCache listener on `qc` so every House read reply (`house.overview`, `house.room`,
 * `house.device`) merges newer version-stamped parts from live frames and per-room buffers without ever
 * cancelling in-flight reads. Reference-counted; returns an unsubscribe function.
 */
export function installHouseLiveMerge(qc: QueryClient): () => void {
  const store = clientStore(qc);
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
        const bucket = getOrCreateBucket(store, reply.houseId);
        const merged = mergeOverviewReply(bucket, reply);
        if (merged !== reply) {
          store.merging = true;
          try {
            qc.setQueryData(event.query.queryKey, merged);
          } finally {
            store.merging = false;
          }
        }
        if (bucket.minRevision > reply.revision) {
          queueMicrotask(() => {
            void qc.invalidateQueries(
              { queryKey: event.query.queryKey, exact: true },
              { cancelRefetch: true },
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
        const reply = data as HouseDeviceDetail | InfiniteData<HouseDeviceDetail>;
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

function ensureHouseMergeListener(qc: QueryClient): HouseClientStore {
  const store = clientStore(qc);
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
  frameServerStartId: string,
  buf: RoomBuffer,
): HouseRoomDetail {
  const sameStart = page.serverStartId === frameServerStartId;
  if (sameStart && frameVersion < page.liveVersion) return page;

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

  if (sameStart && !devicesChanged && !roomChanged && !sourcesChanged) return page;
  return {
    ...page,
    ...(sameStart ? {} : { serverStartId: frameServerStartId, liveVersion: frameVersion }),
    room: roomChanged ? watched.room : page.room,
    ...(roomChanged ? nextRoomDetailAlerts(page.alerts, watched.room) : {}),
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
 * patches for pages not yet loaded. If a frame's revision is above a cached overview's revision, it is
 * treated as a reset (re-read with cancel) and never copied onto the cached overview.
 */
export function applyHouseUpdate(qc: QueryClient, e: RealtimeEventOf<'house.update'>): void {
  const store = ensureHouseMergeListener(qc);
  const bucket = getOrCreateBucket(store, e.houseId);
  syncServerStartId(bucket, e.serverStartId);
  const v = e.liveVersion;
  const rev = e.revision;

  // Detect a missed `house.reset` (e.g. during a re-subscribe window) against either an active cached
  // overview or the last revision seen for this house (so a room sheet opened from a link still re-reads).
  // Trigger the reset ONLY when `rev > bucket.minRevision` so repeated frames on a slow link never
  // keep cancelling the in-flight overview read; ignore inactive overviews with no screen, and still
  // apply the frame's stamps and watched-room patch afterwards.
  const activeOverviews = qc.getQueryCache().findAll({
    queryKey: queryKeys.scope('house.overview'),
    type: 'active',
  });
  let hasNewerCachedOverview = false;
  let activeOverviewOlder = false;
  for (const q of activeOverviews) {
    const data = q.state.data as HouseOverview | undefined;
    if (!data || typeof data !== 'object' || data.houseId !== e.houseId) continue;
    if (rev > data.revision) {
      activeOverviewOlder = true;
    } else if (data.revision > rev && data.serverStartId === e.serverStartId) {
      hasNewerCachedOverview = true;
    }
  }
  const seenHigherThanLast = bucket.lastRevision !== null && rev > bucket.lastRevision;
  const needsReset = (activeOverviewOlder || seenHigherThanLast) && rev > bucket.minRevision;
  if (needsReset) {
    applyHouseReset(qc, {
      houseId: e.houseId,
      revision: rev,
      serverStartId: e.serverStartId,
    });
  } else if (
    hasNewerCachedOverview ||
    rev < bucket.minRevision ||
    (bucket.lastRevision !== null && rev < bucket.lastRevision)
  ) {
    return;
  }
  if (bucket.lastRevision === null || rev > bucket.lastRevision) {
    bucket.lastRevision = rev;
  }

  const ov = bucket.overview;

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
  if (e.people !== undefined && acceptIncoming(ov.people, v, rev)) {
    ov.people = { version: v, revision: rev, value: e.people };
  }
  if (e.alerts !== undefined && acceptIncoming(ov.alerts, v, rev)) {
    ov.alerts = { version: v, revision: rev, value: e.alerts };
  }
  if (e.sourcesNotAnswering !== undefined && acceptIncoming(ov.sourcesNotAnswering, v, rev)) {
    ov.sourcesNotAnswering = { version: v, revision: rev, value: e.sourcesNotAnswering };
  }

  const byRoomId = new Map(e.rooms.map((r) => [r.id, r]));
  store.merging = true;
  try {
    patchEndpoint<HouseOverview>(qc, 'house.overview', (d) => {
      if (d.houseId !== e.houseId) return d;
      if (d.revision !== rev) return d;
      const sameStart = d.serverStartId === e.serverStartId;
      if (sameStart && v < d.liveVersion) return d;
      const canSummary = !ov.summary || v >= ov.summary.version;
      const canDoors = e.doors !== undefined && (!ov.doors || v >= ov.doors.version);
      const canTech = e.technical !== undefined && (!ov.technical || v >= ov.technical.version);
      const canPeople = e.people !== undefined && (!ov.people || v >= ov.people.version);
      const canAlerts = e.alerts !== undefined && (!ov.alerts || v >= ov.alerts.version);
      const canSources =
        e.sourcesNotAnswering !== undefined &&
        (!ov.sourcesNotAnswering || v >= ov.sourcesNotAnswering.version);
      return {
        ...d,
        ...(sameStart ? {} : { serverStartId: e.serverStartId, liveVersion: v }),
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
        ...(canPeople ? { people: e.people } : {}),
        ...(canAlerts ? { alerts: e.alerts } : {}),
        ...(canSources ? { sourcesNotAnswering: e.sourcesNotAnswering } : {}),
      };
    });

    if (e.people !== undefined && (!ov.people || v >= ov.people.version)) {
      const nextPeople = e.people;
      patchEndpoint<HousePresenceResponse>(qc, 'house.presence', (d) => {
        if (d.houseId !== e.houseId) return d;
        return { ...d, people: nextPeople };
      });
    }

    if (e.watchedRoom) {
      const watched = e.watchedRoom;
      const buf = getOrCreateRoomBuffer(bucket, watched.room.id);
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
        if (acceptIncoming(bucket.devices.get(dev.id), v)) {
          setBounded(bucket.devices, dev.id, { version: v, value: dev }, MAX_STAMPED_DEVICES);
        }
      }

      patchEndpoint<HouseRoomDetail | InfiniteData<HouseRoomDetail>>(qc, 'house.room', (d, key) => {
        if (key.params.roomId !== watched.room.id) return d;
        if ('pages' in d) {
          let anyChanged = false;
          const pages = d.pages.map((p) => {
            if (p.houseId !== e.houseId) return p;
            const next = patchRoomPage(p, watched, changedById, v, e.serverStartId, buf);
            if (next !== p) anyChanged = true;
            return next;
          });
          return anyChanged ? { ...d, pages } : d;
        }
        if (d.houseId !== e.houseId) return d;
        return patchRoomPage(d, watched, changedById, v, e.serverStartId, buf);
      });

      if (changedById.size > 0) {
        const patchOneDevicePage = (
          page: HouseDeviceDetail,
          deviceIdParam: string | null,
        ): HouseDeviceDetail => {
          if (page.houseId !== e.houseId) return page;
          const deviceId = deviceIdParam ?? page.device.id;
          const replacement = changedById.get(deviceId);
          if (!replacement) return page;
          const sameStart = page.serverStartId === e.serverStartId;
          if (sameStart && v < page.liveVersion) return page;
          const stamp = bucket.devices.get(deviceId);
          if (stamp && stamp.version > v) return page;
          const patched = patchDeviceDetailWithProjected(page, replacement);
          return sameStart ? patched : { ...patched, serverStartId: e.serverStartId, liveVersion: v };
        };
        patchEndpoint<HouseDeviceDetail | InfiniteData<HouseDeviceDetail>>(qc, 'house.device', (d, key) => {
          const deviceIdParam = typeof key.params.deviceId === 'string' ? key.params.deviceId : null;
          if ('pages' in d) {
            let anyChanged = false;
            const pages = d.pages.map((p) => {
              const next = patchOneDevicePage(p, deviceIdParam);
              if (next !== p) anyChanged = true;
              return next;
            });
            return anyChanged ? { ...d, pages } : d;
          }
          return patchOneDevicePage(d, deviceIdParam);
        });
      }
    }
  } finally {
    store.merging = false;
  }
}

export interface InvalidateHouseOptions {
  /** Cancel in-flight reads (`true` for resets, `false` for sequence gaps and reconnects). */
  cancelRefetch?: boolean;
}

/** Re-reads House queries (default `cancelRefetch: false` for sequence gaps and reconnects). */
export function invalidateHouseQueries(
  qc: QueryClient,
  endpoints: readonly (typeof HOUSE_READS)[number][] = HOUSE_READS,
  options: InvalidateHouseOptions = {},
): void {
  const { cancelRefetch = false } = options;
  for (const id of endpoints) {
    const queryKey = queryKeys.scope(id);
    if (cancelRefetch) {
      // Cancel only active queries so a prefetch or `ensureQueryData` in flight isn't left stuck
      // without an observer to restart it. TanStack's `invalidateQueries(..., { cancelRefetch: true })`
      // only cancels when `state.data !== undefined`, so cancelling active queries first covers
      // initial reads in flight too.
      void qc.cancelQueries({ queryKey, type: 'active' }, { silent: true, revert: false });
    }
    void qc.invalidateQueries({ queryKey }, { cancelRefetch });
  }
}

export interface HouseResetInput {
  houseId: string;
  revision: number;
  serverStartId?: string;
}

/**
 * Resets a house's version store and invalidates House reads with cancel (`cancelRefetch: true`) so an
 * older in-flight read can never swallow a structural change (rename, add/remove, rebuild).
 */
export function applyHouseReset(qc: QueryClient, reset: HouseResetInput): void {
  const store = ensureHouseMergeListener(qc);
  const bucket = getOrCreateBucket(store, reset.houseId);
  clearBucket(bucket);
  if (reset.serverStartId !== undefined) {
    bucket.serverStartId = reset.serverStartId;
  }
  bucket.minRevision = reset.revision;
  bucket.lastRevision = reset.revision;
  invalidateHouseQueries(qc, HOUSE_READS, { cancelRefetch: true });
}

/**
 * Clears cached House version stamps and room buffers and re-reads status and open House views
 * (`cancelRefetch: true`) when a member's House permissions are granted, changed or revoked.
 */
export function applyHouseChanged(qc: QueryClient): void {
  const store = versionStores.get(qc);
  if (store) {
    for (const bucket of store.houses.values()) clearBucket(bucket);
    store.houses.clear();
  }
  invalidateHouseQueries(qc, ['house.status', 'house.overview', 'house.room', 'house.device'], {
    cancelRefetch: true,
  });
}

/**
 * Realtime event handlers for `house.update`, `house.reset`, and `house.changed`, wired into `query/apply.ts`.
 * House frames are ordered by `seq`, `liveVersion`, and `serverStartId` rather than wall-clock receive time so a
 * device clock stepping backwards never freezes live updates; only the persisted `house.changed` checks `isFresh`.
 */
export function houseAppliers<C extends { qc: QueryClient; state: CacheSyncState; burrowId: string | null }>(
  isFresh: (ctx: C, entity: string) => boolean,
) {
  return {
    'house.update': (ctx: C, e: RealtimeEventOf<'house.update'>): boolean => {
      const burrowKey = ctx.burrowId ?? '';
      const seqMap = houseSeqMap(ctx.state);
      const prevSeq = seqMap.get(burrowKey);
      const expectedSeq = prevSeq === undefined ? 1 : prevSeq + 1;
      const hasSeqGap = e.seq !== expectedSeq;
      seqMap.set(burrowKey, e.seq);

      applyHouseUpdate(ctx.qc, e);

      if (hasSeqGap) {
        invalidateHouseQueries(ctx.qc, ['house.overview', 'house.room', 'house.device'], {
          cancelRefetch: false,
        });
      }
      return true;
    },
    'house.reset': (ctx: C, e: RealtimeEventOf<'house.reset'>): boolean => {
      applyHouseReset(ctx.qc, {
        houseId: e.houseId,
        revision: e.revision,
        serverStartId: e.serverStartId,
      });
      return true;
    },
    'house.changed': (ctx: C, _e: RealtimeEventOf<'house.changed'>): boolean => {
      if (!isFresh(ctx, 'house:changed')) return false;
      applyHouseChanged(ctx.qc);
      return true;
    },
  };
}
