/**
 * Servers' realtime frames on the cache (topic `hosts:<burrowId>`, contracts 0.80 CT-339; AP-1304). A frame that
 * carries the new state patches it in place, so a server's row, a guest's dot and Home's Servers card move without a
 * refetch; the reads a frame can't patch refetch. `query/apply.ts` hands the `hosts.*` events here.
 */
import type { QueryClient } from '@tanstack/query-core';
import type {
  HostFleet,
  HostFleetKpis,
  HostGuest,
  HostGuestDetail,
  HostGuestPage,
  HostGuestState,
  HostMetricDelta,
  HostServer,
  HostServerDetail,
  RealtimeEventOf,
} from '@whombat/core';
import { isDocumentHidden, patchEndpoint } from '../query/cache';
import { queryKeys } from '../query/keys';

/** Every read a `hosts.resync` refetches. */
export const HOSTS_READS = [
  'hosts.status',
  'hosts.fleet',
  'hosts.getServer',
  'hosts.serverMetrics',
  'hosts.serverSettings',
  'hosts.listGuests',
  'hosts.getGuest',
  'hosts.guestMetrics',
  'hosts.manageRead',
  'hosts.getTask',
  'hosts.listAlerts',
  'hosts.listMaintenance',
  'hosts.listChecks',
  'hosts.listEnrollments',
  'home.overview',
  'home.shell',
  'watch.list',
] as const;

function applyMetricDelta(server: HostServer, delta: HostMetricDelta): HostServer {
  return {
    ...server,
    cpuPct: delta.cpuPct,
    memory: delta.memory,
    storage: delta.storage,
    temperature: delta.temperature,
    ...(delta.uptimeS !== undefined ? { uptimeS: delta.uptimeS } : {}),
    ...(delta.diskWearMaxPct !== undefined ? { diskWearMaxPct: delta.diskWearMaxPct } : {}),
    lastSeen: delta.lastSeen,
    ...(delta.cpu24h !== undefined ? { cpu24h: delta.cpu24h } : {}),
  };
}

interface KpiRecomputeHints {
  storageChanged?: boolean;
  memCapacityChanged?: boolean;
  storageCapacityChanged?: boolean;
}

function recomputeFleetKpis(
  servers: readonly HostServer[],
  prev: HostFleetKpis,
  hints: KpiRecomputeHints = {},
): HostFleetKpis {
  const { storageChanged = true, memCapacityChanged = true, storageCapacityChanged = true } = hints;
  let serversOnline = 0;
  let cpuSum = 0;
  let cpuCount = 0;
  let memoryUsedGb = 0;
  let memoryTotalGb = 0;
  let storageUsedTb = 0;
  let storageTotalTb = 0;
  for (const s of servers) {
    // Match the hub's fleet KPI rules: only online servers contribute to CPU, memory, and storage sums.
    if (s.status === 'offline' || s.status === 'pending') continue;
    serversOnline += 1;
    if (s.cpuPct !== null) {
      cpuSum += s.cpuPct;
      cpuCount += 1;
    }
    if (s.memory.totalGb !== null) {
      memoryTotalGb += s.memory.totalGb;
      if (s.memory.usedGb != null) memoryUsedGb += s.memory.usedGb;
      else if (s.memory.usedPct !== null) memoryUsedGb += (s.memory.totalGb * s.memory.usedPct) / 100;
    }
    if (s.storage.capacityTb !== null) {
      storageTotalTb += s.storage.capacityTb;
      if (s.storage.usedTb != null) storageUsedTb += s.storage.usedTb;
      else if (s.storage.usedPct !== null) storageUsedTb += (s.storage.capacityTb * s.storage.usedPct) / 100;
    }
  }
  const sameOnlineCount = serversOnline === prev.serversOnline && servers.length === prev.serversTotal;
  const effectiveMemTotal =
    sameOnlineCount && !memCapacityChanged && prev.memoryTotalGb > 0 ? prev.memoryTotalGb : memoryTotalGb;
  const effectiveStorageTotal =
    sameOnlineCount && !storageCapacityChanged && prev.storageTotalTb > 0
      ? prev.storageTotalTb
      : storageTotalTb;
  return {
    // Preserve hub-computed alert counts and per-SSD worn-disk totals (HostServer only exposes max wear per server).
    ...prev,
    serversOnline,
    serversTotal: servers.length,
    cpuAvgPct: cpuCount > 0 ? Math.round((cpuSum / cpuCount) * 10) / 10 : null,
    memoryUsedGb: Math.round(memoryUsedGb * 10) / 10,
    memoryTotalGb: Math.round(effectiveMemTotal * 10) / 10,
    memoryPct: effectiveMemTotal > 0 ? Math.round((memoryUsedGb / effectiveMemTotal) * 1000) / 10 : null,
    // Keep exact byte-summed hub storage totals when storage readings did not change on a CPU/memory tick.
    ...(storageChanged || storageCapacityChanged || !sameOnlineCount
      ? {
          storageUsedTb: Math.round(storageUsedTb * 100) / 100,
          storageTotalTb: Math.round(effectiveStorageTotal * 100) / 100,
          storagePct:
            effectiveStorageTotal > 0
              ? Math.round((storageUsedTb / effectiveStorageTotal) * 1000) / 10
              : null,
        }
      : {}),
  };
}

function serverSemanticKey(s: HostServer): string {
  return JSON.stringify([
    s.name,
    s.group,
    s.status,
    s.statusNote,
    s.agent.connected,
    s.agent.version,
    s.remoteControl,
    s.os,
    s.alerts?.critical ?? null,
    s.alerts?.warning ?? null,
    s.maintenance ?? null,
    s.asksFirst ?? null,
    s.guests ?? null,
  ]);
}

const lastServerSemantic = new WeakMap<QueryClient, Map<string, string>>();

function serverSemanticChanged(prev: HostServer, next: HostServer): boolean {
  return (
    prev.name !== next.name ||
    prev.group !== next.group ||
    prev.status !== next.status ||
    prev.statusNote !== next.statusNote ||
    prev.agent.connected !== next.agent.connected ||
    prev.alerts?.critical !== next.alerts?.critical ||
    prev.alerts?.warning !== next.alerts?.warning ||
    JSON.stringify(prev.maintenance ?? null) !== JSON.stringify(next.maintenance ?? null)
  );
}

/** Minimum interval between background `hosts.getServer` detail refreshes while a server page stays open. */
const SERVER_DETAIL_METRICS_REFRESH_MS = 60_000;
const serverDetailRefreshedAt = new WeakMap<QueryClient, Map<string, number>>();

function maybeRecordDueDetailRefresh(
  qc: QueryClient,
  serverId: string,
  observers: number,
  nowMs: number,
  due: string[],
): void {
  if (observers <= 0 || isDocumentHidden()) return;
  let seen = serverDetailRefreshedAt.get(qc);
  if (!seen) {
    seen = new Map();
    serverDetailRefreshedAt.set(qc, seen);
  }
  const last = seen.get(serverId) ?? 0;
  if (nowMs - last >= SERVER_DETAIL_METRICS_REFRESH_MS) {
    seen.set(serverId, nowMs);
    due.push(serverId);
  }
}

function invalidateDueDetailServers(qc: QueryClient, dueDetailServers: readonly string[]): void {
  if (dueDetailServers.length === 0) return;
  const dueSet = new Set(dueDetailServers);
  void qc.invalidateQueries({
    queryKey: queryKeys.scope('hosts.getServer'),
    predicate: (q) => {
      const d = q.state.data as HostServerDetail | undefined;
      return Boolean(d?.server?.id && dueSet.has(d.server.id) && q.getObserversCount() > 0);
    },
  });
}

/**
 * Batched live metrics (`hosts.metrics` on `hosts-metrics:<burrowId>`): patches fleet & server-detail CPU,
 * memory, and uptime in place immediately; throttles a 60 s background refresh of any actively observed
 * `hosts.getServer` detail view so temperatures, disks, sensors, `asOf`, and `agent.lastSyncSAgo` stay honest.
 */
export function applyHostMetrics(qc: QueryClient, e: RealtimeEventOf<'hosts.metrics'>): true {
  if (!e.updates.length) return true;
  const byId = new Map(e.updates.map((u) => [u.serverId, u]));
  const nowMs = Date.now();
  let wearChanged = false;
  patchEndpoint<HostFleet>(qc, 'hosts.fleet', (d) => {
    if (!Array.isArray(d?.servers)) return d;
    let changed = false;
    let storageChanged = false;
    let memCapacityChanged = false;
    let storageCapacityChanged = false;
    const servers = d.servers.map((s) => {
      const delta = byId.get(s.id);
      if (!delta) return s;
      changed = true;
      if (s.memory.totalGb !== delta.memory.totalGb) memCapacityChanged = true;
      if (s.storage.capacityTb !== delta.storage.capacityTb) storageCapacityChanged = true;
      if (
        s.storage.usedPct !== delta.storage.usedPct ||
        s.storage.usedTb !== delta.storage.usedTb ||
        s.storage.capacityTb !== delta.storage.capacityTb
      ) {
        storageChanged = true;
      }
      if (
        delta.diskWearMaxPct !== undefined &&
        (s.diskWearMaxPct != null && s.diskWearMaxPct >= 75) !==
          (delta.diskWearMaxPct != null && delta.diskWearMaxPct >= 75)
      ) {
        wearChanged = true;
      }
      return applyMetricDelta(s, delta);
    });
    if (!changed) return d;
    return {
      ...d,
      servers,
      kpis: recomputeFleetKpis(servers, d.kpis, {
        storageChanged,
        memCapacityChanged,
        storageCapacityChanged,
      }),
    };
  });
  if (wearChanged) void qc.invalidateQueries({ queryKey: queryKeys.scope('hosts.fleet') });
  const dueDetailServers: string[] = [];
  patchEndpoint<HostServerDetail>(qc, 'hosts.getServer', (d, _key, query) => {
    const delta = d?.server ? byId.get(d.server.id) : undefined;
    if (!delta) return d;
    maybeRecordDueDetailRefresh(qc, d.server.id, query.getObserversCount(), nowMs, dueDetailServers);
    return {
      ...d,
      server: {
        ...d.server,
        ...(delta.uptimeS !== undefined ? { uptimeS: delta.uptimeS } : {}),
      },
      ...(d.live
        ? {
            live: {
              ...d.live,
              cpuPct: delta.cpuPct,
              memPct: delta.memory.usedPct,
              ...(delta.memory.usedGb !== undefined ? { memUsedGb: delta.memory.usedGb } : {}),
            },
          }
        : {}),
    };
  });
  invalidateDueDetailServers(qc, dueDetailServers);
  return true;
}

export function invalidateHosts(qc: QueryClient, endpoints: readonly string[]): true {
  for (const id of endpoints) void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
  return true;
}

/** A server's row changed (or went: `server` null). Patches in place and invalidates only what really changed. */
export function applyHostServer(qc: QueryClient, e: RealtimeEventOf<'hosts.server'>): true {
  let seen = false;
  let topologyChanged = !e.server;
  let homeChanged = !e.server;
  let settingsChanged = !e.server;
  let detailChanged = !e.server;
  patchEndpoint<HostFleet>(qc, 'hosts.fleet', (d) => {
    if (!Array.isArray(d?.servers)) return d;
    const at = d.servers.findIndex((s) => s.id === e.serverId);
    if (!e.server) {
      if (at < 0) return d;
      seen = true;
      const servers = d.servers.filter((s) => s.id !== e.serverId);
      return {
        ...d,
        servers,
        agentsConnected: servers.filter((s) => s.agent.connected).length,
        kpis: recomputeFleetKpis(servers, d.kpis),
      };
    }
    if (at < 0) {
      topologyChanged = true;
      homeChanged = true;
      settingsChanged = true;
      detailChanged = true;
      const servers = [...d.servers, e.server];
      return {
        ...d,
        servers,
        agentsConnected: servers.filter((s) => s.agent.connected).length,
        kpis: recomputeFleetKpis(servers, d.kpis),
      };
    }
    const prev = d.servers[at];
    if (!prev) return d;
    seen = true;
    if (serverSemanticChanged(prev, e.server)) homeChanged = true;
    if (
      prev.agent.version !== e.server.agent.version ||
      prev.agent.connected !== e.server.agent.connected ||
      prev.name !== e.server.name ||
      prev.remoteControl !== e.server.remoteControl ||
      JSON.stringify(prev.asksFirst ?? null) !== JSON.stringify(e.server.asksFirst ?? null)
    )
      settingsChanged = true;
    if (
      homeChanged ||
      settingsChanged ||
      JSON.stringify(prev.guests) !== JSON.stringify(e.server.guests) ||
      prev.os !== e.server.os
    )
      detailChanged = true;
    const storageChanged =
      prev.storage.usedPct !== e.server.storage.usedPct ||
      prev.storage.usedTb !== e.server.storage.usedTb ||
      prev.storage.capacityTb !== e.server.storage.capacityTb;
    const memCapacityChanged = prev.memory.totalGb !== e.server.memory.totalGb;
    const storageCapacityChanged = prev.storage.capacityTb !== e.server.storage.capacityTb;
    if (
      (prev.diskWearMaxPct != null && prev.diskWearMaxPct >= 75) !==
      (e.server.diskWearMaxPct != null && e.server.diskWearMaxPct >= 75)
    ) {
      topologyChanged = true;
    }
    const servers = d.servers.slice();
    servers[at] =
      !e.server.cpu24h?.length && prev.cpu24h?.length ? { ...e.server, cpu24h: prev.cpu24h } : e.server;
    return {
      ...d,
      servers,
      agentsConnected: servers.filter((s) => s.agent.connected).length,
      kpis: recomputeFleetKpis(servers, d.kpis, {
        storageChanged,
        memCapacityChanged,
        storageCapacityChanged,
      }),
    };
  });
  const dueDetailServers: string[] = [];
  const nowMs = Date.now();
  if (e.server) {
    const next = e.server;
    patchEndpoint<HostServerDetail>(qc, 'hosts.getServer', (d, _key, query) => {
      if (d?.server?.id !== e.serverId) return d;
      if (!seen) {
        seen = true;
        if (
          d.server.name !== next.name ||
          d.server.group !== next.group ||
          d.server.status !== next.status ||
          d.server.statusNote !== next.statusNote ||
          d.server.agent.connected !== next.agent.connected ||
          JSON.stringify(d.server.maintenance ?? null) !== JSON.stringify(next.maintenance ?? null)
        )
          homeChanged = true;
        if (
          d.server.agent.version !== next.agent.version ||
          d.server.agent.connected !== next.agent.connected ||
          d.server.name !== next.name ||
          d.server.remoteControl !== next.remoteControl ||
          JSON.stringify(d.server.asksFirst ?? null) !== JSON.stringify(next.asksFirst ?? null)
        )
          settingsChanged = true;
        if (homeChanged || settingsChanged) detailChanged = true;
      }
      // On pre-5.103 boxes, telemetry updates arrive as `hosts.server`; keep visible server details fresh every 60 s.
      if (!detailChanged) {
        maybeRecordDueDetailRefresh(qc, e.serverId, query.getObserversCount(), nowMs, dueDetailServers);
      }
      return {
        ...d,
        server: {
          ...d.server,
          name: next.name,
          group: next.group,
          status: next.status,
          statusNote: next.statusNote,
          ...(next.uptimeS !== undefined ? { uptimeS: next.uptimeS } : {}),
          agent: {
            ...d.server.agent,
            version: next.agent.version,
            connected: next.agent.connected,
          },
          remoteControl: next.remoteControl,
          maintenance: next.maintenance,
          ...(next.asksFirst !== undefined ? { asksFirst: next.asksFirst } : {}),
        },
        ...(d.live
          ? {
              live: {
                ...d.live,
                cpuPct: next.cpuPct,
                memPct: next.memory.usedPct,
                ...(next.memory.usedGb !== undefined ? { memUsedGb: next.memory.usedGb } : {}),
              },
            }
          : {}),
      };
    });
  }
  // Track semantic fingerprints even when `hosts.fleet` is not yet cached so repeated telemetry-only `hosts.server`
  // frames (e.g., on a pre-5.103 box or mixed-version session) do not keep invalidating Home on Chat.
  let semMap = lastServerSemantic.get(qc);
  if (!semMap) {
    semMap = new Map();
    lastServerSemantic.set(qc, semMap);
  }
  const prevSemKey = semMap.get(e.serverId);
  const nextSemKey = e.server ? serverSemanticKey(e.server) : null;
  if (nextSemKey === null) semMap.delete(e.serverId);
  else semMap.set(e.serverId, nextSemKey);

  // If no cached server row was seen yet, treat it as semantic unless we already saw identical semantic fields.
  if (!seen && (prevSemKey === undefined || prevSemKey !== nextSemKey)) {
    homeChanged = true;
    settingsChanged = true;
    detailChanged = true;
  }
  if (topologyChanged) void qc.invalidateQueries({ queryKey: queryKeys.scope('hosts.fleet') });
  if (detailChanged)
    void qc.invalidateQueries({ queryKey: queryKeys.scope('hosts.getServer', { serverId: e.serverId }) });
  else invalidateDueDetailServers(qc, dueDetailServers);
  if (settingsChanged)
    void qc.invalidateQueries({
      queryKey: queryKeys.scope('hosts.serverSettings', { serverId: e.serverId }),
    });
  if (!e.server) void qc.invalidateQueries({ queryKey: queryKeys.scope('hosts.status') });
  if (homeChanged) {
    void qc.invalidateQueries({ queryKey: queryKeys.scope('home.overview') });
    void qc.invalidateQueries({ queryKey: queryKeys.scope('home.shell') });
  }
  return true;
}

function withState<G extends HostGuest>(g: G, guestId: string, state: HostGuestState): G {
  if (g.id !== guestId || g.state === state) return g;
  const on = state === 'running' || state === 'unhealthy';
  return on ? { ...g, state } : { ...g, state, cpuPct: null, memoryUsedMb: null };
}

/** A guest's power state changed: its dot moves at once everywhere, then the numbers refetch. */
export function applyHostGuest(qc: QueryClient, e: RealtimeEventOf<'hosts.guest'>): true {
  const { serverId, guestId, state } = e;
  patchEndpoint<HostGuestPage>(qc, 'hosts.listGuests', (d) => {
    if (
      !Array.isArray(d?.guests) ||
      !d.guests.some((g) => g.id === guestId && g.serverId === serverId && g.state !== state)
    )
      return d;
    return {
      ...d,
      guests: d.guests.map((g) => (g.serverId === serverId ? withState(g, guestId, state) : g)),
    };
  });
  patchEndpoint<HostGuestDetail>(
    qc,
    'hosts.getGuest',
    (d) => (d?.serverId === serverId ? withState(d, guestId, state) : d),
    undefined,
  );
  patchEndpoint<HostServerDetail>(qc, 'hosts.getServer', (d) => {
    if (d?.server?.id !== serverId) return d;
    const map = <W extends { guests: HostGuest[] } | undefined>(w: W): W =>
      w?.guests.some((g) => g.id === guestId)
        ? { ...w, guests: w.guests.map((g) => withState(g, guestId, state)) }
        : w;
    return {
      ...d,
      ...(d.proxmox
        ? {
            proxmox: {
              ...d.proxmox,
              guests: { vm: map(d.proxmox.guests.vm), container: map(d.proxmox.guests.container) },
            },
          }
        : {}),
      ...(d.workloads
        ? {
            workloads: Object.fromEntries(
              Object.entries(d.workloads).map(([k, w]) => [k, map(w)]),
            ) as typeof d.workloads,
          }
        : {}),
    };
  });
  return invalidateHosts(qc, ['hosts.listGuests', 'hosts.getGuest', 'hosts.getServer', 'hosts.fleet']);
}

/** The `hosts.*` frames, for `query/apply.ts`. */
export const HOSTS_APPLIERS = {
  'hosts.server': (qc: QueryClient, e: RealtimeEventOf<'hosts.server'>) => applyHostServer(qc, e),
  'hosts.metrics': (qc: QueryClient, e: RealtimeEventOf<'hosts.metrics'>) => applyHostMetrics(qc, e),
  'hosts.guest': (qc: QueryClient, e: RealtimeEventOf<'hosts.guest'>) => applyHostGuest(qc, e),
  'hosts.alert': (qc: QueryClient) =>
    invalidateHosts(qc, [
      'hosts.listAlerts',
      'hosts.fleet',
      'hosts.getServer',
      'home.overview',
      'home.shell',
      'watch.list',
    ]),
  'hosts.task': (qc: QueryClient) =>
    invalidateHosts(qc, [
      'hosts.listGuests',
      'hosts.getGuest',
      'hosts.getServer',
      'hosts.manageRead',
      'hosts.getTask',
      'hosts.fleet',
    ]),
  'hosts.enrollment': (qc: QueryClient) =>
    invalidateHosts(qc, [
      'hosts.listEnrollments',
      'hosts.fleet',
      'hosts.status',
      'home.overview',
      'home.shell',
    ]),
  'hosts.resync': (qc: QueryClient) => invalidateHosts(qc, HOSTS_READS),
  // Sign in once (server-signin.md SI-02): a job moved on; a finished one may have added a server.
  'hosts.install': (qc: QueryClient) =>
    invalidateHosts(qc, [
      'hosts.getInstall',
      'hosts.fleet',
      'hosts.listEnrollments',
      'home.overview',
      'home.shell',
    ]),
  // Point them here (contracts 0.117, CT-911; BF-15, BF-16; AP-4415): a repoint job moved on; a server it pointed here
  // leaves the address change's waiting list and Needs you.
  'hosts.repoint': (qc: QueryClient) =>
    invalidateHosts(qc, [
      'hosts.getRepoint',
      'hosts.addressChange',
      'hosts.fleet',
      'home.overview',
      'home.shell',
    ]),
} as const;
