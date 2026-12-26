/** Keep only what is in progress. A missing state is different from a confirmed idle one. */
import type { InfrastructureActivity } from '@whombat/core';
import { num, rec, str } from '../things/words';
import type { Reason } from './activity-gaps';

type Kind = InfrastructureActivity['kind'];
type Use = { kind: Kind; guest?: string; taskId?: string; batchStarted?: number };
export type Reading = { uses: Use[]; gaps: Reason[] };
type Row = Record<string, unknown>;

export function missing(reason: Reason): Reading {
  return { uses: [], gaps: [reason] };
}

/** null means idle, undefined means unknown. Keep confirmed activity even in a partial reply. */
function rows(
  raw: unknown,
  classify: (row: Row) => Kind | Use | { reason: Reason } | null | undefined,
  total?: unknown,
  limit?: number,
): Reading {
  if (!Array.isArray(raw)) return missing('incomplete');
  const uses: Use[] = [];
  const gaps = new Set<Reason>();
  if (limit && raw.length >= limit && (total == null || (num(total) ?? 0) > raw.length)) gaps.add('limit');
  else if (total != null && num(total) !== raw.length) gaps.add('incomplete');
  for (const item of raw) {
    const kind = classify(rec(item));
    if (kind === undefined) gaps.add('incomplete');
    else if (typeof kind === 'string') uses.push({ kind });
    else if (kind && 'reason' in kind) gaps.add(kind.reason);
    else if (kind) uses.push(kind);
  }
  return { uses, gaps: [...gaps] };
}

function taskKind(type: string): Kind {
  switch (type) {
    case 'vzdump':
    case 'backup':
    case 'Creating instance backup':
      return 'backup';
    case 'download':
    case 'sync':
    case 'syncjob':
      return 'transfer';
    default:
      return 'task';
  }
}

function proxmox(body: Row, pbs: boolean): Reading {
  // For a running job neither endpoint usually sends status or endtime. A schedule has no task id or start.
  const seen = new Set<string>();
  return rows(
    body.data,
    (job) => {
      if (job.endtime != null && job.endtime !== 0) return null;
      if (job.status && job.status !== 'running') return null;
      const type = str(pbs ? job.worker_type : job.type);
      const id = str(job.upid);
      if (!type || !id || (num(job.starttime) ?? 0) <= 0) return undefined;
      if (seen.has(id)) return null;
      seen.add(id);
      return pbs ? taskKind(type) : { kind: taskKind(type), taskId: id };
    },
    body.total,
    pbs ? 100 : undefined,
  );
}

/** One bounded response from the service. Only counts from this reading leave the server. */
export function connectionActivity(catalog: string, raw: unknown, now: number): Reading {
  const body = rec(raw);
  switch (catalog) {
    case 'plex': {
      const media = rec(body.MediaContainer);
      return rows(
        media.Metadata ?? (media.size === 0 ? [] : undefined),
        (item) => {
          switch (rec(item.Player).state) {
            case 'playing':
            case 'buffering':
              return 'streaming';
            case 'paused':
            case 'stopped':
              return null;
            default:
              return undefined;
          }
        },
        media.size,
      );
    }
    case 'jellyfin':
      return rows(raw, (session) => {
        if (session.NowPlayingItem == null) return session.Id ? null : undefined;
        const paused = rec(session.PlayState).IsPaused;
        if (paused === true) return null;
        if (paused !== false || !Object.keys(rec(session.NowPlayingItem)).length) return undefined;
        // A disconnected player may still have a current item. Jellyfin reports progress as it plays.
        if (session.LastPlaybackCheckIn != null) {
          const age = now - Date.parse(String(session.LastPlaybackCheckIn));
          if (age > 120_000) return { reason: 'stale' };
          if (!(age >= -30_000)) return undefined;
        }
        return 'streaming';
      });
    case 'unifi_protect':
      // Many integration API versions give connectivity and settings only.
      if (
        Array.isArray(raw) &&
        raw.length &&
        raw.every((item) => {
          const camera = rec(item);
          return camera.state === 'CONNECTED' && camera.isRecording == null;
        })
      )
        return missing('unsupported');
      return rows(raw, (camera) => {
        if (camera.state && camera.state !== 'CONNECTED') return undefined;
        if (camera.isRecording === false) return null;
        return camera.isRecording === true ? 'recording' : undefined;
      });
    case 'homeassistant':
      return rows(Array.isArray(raw) ? raw.map((state) => ({ state })) : null, (camera) => {
        if (camera.state === 'recording') return 'recording';
        if (camera.state === 'unavailable') return { reason: 'unavailable' };
        if (camera.state === 'idle' || camera.state === 'streaming') return null;
        return undefined;
      });
    case 'proxmox':
    case 'proxmox_backup':
      return proxmox(body, catalog === 'proxmox_backup');
    case 'truenas':
      return rows(raw, (job) => {
        if (job.state !== 'RUNNING' || !str(job.method)) return undefined;
        if (job.method === 'replication.run' || job.method === 'cloud_backup.sync') return 'backup';
        if (job.method === 'cloudsync.sync' || job.method === 'rsynctask.run') return 'transfer';
        return 'task';
      });
    case 'synology': {
      // DSM answers with HTTP 200 even when the API is missing or the account cannot use it.
      if (body.success === false) {
        const code = num(rec(body.error).code);
        if (code === 105 || code === 106 || code === 107) return missing('permission');
        if (code !== null && code >= 101 && code <= 104) return missing('unsupported');
        return missing('unavailable');
      }
      const data = rec(body.data);
      return rows(
        body.success === true ? data.task_list : null,
        (job) => {
          const status = str(job.status)?.toLowerCase();
          if (!status) return undefined;
          return ['backingup', 'backup', 'running'].includes(status) ? 'backup' : null;
        },
        data.total,
      );
    }
    case 'sabnzbd': {
      const queue = rec(body.queue);
      return rows(
        queue.slots,
        (slot) => {
          if (queue.paused === true || queue.paused === 'true') return null;
          if (!str(slot.status)) return undefined;
          return slot.status === 'Downloading' ? 'transfer' : null;
        },
        queue.noofslots_total,
        100,
      );
    }
    case 'qbittorrent':
      return rows(
        raw,
        (torrent) => {
          const down = num(torrent.dlspeed);
          const up = num(torrent.upspeed);
          if (down === null || up === null) return undefined;
          return down > 0 || up > 0 ? 'transfer' : null;
        },
        undefined,
        100,
      );
    default:
      return missing('unsupported');
  }
}

/** The hub's task.list includes finished jobs too. Its guest field omits the platform prefix. */
export function hostActivity(platform: string, raw: unknown): Reading {
  const items = rec(raw).items;
  const uses: Use[] = [];
  if (!Array.isArray(items)) return missing('incomplete');
  const seen = new Set<string>();
  const gaps = new Set<Reason>();
  if (platform === 'pve' && items.length >= 50) gaps.add('limit');
  for (const item of items) {
    const task = rec(item);
    const id = str(task.id);
    const type = str(task.type);
    if (!id || !type || !str(task.status)) {
      gaps.add('incomplete');
      continue;
    }
    if (task.status !== 'running' || task.ended != null || seen.has(id)) continue;
    seen.add(id);
    const guest = str(task.guest);
    // The host's Compose updater and Unraid's template updater both name Docker containers.
    const compose = platform === 'host' && type === 'app.update';
    if (compose || (platform === 'unraid' && type === 'container.update')) {
      if (guest && guest === task.guest && !guest.includes(':')) {
        uses.push({ kind: 'task', guest: `docker:${guest}` });
      } else if (compose && task.guest == null && str(task.started)) {
        // A running batch omits guest; the app results appear only when it ends.
        uses.push({ kind: 'task', batchStarted: Date.parse(String(task.started)) });
      } else {
        uses.push({ kind: 'task' });
        gaps.add('incomplete');
      }
      continue;
    }
    uses.push({
      kind: taskKind(type),
      ...(platform === 'pve' ? { taskId: id } : {}),
      ...(guest ? { guest: `${platform}:${guest}` } : {}),
    });
  }
  return { uses, gaps: [...gaps] };
}

/** Only one Compose task can run per server. Require a report from after its start, as an earlier
 * report can still name the previous task's containers. The hub rounds the report age down to seconds. */
export function batchDocker(serverId: string, detail: unknown, started: number, now: number): Row | Reason {
  const { server, workloads } = rec(detail);
  const info = rec(server);
  const agent = rec(info.agent);
  const age = num(agent.last_sync_s_ago);
  const skew = num(agent.clock_skew_s);
  const docker = rec(rec(workloads).docker);
  if (info.id !== serverId) return 'incomplete';
  if (info.status === 'offline' || agent.connected === false) return 'offline';
  if (agent.connected !== true || age === null || age < 0 || skew === null || !Number.isFinite(started))
    return 'incomplete';
  if (age > 30 || now - (age + 1) * 1000 < started - skew * 1000) return 'stale';
  if (
    docker.error ||
    (Array.isArray(info.collectors) &&
      info.collectors.some((c) => rec(c).name === 'docker' && rec(c).ok === false))
  )
    return 'unavailable';
  return docker;
}
