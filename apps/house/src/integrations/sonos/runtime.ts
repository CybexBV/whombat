// Running Sonos household instance: one device per visible room keyed by its RINCON UUID, with grouping treated
// as live state (transport routes to the room's current coordinator from full topology; volume and mute use the
// room's own RenderingControl). Vanished devices (sleeping Roam/Move, Bluetooth) stay as unavailable devices.
// State follows UPnP GENA push with pre-registered pending callback paths, SEQ deduplication, non-destructive
// initial-event watchdogs, serialized reconciliation, automatic polling fallback, and backoff reconnect.
import type { HouseCapabilityState } from '@whombat/core';
import { actionSignal, notSent, tooLate } from '../deadline.js';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import {
  createSubscriptionToken,
  type GenaNotification,
  type GenaNotifyAuthResult,
  type GenaServer,
  type GenaServerFactory,
  normalizeIpAddress,
  startHttpGenaServer,
} from './gena.js';
import {
  buildMediaState,
  type MappedMediaState,
  MEDIA_CAPABILITY_KEY,
  mapActionError,
  mapRoomSpeakerToDevice,
  mapSonosTransportState,
} from './mapping.js';
import type { SonosConfig } from './setup.js';
import {
  endpointBaseUrl,
  fetchDeviceDescription,
  getHouseholdId,
  getMediaInfo,
  getMute,
  getPositionInfo,
  getTransportInfo,
  getVolume,
  getZoneGroupTopology,
  nextTrack,
  parseAvTransportEvent,
  parseEndpointUrl,
  parseNowPlaying,
  parseRenderingControlEvent,
  parseZoneGroupTopologyEvent,
  pause,
  play,
  previousTrack,
  renewSubscription,
  SONOS_SERVICES,
  SONOS_SSDP_TARGET,
  type SonosEndpoint,
  SonosHttpError,
  type SonosMemberInfo,
  type SonosTopologyState,
  type SonosVanishedDevice,
  type SonosZoneGroup,
  setMute,
  setVolume,
  subscribeEvent,
  unsubscribeEvent,
} from './upnp.js';

const STARTUP_PROBE_TIMEOUT_MS = 2_500;
const INITIAL_EVENT_TIMEOUT_MS = 5_000;
const POLL_FALLBACK_MS = 10_000;
const HEALTH_CHECK_MS = 60_000;
const RECONNECT_BASE_MS = 2_000;
const RECONNECT_MAX_MS = 60_000;
const GENA_RETRY_BASE_MS = 30_000;
const GENA_RETRY_MAX_MS = 300_000;
const MIN_RENEW_DELAY_MS = 30_000;
const SSDP_RECOVERY_WAIT_MS = 2_000;

export interface SonosRuntimeOptions {
  /** Overrides the HTTP GENA callback server factory (defaults to a real `node:http` server). */
  createGenaServer?: GenaServerFactory;
}

interface CoordinatorPlaybackState {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  mediaState: MappedMediaState | null;
  title: string | null;
  artist: string | null;
  hasTrack: boolean;
}

interface RoomVolumeState {
  available: boolean;
  stale: boolean;
  volume: number | null;
  muted: boolean | null;
}

type SubscriptionKind = 'topology' | 'av' | 'rc';

interface DesiredSubscription {
  key: string;
  kind: SubscriptionKind;
  targetUuid: string;
  endpoint: SonosEndpoint;
  eventPath: string;
}

interface ActiveSubscription extends DesiredSubscription {
  /** Null while `SUBSCRIBE` is in flight so an early `NOTIFY` on the pre-registered path is accepted. */
  sid: string | null;
  path: string;
  receivedInitialEvent: boolean;
  lastSeq: number | null;
  initialEventTimer: { cancel(): void } | null;
  renewTimer: { cancel(): void } | null;
}

function sameEndpoint(a: SonosEndpoint, b: SonosEndpoint): boolean {
  return a.host === b.host && a.port === b.port;
}

function validateVolumeNumber(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return Math.round(value);
}

/**
 * Returns true when `incomingSeq` is older than or equal to `lastSeq` under UPnP GENA 32-bit sequence rules
 * (0 is initial; subsequent events increment 1..4294967295 and wrap from 4294967295 to 1).
 */
export function isStaleGenaSeq(lastSeq: number | null, incomingSeq: number | null): boolean {
  if (lastSeq === null || incomingSeq === null) return false;
  if (incomingSeq === lastSeq) return true;
  if (incomingSeq === 0) return true;
  const diff = (incomingSeq - lastSeq) >>> 0;
  return diff >= 0x8000_0000;
}

/** Starts one Sonos household instance and begins GENA event subscriptions (falling back to polling on failure). */
export async function startSonosInstance(
  ctx: IntegrationContext,
  config: SonosConfig,
  events: InstanceEvents,
  options: SonosRuntimeOptions = {},
): Promise<IntegrationInstance> {
  const createGenaServer = options.createGenaServer ?? startHttpGenaServer;
  const includedSet = config.includedUuids ? new Set(config.includedUuids) : null;
  const configuredUuids = new Set(config.speakers.map((s) => s.uuid));
  const instanceToken = createSubscriptionToken();

  let stopped = false;
  let answering: boolean | null = null;
  let loggedNoListenerPort = false;

  // Full live household topology (never filtered by `includedUuids` so excluded coordinators still work).
  let allGroups: SonosZoneGroup[] = [];
  let exposedRooms: SonosMemberInfo[] = [];
  let vanishedRooms: SonosVanishedDevice[] = [];
  const coordinatorByRoomUuid = new Map<string, SonosMemberInfo>();
  let currentDevices: NativeDevice[] = [];
  let lastDevicesSignature = '';
  const lastEmittedStateJson = new Map<string, string>();

  const modelsByUuid = new Map<string, string | null>();
  const manufacturersByUuid = new Map<string, string | null>();
  const knownRoomNames = new Map<string, string>();
  const knownEndpoints = new Map<string, SonosEndpoint>();
  const coordStates = new Map<string, CoordinatorPlaybackState>();
  const roomVolumeStates = new Map<string, RoomVolumeState>();

  for (const seed of config.speakers) {
    knownEndpoints.set(seed.uuid, { host: seed.host, port: seed.port });
    if (seed.roomName) knownRoomNames.set(seed.uuid, seed.roomName);
    if (seed.model !== undefined) modelsByUuid.set(seed.uuid, seed.model);
    if (seed.manufacturer !== undefined) manufacturersByUuid.set(seed.uuid, seed.manufacturer);
  }

  let genaServer: GenaServer | null = null;
  const activeSubs = new Map<string, ActiveSubscription>();
  const pathToSubKey = new Map<string, string>();
  const failedSubKeys = new Set<string>();

  let pollTimer: { cancel(): void } | null = null;
  let healthTimer: { cancel(): void } | null = null;
  let reconnectTimer: { cancel(): void } | null = null;
  let genaRetryTimer: { cancel(): void } | null = null;

  let reconnectAttempt = 0;
  let genaRetryAttempt = 0;
  let pollInFlight = false;
  let reconnectInFlight = false;
  let healthCheckInFlight = false;
  let topologyReconcileInFlight = false;
  let pendingTopology: SonosTopologyState | null = null;

  // Serialize `reconcileSubscriptions`: at most one in flight plus a run-again flag so no SID or server leaks.
  let reconcileInFlight = false;
  let reconcileAgain = false;
  let reconcilePromise: Promise<void> | null = null;

  const nowIso = (): string => new Date(ctx.now()).toISOString();

  const setHealth = (next: boolean): void => {
    if (stopped || answering === next) return;
    answering = next;
    events.health(next);
  };

  const coordinatorOf = (roomUuid: string): SonosMemberInfo | null => {
    return coordinatorByRoomUuid.get(roomUuid) ?? exposedRooms.find((r) => r.uuid === roomUuid) ?? null;
  };

  const exposedRoomsForCoordinator = (coordUuid: string): SonosMemberInfo[] => {
    return exposedRooms.filter((r) => (coordinatorByRoomUuid.get(r.uuid)?.uuid ?? r.uuid) === coordUuid);
  };

  const neededCoordinators = (): SonosMemberInfo[] => {
    const byUuid = new Map<string, SonosMemberInfo>();
    for (const room of exposedRooms) {
      const coord = coordinatorOf(room.uuid);
      if (coord && !byUuid.has(coord.uuid)) {
        byUuid.set(coord.uuid, coord);
      }
    }
    return [...byUuid.values()].sort((a, b) => a.uuid.localeCompare(b.uuid));
  };

  const buildRoomState = (roomUuid: string): HouseCapabilityState | null => {
    const isVanished = vanishedRooms.some((v) => v.uuid === roomUuid);
    if (isVanished) {
      const playback = coordStates.get(roomUuid);
      const vol = roomVolumeStates.get(roomUuid);
      return buildMediaState({
        available: false,
        stale: true,
        lastChanged: playback?.lastChanged ?? null,
        mediaState: playback?.mediaState ?? null,
        title: playback?.title ?? null,
        artist: playback?.artist ?? null,
        volume: vol?.volume ?? null,
        muted: vol?.muted ?? null,
      });
    }

    const coord = coordinatorOf(roomUuid);
    const playback = coord ? coordStates.get(coord.uuid) : undefined;
    const vol = roomVolumeStates.get(roomUuid);
    if (!playback && !vol) return null;

    const available = (vol?.available ?? true) && (playback?.available ?? true);
    const stale = (vol?.stale ?? false) || (playback?.stale ?? false);

    return buildMediaState({
      available,
      stale,
      lastChanged: playback?.lastChanged ?? null,
      mediaState: playback?.mediaState ?? null,
      title: playback?.title ?? null,
      artist: playback?.artist ?? null,
      volume: vol?.volume ?? null,
      muted: vol?.muted ?? null,
    });
  };

  /** Emits a room's state only when its serialized state actually changed. */
  const emitRoomState = (roomUuid: string): void => {
    if (stopped) return;
    const state = buildRoomState(roomUuid);
    if (!state) return;
    const serialized = JSON.stringify(state);
    if (lastEmittedStateJson.get(roomUuid) === serialized) return;
    lastEmittedStateJson.set(roomUuid, serialized);
    events.state(roomUuid, MEDIA_CAPABILITY_KEY, state);
  };

  const emitCoordinatorRooms = (coordUuid: string): void => {
    if (stopped) return;
    for (const room of exposedRoomsForCoordinator(coordUuid)) {
      emitRoomState(room.uuid);
    }
  };

  const ensureCoordState = (coordUuid: string): CoordinatorPlaybackState => {
    let st = coordStates.get(coordUuid);
    if (!st) {
      st = {
        available: true,
        stale: false,
        lastChanged: null,
        mediaState: null,
        title: null,
        artist: null,
        hasTrack: false,
      };
      coordStates.set(coordUuid, st);
    }
    return st;
  };

  const ensureRoomVolumeState = (roomUuid: string): RoomVolumeState => {
    let st = roomVolumeStates.get(roomUuid);
    if (!st) {
      st = {
        available: true,
        stale: false,
        volume: null,
        muted: null,
      };
      roomVolumeStates.set(roomUuid, st);
    }
    return st;
  };

  /** Updates coordinator playback state, moving `lastChanged` strictly when `mediaState` changes. */
  const setCoordPlayback = (
    st: CoordinatorPlaybackState,
    rawTransport: string | undefined,
    trackUpdate?: { title: string | null; artist: string | null; hasTrack: boolean },
  ): void => {
    if (trackUpdate) {
      st.title = trackUpdate.title;
      st.artist = trackUpdate.artist;
      st.hasTrack = trackUpdate.hasTrack;
    }
    if (rawTransport !== undefined) {
      const nextState = mapSonosTransportState(rawTransport, st.hasTrack);
      if (st.mediaState !== nextState) {
        st.mediaState = nextState;
        st.lastChanged = nowIso();
      }
      if (nextState === 'idle') {
        st.title = null;
        st.artist = null;
        st.hasTrack = false;
      }
    }
  };

  const recomputeDevices = (emitIfChanged: boolean): void => {
    const allRoomDescriptors: Pick<SonosMemberInfo | SonosVanishedDevice, 'uuid' | 'roomName'>[] = [
      ...exposedRooms,
      ...vanishedRooms,
    ].sort((a, b) => a.uuid.localeCompare(b.uuid));
    const next = allRoomDescriptors.map((r) => mapRoomSpeakerToDevice(r, modelsByUuid, manufacturersByUuid));
    const sig = JSON.stringify(next);
    currentDevices = next;
    if (emitIfChanged && sig !== lastDevicesSignature && !stopped) {
      lastDevicesSignature = sig;
      events.devices(next);
    } else if (!emitIfChanged) {
      lastDevicesSignature = sig;
    }
  };

  const topologyMatchesConfiguredSpeakers = (topology: SonosTopologyState): boolean => {
    for (const g of topology.groups) {
      for (const m of g.members) {
        if (configuredUuids.has(m.uuid)) return true;
      }
    }
    for (const v of topology.vanished) {
      if (configuredUuids.has(v.uuid)) return true;
    }
    return false;
  };

  const candidateEndpoints = (): SonosEndpoint[] => {
    const seen = new Set<string>();
    const out: SonosEndpoint[] = [];
    const push = (ep: SonosEndpoint) => {
      const key = `${ep.host}:${ep.port}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(ep);
    };
    for (const g of allGroups) {
      for (const m of g.members) push({ host: m.host, port: m.port });
    }
    for (const ep of knownEndpoints.values()) push(ep);
    for (const seed of config.speakers) push({ host: seed.host, port: seed.port });
    return out;
  };

  const probeFirstTopologyInParallel = async (
    endpoints: readonly SonosEndpoint[],
    timeoutMs?: number,
    verifiedHousehold = false,
  ): Promise<SonosTopologyState | null> => {
    if (endpoints.length === 0 || stopped) return null;
    const raceAc = new AbortController();
    const onParentAbort = () => raceAc.abort();
    if (ctx.signal.aborted) {
      raceAc.abort();
    } else {
      ctx.signal.addEventListener('abort', onParentAbort, { once: true });
    }

    try {
      const winner = await Promise.any(
        endpoints.map(async (ep) => {
          const topology = await getZoneGroupTopology(ctx, ep, timeoutMs, raceAc.signal);
          if (topology.groups.length === 0 && topology.vanished.length === 0) {
            throw new Error('empty topology');
          }
          // Reject a recycled/DHCP IP that now answers for a different Sonos system (e.g. S1 vs S2).
          if (!verifiedHousehold && !topologyMatchesConfiguredSpeakers(topology)) {
            const hid = await getHouseholdId(ctx, ep, timeoutMs, raceAc.signal);
            if (hid !== config.householdId) {
              throw new Error(`foreign household ${hid}`);
            }
          }
          raceAc.abort();
          return topology;
        }),
      );
      return winner;
    } catch {
      return null;
    } finally {
      ctx.signal.removeEventListener('abort', onParentAbort);
    }
  };

  const discoverHouseholdViaSsdp = async (): Promise<SonosEndpoint[]> => {
    const found: SonosEndpoint[] = [];
    try {
      const replies = await ctx.ssdp(SONOS_SSDP_TARGET, SSDP_RECOVERY_WAIT_MS);
      const unique: SonosEndpoint[] = [];
      const seen = new Set<string>();
      for (const reply of replies) {
        const ep = parseEndpointUrl(reply.location);
        if (!ep) continue;
        const key = `${ep.host}:${ep.port}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push(ep);
      }

      await Promise.all(
        unique.map(async (ep) => {
          if (stopped) return;
          try {
            const hid = await getHouseholdId(ctx, ep, STARTUP_PROBE_TIMEOUT_MS);
            if (hid === config.householdId) found.push(ep);
          } catch {
            // Ignore unreachable or foreign-household speakers during recovery.
          }
        }),
      );
    } catch {
      // SSDP recovery is best-effort.
    }
    return found;
  };

  /** Probes known speakers in parallel (verifying household identity) and optionally falls back to SSDP. */
  const fetchTopology = async (
    allowSsdpFallback: boolean,
    timeoutMs?: number,
  ): Promise<SonosTopologyState | null> => {
    const direct = await probeFirstTopologyInParallel(candidateEndpoints(), timeoutMs, false);
    if (direct || !allowSsdpFallback || stopped) return direct;

    const ssdpEndpoints = await discoverHouseholdViaSsdp();
    return probeFirstTopologyInParallel(ssdpEndpoints, timeoutMs, true);
  };

  const enrichSpeakerDescriptions = async (rooms: readonly SonosMemberInfo[]): Promise<void> => {
    const missing = rooms.filter((m) => !modelsByUuid.has(m.uuid));
    await Promise.all(
      missing.map(async (m) => {
        if (stopped) return;
        try {
          const desc = await fetchDeviceDescription(
            ctx,
            `${endpointBaseUrl({ host: m.host, port: m.port })}/xml/device_description.xml`,
            3000,
          );
          modelsByUuid.set(m.uuid, desc.modelName);
          manufacturersByUuid.set(m.uuid, desc.manufacturer ?? 'Sonos');
        } catch {
          modelsByUuid.set(m.uuid, null);
        }
      }),
    );
  };

  const pollCoordinatorPlayback = async (coord: SonosMemberInfo): Promise<boolean> => {
    const ep: SonosEndpoint = { host: coord.host, port: coord.port };
    try {
      const [transportRaw, posInfo, mediaInfo] = await Promise.all([
        getTransportInfo(ctx, ep),
        getPositionInfo(ctx, ep),
        getMediaInfo(ctx, ep).catch(() => ({ currentUri: null, currentUriMetaData: null })),
      ]);
      if (stopped) return true;

      const nowPlaying = parseNowPlaying(posInfo.trackMetaData, mediaInfo.currentUriMetaData);
      const validTrackUri = Boolean(
        posInfo.trackUri?.trim() && posInfo.trackUri.trim() !== 'NOT_IMPLEMENTED',
      );
      const hasTrack = Boolean(nowPlaying.title || nowPlaying.artist || validTrackUri);

      const st = ensureCoordState(coord.uuid);
      st.available = true;
      st.stale = false;
      setCoordPlayback(st, transportRaw, {
        title: nowPlaying.title,
        artist: nowPlaying.artist,
        hasTrack,
      });
      emitCoordinatorRooms(coord.uuid);
      return true;
    } catch {
      if (!stopped) {
        const st = ensureCoordState(coord.uuid);
        if (st.available || !st.stale) {
          st.available = false;
          st.stale = true;
          emitCoordinatorRooms(coord.uuid);
        }
      }
      return false;
    }
  };

  const pollRoomVolume = async (room: SonosMemberInfo): Promise<boolean> => {
    const ep: SonosEndpoint = { host: room.host, port: room.port };
    try {
      const [vol, muted] = await Promise.all([getVolume(ctx, ep), getMute(ctx, ep)]);
      if (stopped) return true;
      const st = ensureRoomVolumeState(room.uuid);
      st.available = true;
      st.stale = false;
      st.volume = vol;
      st.muted = muted;
      emitRoomState(room.uuid);
      return true;
    } catch {
      if (!stopped) {
        const st = ensureRoomVolumeState(room.uuid);
        if (st.available || !st.stale) {
          st.available = false;
          st.stale = true;
          emitRoomState(room.uuid);
        }
      }
      return false;
    }
  };

  const hydrateAllStates = async (): Promise<boolean> => {
    const coords = neededCoordinators();
    const [coordResults, volResults] = await Promise.all([
      Promise.all(coords.map((c) => pollCoordinatorPlayback(c))),
      Promise.all(exposedRooms.map((r) => pollRoomVolume(r))),
    ]);
    return coordResults.some(Boolean) || volResults.some(Boolean);
  };

  const applyTopology = async (topology: SonosTopologyState, hydrateNew = true): Promise<void> => {
    const prevCoordinatorByRoom = new Map<string, string>();
    for (const [roomUuid, coord] of coordinatorByRoomUuid) {
      prevCoordinatorByRoom.set(roomUuid, coord.uuid);
    }
    const prevKnownCoords = new Set(coordStates.keys());
    const prevKnownRooms = new Set(roomVolumeStates.keys());
    const prevVanishedUuids = new Set(vanishedRooms.map((v) => v.uuid));

    allGroups = topology.groups;
    coordinatorByRoomUuid.clear();
    const nextExposedByUuid = new Map<string, SonosMemberInfo>();

    for (const g of topology.groups) {
      const coord = g.members.find((m) => m.uuid === g.coordinatorUuid) ?? (g.members[0] as SonosMemberInfo);
      for (const m of g.members) {
        knownEndpoints.set(m.uuid, { host: m.host, port: m.port });
        knownRoomNames.set(m.uuid, m.roomName);
        coordinatorByRoomUuid.set(m.uuid, coord);
        if (!includedSet || includedSet.has(m.uuid)) {
          nextExposedByUuid.set(m.uuid, m);
        }
      }
    }

    exposedRooms = [...nextExposedByUuid.values()].sort((a, b) => a.uuid.localeCompare(b.uuid));
    vanishedRooms = topology.vanished
      .filter((v) => !nextExposedByUuid.has(v.uuid) && (!includedSet || includedSet.has(v.uuid)))
      .map((v) => {
        if (v.roomName !== v.uuid) {
          knownRoomNames.set(v.uuid, v.roomName);
          return v;
        }
        const savedName = knownRoomNames.get(v.uuid);
        return savedName ? { ...v, roomName: savedName } : v;
      })
      .sort((a, b) => a.uuid.localeCompare(b.uuid));

    await enrichSpeakerDescriptions(exposedRooms);
    if (stopped) return;

    recomputeDevices(true);

    // Emit unavailable/stale state for rooms that moved into VanishedDevices.
    for (const v of vanishedRooms) {
      emitRoomState(v.uuid);
    }

    if (!hydrateNew) return;

    const coordsToPoll: SonosMemberInfo[] = [];
    for (const coord of neededCoordinators()) {
      if (!prevKnownCoords.has(coord.uuid) || prevVanishedUuids.has(coord.uuid)) {
        coordsToPoll.push(coord);
      }
    }
    const roomsToPoll = exposedRooms.filter(
      (r) => !prevKnownRooms.has(r.uuid) || prevVanishedUuids.has(r.uuid),
    );

    await Promise.all([
      ...coordsToPoll.map((c) => pollCoordinatorPlayback(c)),
      ...roomsToPoll.map((r) => pollRoomVolume(r)),
    ]);
    if (stopped) return;

    // Emit updated playback state for any room whose coordinator changed during regroup/ungroup.
    for (const room of exposedRooms) {
      const nextCoordUuid = coordinatorOf(room.uuid)?.uuid ?? room.uuid;
      const prevCoordUuid = prevCoordinatorByRoom.get(room.uuid);
      if (prevCoordUuid && prevCoordUuid !== nextCoordUuid) {
        emitRoomState(room.uuid);
      }
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // GENA Subscription Management (pre-registered paths, SEQ check, non-destructive watchdog, serialized reconcile)
  // -------------------------------------------------------------------------------------------------------------

  const buildDesiredSubscriptions = (): DesiredSubscription[] => {
    const desired: DesiredSubscription[] = [];
    const firstSpeaker = allGroups[0]?.members[0];
    if (firstSpeaker) {
      desired.push({
        key: 'topology',
        kind: 'topology',
        targetUuid: firstSpeaker.uuid,
        endpoint: { host: firstSpeaker.host, port: firstSpeaker.port },
        eventPath: SONOS_SERVICES.zoneGroupTopology.eventPath,
      });
    }
    for (const coord of neededCoordinators()) {
      desired.push({
        key: `av:${coord.uuid}`,
        kind: 'av',
        targetUuid: coord.uuid,
        endpoint: { host: coord.host, port: coord.port },
        eventPath: SONOS_SERVICES.avTransport.eventPath,
      });
    }
    for (const room of exposedRooms) {
      desired.push({
        key: `rc:${room.uuid}`,
        kind: 'rc',
        targetUuid: room.uuid,
        endpoint: { host: room.host, port: room.port },
        eventPath: SONOS_SERVICES.renderingControl.eventPath,
      });
    }
    return desired;
  };

  const stopPollingFallback = (): void => {
    if (pollTimer) {
      pollTimer.cancel();
      pollTimer = null;
    }
  };

  const stopGenaRetry = (): void => {
    if (genaRetryTimer) {
      genaRetryTimer.cancel();
      genaRetryTimer = null;
    }
  };

  const ensurePollingFallback = (): void => {
    if (stopped || pollTimer || answering === false) return;
    pollTimer = ctx.setInterval(() => {
      void runPollCycle();
    }, POLL_FALLBACK_MS);
  };

  const scheduleGenaRetry = (): void => {
    if (stopped || genaRetryTimer || answering === false) return;
    const delay = Math.min(GENA_RETRY_MAX_MS, GENA_RETRY_BASE_MS * 2 ** genaRetryAttempt);
    genaRetryAttempt = Math.min(genaRetryAttempt + 1, 8);
    genaRetryTimer = ctx.setTimeout(() => {
      genaRetryTimer = null;
      if (stopped || answering === false) return;
      void reconcileSubscriptions();
    }, delay);
  };

  const syncPollingMode = (): void => {
    if (stopped || answering === false) return;
    const anyAwaitingEvent = [...activeSubs.values()].some((s) => !s.receivedInitialEvent);
    if (!genaServer || failedSubKeys.size > 0 || anyAwaitingEvent) {
      ensurePollingFallback();
      const canUseGena = ctx.listenerPorts?.[0] !== undefined;
      if ((canUseGena && !genaServer) || failedSubKeys.size > 0) scheduleGenaRetry();
    } else {
      genaRetryAttempt = 0;
      stopGenaRetry();
      stopPollingFallback();
    }
  };

  const removeActiveSub = async (key: string, sendUnsub: boolean): Promise<void> => {
    const sub = activeSubs.get(key);
    if (!sub) return;
    activeSubs.delete(key);
    pathToSubKey.delete(sub.path);
    if (sub.initialEventTimer) {
      sub.initialEventTimer.cancel();
      sub.initialEventTimer = null;
    }
    if (sub.renewTimer) {
      sub.renewTimer.cancel();
      sub.renewTimer = null;
    }
    if (sendUnsub && sub.sid) {
      await unsubscribeEvent(ctx, sub.endpoint, sub.eventPath, sub.sid);
    }
  };

  const clearAllSubscriptions = async (sendUnsub: boolean): Promise<void> => {
    const keys = [...activeSubs.keys()];
    await Promise.all(keys.map((k) => removeActiveSub(k, sendUnsub)));
    pathToSubKey.clear();
    failedSubKeys.clear();
  };

  /**
   * When no initial NOTIFY arrives within the window, keep the subscription alive (it may still deliver later)
   * and keep polling active until any event arrives.
   */
  const handleInitialEventTimeout = (key: string, expectedSub: ActiveSubscription): void => {
    if (stopped) return;
    const sub = activeSubs.get(key);
    if (!sub || sub !== expectedSub || sub.receivedInitialEvent) return;
    sub.initialEventTimer = null;
    ctx.log.warn('sonos GENA subscription has not received an initial event yet; keeping polling active', {
      key,
      sid: sub.sid,
    });
    syncPollingMode();
  };

  const scheduleRenewal = (sub: ActiveSubscription, timeoutSec: number): void => {
    if (sub.renewTimer) {
      sub.renewTimer.cancel();
      sub.renewTimer = null;
    }
    if (stopped) return;
    const delayMs = Math.max(MIN_RENEW_DELAY_MS, Math.floor(timeoutSec * 1000 * 0.75));
    sub.renewTimer = ctx.setTimeout(() => {
      void renewActiveSub(sub.key);
    }, delayMs);
  };

  const establishSub = async (desired: DesiredSubscription): Promise<boolean> => {
    if (stopped || !genaServer) {
      failedSubKeys.add(desired.key);
      return false;
    }
    if (activeSubs.has(desired.key)) {
      await removeActiveSub(desired.key, true);
    }

    const path = `/sonos/${instanceToken}/${createSubscriptionToken()}`;
    const cbUrl = genaServer.callbackUrl(path, desired.endpoint.host);
    if (!cbUrl) {
      ctx.log.warn('sonos has no local address on speaker subnet for GENA callback; using polling', {
        key: desired.key,
        host: desired.endpoint.host,
      });
      failedSubKeys.add(desired.key);
      return false;
    }

    // Register the callback path BEFORE sending SUBSCRIBE so an early NOTIFY on its own TCP connection is accepted.
    const pending: ActiveSubscription = {
      ...desired,
      sid: null,
      path,
      receivedInitialEvent: false,
      lastSeq: null,
      initialEventTimer: null,
      renewTimer: null,
    };
    activeSubs.set(desired.key, pending);
    pathToSubKey.set(path, desired.key);

    try {
      const lease = await subscribeEvent(ctx, desired.endpoint, desired.eventPath, cbUrl);
      if (stopped || activeSubs.get(desired.key) !== pending) {
        if (activeSubs.get(desired.key) === pending) {
          activeSubs.delete(desired.key);
          pathToSubKey.delete(path);
        }
        await unsubscribeEvent(ctx, desired.endpoint, desired.eventPath, lease.sid);
        return false;
      }

      pending.sid = lease.sid;
      failedSubKeys.delete(desired.key);
      scheduleRenewal(pending, lease.timeoutSec);

      if (!pending.receivedInitialEvent) {
        pending.initialEventTimer = ctx.setTimeout(() => {
          handleInitialEventTimeout(desired.key, pending);
        }, INITIAL_EVENT_TIMEOUT_MS);
      } else {
        syncPollingMode();
      }
      return true;
    } catch (err) {
      if (activeSubs.get(desired.key) === pending) {
        activeSubs.delete(desired.key);
        pathToSubKey.delete(path);
      }
      ctx.log.warn('sonos GENA subscribe failed; will fall back to polling', {
        key: desired.key,
        err: err instanceof Error ? err.message : String(err),
      });
      failedSubKeys.add(desired.key);
      return false;
    }
  };

  const renewActiveSub = async (key: string): Promise<void> => {
    const sub = activeSubs.get(key);
    if (!sub?.sid || stopped) return;
    sub.renewTimer = null;
    try {
      const lease = await renewSubscription(ctx, sub.endpoint, sub.eventPath, sub.sid);
      if (stopped || activeSubs.get(key) !== sub) return;
      sub.sid = lease.sid;
      scheduleRenewal(sub, lease.timeoutSec);
    } catch (err) {
      if (stopped || activeSubs.get(key) !== sub) return;
      // 412 Precondition Failed (speaker dropped SID / rebooted) or transport error -> drop and re-subscribe via serialized reconcile.
      ctx.log.warn('sonos GENA renewal failed; re-subscribing', {
        key,
        status: err instanceof SonosHttpError ? err.status : null,
        err: err instanceof Error ? err.message : String(err),
      });
      await removeActiveSub(key, false);
      if (!stopped) {
        failedSubKeys.add(key);
        await reconcileSubscriptions();
      }
    }
  };

  const authorizeNotify = (meta: {
    path: string;
    sid: string;
    remoteAddress: string | null;
  }): GenaNotifyAuthResult => {
    if (stopped) return 'not_found';
    const subKey = pathToSubKey.get(meta.path);
    if (!subKey) return 'not_found';
    const sub = activeSubs.get(subKey);
    if (!sub) return 'not_found';

    const expectedIp = normalizeIpAddress(sub.endpoint.host);
    const actualIp = normalizeIpAddress(meta.remoteAddress);
    if (!expectedIp || !actualIp || expectedIp !== actualIp) {
      return 'forbidden';
    }

    // While SUBSCRIBE reply is still in flight (`sub.sid === null`), accept the early NOTIFY from that speaker.
    if (sub.sid !== null && sub.sid !== meta.sid) {
      return 'not_found';
    }
    return 'ok';
  };

  const reconcileSubscriptionsOnce = async (): Promise<void> => {
    if (stopped) return;

    const desiredList = buildDesiredSubscriptions();
    const desiredCap = Math.max(16, desiredList.length * 2 + 8);

    if (!genaServer) {
      const allocatedPort = ctx.listenerPorts?.[0];
      if (allocatedPort === undefined) {
        // Never bind an undeclared ephemeral port: the house service firewall drops inbound traffic to undeclared ports.
        if (!loggedNoListenerPort) {
          loggedNoListenerPort = true;
          ctx.log.warn('sonos has no allocated listener port for GENA callbacks; using polling');
        }
        ensurePollingFallback();
        return;
      }
      try {
        let handleRef: GenaServer | null = null;
        const created = await createGenaServer({
          port: allocatedPort,
          instanceToken,
          localAddress: ctx.localAddress ?? undefined,
          maxConnections: desiredCap,
          authorizeNotify,
          onNotify: handleNotify,
          onListenError: (err) => {
            if (stopped || !handleRef || genaServer !== handleRef) return;
            ctx.log.warn('sonos GENA callback listener failed; falling back to polling', {
              port: allocatedPort,
              err: err.message,
            });
            genaServer = null;
            void clearAllSubscriptions(false);
            ensurePollingFallback();
            scheduleGenaRetry();
          },
          log: ctx.log,
        });
        handleRef = created;
        genaServer = created;
      } catch (err) {
        ctx.log.warn('sonos GENA callback server failed to start; falling back to polling', {
          port: allocatedPort,
          err: err instanceof Error ? err.message : String(err),
        });
        genaServer = null;
        ensurePollingFallback();
        scheduleGenaRetry();
        return;
      }
      if (stopped) {
        const srv = genaServer;
        genaServer = null;
        await srv.close();
        return;
      }
    } else {
      genaServer.setMaxConnections(desiredCap);
    }

    const desiredMap = new Map(desiredList.map((d) => [d.key, d]));

    // Tear down subscriptions that are no longer needed or moved to a different speaker endpoint.
    const staleKeys: string[] = [];
    for (const [key, sub] of activeSubs) {
      const want = desiredMap.get(key);
      if (!want || !sameEndpoint(want.endpoint, sub.endpoint) || want.targetUuid !== sub.targetUuid) {
        staleKeys.push(key);
      }
    }
    await Promise.all(staleKeys.map((k) => removeActiveSub(k, true)));

    for (const key of [...failedSubKeys]) {
      if (!desiredMap.has(key)) failedSubKeys.delete(key);
    }

    // Subscribe to every desired service that isn't currently active.
    const toAdd = desiredList.filter((d) => !activeSubs.has(d.key));
    await Promise.all(toAdd.map((d) => establishSub(d)));

    if (!stopped) {
      syncPollingMode();
    }
  };

  const reconcileSubscriptions = async (): Promise<void> => {
    if (stopped) return;
    if (reconcileInFlight) {
      reconcileAgain = true;
      await reconcilePromise;
      return;
    }
    reconcileInFlight = true;
    reconcilePromise = (async () => {
      try {
        do {
          reconcileAgain = false;
          await reconcileSubscriptionsOnce();
        } while (reconcileAgain && !stopped);
      } finally {
        reconcileInFlight = false;
        reconcilePromise = null;
      }
    })();
    await reconcilePromise;
  };

  const handleNotify = (notification: GenaNotification): void => {
    if (stopped) return;
    const auth = authorizeNotify({
      path: notification.path,
      sid: notification.sid,
      remoteAddress: notification.remoteAddress,
    });
    if (auth !== 'ok') return;

    const subKey = pathToSubKey.get(notification.path);
    if (!subKey) return;
    const sub = activeSubs.get(subKey);
    if (!sub) return;

    if (sub.sid === null) {
      sub.sid = notification.sid;
    }

    if (isStaleGenaSeq(sub.lastSeq, notification.seq)) {
      return;
    }
    if (notification.seq !== null) {
      sub.lastSeq = notification.seq;
    }

    if (!sub.receivedInitialEvent) {
      sub.receivedInitialEvent = true;
      if (sub.initialEventTimer) {
        sub.initialEventTimer.cancel();
        sub.initialEventTimer = null;
      }
      syncPollingMode();
    }

    setHealth(true);

    if (sub.kind === 'topology') {
      const parsed = parseZoneGroupTopologyEvent(notification.body);
      if (!parsed || (parsed.groups.length === 0 && parsed.vanished.length === 0)) return;
      pendingTopology = parsed;
      if (topologyReconcileInFlight) return;
      topologyReconcileInFlight = true;
      void (async () => {
        try {
          while (pendingTopology && !stopped) {
            const next = pendingTopology;
            pendingTopology = null;
            await applyTopology(next, true);
            await reconcileSubscriptions();
          }
        } catch (err) {
          ctx.log.warn('sonos topology event reconcile failed', {
            err: err instanceof Error ? err.message : String(err),
          });
        } finally {
          topologyReconcileInFlight = false;
        }
      })();
      return;
    }

    if (sub.kind === 'av') {
      const upd = parseAvTransportEvent(notification.body);
      if (!upd) return;
      const st = ensureCoordState(sub.targetUuid);
      st.available = true;
      st.stale = false;

      let trackUpdate: { title: string | null; artist: string | null; hasTrack: boolean } | undefined;
      if (upd.nowPlaying !== undefined) {
        const nextTitle = upd.nowPlaying?.title ?? null;
        const nextArtist = upd.nowPlaying?.artist ?? null;
        const nextHasTrack = Boolean(nextTitle || nextArtist || upd.trackUri);
        trackUpdate = { title: nextTitle, artist: nextArtist, hasTrack: nextHasTrack };
      } else if (upd.trackUri !== undefined) {
        if (upd.trackUri === null) {
          trackUpdate = { title: null, artist: null, hasTrack: false };
        } else {
          trackUpdate = { title: st.title, artist: st.artist, hasTrack: true };
        }
      }

      setCoordPlayback(st, upd.transportState, trackUpdate);
      emitCoordinatorRooms(sub.targetUuid);
      return;
    }

    if (sub.kind === 'rc') {
      const upd = parseRenderingControlEvent(notification.body);
      if (!upd) return;
      const st = ensureRoomVolumeState(sub.targetUuid);
      st.available = true;
      st.stale = false;
      if (upd.volume !== undefined) st.volume = upd.volume;
      if (upd.muted !== undefined) st.muted = upd.muted;
      emitRoomState(sub.targetUuid);
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // Polling Fallback, Outage Detection & Exponential Backoff Reconnect
  // -------------------------------------------------------------------------------------------------------------

  const markHouseholdDown = async (): Promise<void> => {
    if (stopped) return;
    setHealth(false);
    stopPollingFallback();
    stopGenaRetry();
    await clearAllSubscriptions(false);

    for (const st of coordStates.values()) {
      st.available = false;
      st.stale = true;
    }
    for (const st of roomVolumeStates.values()) {
      st.available = false;
      st.stale = true;
    }
    for (const room of exposedRooms) {
      emitRoomState(room.uuid);
    }
    for (const vanished of vanishedRooms) {
      emitRoomState(vanished.uuid);
    }
    scheduleReconnect();
  };

  const runPollCycle = async (): Promise<void> => {
    if (stopped || pollInFlight || answering === false) return;
    pollInFlight = true;
    try {
      const topoSub = activeSubs.get('topology');
      if (!topoSub?.receivedInitialEvent) {
        const raw = await fetchTopology(false);
        if (stopped) return;
        if (!raw) {
          await markHouseholdDown();
          return;
        }
        await applyTopology(raw, false);
      }

      const anyAnswered = await hydrateAllStates();
      if (stopped) return;
      if (!anyAnswered && exposedRooms.length > 0) {
        await markHouseholdDown();
      } else if (anyAnswered) {
        setHealth(true);
      }
    } catch (err) {
      ctx.log.warn('sonos poll cycle failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      pollInFlight = false;
    }
  };

  const runHealthCheck = async (): Promise<void> => {
    if (stopped || healthCheckInFlight || answering === false) return;
    healthCheckInFlight = true;
    try {
      const raw = await fetchTopology(false);
      if (stopped) return;
      if (!raw) {
        await markHouseholdDown();
        return;
      }
      setHealth(true);
      await applyTopology(raw, true);
      await reconcileSubscriptions();
    } catch (err) {
      ctx.log.warn('sonos health check failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      healthCheckInFlight = false;
    }
  };

  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
    reconnectAttempt = Math.min(reconnectAttempt + 1, 8);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      void attemptReconnect();
    }, delay);
  };

  const attemptReconnect = async (): Promise<void> => {
    if (stopped || reconnectInFlight) return;
    reconnectInFlight = true;
    try {
      const raw = await fetchTopology(true);
      if (stopped) return;
      if (!raw) {
        scheduleReconnect();
        return;
      }
      reconnectAttempt = 0;
      await applyTopology(raw, false);
      await hydrateAllStates();
      if (stopped) return;
      setHealth(true);
      await reconcileSubscriptions();
    } catch (err) {
      ctx.log.warn('sonos reconnect attempt failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      if (!stopped) scheduleReconnect();
    } finally {
      reconnectInFlight = false;
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // Teardown (`stop()` and `ctx.signal`)
  // -------------------------------------------------------------------------------------------------------------

  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopped = true;
    reconcileAgain = false;
    stopPollingFallback();
    stopGenaRetry();
    if (healthTimer) {
      healthTimer.cancel();
      healthTimer = null;
    }
    if (reconnectTimer) {
      reconnectTimer.cancel();
      reconnectTimer = null;
    }
    ctx.signal.removeEventListener('abort', onAbort);

    stopPromise = (async () => {
      if (reconcilePromise) {
        await reconcilePromise.catch(() => {});
      }
      await clearAllSubscriptions(true);
      if (genaServer) {
        const srv = genaServer;
        genaServer = null;
        await srv.close();
      }
    })();
    return stopPromise;
  };

  const onAbort = (): void => {
    void stop();
  };
  if (ctx.signal.aborted) {
    stopped = true;
  } else {
    ctx.signal.addEventListener('abort', onAbort, { once: true });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Initial Hydration (parallel seed probe so offline households never hang startup)
  // -------------------------------------------------------------------------------------------------------------

  if (!stopped) {
    const initialTopology = await fetchTopology(false, STARTUP_PROBE_TIMEOUT_MS);
    if (!stopped) {
      if (initialTopology) {
        await applyTopology(initialTopology, false);
        await hydrateAllStates();
        if (!stopped) {
          setHealth(true);
          await reconcileSubscriptions();
        }
      } else {
        // Household unreachable at startup: seed devices unavailable from config and reconnect in background (with SSDP).
        allGroups = config.speakers.map((s) => ({
          id: s.uuid,
          coordinatorUuid: s.uuid,
          members: [
            {
              uuid: s.uuid,
              roomName: s.roomName ?? s.uuid,
              host: s.host,
              port: s.port,
            },
          ],
        }));
        coordinatorByRoomUuid.clear();
        const seededRooms: SonosMemberInfo[] = [];
        for (const g of allGroups) {
          const m = g.members[0] as SonosMemberInfo;
          coordinatorByRoomUuid.set(m.uuid, m);
          if (!includedSet || includedSet.has(m.uuid)) seededRooms.push(m);
        }
        exposedRooms = seededRooms.sort((a, b) => a.uuid.localeCompare(b.uuid));
        vanishedRooms = [];
        recomputeDevices(true);
        for (const room of exposedRooms) {
          const cs = ensureCoordState(room.uuid);
          cs.available = false;
          cs.stale = true;
          const vs = ensureRoomVolumeState(room.uuid);
          vs.available = false;
          vs.stale = true;
          emitRoomState(room.uuid);
        }
        setHealth(false);
        scheduleReconnect();
      }

      if (!stopped) {
        healthTimer = ctx.setInterval(() => {
          void runHealthCheck();
        }, HEALTH_CHECK_MS);
      }
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Actions (`act`) — one vocabulary shared with the Home Assistant bridge (`set_media` and `toggle`)
  // -------------------------------------------------------------------------------------------------------------

  const act = async (req: NativeActionRequest): Promise<NativeActionResult> => {
    if (stopped) {
      return { outcome: 'failed', errorCode: 'unavailable', detail: null };
    }
    if (req.capabilityKey !== MEDIA_CAPABILITY_KEY) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }
    const vanished = vanishedRooms.find((v) => v.uuid === req.deviceKey);
    if (vanished) {
      return { outcome: 'failed', errorCode: 'unavailable', detail: vanished.reason };
    }
    const room = exposedRooms.find((r) => r.uuid === req.deviceKey);
    if (!room) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }

    // Each action is one request with no wait before it: too late now means nothing goes out.
    if (tooLate(req, ctx.now())) return notSent();
    const signal = actionSignal(req, ctx.signal);
    const coord = coordinatorOf(room.uuid) ?? room;
    const roomEp: SonosEndpoint = { host: room.host, port: room.port };
    const coordEp: SonosEndpoint = { host: coord.host, port: coord.port };
    const action = req.action;

    const runTransport = async (cmd: 'play' | 'pause' | 'next' | 'previous'): Promise<void> => {
      if (cmd === 'play') await play(ctx, coordEp, signal);
      else if (cmd === 'pause') await pause(ctx, coordEp, signal);
      else if (cmd === 'next') await nextTrack(ctx, coordEp, signal);
      else await previousTrack(ctx, coordEp, signal);

      if (stopped) return;
      if (cmd === 'play' || cmd === 'pause') {
        const st = ensureCoordState(coord.uuid);
        st.available = true;
        st.stale = false;
        const nextState: MappedMediaState = cmd === 'play' ? 'playing' : 'paused';
        if (st.mediaState !== nextState) {
          st.mediaState = nextState;
          st.lastChanged = nowIso();
        }
        emitCoordinatorRooms(coord.uuid);
      }
    };

    try {
      switch (action.kind) {
        case 'toggle': {
          const currentState = coordStates.get(coord.uuid)?.mediaState ?? null;
          if (currentState === null) {
            return { outcome: 'failed', errorCode: 'unknown_state', detail: null };
          }
          await runTransport(currentState === 'playing' ? 'pause' : 'play');
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'set_media': {
          if ((action.volume !== undefined) === (action.command !== undefined)) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          if (action.volume !== undefined) {
            const vol = validateVolumeNumber(action.volume);
            if (vol === null) {
              return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
            }
            await setVolume(ctx, roomEp, vol, signal);
            if (!stopped) {
              const st = ensureRoomVolumeState(room.uuid);
              st.available = true;
              st.stale = false;
              st.volume = vol;
              emitRoomState(room.uuid);
            }
            return { outcome: 'done', errorCode: null, detail: null };
          }
          if (action.command === 'mute' || action.command === 'unmute') {
            const muted = action.command === 'mute';
            await setMute(ctx, roomEp, muted, signal);
            if (!stopped) {
              const st = ensureRoomVolumeState(room.uuid);
              st.available = true;
              st.stale = false;
              st.muted = muted;
              emitRoomState(room.uuid);
            }
            return { outcome: 'done', errorCode: null, detail: null };
          }
          if (
            action.command === 'play' ||
            action.command === 'pause' ||
            action.command === 'next' ||
            action.command === 'previous'
          ) {
            await runTransport(action.command);
            return { outcome: 'done', errorCode: null, detail: null };
          }
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
        }
        default:
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      }
    } catch (err) {
      return mapActionError(err);
    }
  };

  return {
    devices(): NativeDevice[] {
      return currentDevices;
    },

    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      if (capabilityKey !== MEDIA_CAPABILITY_KEY) return null;
      if (
        !exposedRooms.some((r) => r.uuid === deviceKey) &&
        !vanishedRooms.some((v) => v.uuid === deviceKey)
      ) {
        return null;
      }
      return buildRoomState(deviceKey);
    },

    act,
    stop,
  };
}
