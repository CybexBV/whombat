/** Build from the current burrow's observations. A failed source leaves the others usable. */
import { isIP } from 'node:net';
import { BackupServiceStatus } from '@whombat/control-contracts/local';
import {
  type BackupPlaceRef,
  catalogEntry,
  type InfrastructureGap,
  type InfrastructureGraph,
  type InfrastructureNode,
  isAgentConnection,
  isGatewayConnection,
  parseBackupPlaceId,
  thingId,
  UPTIME_HUB_RUNNER,
  UPTIME_ID,
} from '@whombat/core';
import { loadPlaceRows } from '../backup-places/store';
import { visibleConnections } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { skillsOn } from '../devices/store';
import { hostsFor } from '../hosts/service';
import { sideBySide } from '../lib/side-by-side';
import { boxBackupOf } from '../managed/box-backup';
import { systemProbes } from '../managed/way-out';
import type { Services } from '../services';
import { machineThing } from '../things/causes';
import { displayName } from '../things/part-of';
import { connectionAddresses, connectionHostname } from '../things/runs-on';
import { activeUses, boxActivities } from './activity';
import { failureReason } from './activity-gaps';
import { fleet } from './graph-hosts';
import { address, Graph, label, type Status } from './graph-model';
import { equipment, linkEquipment, linkSettings, serviceSettings } from './graph-network';

const NAS = new Set(['synology', 'qnap', 'truenas', 'unraid', 'proxmox_backup']);
const NETWORK = new Set(['unifi_network', 'opnsense', 'pihole', 'adguard', 'tailscale']);
const DEVICES = new Set(['victron', 'victron_evcs', 'ps5', 'link_gateway']);
const FRESH_MS = 15 * 60_000;

function kind(catalog: string): InfrastructureNode['kind'] {
  if (NAS.has(catalog)) return 'storage';
  if (NETWORK.has(catalog)) return 'network';
  if (DEVICES.has(catalog)) return 'device';
  return 'service';
}

function observe(
  graph: Graph,
  node: Omit<InfrastructureNode, 'observedAt' | 'status' | 'activities'>,
  at: Date | null,
  status: Status,
  reason?: InfrastructureGap['reason'],
  lastSuccess?: Date | null,
) {
  const age = at ? graph.now.getTime() - at.getTime() : Number.NaN;
  const observedAt = at && age >= 0 ? at.toISOString() : undefined;
  if (!observedAt || age > FRESH_MS) status = 'unknown';
  if (!graph.add({ ...node, status, observedAt })) return false;
  const area = node.catalogId === 'device' ? 'device' : 'connection';
  if (!reason && age > FRESH_MS) reason = 'stale';
  if (!reason && status === 'unknown') reason = 'unavailable';
  if (!reason && status === 'down') reason = 'offline';
  if (reason) {
    const lastAt = lastSuccess && lastSuccess <= graph.now ? lastSuccess.toISOString() : undefined;
    graph.gap(area, reason, node.id, reason === 'stale' ? observedAt : lastAt);
  }
  return true;
}

async function deviceNodes(graph: Graph, services: Services, burrowId: string) {
  const devices = await graph.read(() => skillsOn(services.db, burrowId), undefined, { area: 'device' });
  for (const d of graph.limited(devices ?? [], 2000, 'device')) {
    if (d.burrowId !== burrowId || !d.connectionId || d.status !== 'on') continue;
    const id = thingId('device', d.connectionId);
    // On failure lastReadAt still names the previous success. Never call that the time of the error.
    const added = observe(
      graph,
      {
        id,
        thingId: id,
        kind: 'device',
        catalogId: 'device',
        name: label(d.name, label(d.profile?.name ?? '', 'Device')),
      },
      d.lastReadError ? d.updatedAt : d.lastReadAt,
      d.lastReadError ? 'down' : 'up',
      d.lastReadError ? 'unavailable' : undefined,
      d.lastReadError ? d.lastReadAt : undefined,
    );
    if (added) graph.clients.add(address(d.host), id);
  }
}

function connectionStatus(row: CatalogConnectionRow): Status {
  const g = row.glance;
  if (row.status !== 'active' || !g) return 'unknown';
  if (g.outcome === 'offline' || g.status === 'offline') return 'down';
  return g.status === 'ok' || g.status === 'bad' || g.status === 'warn' ? 'up' : 'unknown';
}

interface Endpoint {
  row: CatalogConnectionRow;
  id: string;
  host: string | null;
  ips: string[];
}

function endpointIndex(graph: Graph, catalogId: string) {
  if (NAS.has(catalogId)) return graph.storage;
  if (catalogId === 'opnsense') return graph.routers;
  if (catalogId === 'pihole' || catalogId === 'adguard') return graph.dns;
}

async function connections(graph: Graph, services: Services, burrowId: string) {
  const rows = await graph.read(() => visibleConnections(services.db, { burrowId }), undefined, {
    area: 'connection',
  });
  const endpoints: Endpoint[] = [];
  for (const row of graph.limited(rows ?? [], 2000, 'connection')) {
    const entry = catalogEntry(row.catalogId);
    if (
      row.burrowId !== burrowId ||
      !entry ||
      entry.transport === 'builtin' ||
      (!isAgentConnection(entry) && !isGatewayConnection(entry))
    )
      continue;
    const id = thingId('connection', row.id);
    const reason =
      row.status === 'needs_reauth'
        ? 'permission'
        : row.glance?.readFailedSince || row.glance?.outcome === 'error'
          ? 'unavailable'
          : undefined;
    const added = observe(
      graph,
      {
        id,
        thingId: id,
        kind: kind(row.catalogId),
        catalogId: row.catalogId,
        name: label(displayName(row), entry.name),
      },
      row.glanceAt,
      connectionStatus(row),
      reason,
    );
    if (added) endpoints.push({ row, id, host: connectionHostname(row), ips: [] });
  }
  const visible = endpoints.map((e) => e.row);
  const [settings, network] = await Promise.all([
    serviceSettings(graph, services, visible),
    equipment(graph, services, visible),
    sideBySide(endpoints, 6, async (e) => {
      if (!e.host || e.row.status !== 'active') return;
      const { catalogId, runsOn } = e.row;
      // An explicit choice needs no address match. Other equipment may still name this endpoint.
      if (runsOn && !endpointIndex(graph, catalogId) && catalogId !== 'nginx_proxy_manager') return;
      const ips = isIP(e.host)
        ? [e.host]
        : await graph.read(() => connectionAddresses(services, e.row), 500, {
            area: 'placement',
            nodeId: e.id,
          });
      if (!ips) return;
      e.ips = [...new Set(ips.map(address).filter((ip): ip is string => !!ip))];
      if (!e.ips.length && !isIP(e.host)) graph.gap('placement', 'unavailable', e.id);
    }),
  ]);
  return { endpoints, network, settings };
}

function webOrigin(row: CatalogConnectionRow) {
  try {
    const url = new URL(row.fields.url ?? row.baseUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}

function linkConnections(graph: Graph, { endpoints, settings }: Awaited<ReturnType<typeof connections>>) {
  const proxyAddresses = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint.ips]));
  for (const { row, id, host, ips } of endpoints) {
    const { catalogId, runsOn } = row;
    if (row.status === 'active') {
      const byAddress = endpointIndex(graph, catalogId);
      if (host) byAddress?.add(host, id);
      if (ips.length === 1) byAddress?.add(ips[0] ?? null, id);
      if (catalogId === UPTIME_ID && row.fields.runner && row.fields.runner !== UPTIME_HUB_RUNNER)
        graph.link(id, machineThing(row.fields.runner, null), 'depends_on', 'settings');
    }
    if (runsOn?.mode === 'none') continue;
    let target: string | undefined;
    if (runsOn?.mode === 'chosen') {
      target = machineThing(runsOn.serverId, runsOn.guestId);
      if (runsOn.guestId && !graph.nodes.has(target)) {
        const hostId = machineThing(runsOn.serverId, null);
        if (graph.nodes.has(hostId)) graph.gap('placement', 'unlinked', hostId);
      }
    } else if (catalogId === 'findmy' && row.fields.mac) {
      target = machineThing(row.fields.mac, null);
    } else if (row.status === 'active' && host) {
      // The glance retains an earlier machine when a lookup fails. Rejoin to live evidence instead.
      const origin = webOrigin(row);
      const proxies = origin && !new URL(origin).port ? (settings.proxies.get(host) ?? []) : [];
      const containers = origin ? graph.web.get([origin]) : new Set<string>();
      if (proxies.length) {
        const proxy = proxies[0];
        // A split DNS entry may bypass the proxy. The connection must actually resolve to that proxy.
        const proxyIps = proxy && proxyAddresses.get(proxy.id);
        if (
          proxies.length !== 1 ||
          !proxy ||
          proxy.id === id ||
          ips.length !== 1 ||
          proxyIps?.length !== 1 ||
          proxyIps[0] !== ips[0]
        ) {
          const candidates = graph.machines(ips);
          for (const route of graph.limited(proxies, 500, 'placement', id)) {
            candidates.add(route.id);
            for (const backend of graph.machines([route.target])) candidates.add(backend);
          }
          graph.ambiguous('placement', id, candidates);
          continue;
        }
        graph.link(id, proxy.id, 'depends_on', 'settings');
        const backends = graph.machines([proxy.target]);
        if (!backends.size) graph.gap('placement', 'unlinked', id);
        target = graph.unique(backends, 'placement', id);
      } else if (containers.size) {
        target = graph.unique(containers, 'placement', id);
      } else if (ips.length > 1) {
        const machines = new Set<string>();
        for (const ip of ips) {
          const matches = graph.machines([ip]);
          if (!matches.size) machines.add('');
          for (const match of matches) machines.add(match);
        }
        if (machines.size > 1) graph.ambiguous('placement', id, machines);
        else target = machines.values().next().value;
      } else {
        target = graph.unique(graph.machines([host, ...ips]), 'placement', id);
      }
    }
    if (target) {
      graph.link(id, target, 'runs_on', runsOn || catalogId === 'findmy' ? 'settings' : 'connection');
      const server = graph.nodes.get(target);
      if (server?.kind === 'server' && server.serverId) linkSettings(graph, settings, id, server.serverId);
    } else if (row.status === 'active' && ips.length === 1 && catalogId !== UPTIME_ID) {
      const ip = ips[0];
      if (ip && !graph.hosts.entries.has(ip)) graph.clients.add(ip, id);
    }
  }
}

async function box(graph: Graph, services: Services, live: boolean) {
  const backup = boxBackupOf(services);
  if (!backup) return;
  const node = graph.add({
    id: 'whombat',
    name: 'Whombat',
    kind: 'service',
    status: 'up',
    observedAt: graph.now.toISOString(),
  });
  const [state, router] = await Promise.all([
    graph.read((deadlineMs) => backup.port.call('GET', '/v1/status', undefined, { deadlineMs }), undefined, {
      area: 'backup',
      nodeId: 'whombat',
    }),
    graph.read(() => systemProbes().gateway(), 300, { area: 'network', nodeId: 'whombat' }),
  ]);
  if (router) graph.gateways.push({ from: 'whombat', ip: router });
  if (!state || !node) return;
  if (state.status !== 200) return graph.gap('backup', failureReason(state), node.id);
  const parsedStatus = BackupServiceStatus.safeParse(state.body);
  if (!parsedStatus.success) return graph.gap('backup', 'incomplete', node.id);
  const { running, destination } = parsedStatus.data;
  if (live) node.activities = boxActivities(running, services.clock().toISOString());
  if (!destination.configured || destination.kind === 'local') return;
  if (!destination.repositoryId) {
    graph.gap('backup', 'incomplete', node.id);
    return;
  }
  const places = await graph.read(() => loadPlaceRows(services.db), undefined, {
    area: 'backup',
    nodeId: node.id,
  });
  if (!places) return;
  return places
    .filter((p) => p.repositoryId === destination.repositoryId)
    .map((p) => parseBackupPlaceId(p.id));
}

function linkBackup(graph: Graph, places: (BackupPlaceRef | null)[]) {
  const destinations = new Set<string>();
  for (const place of places) {
    if (!place) continue;
    if (place.type === 'found') {
      for (const id of graph.destinations(place.host)) destinations.add(id);
    } else destinations.add(thingId(place.type, place.id));
  }
  // Two saved places for one repository are ambiguous even if only one still appears on the map.
  if (places.length > 1) return graph.ambiguous('backup', 'whombat', destinations);
  if (!destinations.size) return graph.gap('backup', 'unlinked', 'whombat');
  const dest = graph.unique(destinations, 'backup', 'whombat');
  if (dest) graph.link('whombat', dest, 'backs_up_to', 'backup');
}

async function activityReadings(graph: Graph, services: Services, burrowId: string) {
  // Storage and network nodes can arrive during enrichment. Only inventory items own live readings.
  const nodes = [...graph.nodes.values()].filter((n) => n.thingId || n.guestId || n.id === 'whombat');
  const activity = { nodes, partial: false, gaps: [] as InfrastructureGap[] };
  await activeUses(services, burrowId, activity, graph.taskHosts).catch((error: unknown) => {
    graph.gap('activity', failureReason(error));
  });
  for (const { area, reason, nodeId, lastAt } of activity.gaps) graph.gap(area, reason, nodeId, lastAt);
  if (activity.partial && !activity.gaps.length) graph.gap('activity', 'incomplete');
}

async function build(services: Services, burrowId: string, live: boolean): Promise<InfrastructureGraph> {
  const graph = new Graph(services.clock());
  const hosts = hostsFor(services);
  const served = graph.read(() => hosts.serves(burrowId), undefined, { area: 'host' });
  const backup = served.then((ok) => (ok ? box(graph, services, live) : undefined));
  const machines = served.then((ok) => (ok ? fleet(graph, hosts) : undefined));
  const inventory = Promise.all([
    connections(graph, services, burrowId),
    backup,
    deviceNodes(graph, services, burrowId),
    machines,
  ]);
  // Don't spend the shared deadline waiting for a controller before asking hosts for guest settings.
  // Match addresses only once every source has finished.
  const [[connected, places]] = await Promise.all([
    inventory,
    machines.then((enrich) => enrich?.()),
    live && inventory.then(() => activityReadings(graph, services, burrowId)),
  ]);
  linkConnections(graph, connected);
  if (places) linkBackup(graph, places);
  linkEquipment(graph, connected.network);
  return graph.finish();
}

/** A recurring problem needs today's links, not a new check of who is busy right now. */
export function infrastructureTopology(services: Services, burrowId: string): Promise<InfrastructureGraph> {
  return build(services, burrowId, false);
}

/** Several pending approvals and an open page can request the same readings at once. Never serve a previous build. */
const pending = new WeakMap<Services, Map<string, Promise<InfrastructureGraph>>>();
export function infrastructureGraph(services: Services, burrowId: string): Promise<InfrastructureGraph> {
  const running = pending.get(services) ?? new Map<string, Promise<InfrastructureGraph>>();
  pending.set(services, running);
  const reading = running.get(burrowId);
  if (reading) return reading;
  const work = build(services, burrowId, true).finally(() => running.delete(burrowId));
  running.set(burrowId, work);
  return work;
}
