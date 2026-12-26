/** The hub lists guests across the entire fleet. Its per-server detail only contains the first few. */
import type { HostGuest, InfrastructureGap, InfrastructureNode } from '@whombat/core';
import { HOSTS_API } from '../hosts/client';
import { arr, obj, str, toHostGuest, ts } from '../hosts/map';
import { serverLabel } from '../hosts/self';
import { type HostsService, WHOMBAT_ACTOR } from '../hosts/service';
import { G, S } from '../hosts/tools-shared';
import { sideBySide } from '../lib/side-by-side';
import { machineThing } from '../things/causes';
import { guestLabel, nicAddresses } from '../things/runs-on';
import { address, type Graph, label } from './graph-model';
import { HostStorage } from './graph-storage';

type Raw = Record<string, unknown>;
type Server = {
  id: string;
  node: InfrastructureNode;
  card: Raw;
  detail: Raw;
  guests: HostGuest[];
  reported: Set<string>;
  failed: Set<string>;
  missing?: InfrastructureGap['reason'];
};
const CONFIG_LIMIT = 80;
const SERVER_LIMIT = 128;

function serverStatus(graph: Graph, server: Server, info: Raw) {
  const { card, node } = server;
  const agent = obj(info.agent);
  const age = agent.last_sync_s_ago;
  const seen = node.observedAt;
  if (card.status === 'offline' || info.status === 'offline') {
    node.status = 'down';
    server.missing = 'offline';
  } else if (!seen) server.missing = 'unavailable';
  else if (graph.now.getTime() - Date.parse(seen) > 120_000 || (typeof age === 'number' && age > 120)) {
    server.missing = 'stale';
    if (typeof age === 'number' && age > 120 && age <= graph.now.getTime() / 1000)
      node.observedAt = new Date(Math.min(Date.parse(seen), graph.now.getTime() - age * 1000)).toISOString();
  } else if (card.agent_connected === false || agent.connected === false) server.missing = 'offline';
  else if (card.status === 'online' || card.status === 'warning') node.status = 'up';
  else server.missing = 'incomplete';
  if (server.missing) graph.gap('host', server.missing, node.id, node.observedAt);
}

async function guestPages(graph: Graph, hosts: HostsService) {
  const rows: unknown[] = [];
  let cursor: string | undefined;
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = await graph.read(
      (ms) =>
        hosts.call<Raw>({
          path: `${HOSTS_API}/guests`,
          actor: WHOMBAT_ACTOR,
          query: { sort: 'name', limit: 500, cursor },
          timeoutMs: ms,
        }),
      undefined,
      { area: 'guest' },
    );
    if (page === null) return { rows, complete: false };
    if (!Array.isArray(page.guests)) {
      graph.gap('guest', 'incomplete');
      return { rows, complete: false };
    }
    rows.push(...graph.limited(page.guests, 500, 'guest'));
    if (page.guests.length > 500) return { rows, complete: false };
    cursor = str(page.next_cursor) ?? undefined;
    if (!cursor || !page.guests.length) {
      const complete = !cursor && (typeof page.total !== 'number' || rows.length === page.total);
      if (!complete) graph.gap('guest', 'incomplete');
      return { rows, complete };
    }
  }
  graph.gap('guest', 'limit');
  return { rows, complete: false };
}

function blocks(detail: Raw) {
  return [...Object.values(obj(detail.workloads)), ...Object.values(obj(detail.guests))].map(obj);
}

function addGuest(graph: Graph, server: Server, data: Raw) {
  if (!str(data.id) || !str(data.platform) || (data.kind !== 'vm' && data.kind !== 'container')) {
    graph.gap('guest', 'incomplete', server.node.id);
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
    graph.gap('guest', 'incomplete', server.node.id);
    return;
  }
  const block = obj(
    guest.platform === 'pve'
      ? obj(server.detail.guests)[guest.kind]
      : obj(server.detail.workloads)[guest.platform],
  );
  // The fleet may retain guests when a collector fails. A heartbeat alone only dates the host.
  const fresh =
    server.node.status === 'up' &&
    guest.serverOnline !== false &&
    (server.reported.has(guest.platform) || Array.isArray(block.guests)) &&
    !block.error &&
    !server.failed.has(guest.platform);
  const status = !fresh
    ? 'unknown'
    : data.state === 'running'
      ? 'up'
      : data.state === 'stopped'
        ? 'down'
        : 'unknown';
  const added = graph.add(
    {
      id,
      name: label(guestLabel(guest), guest.platform),
      kind: guest.kind,
      serverId: server.id,
      guestId: guest.id,
      status,
      observedAt: fresh || server.missing ? server.node.observedAt : undefined,
    },
    server.node.id,
  );
  if (!added) return;
  if (!fresh) {
    const reason = server.missing ?? (guest.serverOnline === false ? 'offline' : 'unavailable');
    graph.gap('guest', reason, id, added.observedAt);
    // The guest report can't prove a current link to this host, even for its own restart.
    if (!server.missing) graph.gap('guest', reason, server.node.id);
    return;
  }
  if (status === 'unknown') graph.gap('guest', 'incomplete', id);
  server.guests.push(guest);
  graph.link(id, server.node.id, 'runs_on', 'host');
  if (guest.self && graph.nodes.has('whombat')) graph.link('whombat', id, 'runs_on', 'host');
  if (status !== 'up' && data.state !== 'unhealthy') return;
  for (const ip of graph.limited(guest.addresses ?? [], 100, 'network', id)) graph.hosts.add(address(ip), id);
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
  if (!server.failed.has('host')) {
    const data = obj(server.detail.server);
    graph.hosts.add(address(str(data.address) ?? ''), server.node.id);
    graph.hosts.add(str(data.hostname)?.toLowerCase() ?? null, server.node.id);
  }
  const interfaces = graph
    .limited(arr(server.detail.network), 500, 'network', server.node.id)
    .filter((nic) => obj(nic).up !== false);
  for (const ip of nicAddresses(interfaces)) graph.hosts.add(address(ip), server.node.id);
}

/** Match a nested agent by its primary address only. Docker guests often share their own host's network. */
function nestServers(graph: Graph, servers: Server[]) {
  for (const server of servers) {
    const id = server.node.id;
    const parent = str(obj(server.detail.server).parent) ?? str(server.card.parent);
    if (parent) graph.link(id, machineThing(parent, null), 'runs_on', 'settings');
    const ip = address(str(obj(server.detail.server).address) ?? '');
    if (server.node.status !== 'up' || server.failed.has('host') || !ip) continue;
    const matches = new Set(graph.hosts.entries.get(ip));
    matches.delete(id);
    const guest = [...matches]
      .map((match) => graph.nodes.get(match))
      .find((node) => node?.guestId && !node.guestId.startsWith('docker:') && node.serverId !== server.id);
    if (!guest || !graph.unique(matches, 'placement', id)) continue;
    if (parent && parent !== guest.serverId) {
      graph.ambiguous('placement', id, [guest.id, machineThing(parent, null)]);
      continue;
    }
    graph.nested.set(id, guest.id);
    graph.link(id, guest.id, 'runs_on', 'host');
  }
}

async function enrich(graph: Graph, hosts: HostsService, servers: Server[]) {
  const jobs: (() => Promise<void>)[] = [];
  const configs: { order: number; nodeId: string; run: () => Promise<void> }[] = [];
  const read = (path: string, area: 'guest' | 'backup', nodeId: string) =>
    graph.read(
      (ms) => hosts.call<Raw>({ path, actor: { ...WHOMBAT_ACTOR, role: 'operator' }, timeoutMs: ms }),
      850,
      { area, nodeId },
    );
  for (const server of servers) {
    const { id, detail, guests } = server;
    const storage = new HostStorage(graph, server.node, detail);
    storage.attachments(detail);
    const managed = guests.filter((g) => g.platform !== 'docker');
    if (!managed.length) continue;
    const pve = managed.some((g) => g.platform === 'pve');
    if (!graph.taskHosts.get(id)) {
      const reason = obj(obj(detail.server).remote_control).manage === false ? 'permission' : 'unavailable';
      for (const guest of managed) graph.gap('guest', reason, machineThing(id, guest.id));
      if (pve) graph.gap('backup', reason, server.node.id);
      continue;
    }
    if (pve) {
      jobs.push(async () => {
        const response = await read(`${S(id)}/backup-jobs`, 'backup', server.node.id);
        if (response === null) return;
        if (!Array.isArray(response.items)) {
          graph.gap('backup', 'incomplete', server.node.id);
          return;
        }
        const local = arr(obj(detail.cluster).nodes)
          .map(obj)
          .find((n) => n.this_node === true);
        storage.backupJobs(response.items, managed, str(local?.name));
      });
    }
    for (const [order, guest] of managed.entries()) {
      const nodeId = machineThing(id, guest.id);
      configs.push({
        order,
        nodeId,
        run: async () => {
          const config = await read(`${G(id, guest.id)}/config`, 'guest', nodeId);
          if (config === null) return;
          if (
            obj(config.values) !== config.values ||
            (config.platform && config.platform !== guest.platform)
          ) {
            graph.gap('guest', 'incomplete', nodeId);
            return;
          }
          storage.config(guest, config);
        },
      });
    }
  }
  // Interleave servers so a single large platform cannot use up every configuration read.
  configs.sort((a, b) => a.order - b.order);
  for (const { nodeId } of configs.slice(CONFIG_LIMIT)) graph.gap('guest', 'limit', nodeId);
  await sideBySide([...jobs, ...configs.slice(0, CONFIG_LIMIT).map((c) => c.run)], 5, (task) => task());
}

export async function fleet(graph: Graph, hosts: HostsService) {
  const raw = await graph.read(() => hosts.fleetRaw(), undefined, { area: 'host' });
  if (!Array.isArray(raw?.servers)) {
    if (raw !== null) graph.gap('host', 'incomplete');
    return;
  }
  const byId = new Map<string, Server>();
  for (const item of graph.limited(raw.servers, SERVER_LIMIT, 'host')) {
    const card = obj(item);
    const serverId = str(card.id);
    if (!serverId) {
      graph.gap('host', 'incomplete');
      continue;
    }
    const id = machineThing(serverId, null);
    const seen = ts(card.last_seen);
    const node = graph.add({
      id,
      thingId: id,
      serverId,
      name: label(serverLabel(serverId), serverId),
      kind: 'server',
      status: 'unknown',
      observedAt: seen && Date.parse(seen) <= graph.now.getTime() + 10_000 ? seen : undefined,
    });
    if (node)
      byId.set(serverId, {
        id: serverId,
        card,
        node,
        guests: [],
        detail: {},
        reported: new Set(),
        failed: new Set(),
      });
  }
  const servers = [...byId.values()];
  if (!servers.length) return;
  const listing = guestPages(graph, hosts);
  await sideBySide(servers, 6, async (server) => {
    const detail = await graph.read(
      (ms) =>
        hosts.call<Raw>({ path: S(server.id), actor: { ...WHOMBAT_ACTOR, role: 'operator' }, timeoutMs: ms }),
      700,
      { area: 'host', nodeId: server.node.id },
    );
    const info = obj(detail?.server);
    if (detail === null || info.id !== server.id) {
      serverStatus(graph, server, {});
      if (detail !== null) graph.gap('host', 'incomplete', server.node.id);
      return;
    }
    serverStatus(graph, server, info);
    const manage = obj(info.remote_control).manage;
    if (typeof manage === 'boolean') graph.taskHosts.set(server.id, server.node.status === 'up' && manage);
    // Agents can retain the previous result of a failed collector. Keep unrelated live readings.
    for (const collector of arr(info.collectors).map(obj)) {
      if (typeof collector.name !== 'string') continue;
      const name = collector.name;
      if (collector.ok === true) server.reported.add(name);
      if (collector.ok !== false) continue;
      server.failed.add(name);
      if (name === 'net') graph.gap('network', 'unavailable', server.node.id);
      if (name === 'host') graph.gap('host', 'unavailable', server.node.id);
      if (['disks', 'pve_storage', 'pve', 'unraid'].includes(name))
        graph.gap('storage', 'unavailable', server.node.id);
      if (['pve', 'incus', 'libvirt', 'docker'].includes(name))
        graph.gap('guest', 'unavailable', server.node.id);
    }
    if (blocks(detail).some((b) => b.error)) graph.gap('guest', 'unavailable', server.node.id);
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
    else graph.gap('guest', 'unlinked');
  }
  // Recover the visible part of each platform even when a page of the full inventory was lost.
  if (!complete) {
    for (const server of servers)
      for (const block of blocks(server.detail)) {
        for (const row of graph.limited(arr(block.guests), 500, 'guest', server.node.id))
          addGuest(graph, server, obj(row));
      }
  }
  // The inventory is ready for live checks. Storage and guest configuration can run alongside them.
  return async () => {
    await enrich(graph, hosts, servers);
    nestServers(graph, servers);
  };
}
