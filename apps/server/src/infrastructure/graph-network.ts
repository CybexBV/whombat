/** Only fixed reads as the connected service. Never follow a URL found in the returned settings. */
import { thingId } from '@whombat/core';
import { externalEffect } from '../commit/scope';
import { signingOnlyAs } from '../connections/bound-targets';
import { callTarget } from '../connections/call-target';
import { jsonOf, signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import { arr, obj, str } from '../hosts/map';
import { sideBySide } from '../lib/side-by-side';
import type { Services } from '../services';
import { machineThing } from '../things/causes';
import { unifiDevice } from '../things/kinds/unifi';
import { failureReason } from './activity-gaps';
import { address, equipmentId, type Graph, Index, label, opaque } from './graph-model';
import { storageId } from './graph-storage';

type Get = (path: string, nodeId?: string) => Promise<unknown>;

function reader(
  graph: Graph,
  services: Services,
  row: CatalogConnectionRow,
  area: 'network' | 'storage' | 'placement',
  remaining = 20,
): Get {
  return async (path, nodeId = thingId('connection', row.id)) => {
    if (remaining-- <= 0) {
      graph.gap(area, 'limit', nodeId);
      return null;
    }
    const result = await graph.read(
      (deadlineMs) =>
        signingOnlyAs({ [row.id]: callTarget(row) }, () =>
          externalEffect(
            'things.read',
            () =>
              signedConnectionFetch(
                services,
                row,
                {
                  method: 'GET',
                  url: row.baseUrl.replace(/\/+$/, '') + path,
                  headers: { Accept: 'application/json' },
                },
                { deadlineMs, maxBytes: 2 * 1024 * 1024 },
              ),
            { idempotent: true },
          ),
        ),
      900,
      { area, nodeId },
    );
    if (!result) return null;
    const { value: response, refused } = result;
    if (refused || response.status !== 200) {
      graph.gap(area, refused ? 'permission' : failureReason(response), nodeId);
      return null;
    }
    const data = jsonOf(response);
    if (data == null) graph.gap(area, 'incomplete', nodeId);
    return data;
  };
}

/** Process one page at a time. Never send the fleet's addresses to a controller. */
async function pages(
  graph: Graph,
  get: Get,
  nodeId: string,
  path: string,
  item: (row: Record<string, unknown>) => void,
) {
  let offset = 0;
  for (let page = 0; page < 5; page++) {
    const result = await get(`${path}?offset=${offset}&limit=200`);
    if (result == null) return false;
    const reply = obj(result);
    if (!Array.isArray(reply.data)) {
      graph.gap('network', 'incomplete', nodeId);
      return false;
    }
    for (const raw of graph.limited(reply.data, 200, 'network', nodeId)) item(obj(raw));
    if (reply.data.length > 200) return false;
    offset += reply.data.length;
    if (typeof reply.totalCount === 'number' ? offset >= reply.totalCount : reply.data.length < 200)
      return true;
    if (!reply.data.length) {
      graph.gap('network', 'incomplete', nodeId);
      return false;
    }
  }
  graph.gap('network', 'limit', nodeId);
  return false;
}

async function unifi(
  graph: Graph,
  services: Services,
  row: CatalogConnectionRow,
  uplinks: Index,
  controllers: Index,
) {
  const connectionId = row.id;
  const controller = thingId('connection', connectionId);
  const get = reader(graph, services, row, 'network');
  // The list can omit every uplink. Finish the site inventories before spending time on individual devices.
  const getDetail = reader(graph, services, row, 'network', 60);
  const details = new Map<
    string,
    { path: string; id: string; equipment: Map<string, string>; switching: boolean }
  >();
  const sites = new Set<string>();
  const readSites = await pages(graph, get, controller, '/v1/sites', (site) => {
    const id = str(site.id);
    if (id && /^[a-z\d_-]+$/i.test(id)) sites.add(id);
    else graph.gap('network', 'incomplete', controller);
  });
  if (readSites && !sites.size) graph.gap('network', 'incomplete', controller);
  for (const site of graph.limited([...sites], 8, 'network', controller)) {
    const base = `/v1/sites/${site}`;
    const equipment = new Map<string, string>();
    const parents = new Map<string, string>();
    const readDevices = await pages(graph, get, controller, `${base}/devices`, (row) => {
      const dev = unifiDevice(row);
      if (!dev.id) {
        graph.gap('network', 'incomplete', controller);
        return;
      }
      const id = equipmentId(connectionId, dev.id);
      const status = dev.state === 'ONLINE' ? 'up' : dev.state === 'OFFLINE' ? 'down' : 'unknown';
      if (
        !graph.add(
          {
            id,
            kind: 'network',
            catalogId: 'unifi_network',
            name: label(dev.name, label(dev.model, 'UniFi')),
            status,
            observedAt: graph.now.toISOString(),
          },
          controller,
        )
      )
        return;
      equipment.set(dev.id, id);
      if (status !== 'up') {
        graph.gap('network', status === 'down' ? 'offline' : 'incomplete', id);
        return;
      }
      const ip = address(dev.ip ?? '');
      controllers.add(ip, id);
      if (dev.gateway) graph.routers.add(ip, id);
      const parent = str(row.uplinkDeviceId) ?? str(obj(row.uplink).deviceId);
      if (parent) parents.set(id, parent);
      else if (!dev.gateway) {
        if (!/^[a-z0-9_-]+$/i.test(dev.id)) graph.gap('network', 'incomplete', id);
        else
          details.set(id, {
            path: `${base}/devices/${dev.id}`,
            id: dev.id,
            equipment,
            switching: dev.switching,
          });
      }
    });
    for (const [id, parent] of parents) {
      const to = equipment.get(parent);
      if (to) graph.link(id, to, 'uses_network', 'network');
      else graph.gap('network', 'unlinked', id);
    }
    if (!equipment.size) continue;
    // Inventory is still loading. Keep a temporary lookup by address hash only, never a list of clients.
    const readClients = await pages(graph, get, controller, `${base}/clients`, (row) => {
      if (row.type !== 'WIRED' && row.type !== 'WIRELESS') return;
      const ip = address(str(row.ipAddress) ?? '');
      if (!ip) return;
      const to = equipment.get(str(row.uplinkDeviceId) ?? '');
      uplinks.add(opaque(ip), to ?? '');
    });
    // A restart targets the switch or access point. It doesn't target its controller.
    if (!readDevices || !readClients) {
      for (const id of equipment.values()) graph.gap('network', 'incomplete', id);
    }
  }
  // A single switch can carry many access points. All reads still share the map's original deadline.
  const pending = [...details].sort(([, a], [, b]) => Number(b.switching) - Number(a.switching));
  await sideBySide(pending, 4, async ([nodeId, { path, id, equipment }]) => {
    const result = await getDetail(path, nodeId);
    if (result == null) return;
    const detail = obj(result);
    const parent = str(obj(detail.uplink).deviceId) ?? str(detail.uplinkDeviceId);
    const to = parent && equipment.get(parent);
    if (detail.id !== id) graph.gap('network', 'incomplete', nodeId);
    else if (to) graph.link(nodeId, to, 'uses_network', 'network');
    else graph.gap('network', 'unlinked', nodeId);
  });
}

/** Only an enabled proxy with an exact host name can redirect a connection to a different machine. */
interface Proxy {
  id: string;
  target: string;
}
export async function serviceSettings(graph: Graph, services: Services, rows: CatalogConnectionRow[]) {
  const proxies = new Map<string, Proxy[]>();
  const stores = new Map<string, { key: string; host: string }[]>();
  const sources = rows.filter(
    (r) => r.status === 'active' && ['proxmox', 'nginx_proxy_manager'].includes(r.catalogId),
  );
  for (const row of sources.slice(12))
    graph.gap(row.catalogId === 'proxmox' ? 'storage' : 'placement', 'limit', thingId('connection', row.id));
  await sideBySide(sources.slice(0, 12), 3, async (row) => {
    const id = thingId('connection', row.id);
    const get = reader(graph, services, row, row.catalogId === 'proxmox' ? 'storage' : 'placement');
    if (row.catalogId === 'proxmox') {
      const data = await get('/api2/json/storage');
      if (data == null) return;
      const result = obj(data);
      if (!Array.isArray(result.data)) {
        graph.gap('storage', 'incomplete', id);
        return;
      }
      const targets: { key: string; host: string }[] = [];
      for (const item of graph.limited(result.data, 500, 'storage', id)) {
        const s = obj(item);
        if (
          s.disable === true ||
          s.disable === 1 ||
          s.disable === '1' ||
          !['nfs', 'cifs', 'pbs'].includes(str(s.type) ?? '')
        )
          continue;
        const key = str(s.storage);
        const host = str(s.server);
        if (key && host) targets.push({ key, host: address(host) ?? host.toLowerCase() });
        else graph.gap('storage', 'incomplete', id);
      }
      stores.set(id, targets);
    } else {
      const result = await get('/api/nginx/proxy-hosts');
      if (result == null) return;
      if (!Array.isArray(result)) {
        graph.gap('placement', 'incomplete', id);
        return;
      }
      for (const item of graph.limited(result, 500, 'placement', id)) {
        const proxy = obj(item);
        const target = str(proxy.forward_host);
        if ((proxy.enabled !== true && proxy.enabled !== 1) || obj(proxy.meta).nginx_online === false)
          continue;
        if (!target || !arr(proxy.domain_names).length) {
          graph.gap('placement', 'incomplete', id);
          continue;
        }
        for (const name of graph.limited(arr(proxy.domain_names), 20, 'placement', id)) {
          if (typeof name !== 'string') continue;
          const key = name.toLowerCase();
          const entries = proxies.get(key) ?? [];
          entries.push({ id, target: address(target) ?? target.toLowerCase() });
          proxies.set(key, entries);
        }
      }
    }
  });
  return { proxies, stores };
}

export async function equipment(graph: Graph, services: Services, rows: CatalogConnectionRow[]) {
  const sources = rows.filter((r) => r.status === 'active' && r.catalogId === 'unifi_network');
  const uplinks = new Index();
  const controllers = new Index();
  for (const row of sources.slice(4)) graph.gap('network', 'limit', thingId('connection', row.id));
  await sideBySide(sources.slice(0, 4), 2, (row) => unifi(graph, services, row, uplinks, controllers));
  return { controllers, uplinks };
}

export function linkEquipment(graph: Graph, { controllers, uplinks }: Awaited<ReturnType<typeof equipment>>) {
  if (!controllers.entries.size && !uplinks.entries.size) return;
  for (const ip of graph.hosts.entries.keys()) {
    if (!address(ip) || controllers.entries.has(ip)) continue;
    const targets = uplinks.entries.get(opaque(ip));
    if (!targets) continue;
    const machines = graph.machines([ip]);
    // A guest sharing its own host's address already reaches the network through that host.
    for (const id of machines) {
      const node = graph.nodes.get(id);
      if (node?.guestId && node.serverId && machines.has(machineThing(node.serverId, null)))
        machines.delete(id);
    }
    const [machine] = machines;
    if (!machine) continue;
    if (machines.size > 1) graph.ambiguous('network', machine, [...machines, ...targets]);
    else graph.clients.add(ip, machine);
  }
  for (const [ip, ids] of graph.clients.entries) {
    const gear = controllers.entries.get(ip);
    const matches = gear ?? uplinks.get([opaque(ip)]);
    for (const id of ids) {
      // The controller runs on its console. The rest of the equipment keeps working without the controller.
      if (gear && !graph.nodes.get(id)?.catalogId?.startsWith('unifi_')) continue;
      const target = graph.unique(matches, 'network', id);
      if (target) graph.link(id, target, gear ? 'runs_on' : 'uses_network', 'network');
    }
  }
}

export function linkSettings(
  graph: Graph,
  settings: Awaited<ReturnType<typeof serviceSettings>>,
  id: string,
  serverId: string,
) {
  for (const { key, host } of settings.stores.get(id) ?? []) {
    const from = storageId(serverId, key);
    if (graph.nodes.has(from)) graph.remote.push({ from, host });
  }
}
