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
import { unifiDevice } from '../things/kinds/unifi';
import { address, equipmentId, type Graph, Index, label, opaque } from './graph-model';
import { storageId } from './graph-storage';

type Get = (path: string) => Promise<unknown>;

function reader(graph: Graph, services: Services, row: CatalogConnectionRow): Get {
  let remaining = 20;
  return async (path) => {
    if (remaining-- <= 0) {
      graph.partial = true;
      return null;
    }
    return graph.read(async (deadlineMs) => {
      const { value: response, refused } = await signingOnlyAs({ [row.id]: callTarget(row) }, () =>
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
      );
      return !refused && response.status === 200 ? jsonOf(response) : null;
    }, 900);
  };
}

/** Process one page at a time. Never send the fleet's addresses to a controller. */
async function pages(graph: Graph, get: Get, path: string, item: (row: Record<string, unknown>) => void) {
  let offset = 0;
  for (let page = 0; page < 5; page++) {
    const reply = obj(await get(`${path}?offset=${offset}&limit=200`));
    if (!Array.isArray(reply.data)) {
      graph.partial = true;
      return;
    }
    for (const raw of graph.limited(reply.data, 200)) item(obj(raw));
    offset += reply.data.length;
    if (typeof reply.totalCount === 'number' ? offset >= reply.totalCount : reply.data.length < 200) return;
    if (!reply.data.length) break;
  }
  graph.partial = true;
}

async function unifi(graph: Graph, get: Get, connectionId: string, uplinks: Index, controllers: Index) {
  const sites = new Set<string>();
  await pages(graph, get, '/v1/sites', (site) => {
    const id = str(site.id);
    if (id && /^[a-z\d_-]+$/i.test(id)) sites.add(id);
    else graph.partial = true;
  });
  if (!sites.size) graph.partial = true;
  for (const site of graph.limited([...sites], 8)) {
    const base = `/v1/sites/${site}`;
    const equipment = new Map<string, string>();
    const parents = new Map<string, string>();
    const missing: string[] = [];
    await pages(graph, get, `${base}/devices`, (row) => {
      const dev = unifiDevice(row);
      if (!dev.id) {
        graph.partial = true;
        return;
      }
      const id = equipmentId(connectionId, dev.id);
      equipment.set(dev.id, id);
      const status = dev.state === 'ONLINE' ? 'up' : dev.state === 'OFFLINE' ? 'down' : 'unknown';
      graph.add({
        id,
        kind: 'network',
        catalogId: 'unifi_network',
        name: label(dev.name, label(dev.model, 'UniFi')),
        status,
        observedAt: graph.now.toISOString(),
      });
      if (status !== 'up') return;
      const ip = address(dev.ip ?? '');
      controllers.add(ip, id);
      if (dev.gateway) graph.routers.add(ip, id);
      const parent = str(row.uplinkDeviceId) ?? str(obj(row.uplink).deviceId);
      if (parent) parents.set(id, parent);
      else if (!dev.gateway) missing.push(dev.id);
    });
    // The device list often omits the uplink; the same controller can report it in device detail.
    await sideBySide(graph.limited(missing, 8), 3, async (id) => {
      if (!/^[a-z0-9_-]+$/i.test(id)) {
        graph.partial = true;
        return;
      }
      const detail = obj(await get(`${base}/devices/${id}`));
      const parent = str(obj(detail.uplink).deviceId) ?? str(detail.uplinkDeviceId);
      if (detail.id === id && parent) parents.set(equipmentId(connectionId, id), parent);
      else graph.partial = true;
    });
    for (const [id, parent] of parents) {
      const to = equipment.get(parent);
      if (to) graph.link(id, to, 'uses_network', 'network');
      else graph.partial = true;
    }
    if (!equipment.size) continue;
    // Inventory is still loading. Keep a temporary lookup by address hash only, never a list of clients.
    await pages(graph, get, `${base}/clients`, (row) => {
      if (row.type !== 'WIRED' && row.type !== 'WIRELESS') return;
      const ip = address(str(row.ipAddress) ?? '');
      if (!ip) return;
      const to = equipment.get(str(row.uplinkDeviceId) ?? '');
      uplinks.add(opaque(ip), to ?? '');
    });
  }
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
  await sideBySide(graph.limited(sources, 12), 3, async (row) => {
    const id = thingId('connection', row.id);
    const get = reader(graph, services, row);
    if (row.catalogId === 'proxmox') {
      const result = obj(await get('/api2/json/storage'));
      if (!Array.isArray(result.data)) {
        graph.partial = true;
        return;
      }
      const targets: { key: string; host: string }[] = [];
      for (const item of graph.limited(result.data, 500)) {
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
      }
      stores.set(id, targets);
    } else {
      const result = await get('/api/nginx/proxy-hosts');
      if (!Array.isArray(result)) {
        graph.partial = true;
        return;
      }
      for (const item of graph.limited(result, 500)) {
        const proxy = obj(item);
        const target = str(proxy.forward_host);
        if (
          !target ||
          (proxy.enabled !== true && proxy.enabled !== 1) ||
          obj(proxy.meta).nginx_online === false
        )
          continue;
        for (const name of graph.limited(arr(proxy.domain_names), 20)) {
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
  await sideBySide(graph.limited(sources, 4), 2, (row) =>
    unifi(graph, reader(graph, services, row), row.id, uplinks, controllers),
  );
  return { controllers, uplinks };
}

export function linkEquipment(graph: Graph, { controllers, uplinks }: Awaited<ReturnType<typeof equipment>>) {
  for (const [ip, ids] of graph.clients.entries) {
    const gear = controllers.entries.get(ip);
    const target = graph.unique(gear ?? uplinks.get([opaque(ip)]));
    if (target === '') graph.partial = true;
    if (!target) continue;
    for (const id of ids) {
      // The controller runs on its console. The rest of the equipment keeps working without the controller.
      if (gear && !graph.nodes.get(id)?.catalogId?.startsWith('unifi_')) continue;
      graph.link(id, target, gear ? 'runs_on' : 'uses_network', 'network');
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
