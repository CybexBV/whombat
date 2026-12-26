import {
  type InfrastructureActivity,
  type InfrastructureGraph,
  type InfrastructureNode,
  thingId,
} from '@whombat/core';
import { externalEffect } from '../commit/scope';
import { signingOnlyAs } from '../connections/bound-targets';
import { callTarget } from '../connections/call-target';
import { jsonOf, signedConnectionFetch } from '../connections/http';
import { visibleConnections } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { HOSTS_API, seg } from '../hosts/client';
import { guestCounts } from '../hosts/map';
import { hostsFor, WHOMBAT_ACTOR } from '../hosts/service';
import { sideBySide } from '../lib/side-by-side';
import type { Services } from '../services';
import { machineThing } from '../things/causes';
import { resultOf, truenasCalls } from '../things/kinds/storage/truenas-socket';
import { within } from '../things/part-of';
import { rec, str } from '../things/words';
import { batchDocker, connectionActivity, hostActivity, type Reading } from './activity-readings';

/** The backup service's live status, already read to locate this box's backup destination. */
export function boxActivities(running: { op: string } | null, at: string): InfrastructureActivity[] {
  if (!running) return [];
  const kind = running.op === 'checkpoint' ? 'backup' : running.op === 'copy' ? 'transfer' : 'task';
  return [{ kind, count: 1, at }];
}

export const ACTIVITY_MS = 1500;

const paths = new Map([
  ['plex', '/status/sessions'],
  ['jellyfin', '/Sessions'],
  ['unifi_protect', '/v1/cameras'],
  ['homeassistant', '/api/template'],
  ['proxmox', '/api2/json/cluster/tasks'],
  ['proxmox_backup', '/api2/json/nodes/localhost/tasks?running=1&limit=100'],
  ['synology', '/webapi/entry.cgi?api=SYNO.Backup.Task&version=1&method=list'],
  ['sabnzbd', '/api?mode=queue&output=json&limit=100'],
  ['qbittorrent', '/api/v2/torrents/info?filter=active&limit=100'],
]);

async function probe(
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
): Promise<Reading | null> {
  if (row.catalogId === 'truenas') {
    // Limit fields at the source. Job arguments can include credentials.
    const [reply] = await truenasCalls(
      services,
      row,
      [{ method: 'core.get_jobs', params: [[['state', '=', 'RUNNING']], { select: ['state', 'method'] }] }],
      { deadlineMs },
    );
    return connectionActivity(row.catalogId, resultOf(reply), services.clock().getTime());
  }
  const path = paths.get(row.catalogId);
  if (!path) return null;
  // Home Assistant renders a read-only template by POST. Ask for camera states alone.
  const template = row.catalogId === 'homeassistant';
  const res = await externalEffect(
    'things.read',
    () =>
      signedConnectionFetch(
        services,
        row,
        {
          method: template ? 'POST' : 'GET',
          url: row.baseUrl.replace(/\/+$/, '') + path,
          headers: {
            Accept: 'application/json',
            ...(template ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(template
            ? {
                body: JSON.stringify({
                  template: "{{ states.camera | map(attribute='state') | list | to_json }}",
                }),
              }
            : {}),
        },
        { deadlineMs, maxBytes: 2 * 1024 * 1024 },
      ),
    { idempotent: true },
  );
  if (res.status !== 200) return null;
  const body = jsonOf(res);
  return connectionActivity(row.catalogId, body, services.clock().getTime());
}

/**
 * Read only the represented burrow's active connections and monitored hosts. The graph and maintenance
 * previews share a deadline. Neither uses the dashboards' fallback to the last good reading.
 */
export async function activeUses(
  services: Services,
  burrowId: string,
  graph: Pick<InfrastructureGraph, 'nodes' | 'partial'>,
  taskHosts?: ReadonlyMap<string, boolean>,
): Promise<void> {
  const until = Date.now() + ACTIVITY_MS;
  async function read<T>(work: (ms: number) => Promise<T | null>): Promise<T | null> {
    const ms = Math.min(1100, until - Date.now());
    const value =
      ms > 0
        ? await within(
            Promise.resolve().then(() => work(ms)),
            ms,
            null,
          )
        : null;
    if (value == null) graph.partial = true;
    return value;
  }

  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  // Only the box already has a current reading, collected alongside its backup destination.
  for (const node of graph.nodes) if (node.id !== 'whombat') node.activities = [];
  const observations: { node: InfrastructureNode; reading: Reading; at: string }[] = [];
  function record(node: InfrastructureNode, reading: Reading | null) {
    if (!reading || reading.partial) graph.partial = true;
    if (reading) observations.push({ node, reading, at: services.clock().toISOString() });
  }

  async function connections() {
    // Frigate's camera fps and configuration do not tell us whether it is saving video.
    if (graph.nodes.some((n) => n.catalogId === 'frigate')) graph.partial = true;
    const targets = graph.nodes.filter(
      (n) => n.catalogId && (paths.has(n.catalogId) || n.catalogId === 'truenas'),
    );
    if (!targets.length) return;
    const rows = await read(() => visibleConnections(services.db, { burrowId }));
    if (!rows) return;
    const byId = new Map(rows.map((row) => [thingId('connection', row.id), row]));
    await sideBySide(targets, 6, async (node) => {
      const row = byId.get(node.thingId ?? node.id);
      if (!row || row.burrowId !== burrowId || row.catalogId !== node.catalogId || row.status !== 'active') {
        graph.partial = true;
        return;
      }
      const reading = await read(async (ms) => {
        const { value, refused } = await signingOnlyAs({ [row.id]: callTarget(row) }, () =>
          probe(services, row, ms),
        );
        return refused ? null : value;
      });
      record(node, reading);
    });
  }

  function guestNode(serverId: string, id: string) {
    const node = nodes.get(machineThing(serverId, id));
    if (node?.guestId !== id || node.serverId !== serverId) return undefined;
    if (id.startsWith('docker:') && node.kind !== 'container') return undefined;
    return node;
  }

  async function servers() {
    if (!graph.nodes.some((n) => n.kind === 'server')) return;
    const hosts = hostsFor(services);
    const fleet = await read(async () =>
      hosts.present && (await hosts.serves(burrowId)) ? hosts.fleetRaw() : null,
    );
    if (!Array.isArray(fleet?.servers)) {
      graph.partial = true;
      return;
    }
    const jobs = fleet.servers.flatMap((raw) => {
      const card = rec(raw);
      const id = str(card.id);
      if (!id) return [];
      const node = nodes.get(thingId('server', id));
      if (node?.kind !== 'server') return [];
      // A server can run more than one platform, e.g. libvirt alongside Unraid.
      const platforms = new Set<string>();
      const main = card.detail_view === 'proxmox' ? 'pve' : card.detail_view;
      if (main === 'pve' || main === 'incus' || main === 'libvirt' || main === 'unraid') platforms.add(main);
      for (const { platform } of guestCounts(card)) if (platform !== 'docker') platforms.add(platform);
      // Package and application updates run as host tasks on managed Linux servers.
      if (taskHosts?.get(id) && card.os_family === 'linux') platforms.add('host');
      if (!platforms.size) return [];
      if (card.agent_connected !== true || node.status === 'down' || (taskHosts && !taskHosts.get(id))) {
        graph.partial = true;
        return [];
      }
      return [...platforms].map((platform) => ({ id, node, platform }));
    });
    // A Compose batch names each selected app in the agent's report, even before its turn to restart.
    async function batchGuests(id: string, started: number) {
      const path = `${HOSTS_API}/servers/${seg(id)}`;
      const now = services.clock().getTime();
      const detail = await read((timeoutMs) =>
        hosts.call<unknown>({ path, actor: WHOMBAT_ACTOR, timeoutMs }),
      );
      const docker = batchDocker(id, detail, started, now);
      if (!docker || !Array.isArray(docker.guests)) return [];
      let guests: unknown[] = docker.guests;
      if (typeof docker.total === 'number' && docker.total > guests.length) {
        const page = rec(
          await read((timeoutMs) =>
            hosts.call<unknown>({
              path: `${path}/guests`,
              query: { platform: 'docker', limit: 500 },
              actor: WHOMBAT_ACTOR,
              timeoutMs,
            }),
          ),
        );
        if (Array.isArray(page.guests)) guests = page.guests;
        if (page.next_cursor || page.total !== guests.length) graph.partial = true;
      }
      const found = new Set<string>();
      for (const raw of guests) {
        const guest = rec(raw);
        if (rec(guest.app).updating !== true) continue;
        if (
          guest.platform !== 'docker' ||
          guest.kind !== 'container' ||
          typeof guest.id !== 'string' ||
          !guest.id.startsWith('docker:') ||
          (guest.server != null && guest.server !== id) ||
          !guestNode(id, guest.id)
        ) {
          graph.partial = true;
          continue;
        }
        found.add(guest.id);
      }
      return [...found];
    }
    // The health report keeps the previous task list on errors, so ask the agent for running tasks now.
    if (jobs.length > 64) graph.partial = true;
    await sideBySide(jobs.slice(0, 64), 4, async ({ id, node, platform }) => {
      const reply = await read((timeoutMs) =>
        hosts.call<unknown>({
          path: `${HOSTS_API}/servers/${seg(id)}/tasks`,
          query: { platform },
          actor: { ...WHOMBAT_ACTOR, role: 'operator' },
          timeoutMs,
        }),
      );
      const reading = hostActivity(platform, reply);
      const batch = reading.uses.find((use) => use.batchStarted !== undefined);
      if (batch?.batchStarted !== undefined) {
        const members = await batchGuests(id, batch.batchStarted);
        if (members.length < 2) reading.partial = true;
        // Count each busy container once. Keep the task on the server only when no member is known.
        if (members.length)
          reading.uses = reading.uses.flatMap((use) =>
            use === batch ? members.map((guest) => ({ kind: use.kind, guest })) : [use],
          );
      }
      record(node, reading);
    });
  }
  await Promise.all([connections(), servers()]);
  // A cluster connection can see the same task as the server agent. Prefer the agent's exact guest.
  const counted = new Set<string>();
  observations.sort(
    (a, b) =>
      Number(a.node.kind !== 'server') - Number(b.node.kind !== 'server') ||
      a.node.id.localeCompare(b.node.id),
  );
  for (const { node, reading, at } of observations) {
    for (const { kind, guest, taskId } of reading.uses) {
      if (taskId && counted.has(taskId)) continue;
      if (taskId) counted.add(taskId);
      const owner = (guest && node.serverId && guestNode(node.serverId, guest)) || node;
      if (owner === node && guest?.startsWith('docker:')) graph.partial = true;
      const activity = owner.activities.find((a) => a.kind === kind);
      if (activity) activity.count++;
      else owner.activities.push({ kind, count: 1, at });
    }
  }
}
