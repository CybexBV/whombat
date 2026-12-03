// Running Sonos household instance: topology sync, UPnP GENA push subscriptions with pre-expiry renewal,
// automatic polling fallback when subscriptions fail, health tracking with backoff reconnect, and playback/volume actions.
import type { HouseCapabilityState } from '@whombat/core';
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
  type GenaServer,
  type GenaServerFactory,
  startHttpGenaServer,
} from './gena.js';
import {
  buildMediaState,
  buildSpeakerVolumeState,
  type MappedMediaState,
  MEDIA_CAPABILITY_KEY,
  mapActionError,
  mapSonosTransportState,
  mapZoneGroupToDevice,
  parseSpeakerVolumeKey,
  speakerVolumeKey,
} from './mapping.js';
import type { SonosConfig } from './setup.js';
import {
  endpointBaseUrl,
  fetchDeviceDescription,
  getGroupMute,
  getGroupVolume,
  getHouseholdId,
  getMediaInfo,
  getMute,
  getPositionInfo,
  getTransportInfo,
  getVolume,
  getZoneGroupState,
  nextTrack,
  parseAvTransportEvent,
  parseEndpointUrl,
  parseGroupRenderingControlEvent,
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
  type SonosZoneGroup,
  setGroupMute,
  setGroupVolume,
  setMute,
  setVolume,
  subscribeEvent,
  unsubscribeEvent,
} from './upnp.js';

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

interface GroupRuntimeState {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  mediaState: MappedMediaState | null;
  title: string | null;
  artist: string | null;
  volume: number | null;
  muted: boolean | null;
}

interface SpeakerRuntimeState {
  available: boolean;
  stale: boolean;
  lastChanged: string | null;
  volume: number | null;
  muted: boolean | null;
}

type SubscriptionKind = 'topology' | 'av' | 'grc' | 'rc';

interface DesiredSubscription {
  key: string;
  kind: SubscriptionKind;
  targetUuid: string;
  endpoint: SonosEndpoint;
  eventPath: string;
}

interface ActiveSubscription extends DesiredSubscription {
  sid: string;
  path: string;
  renewTimer: { cancel(): void } | null;
}

function sameEndpoint(a: SonosEndpoint, b: SonosEndpoint): boolean {
  return a.host === b.host && a.port === b.port;
}

function validateVolumeNumber(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > 100) return null;
  return Math.round(value);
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

  let stopped = false;
  let answering: boolean | null = null;
  let groups: SonosZoneGroup[] = [];
  let currentDevices: NativeDevice[] = [];
  let lastDevicesSignature = '';

  const modelsByUuid = new Map<string, string | null>();
  const manufacturersByUuid = new Map<string, string | null>();
  const knownEndpoints = new Map<string, SonosEndpoint>();
  const groupStates = new Map<string, GroupRuntimeState>();
  const speakerStates = new Map<string, SpeakerRuntimeState>();

  for (const seed of config.speakers) {
    knownEndpoints.set(seed.uuid, { host: seed.host, port: seed.port });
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
  let pendingTopology: SonosZoneGroup[] | null = null;

  const nowIso = (): string => new Date(ctx.now()).toISOString();

  const setHealth = (next: boolean): void => {
    if (stopped || answering === next) return;
    answering = next;
    events.health(next);
  };

  const emitGroupState = (coordUuid: string): void => {
    if (stopped) return;
    const st = groupStates.get(coordUuid);
    if (!st) return;
    events.state(coordUuid, MEDIA_CAPABILITY_KEY, buildMediaState(st));
  };

  const emitSpeakerState = (speakerUuid: string): void => {
    if (stopped) return;
    const st = speakerStates.get(speakerUuid);
    if (!st) return;
    const group = groups.find((g) => g.members.some((m) => m.uuid === speakerUuid));
    if (!group) return;
    events.state(group.coordinatorUuid, speakerVolumeKey(speakerUuid), buildSpeakerVolumeState(st));
  };

  const filterTopology = (rawGroups: SonosZoneGroup[]): SonosZoneGroup[] => {
    if (!includedSet) return rawGroups;
    const filtered: SonosZoneGroup[] = [];
    for (const g of rawGroups) {
      const members = g.members.filter((m) => includedSet.has(m.uuid));
      if (members.length === 0) continue;
      const coordinator =
        members.find((m) => m.uuid === g.coordinatorUuid) ?? (members[0] as SonosMemberInfo);
      filtered.push({
        id: g.id,
        coordinatorUuid: coordinator.uuid,
        members,
      });
    }
    return filtered;
  };

  const recomputeDevices = (emitIfChanged: boolean): void => {
    const next = groups.map((g) => mapZoneGroupToDevice(g, modelsByUuid, manufacturersByUuid));
    const sig = JSON.stringify(next);
    currentDevices = next;
    if (emitIfChanged && sig !== lastDevicesSignature && !stopped) {
      lastDevicesSignature = sig;
      events.devices(next);
    } else if (!emitIfChanged) {
      lastDevicesSignature = sig;
    }
  };

  const ensureGroupState = (coordUuid: string): GroupRuntimeState => {
    let st = groupStates.get(coordUuid);
    if (!st) {
      st = {
        available: true,
        stale: false,
        lastChanged: null,
        mediaState: null,
        title: null,
        artist: null,
        volume: null,
        muted: null,
      };
      groupStates.set(coordUuid, st);
    }
    return st;
  };

  const ensureSpeakerState = (speakerUuid: string): SpeakerRuntimeState => {
    let st = speakerStates.get(speakerUuid);
    if (!st) {
      st = {
        available: true,
        stale: false,
        lastChanged: null,
        volume: null,
        muted: null,
      };
      speakerStates.set(speakerUuid, st);
    }
    return st;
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
    for (const g of groups) {
      for (const m of g.members) push({ host: m.host, port: m.port });
    }
    for (const ep of knownEndpoints.values()) push(ep);
    for (const seed of config.speakers) push({ host: seed.host, port: seed.port });
    return out;
  };

  const discoverHouseholdViaSsdp = async (): Promise<SonosEndpoint[]> => {
    const found: SonosEndpoint[] = [];
    try {
      const replies = await ctx.ssdp(SONOS_SSDP_TARGET, SSDP_RECOVERY_WAIT_MS);
      const seen = new Set<string>();
      for (const reply of replies) {
        const ep = parseEndpointUrl(reply.location);
        if (!ep) continue;
        const key = `${ep.host}:${ep.port}`;
        if (seen.has(key)) continue;
        seen.add(key);
        try {
          const hid = await getHouseholdId(ctx, ep);
          if (hid === config.householdId) {
            found.push(ep);
          }
        } catch {
          // Ignore unreachable or foreign-household speakers during recovery.
        }
      }
    } catch {
      // SSDP recovery is best-effort.
    }
    return found;
  };

  /** Fetches the household topology from the first answering speaker, falling back to SSDP if IPs changed. */
  const fetchTopology = async (allowSsdpFallback: boolean): Promise<SonosZoneGroup[] | null> => {
    for (const ep of candidateEndpoints()) {
      if (stopped) return null;
      try {
        const raw = await getZoneGroupState(ctx, ep);
        if (raw.length > 0) return raw;
      } catch {
        // Try next known speaker in the household.
      }
    }
    if (!allowSsdpFallback || stopped) return null;

    const ssdpEndpoints = await discoverHouseholdViaSsdp();
    for (const ep of ssdpEndpoints) {
      if (stopped) return null;
      try {
        const raw = await getZoneGroupState(ctx, ep);
        if (raw.length > 0) return raw;
      } catch {
        // Try next SSDP speaker.
      }
    }
    return null;
  };

  const enrichSpeakerDescriptions = async (visibleGroups: readonly SonosZoneGroup[]): Promise<void> => {
    const missing: SonosMemberInfo[] = [];
    for (const g of visibleGroups) {
      for (const m of g.members) {
        if (!modelsByUuid.has(m.uuid)) missing.push(m);
      }
    }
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

  const pollGroupState = async (group: SonosZoneGroup): Promise<boolean> => {
    const coord =
      group.members.find((m) => m.uuid === group.coordinatorUuid) ?? (group.members[0] as SonosMemberInfo);
    const coordEp: SonosEndpoint = { host: coord.host, port: coord.port };
    const isGrouped = group.members.length > 1;
    let anySpeakerAnswered = false;

    try {
      const [transportRaw, posInfo, mediaInfo, vol, muted] = await Promise.all([
        getTransportInfo(ctx, coordEp),
        getPositionInfo(ctx, coordEp),
        getMediaInfo(ctx, coordEp).catch(() => ({ currentUri: null, currentUriMetaData: null })),
        isGrouped ? getGroupVolume(ctx, coordEp) : getVolume(ctx, coordEp),
        isGrouped ? getGroupMute(ctx, coordEp) : getMute(ctx, coordEp),
      ]);
      if (stopped) return true;
      anySpeakerAnswered = true;

      const mediaState = mapSonosTransportState(transportRaw);
      const nowPlaying = parseNowPlaying(posInfo.trackMetaData, mediaInfo.currentUriMetaData);
      const st = ensureGroupState(coord.uuid);
      st.available = true;
      st.stale = false;
      st.lastChanged = nowIso();
      st.mediaState = mediaState;
      st.title = nowPlaying.title;
      st.artist = nowPlaying.artist;
      st.volume = vol;
      st.muted = muted;
      emitGroupState(coord.uuid);

      if (!isGrouped) {
        const sp = ensureSpeakerState(coord.uuid);
        sp.available = true;
        sp.stale = false;
        sp.lastChanged = st.lastChanged;
        sp.volume = vol;
        sp.muted = muted;
        emitSpeakerState(coord.uuid);
      }
    } catch {
      if (!stopped) {
        const st = ensureGroupState(coord.uuid);
        if (st.available || !st.stale) {
          st.available = false;
          st.stale = true;
          emitGroupState(coord.uuid);
        }
      }
    }

    const speakersToPoll = isGrouped ? group.members : [];
    await Promise.all(
      speakersToPoll.map(async (member) => {
        if (stopped) return;
        const ep: SonosEndpoint = { host: member.host, port: member.port };
        try {
          const [vol, muted] = await Promise.all([getVolume(ctx, ep), getMute(ctx, ep)]);
          if (stopped) return;
          anySpeakerAnswered = true;
          const sp = ensureSpeakerState(member.uuid);
          sp.available = true;
          sp.stale = false;
          sp.lastChanged = nowIso();
          sp.volume = vol;
          sp.muted = muted;
          emitSpeakerState(member.uuid);
        } catch {
          if (!stopped) {
            const sp = ensureSpeakerState(member.uuid);
            if (sp.available || !sp.stale) {
              sp.available = false;
              sp.stale = true;
              emitSpeakerState(member.uuid);
            }
          }
        }
      }),
    );

    return anySpeakerAnswered;
  };

  const hydrateAllStates = async (): Promise<boolean> => {
    const results = await Promise.all(groups.map((g) => pollGroupState(g)));
    return results.some(Boolean);
  };

  const applyTopology = async (rawGroups: SonosZoneGroup[]): Promise<void> => {
    for (const g of rawGroups) {
      for (const m of g.members) {
        knownEndpoints.set(m.uuid, { host: m.host, port: m.port });
      }
    }
    const prevCoordinators = new Set(groups.map((g) => g.coordinatorUuid));
    const prevSpeakers = new Set(groups.flatMap((g) => g.members.map((m) => m.uuid)));

    groups = filterTopology(rawGroups);
    await enrichSpeakerDescriptions(groups);
    if (stopped) return;

    recomputeDevices(true);

    // Hydrate any newly appeared coordinator or speaker right away.
    const newGroups = groups.filter(
      (g) => !prevCoordinators.has(g.coordinatorUuid) || g.members.some((m) => !prevSpeakers.has(m.uuid)),
    );
    if (newGroups.length > 0) {
      await Promise.all(newGroups.map((g) => pollGroupState(g)));
    }
  };

  // -------------------------------------------------------------------------------------------------------------
  // GENA Subscription Management & Polling Fallback
  // -------------------------------------------------------------------------------------------------------------

  const buildDesiredSubscriptions = (): DesiredSubscription[] => {
    const desired: DesiredSubscription[] = [];
    const firstMember = groups[0]?.members[0];
    if (firstMember) {
      desired.push({
        key: 'topology',
        kind: 'topology',
        targetUuid: firstMember.uuid,
        endpoint: { host: firstMember.host, port: firstMember.port },
        eventPath: SONOS_SERVICES.zoneGroupTopology.eventPath,
      });
    }
    for (const g of groups) {
      const coord = g.members.find((m) => m.uuid === g.coordinatorUuid) ?? (g.members[0] as SonosMemberInfo);
      const coordEp: SonosEndpoint = { host: coord.host, port: coord.port };
      desired.push({
        key: `av:${coord.uuid}`,
        kind: 'av',
        targetUuid: coord.uuid,
        endpoint: coordEp,
        eventPath: SONOS_SERVICES.avTransport.eventPath,
      });
      desired.push({
        key: `grc:${coord.uuid}`,
        kind: 'grc',
        targetUuid: coord.uuid,
        endpoint: coordEp,
        eventPath: SONOS_SERVICES.groupRenderingControl.eventPath,
      });
      for (const m of g.members) {
        desired.push({
          key: `rc:${m.uuid}`,
          kind: 'rc',
          targetUuid: m.uuid,
          endpoint: { host: m.host, port: m.port },
          eventPath: SONOS_SERVICES.renderingControl.eventPath,
        });
      }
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

  const removeActiveSub = async (key: string, sendUnsub: boolean): Promise<void> => {
    const sub = activeSubs.get(key);
    if (!sub) return;
    activeSubs.delete(key);
    pathToSubKey.delete(sub.path);
    if (sub.renewTimer) {
      sub.renewTimer.cancel();
      sub.renewTimer = null;
    }
    if (sendUnsub) {
      await unsubscribeEvent(ctx, sub.endpoint, sub.eventPath, sub.sid);
    }
  };

  const clearAllSubscriptions = async (sendUnsub: boolean): Promise<void> => {
    const keys = [...activeSubs.keys()];
    await Promise.all(keys.map((k) => removeActiveSub(k, sendUnsub)));
    failedSubKeys.clear();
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
    const path = `/sonos/event/${createSubscriptionToken()}`;
    const cbUrl = genaServer.callbackUrl(path, desired.endpoint.host);
    try {
      const lease = await subscribeEvent(ctx, desired.endpoint, desired.eventPath, cbUrl);
      if (stopped) {
        await unsubscribeEvent(ctx, desired.endpoint, desired.eventPath, lease.sid);
        return false;
      }
      const active: ActiveSubscription = {
        ...desired,
        sid: lease.sid,
        path,
        renewTimer: null,
      };
      activeSubs.set(desired.key, active);
      pathToSubKey.set(path, desired.key);
      failedSubKeys.delete(desired.key);
      scheduleRenewal(active, lease.timeoutSec);
      return true;
    } catch (err) {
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
    if (!sub || stopped) return;
    sub.renewTimer = null;
    try {
      const lease = await renewSubscription(ctx, sub.endpoint, sub.eventPath, sub.sid);
      if (stopped || activeSubs.get(key) !== sub) return;
      sub.sid = lease.sid;
      scheduleRenewal(sub, lease.timeoutSec);
    } catch (err) {
      if (stopped || activeSubs.get(key) !== sub) return;
      // 412 Precondition Failed (speaker dropped SID / rebooted) or transport error -> drop and re-subscribe fresh.
      ctx.log.warn('sonos GENA renewal failed; re-subscribing', {
        key,
        status: err instanceof SonosHttpError ? err.status : null,
        err: err instanceof Error ? err.message : String(err),
      });
      const desired: DesiredSubscription = {
        key: sub.key,
        kind: sub.kind,
        targetUuid: sub.targetUuid,
        endpoint: sub.endpoint,
        eventPath: sub.eventPath,
      };
      await removeActiveSub(key, false);
      const ok = await establishSub(desired);
      if (!ok && !stopped) {
        ensurePollingFallback();
        scheduleGenaRetry();
      }
    }
  };

  const reconcileSubscriptions = async (): Promise<void> => {
    if (stopped) return;

    if (!genaServer) {
      const allocatedPort = ctx.listenerPorts?.[0];
      if (allocatedPort === undefined) {
        // Never bind an undeclared ephemeral port: the house service firewall drops inbound traffic to undeclared ports.
        ctx.log.warn('sonos has no allocated listener port for GENA callbacks; using polling');
        ensurePollingFallback();
        return;
      }
      try {
        genaServer = await createGenaServer({
          port: allocatedPort,
          localAddress: ctx.localAddress,
          onNotify: handleNotify,
          log: ctx.log,
        });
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
    }

    const desiredList = buildDesiredSubscriptions();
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

    if (stopped) return;
    if (failedSubKeys.size > 0) {
      ensurePollingFallback();
      scheduleGenaRetry();
    } else {
      genaRetryAttempt = 0;
      stopGenaRetry();
      stopPollingFallback();
    }
  };

  const handleNotify = (notification: GenaNotification): void => {
    if (stopped) return;
    const subKey = pathToSubKey.get(notification.path);
    if (!subKey) return;
    const sub = activeSubs.get(subKey);
    if (!sub || sub.sid !== notification.sid) return;

    setHealth(true);

    if (sub.kind === 'topology') {
      const parsed = parseZoneGroupTopologyEvent(notification.body);
      if (!parsed || parsed.length === 0) return;
      pendingTopology = parsed;
      if (topologyReconcileInFlight) return;
      topologyReconcileInFlight = true;
      void (async () => {
        try {
          while (pendingTopology && !stopped) {
            const next = pendingTopology;
            pendingTopology = null;
            await applyTopology(next);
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
      const st = ensureGroupState(sub.targetUuid);
      st.available = true;
      st.stale = false;
      st.lastChanged = nowIso();
      if (upd.transportState !== undefined) {
        st.mediaState = mapSonosTransportState(upd.transportState);
      }
      if (upd.nowPlaying !== undefined) {
        st.title = upd.nowPlaying?.title ?? null;
        st.artist = upd.nowPlaying?.artist ?? null;
      }
      if (st.mediaState === 'idle') {
        st.title = null;
        st.artist = null;
      }
      emitGroupState(sub.targetUuid);
      return;
    }

    if (sub.kind === 'grc') {
      const upd = parseGroupRenderingControlEvent(notification.body);
      if (!upd) return;
      const st = ensureGroupState(sub.targetUuid);
      st.available = true;
      st.stale = false;
      st.lastChanged = nowIso();
      if (upd.volume !== undefined) st.volume = upd.volume;
      if (upd.muted !== undefined) st.muted = upd.muted;
      emitGroupState(sub.targetUuid);
      return;
    }

    if (sub.kind === 'rc') {
      const upd = parseRenderingControlEvent(notification.body);
      if (!upd) return;
      const sp = ensureSpeakerState(sub.targetUuid);
      sp.available = true;
      sp.stale = false;
      sp.lastChanged = nowIso();
      if (upd.volume !== undefined) sp.volume = upd.volume;
      if (upd.muted !== undefined) sp.muted = upd.muted;
      emitSpeakerState(sub.targetUuid);

      // Keep standalone (1-speaker) group's primary media volume/mute in step immediately too.
      const group = groups.find((g) => g.coordinatorUuid === sub.targetUuid && g.members.length === 1);
      if (group) {
        const gs = ensureGroupState(group.coordinatorUuid);
        gs.available = true;
        gs.stale = false;
        gs.lastChanged = sp.lastChanged;
        if (upd.volume !== undefined) gs.volume = upd.volume;
        if (upd.muted !== undefined) gs.muted = upd.muted;
        emitGroupState(group.coordinatorUuid);
      }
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

    for (const [coordUuid, st] of groupStates) {
      if (st.available || !st.stale) {
        st.available = false;
        st.stale = true;
        emitGroupState(coordUuid);
      }
    }
    for (const [speakerUuid, st] of speakerStates) {
      if (st.available || !st.stale) {
        st.available = false;
        st.stale = true;
        emitSpeakerState(speakerUuid);
      }
    }
    scheduleReconnect();
  };

  const runPollCycle = async (): Promise<void> => {
    if (stopped || pollInFlight || answering === false) return;
    pollInFlight = true;
    try {
      if (!activeSubs.has('topology')) {
        const raw = await fetchTopology(false);
        if (stopped) return;
        if (!raw) {
          await markHouseholdDown();
          return;
        }
        await applyTopology(raw);
      }

      const anyAnswered = await hydrateAllStates();
      if (stopped) return;
      if (!anyAnswered && groups.length > 0) {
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
      await applyTopology(raw);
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
      await applyTopology(raw);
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
  // Initial Hydration
  // -------------------------------------------------------------------------------------------------------------

  if (!stopped) {
    const initialGroups = await fetchTopology(true);
    if (!stopped) {
      if (initialGroups) {
        await applyTopology(initialGroups);
        await hydrateAllStates();
        if (!stopped) {
          setHealth(true);
          await reconcileSubscriptions();
        }
      } else {
        // Household unreachable at startup: seed devices unavailable from config and reconnect with backoff.
        groups = filterTopology(
          config.speakers.map((s) => ({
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
          })),
        );
        recomputeDevices(true);
        for (const g of groups) {
          const gs = ensureGroupState(g.coordinatorUuid);
          gs.available = false;
          gs.stale = true;
          emitGroupState(g.coordinatorUuid);
          for (const m of g.members) {
            const sp = ensureSpeakerState(m.uuid);
            sp.available = false;
            sp.stale = true;
            emitSpeakerState(m.uuid);
          }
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
  // Actions (`act`)
  // -------------------------------------------------------------------------------------------------------------

  const actOnMedia = async (group: SonosZoneGroup, req: NativeActionRequest): Promise<NativeActionResult> => {
    const coord =
      group.members.find((m) => m.uuid === group.coordinatorUuid) ?? (group.members[0] as SonosMemberInfo);
    const ep: SonosEndpoint = { host: coord.host, port: coord.port };
    const isGrouped = group.members.length > 1;
    const action = req.action;

    const applyVolume = async (vol: number): Promise<void> => {
      if (isGrouped) {
        await setGroupVolume(ctx, ep, vol);
      } else {
        await setVolume(ctx, ep, vol);
      }
      if (stopped) return;
      const ts = nowIso();
      const gs = ensureGroupState(coord.uuid);
      gs.available = true;
      gs.stale = false;
      gs.lastChanged = ts;
      gs.volume = vol;
      emitGroupState(coord.uuid);
      if (!isGrouped) {
        const sp = ensureSpeakerState(coord.uuid);
        sp.available = true;
        sp.stale = false;
        sp.lastChanged = ts;
        sp.volume = vol;
        emitSpeakerState(coord.uuid);
      }
    };

    const applyMute = async (muted: boolean): Promise<void> => {
      if (isGrouped) {
        await setGroupMute(ctx, ep, muted);
      } else {
        await setMute(ctx, ep, muted);
      }
      if (stopped) return;
      const ts = nowIso();
      const gs = ensureGroupState(coord.uuid);
      gs.available = true;
      gs.stale = false;
      gs.lastChanged = ts;
      gs.muted = muted;
      emitGroupState(coord.uuid);
      if (!isGrouped) {
        const sp = ensureSpeakerState(coord.uuid);
        sp.available = true;
        sp.stale = false;
        sp.lastChanged = ts;
        sp.muted = muted;
        emitSpeakerState(coord.uuid);
      }
    };

    const applyTransport = async (cmd: 'play' | 'pause' | 'next' | 'previous'): Promise<void> => {
      if (cmd === 'play') await play(ctx, ep);
      else if (cmd === 'pause') await pause(ctx, ep);
      else if (cmd === 'next') await nextTrack(ctx, ep);
      else await previousTrack(ctx, ep);

      if (stopped) return;
      if (cmd === 'play' || cmd === 'pause') {
        const gs = ensureGroupState(coord.uuid);
        gs.available = true;
        gs.stale = false;
        gs.lastChanged = nowIso();
        gs.mediaState = cmd === 'play' ? 'playing' : 'paused';
        emitGroupState(coord.uuid);
      }
    };

    try {
      switch (action.kind) {
        case 'toggle': {
          const currentState = groupStates.get(coord.uuid)?.mediaState ?? null;
          if (currentState === null) {
            return { outcome: 'failed', errorCode: 'unknown_state', detail: null };
          }
          await applyTransport(currentState === 'playing' ? 'pause' : 'play');
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'turn_on': {
          await applyTransport('play');
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'turn_off': {
          await applyTransport('pause');
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'set_value': {
          if (typeof action.value !== 'number') {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const vol = validateVolumeNumber(action.value);
          if (vol === null) {
            return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
          }
          await applyVolume(vol);
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'set_media': {
          const hasVol = action.volume !== undefined;
          const muteIntent =
            action.muted !== undefined
              ? action.muted
              : action.command === 'mute'
                ? true
                : action.command === 'unmute'
                  ? false
                  : undefined;
          const transportCmd =
            action.command === 'play' ||
            action.command === 'pause' ||
            action.command === 'next' ||
            action.command === 'previous'
              ? action.command
              : undefined;

          if (!hasVol && muteIntent === undefined && !transportCmd) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          if (hasVol) {
            const vol = validateVolumeNumber(action.volume as number);
            if (vol === null) {
              return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
            }
            await applyVolume(vol);
          }
          if (muteIntent !== undefined) {
            await applyMute(muteIntent);
          }
          if (transportCmd) {
            await applyTransport(transportCmd);
          }
          return { outcome: 'done', errorCode: null, detail: null };
        }
        default:
          return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      }
    } catch (err) {
      return mapActionError(err);
    }
  };

  const actOnSpeakerVolume = async (
    group: SonosZoneGroup,
    speaker: SonosMemberInfo,
    req: NativeActionRequest,
  ): Promise<NativeActionResult> => {
    const ep: SonosEndpoint = { host: speaker.host, port: speaker.port };
    const isStandalone = group.members.length === 1 && group.coordinatorUuid === speaker.uuid;
    const action = req.action;

    const applySpeakerVolume = async (vol: number): Promise<void> => {
      await setVolume(ctx, ep, vol);
      if (stopped) return;
      const ts = nowIso();
      const sp = ensureSpeakerState(speaker.uuid);
      sp.available = true;
      sp.stale = false;
      sp.lastChanged = ts;
      sp.volume = vol;
      emitSpeakerState(speaker.uuid);
      if (isStandalone) {
        const gs = ensureGroupState(group.coordinatorUuid);
        gs.available = true;
        gs.stale = false;
        gs.lastChanged = ts;
        gs.volume = vol;
        emitGroupState(group.coordinatorUuid);
      }
    };

    const applySpeakerMute = async (muted: boolean): Promise<void> => {
      await setMute(ctx, ep, muted);
      if (stopped) return;
      const ts = nowIso();
      const sp = ensureSpeakerState(speaker.uuid);
      sp.available = true;
      sp.stale = false;
      sp.lastChanged = ts;
      sp.muted = muted;
      emitSpeakerState(speaker.uuid);
      if (isStandalone) {
        const gs = ensureGroupState(group.coordinatorUuid);
        gs.available = true;
        gs.stale = false;
        gs.lastChanged = ts;
        gs.muted = muted;
        emitGroupState(group.coordinatorUuid);
      }
    };

    try {
      switch (action.kind) {
        case 'set_value': {
          if (typeof action.value !== 'number') {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const vol = validateVolumeNumber(action.value);
          if (vol === null) {
            return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
          }
          await applySpeakerVolume(vol);
          return { outcome: 'done', errorCode: null, detail: null };
        }
        case 'set_media': {
          if (
            action.command === 'play' ||
            action.command === 'pause' ||
            action.command === 'next' ||
            action.command === 'previous'
          ) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const hasVol = action.volume !== undefined;
          const muteIntent =
            action.muted !== undefined
              ? action.muted
              : action.command === 'mute'
                ? true
                : action.command === 'unmute'
                  ? false
                  : undefined;
          if (!hasVol && muteIntent === undefined) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          if (hasVol) {
            const vol = validateVolumeNumber(action.volume as number);
            if (vol === null) {
              return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
            }
            await applySpeakerVolume(vol);
          }
          if (muteIntent !== undefined) {
            await applySpeakerMute(muteIntent);
          }
          return { outcome: 'done', errorCode: null, detail: null };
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
      const group = groups.find((g) => g.coordinatorUuid === deviceKey);
      if (!group) return null;
      if (capabilityKey === MEDIA_CAPABILITY_KEY) {
        const st = groupStates.get(deviceKey);
        return st ? buildMediaState(st) : null;
      }
      const speakerUuid = parseSpeakerVolumeKey(capabilityKey);
      if (speakerUuid && group.members.some((m) => m.uuid === speakerUuid)) {
        const sp = speakerStates.get(speakerUuid);
        return sp ? buildSpeakerVolumeState(sp) : null;
      }
      return null;
    },

    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped) {
        return { outcome: 'failed', errorCode: 'unavailable', detail: null };
      }
      const group = groups.find((g) => g.coordinatorUuid === req.deviceKey);
      if (!group) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      if (req.capabilityKey === MEDIA_CAPABILITY_KEY) {
        return actOnMedia(group, req);
      }
      const speakerUuid = parseSpeakerVolumeKey(req.capabilityKey);
      if (speakerUuid) {
        const speaker = group.members.find((m) => m.uuid === speakerUuid);
        if (speaker) return actOnSpeakerVolume(group, speaker, req);
      }
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    },

    stop,
  };
}
