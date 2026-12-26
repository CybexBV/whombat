/** Build from the current burrow's observations. A failed source leaves the others usable. */
import { isIP } from 'node:net';
import { BackupServiceStatus } from '@whombat/control-contracts/local';
import {
  catalogEntry,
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

function observation(graph: Graph, at: Date | null, status: Status) {
  const age = at ? graph.now.getTime() - at.getTime() : Number.NaN;
  if (!(age >= 0 && age <= FRESH_MS)) status = 'unknown';
  if (status === 'unknown') graph.partial = true;
  return { status, observedAt: at && Number.isFinite(age) ? at.toISOString() : undefined };
}

async function deviceNodes(graph: Graph, services: Services, burrowId: string) {
  const devices = await graph.read(() => skillsOn(services.db, burrowId));
  for (const d of graph.limited(devices ?? [], 2000)) {
    if (d.burrowId !== burrowId || !d.connectionId || d.status !== 'on') continue;
    const id = thingId('device', d.connectionId);
    // On failure lastReadAt still names the previous success. Never call that the time of the error.
    const seen = observation(
      graph,
      d.lastReadError ? d.updatedAt : d.lastReadAt,
      d.lastReadError ? 'down' : 'up',
    );
    graph.add({
      id,
      thingId: id,
      kind: 'device',
      catalogId: 'device',
      name: label(d.name, label(d.profile?.name ?? '', 'Device')),
      ...seen,
    });
    graph.clients.add(address(d.host), id);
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

async function connections(graph: Graph, services: Services, burrowId: string) {
  const rows = await graph.read(() => visibleConnections(services.db, { burrowId }));
  const endpoints: Endpoint[] = [];
  for (const row of graph.limited(rows ?? [], 2000)) {
    const entry = catalogEntry(row.catalogId);
    if (
      row.burrowId !== burrowId ||
      !entry ||
      entry.transport === 'builtin' ||
      (!isAgentConnection(entry) && !isGatewayConnection(entry))
    )
      continue;
    const id = thingId('connection', row.id);
    const seen = observation(graph, row.glanceAt, connectionStatus(row));
    if (row.glance?.readFailedSince) graph.partial = true;
    graph.add({
      id,
      thingId: id,
      kind: kind(row.catalogId),
      catalogId: row.catalogId,
      name: label(displayName(row), entry.name),
      ...seen,
    });
    endpoints.push({ row, id, host: connectionHostname(row), ips: [] });
  }
  const visible = endpoints.map((e) => e.row);
  const [settings, network] = await Promise.all([
    serviceSettings(graph, services, visible),
    equipment(graph, services, visible),
    sideBySide(endpoints, 6, async (e) => {
      if (!e.host || e.row.status !== 'active') return;
      const ips = isIP(e.host) ? [e.host] : await graph.read(() => connectionAddresses(services, e.row), 500);
      e.ips = [...new Set((ips ?? []).map(address).filter((ip): ip is string => !!ip))];
      if (!e.ips.length && !isIP(e.host)) graph.partial = true;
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
      const byAddress = NAS.has(catalogId)
        ? graph.storage
        : catalogId === 'opnsense'
          ? graph.routers
          : catalogId === 'pihole' || catalogId === 'adguard'
            ? graph.dns
            : null;
      if (host) byAddress?.add(host, id);
      if (ips.length === 1) byAddress?.add(ips[0] ?? null, id);
      if (catalogId === UPTIME_ID && row.fields.runner && row.fields.runner !== UPTIME_HUB_RUNNER)
        graph.link(id, machineThing(row.fields.runner, null), 'depends_on', 'settings');
    }
    if (runsOn?.mode === 'none') continue;
    let target: string | undefined;
    if (runsOn?.mode === 'chosen') {
      target = machineThing(runsOn.serverId, runsOn.guestId);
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
          graph.partial = true;
          continue;
        }
        graph.link(id, proxy.id, 'depends_on', 'settings');
        target = graph.machine([proxy.target]);
      } else if (containers.size) {
        target = graph.unique(containers);
      } else if (ips.length > 1) {
        const machines = new Set(ips.map((ip) => graph.machine([ip])));
        if (machines.size === 1) target = machines.values().next().value;
        else graph.partial = true;
      } else {
        target = graph.machine([host, ...ips]);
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

async function box(graph: Graph, services: Services) {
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
    graph.read(async (deadlineMs) => {
      const result = await backup.port.call('GET', '/v1/status', undefined, { deadlineMs });
      return result.status === 200 ? BackupServiceStatus.parse(result.body) : null;
    }),
    graph.read(() => systemProbes().gateway(), 300),
  ]);
  if (router) graph.gateways.push({ from: 'whombat', ip: router });
  if (!state || !node) return;
  node.activities = boxActivities(state.running, services.clock().toISOString());
  if (!state.destination.configured || state.destination.kind === 'local') return;
  if (!state.destination.repositoryId) {
    graph.partial = true;
    return;
  }
  const places = await graph.read(() => loadPlaceRows(services.db));
  const matches = places?.filter((p) => p.repositoryId === state.destination.repositoryId);
  const current = matches?.length === 1 ? matches[0] : null;
  const parsed = current && parseBackupPlaceId(current.id);
  if (parsed) return parsed;
  graph.partial = true;
}

async function build(services: Services, burrowId: string): Promise<InfrastructureGraph> {
  const graph = new Graph(services.clock());
  const hosts = hostsFor(services);
  const [connected, fleetInfo] = await Promise.all([
    connections(graph, services, burrowId),
    (async () => {
      if (!(await graph.read(() => hosts.serves(burrowId)))) return;
      const [place, enrich] = await Promise.all([box(graph, services), fleet(graph, hosts)]);
      return { place, enrich };
    })(),
    deviceNodes(graph, services, burrowId),
  ]);
  // Live use belongs to the inventory. A slow guest configuration read needn't delay activity checks.
  const activity = { nodes: [...graph.nodes.values()], partial: false };
  await Promise.all([
    fleetInfo?.enrich?.(),
    activeUses(services, burrowId, activity, graph.taskHosts).catch(() => {
      activity.partial = true;
    }),
  ]);
  if (activity.partial) graph.partial = true;
  linkConnections(graph, connected);
  const place = fleetInfo?.place;
  if (place) {
    const dest = place.type === 'found' ? graph.destination(place.host) : thingId(place.type, place.id);
    if (dest) graph.link('whombat', dest, 'backs_up_to', 'backup');
    else graph.partial = true;
  }
  linkEquipment(graph, connected.network);
  return graph.finish();
}

/** Several pending approvals and an open page can request the same readings at once. Never serve a previous build. */
const pending = new WeakMap<Services, Map<string, Promise<InfrastructureGraph>>>();
export function infrastructureGraph(services: Services, burrowId: string): Promise<InfrastructureGraph> {
  const running = pending.get(services) ?? new Map<string, Promise<InfrastructureGraph>>();
  pending.set(services, running);
  const reading = running.get(burrowId);
  if (reading) return reading;
  const work = build(services, burrowId).finally(() => running.delete(burrowId));
  running.set(burrowId, work);
  return work;
}
