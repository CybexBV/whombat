/** The hub lists guests across the entire fleet. Its per-server detail only contains the first few. */
import type { HostGuest, InfrastructureNode } from '@whombat/core';
import { HOSTS_API } from '../hosts/client';
import { arr, obj, str, toHostGuest, ts } from '../hosts/map';
import { serverLabel } from '../hosts/self';
import { type HostsService, WHOMBAT_ACTOR } from '../hosts/service';
import { G, S } from '../hosts/tools-shared';
import { sideBySide } from '../lib/side-by-side';
import { machineThing } from '../things/causes';
import { guestLabel, nicAddresses } from '../things/runs-on';
import { address, type Graph, label, type Status } from './graph-model';
import { HostStorage } from './graph-storage';

type Raw = Record<string, unknown>;
type Server = {
  id: string;
  node: InfrastructureNode;
  card: Raw;
  detail: Raw;
  guests: HostGuest[];
  failed: Set<string>;
};
const CONFIG_LIMIT = 80;
const SERVER_LIMIT = 128;

function serverStatus(graph: Graph, card: Raw, at: string | null): Status {
  if (!at || !Number.isFinite(Date.parse(at)) || Date.parse(at) > graph.now.getTime() + 10_000)
    return 'unknown';
  if (card.status === 'offline') return 'down';
  if (card.agent_connected === false || graph.now.getTime() - Date.parse(at) > 120_000) return 'unknown';
  return card.status === 'online' || card.status === 'warning' ? 'up' : 'unknown';
}

async function guestPages(graph: Graph, hosts: HostsService) {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let complete = false;
  do {
    pages++;
    const page = await graph.read((ms) =>
      hosts.call<Raw>({
        path: `${HOSTS_API}/guests`,
        actor: WHOMBAT_ACTOR,
        query: { sort: 'name', limit: 500, cursor },
        timeoutMs: ms,
      }),
    );
    if (!Array.isArray(page?.guests)) {
      graph.partial = true;
      break;
    }
    rows.push(...graph.limited(page.guests, 500));
    cursor = str(page.next_cursor) ?? undefined;
    if (!cursor) complete = typeof page.total !== 'number' || rows.length === page.total;
    if (cursor && !page.guests.length) break;
  } while (cursor && pages < 10 && Date.now() < graph.until);
  if (!complete) graph.partial = true;
  return { rows, complete };
}

function blocks(detail: Raw) {
  return [...Object.values(obj(detail.workloads)), ...Object.values(obj(detail.guests))].map(obj);
}

function addGuest(graph: Graph, server: Server, data: Raw) {
  if (!str(data.id) || !str(data.platform) || (data.kind !== 'vm' && data.kind !== 'container')) {
    graph.partial = true;
    return;
  }
  const guest = toHostGuest(data, server.id);
  if (guest.labels?.['whombat.service']) return;
  const id = machineThing(server.id, guest.id);
  if (graph.nodes.has(id)) return;
  if (
    guest.serverId !== server.id ||
    guest.platform !== data.platform ||
    !guest.id.startsWith(`${guest.platform}:`)
  ) {
    graph.partial = true;
    return;
  }
  const block =
    guest.platform === 'pve'
      ? obj(server.detail.guests)[guest.kind]
      : obj(server.detail.workloads)[guest.platform];
  const fresh =
    server.node.status === 'up' &&
    guest.serverOnline !== false &&
    !obj(block).error &&
    !server.failed.has(guest.platform);
  const status = !fresh
    ? 'unknown'
    : data.state === 'running'
      ? 'up'
      : data.state === 'stopped'
        ? 'down'
        : 'unknown';
  if (status === 'unknown') graph.partial = true;
  const added = graph.add({
    id,
    name: label(guestLabel(guest), guest.platform),
    kind: guest.kind,
    serverId: server.id,
    guestId: guest.id,
    status,
    observedAt: server.node.observedAt,
  });
  if (!added || !fresh) return;
  server.guests.push(guest);
  graph.link(id, server.node.id, 'runs_on', 'host');
  if (guest.self && graph.nodes.has('whombat')) graph.link('whombat', id, 'runs_on', 'host');
  if (status !== 'up' && data.state !== 'unhealthy') return;
  for (const ip of graph.limited(guest.addresses ?? [], 100)) graph.hosts.add(address(ip), id);
  if (guest.webUi) {
    try {
      graph.web.add(new URL(guest.webUi).origin, id);
    } catch {
      /* Many containers have a template with no usable web address. */
    }
  }
}

function addServerAddresses(graph: Graph, server: Server) {
  if (server.node.status !== 'up') return;
  const data = obj(server.detail.server);
  const own = address(str(data.address) ?? '');
  graph.hosts.add(own, server.node.id);
  graph.hosts.add(str(data.hostname)?.toLowerCase() ?? null, server.node.id);
  const interfaces = graph.limited(arr(server.detail.network), 500).filter((nic) => obj(nic).up !== false);
  for (const ip of nicAddresses(interfaces)) graph.hosts.add(address(ip), server.node.id);
}

/** Match a nested agent by its primary address only. Docker guests often share their own host's network. */
function nestServers(graph: Graph, servers: Server[]) {
  for (const server of servers) {
    const id = server.node.id;
    const parent = str(obj(server.detail.server).parent) ?? str(server.card.parent);
    if (parent) graph.link(id, machineThing(parent, null), 'runs_on', 'settings');
    const ip = address(str(obj(server.detail.server).address) ?? '');
    if (server.node.status !== 'up' || !ip) continue;
    const matches = new Set(graph.hosts.entries.get(ip));
    matches.delete(id);
    const candidate = graph.unique(matches);
    if (!candidate) continue;
    const guest = graph.nodes.get(candidate);
    if (!guest?.guestId || guest.guestId.startsWith('docker:') || guest.serverId === server.id) continue;
    if (parent && parent !== guest.serverId) {
      graph.partial = true;
      continue;
    }
    graph.nested.set(id, candidate);
    graph.link(id, candidate, 'runs_on', 'host');
  }
  for (const [ip, matches] of graph.hosts.entries) {
    if (!address(ip)) continue;
    if (matches.size === 1 || [...matches].some((id) => graph.nested.has(id))) {
      const machine = graph.machine([ip]);
      if (machine) graph.clients.add(ip, machine);
    }
  }
}

async function enrich(graph: Graph, hosts: HostsService, servers: Server[]) {
  const jobs: (() => Promise<void>)[] = [];
  const configs: { order: number; run: () => Promise<void> }[] = [];
  const read = (path: string) =>
    graph.read(
      (ms) => hosts.call<Raw>({ path, actor: { ...WHOMBAT_ACTOR, role: 'operator' }, timeoutMs: ms }),
      850,
    );
  for (const server of servers) {
    const { id, detail, guests } = server;
    const storage = new HostStorage(graph, server.node, detail);
    storage.attachments(detail);
    const managed = guests.filter((g) => g.platform !== 'docker');
    if (!managed.length) continue;
    if (!graph.taskHosts.get(id)) {
      graph.partial = true;
      continue;
    }
    if (managed.some((g) => g.platform === 'pve')) {
      jobs.push(async () => {
        const response = await read(`${S(id)}/backup-jobs`);
        if (!Array.isArray(response?.items)) {
          graph.partial = true;
          return;
        }
        const local = arr(obj(detail.cluster).nodes)
          .map(obj)
          .find((n) => n.this_node === true);
        storage.backupJobs(response.items, managed, str(local?.name));
      });
    }
    for (const [order, guest] of managed.entries())
      configs.push({
        order,
        run: async () => {
          const config = await read(`${G(id, guest.id)}/config`);
          if (!config?.values || (config.platform && config.platform !== guest.platform)) {
            graph.partial = true;
            return;
          }
          storage.config(guest, config);
        },
      });
  }
  // Interleave servers so a single large platform cannot use up every configuration read.
  configs.sort((a, b) => a.order - b.order);
  await sideBySide([...jobs, ...graph.limited(configs, CONFIG_LIMIT).map((c) => c.run)], 5, (task) => task());
}

export async function fleet(graph: Graph, hosts: HostsService) {
  const listing = guestPages(graph, hosts);
  const raw = await graph.read(() => hosts.fleetRaw());
  if (!Array.isArray(raw?.servers)) {
    await listing;
    graph.partial = true;
    return;
  }
  const byId = new Map<string, Server>();
  for (const item of graph.limited(raw.servers, SERVER_LIMIT)) {
    const card = obj(item);
    const serverId = str(card.id);
    if (!serverId) {
      graph.partial = true;
      continue;
    }
    const id = machineThing(serverId, null);
    const seen = ts(card.last_seen);
    const status = serverStatus(graph, card, seen);
    if (status !== 'up') graph.partial = true;
    const node = graph.add({
      id,
      thingId: id,
      serverId,
      name: label(serverLabel(serverId), serverId),
      kind: 'server',
      status,
      observedAt: seen ?? undefined,
    });
    if (node) byId.set(serverId, { id: serverId, card, node, guests: [], detail: {}, failed: new Set() });
  }
  const servers = [...byId.values()];
  await sideBySide(servers, 6, async (server) => {
    const detail = await graph.read(
      (ms) =>
        hosts.call<Raw>({ path: S(server.id), actor: { ...WHOMBAT_ACTOR, role: 'operator' }, timeoutMs: ms }),
      700,
    );
    if (!detail || obj(detail.server).id !== server.id) {
      graph.partial = true;
      return;
    }
    const info = obj(detail.server);
    const agent = obj(info.agent);
    const age = agent.last_sync_s_ago;
    if (info.status === 'offline') server.node.status = 'down';
    else if (
      server.node.status === 'up' &&
      (agent.connected === false || (typeof age === 'number' && age > 120))
    )
      server.node.status = 'unknown';
    graph.taskHosts.set(server.id, server.node.status === 'up' && obj(info.remote_control).manage === true);
    // Agents can retain the previous result of a failed collector. Keep unrelated live readings.
    for (const collector of arr(info.collectors).map(obj)) {
      if (collector.ok === false && typeof collector.name === 'string') server.failed.add(collector.name);
    }
    if (server.node.status !== 'up' || blocks(detail).some((b) => b.error) || server.failed.size)
      graph.partial = true;
    const stalePools = server.failed.has('pve_storage') || server.failed.has('pve');
    server.detail = {
      ...detail,
      network: server.failed.has('net') ? [] : detail.network,
      storages: stalePools ? [] : detail.storages,
      volumes: arr(detail.volumes).filter((v) =>
        obj(v).kind === 'storage' ? !stalePools : !server.failed.has('disks'),
      ),
    };
    for (const platform of ['incus', 'unraid', 'libvirt']) {
      if (server.failed.has(platform)) delete server.detail[platform];
    }
    addServerAddresses(graph, server);
  });
  const { rows, complete } = await listing;
  for (const row of rows) {
    const data = obj(row);
    const server = byId.get(str(data.server) ?? '');
    if (server) addGuest(graph, server, data);
    else graph.partial = true;
  }
  // Recover the visible part of each platform even when a page of the full inventory was lost.
  if (!complete) {
    for (const server of servers)
      for (const block of blocks(server.detail)) {
        for (const row of graph.limited(arr(block.guests), 500)) addGuest(graph, server, obj(row));
      }
  }
  // The inventory is ready for live checks. Storage and guest configuration can run alongside them.
  return async () => {
    await enrich(graph, hosts, servers);
    nestServers(graph, servers);
  };
}
