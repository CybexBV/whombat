import { type InfrastructureActivity, type InfrastructureNode, thingId } from '@whombat/core';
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
import { missingMethod, truenasCalls } from '../things/kinds/storage/truenas-socket';
import { rec, str } from '../things/words';
import { type ActivityGraph, activityReads, failureReason, taskSources } from './activity-gaps';
import { batchDocker, connectionActivity, hostActivity, missing, type Reading } from './activity-readings';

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

async function probe(services: Services, row: CatalogConnectionRow, deadlineMs: number): Promise<Reading> {
  if (row.catalogId === 'truenas') {
    // Limit fields at the source. Job arguments can include credentials.
    const [reply] = await truenasCalls(
      services,
      row,
      [{ method: 'core.get_jobs', params: [[['state', '=', 'RUNNING']], { select: ['state', 'method'] }] }],
      { deadlineMs },
    );
    if (!reply?.ok) {
      if (missingMethod(reply)) return missing('unsupported');
      const code = rec(reply?.error.data).errname;
      if (code === 'EACCES' || code === 'EPERM' || code === 'ENOTAUTHORIZED') return missing('permission');
      return missing('unavailable');
    }
    return connectionActivity(row.catalogId, reply.result, services.clock().getTime());
  }
  const path = paths.get(row.catalogId);
  if (!path) return missing('unsupported');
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
  if (res.status !== 200) return missing(failureReason(res));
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
  graph: ActivityGraph,
  taskHosts?: ReadonlyMap<string, boolean>,
): Promise<void> {
  const { gap, read } = activityReads(graph, Date.now() + ACTIVITY_MS);
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  // Only the box already has a current reading, collected alongside its backup destination.
  for (const node of graph.nodes) if (node.id !== 'whombat') node.activities = [];
  const observations: { node: InfrastructureNode; reading: Reading; at: string }[] = [];
  function record(node: InfrastructureNode, reading: Reading | null, sources = [node]) {
    if (!reading) return;
    for (const reason of reading.gaps) gap(sources, reason);
    if (reading.uses.length) observations.push({ node, reading, at: services.clock().toISOString() });
  }

  async function connections() {
    // Frigate's camera fps and configuration do not tell us whether it is saving video.
    for (const node of graph.nodes) if (node.catalogId === 'frigate') gap(node, 'unsupported');
    const targets = graph.nodes.filter(
      (n) => n.catalogId && (paths.has(n.catalogId) || n.catalogId === 'truenas'),
    );
    if (!targets.length) return;
    const rows = await read(targets, () => visibleConnections(services.db, { burrowId }));
    if (!rows) return;
    const byId = new Map(rows.map((row) => [thingId('connection', row.id), row]));
    await sideBySide(targets, 6, async (node) => {
      const row = byId.get(node.thingId ?? node.id);
      if (!row || row.burrowId !== burrowId || row.catalogId !== node.catalogId)
        return gap(node, 'unavailable');
      if (row.status !== 'active')
        return gap(node, row.status === 'needs_reauth' ? 'permission' : 'unavailable');
      const reading = await read(node, async (ms) => {
        const { value, refused } = await signingOnlyAs({ [row.id]: callTarget(row) }, () =>
          probe(services, row, ms),
        );
        return refused ? missing('permission') : value;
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
    const serverNodes = graph.nodes.filter((n) => n.kind === 'server');
    if (!serverNodes.length) return;
    const sourcesFor = taskSources(graph.nodes);
    const targets = serverNodes.flatMap((server) => sourcesFor(server));
    const hosts = hostsFor(services);
    if (!hosts.present) return gap(targets, 'unavailable');
    const served = await read(targets, () => hosts.serves(burrowId));
    if (served == null) return;
    if (!served) return gap(targets, 'permission');
    const fleet = await read(targets, () => hosts.fleetRaw());
    if (fleet == null) return;
    if (!Array.isArray(fleet.servers)) return gap(targets, 'incomplete');
    const remaining = new Set(serverNodes);

    const jobs = fleet.servers.flatMap((raw) => {
      const card = rec(raw);
      const id = str(card.id);
      if (!id) return [];
      const node = nodes.get(thingId('server', id));
      if (!node || !remaining.delete(node)) return [];
      // A server can run more than one platform, e.g. libvirt alongside Unraid.
      const platforms = new Set<string>();
      const main = card.detail_view === 'proxmox' ? 'pve' : card.detail_view;
      if (main === 'pve' || main === 'incus' || main === 'libvirt' || main === 'unraid') platforms.add(main);
      for (const { platform } of guestCounts(card)) if (platform !== 'docker') platforms.add(platform);
      // Package and application updates run as host tasks on managed Linux servers.
      if (taskHosts?.get(id) && card.os_family === 'linux') platforms.add('host');
      if (!platforms.size) return [];
      if (card.agent_connected === false || node.status === 'down') gap(sourcesFor(node), 'offline');
      else if (card.agent_connected !== true || (taskHosts && !taskHosts.has(id)))
        gap(sourcesFor(node), 'incomplete');
      else if (taskHosts && !taskHosts.get(id))
        gap(sourcesFor(node), node.status === 'up' ? 'permission' : 'unavailable');
      else
        return [...platforms].map((platform) => ({
          id,
          node,
          platform,
          sources: sourcesFor(node, platform),
        }));
      return [];
    });
    for (const node of remaining) gap(sourcesFor(node), 'unavailable');
    // A Compose batch names each selected app in the agent's report, even before its turn to restart.
    async function batchGuests(sources: InfrastructureNode[], id: string, started: number) {
      const path = `${HOSTS_API}/servers/${seg(id)}`;
      const now = services.clock().getTime();
      const detail = await read(sources, (timeoutMs) =>
        hosts.call<unknown>({ path, actor: WHOMBAT_ACTOR, timeoutMs }),
      );
      if (detail == null) return [];
      const docker = batchDocker(id, detail, started, now);
      if (typeof docker === 'string' || !Array.isArray(docker.guests)) {
        gap(sources, typeof docker === 'string' ? docker : 'incomplete');
        return [];
      }
      let guests: unknown[] = docker.guests;
      if (typeof docker.total === 'number' && docker.total > guests.length) {
        const page = await read(sources, (timeoutMs) =>
          hosts.call<Record<string, unknown>>({
            path: `${path}/guests`,
            query: { platform: 'docker', limit: 500 },
            actor: WHOMBAT_ACTOR,
            timeoutMs,
          }),
        );
        if (page) {
          if (Array.isArray(page.guests)) guests = page.guests;
          if (page.next_cursor) gap(sources, 'limit');
          else if (!Array.isArray(page.guests) || page.total !== guests.length) gap(sources, 'incomplete');
        }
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
          gap(sources, 'unlinked');
          continue;
        }
        found.add(guest.id);
      }
      if (found.size < 2) gap(sources, 'incomplete');
      return [...found];
    }
    // The health report keeps the previous task list on errors, so ask the agent for running tasks now.
    for (const { sources } of jobs.slice(64)) gap(sources, 'limit');
    await sideBySide(jobs.slice(0, 64), 4, async ({ id, node, platform, sources }) => {
      const reply = await read(sources, (timeoutMs) =>
        hosts.call<unknown>({
          path: `${HOSTS_API}/servers/${seg(id)}/tasks`,
          query: { platform },
          actor: { ...WHOMBAT_ACTOR, role: 'operator' },
          timeoutMs,
        }),
      );
      if (reply == null) return;
      const reading = hostActivity(platform, reply);
      // A batch vzdump has no guest ID. Keep one count on the host and warn on possible copy paths.
      if (
        platform === 'pve' &&
        reading.uses.some((use) => use.kind === 'backup' && (!use.guest || !guestNode(id, use.guest)))
      )
        gap(sources, 'unlinked', 'backup');
      const batch = reading.uses.find((use) => use.batchStarted !== undefined);
      if (batch?.batchStarted !== undefined) {
        const members = await batchGuests(sources, id, batch.batchStarted);
        // Count each busy container once. Keep the task on the server only when no member is known.
        if (members.length)
          reading.uses = reading.uses.flatMap((use) =>
            use === batch ? members.map((guest) => ({ kind: use.kind, guest })) : [use],
          );
      }
      record(node, reading, sources);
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
      if (owner === node && guest) gap(node, 'unlinked');
      const activity = owner.activities.find((a) => a.kind === kind);
      if (activity) activity.count++;
      else owner.activities.push({ kind, count: 1, at });
    }
  }
}
