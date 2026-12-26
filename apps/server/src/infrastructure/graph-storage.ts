import { posix } from 'node:path';
import type { HostGuest, InfrastructureNode } from '@whombat/core';
import { arr, obj, str, toHostBackupJob } from '../hosts/map';
import { machineThing } from '../things/causes';
import { configAddresses } from '../things/runs-on';
import { address, type Graph, label, opaque, type Status } from './graph-model';

type Raw = Record<string, unknown>;

const REMOTE = new Set([
  'nfs',
  'nfs4',
  'cifs',
  'smb',
  'smb3',
  'pbs',
  'cephfs',
  'ceph',
  'rbd',
  'iscsi',
  'glusterfs',
  'netfs',
]);

/** Only the server of an NFS or SMB mount. Never carry the rest of the source into the map. */
function mountHost(device: string) {
  const match = /^(?:\/\/)?(\[[\da-f:]+\]|[\w.-]+):?\//i.exec(device);
  return match?.[1]?.replace(/^\[|\]$/g, '') ?? null;
}

function up(flag: unknown): Status {
  return flag === true ? 'up' : flag === false ? 'down' : 'unknown';
}

export function storageId(serverId: string, key: string) {
  const safe = label(key, '') === key && !key.includes('/') ? key : opaque(key);
  return `storage:${serverId}/${encodeURIComponent(safe)}`;
}

/** Keep storage names local to their server. Several hosts may have a pool called "local". */
export class HostStorage {
  private readonly mounts = new Map<string, string>();
  private readonly pools = new Map<string, string>();
  private readonly networks = new Map<string, string>();
  private readonly id: string;
  private readonly live: boolean;

  constructor(
    private readonly graph: Graph,
    private readonly server: InfrastructureNode,
    detail: Raw,
  ) {
    this.id = server.serverId as string;
    this.live = server.status === 'up';
    for (const raw of graph.limited(arr(detail.storages), 500)) {
      const storage = obj(raw);
      const key = str(storage.id);
      if (!key) continue;
      const local = storage.shared === false && !REMOTE.has(str(storage.type) ?? '');
      this.store(key, key, up(storage.active), local);
    }
    for (const raw of graph.limited(arr(detail.volumes), 500)) this.volume(obj(raw));
    for (const platform of ['incus', 'libvirt', 'unraid']) {
      const data = obj(detail[platform]);
      for (const raw of graph.limited(arr(data.pools), 500)) {
        const pool = obj(raw);
        const name = str(pool.name);
        if (!name) continue;
        const id = this.store(
          `${platform}:${name}`,
          name,
          up(pool.active ?? (pool.status === 'Created' ? true : undefined)),
          !REMOTE.has(str(pool.driver ?? pool.type) ?? ''),
        );
        this.pools.set(`${platform}:${name}`, id);
        const mount = this.mountOf(str(pool.path));
        if (mount) graph.link(id, mount, 'stores_on', 'mount');
      }
      for (const raw of graph.limited(arr(data.networks), 200)) {
        const net = obj(raw);
        const name = str(net.name);
        if (name) this.network(platform, name, up(net.active));
      }
    }
    const unraid = obj(detail.unraid);
    if (unraid.array) {
      const state = obj(unraid.array).state;
      const id = this.store(
        'unraid:array',
        'Unraid',
        state === 'started' ? 'up' : state === 'stopped' ? 'down' : 'unknown',
        true,
      );
      this.pools.set('unraid:array', id);
    }
    for (const raw of graph.limited(arr(unraid.shares), 500)) {
      const share = obj(raw);
      const name = str(share.name);
      if (!name) continue;
      const id = this.store(`share:${opaque(name)}`, name, 'unknown', true);
      for (const where of [share.primary, share.secondary]) {
        const pool = this.pools.get(`unraid:${str(where) ?? ''}`);
        if (pool) graph.link(id, pool, 'stores_on', 'host');
      }
      this.mounts.set(`/mnt/user/${name}`, id);
    }
  }

  private store(key: string, name: string, status: Status, local: boolean) {
    const safe = label(name, this.server.name);
    const id = storageId(this.id, key);
    this.graph.add({
      id,
      kind: 'storage',
      serverId: this.id,
      name: safe,
      status: this.live ? status : 'unknown',
      observedAt: this.server.observedAt,
    });
    if (local) this.graph.link(id, this.server.id, 'runs_on', 'host');
    return id;
  }

  private volume(v: Raw) {
    const entity = str(v.entity);
    if (!entity) return;
    if (v.kind === 'storage') {
      this.store(entity.slice('storage:'.length), str(v.label) ?? entity, v.error ? 'unknown' : 'up', false);
      return;
    }
    if (v.kind === 'pool') {
      this.store(entity, str(v.label) ?? entity, v.health === 'ONLINE' ? 'up' : 'unknown', true);
      return;
    }
    if (v.kind !== 'fs') return;
    const mount = entity.slice('fs:'.length);
    const type = str(v.fs_type) ?? '';
    const remote = v.remote === true || REMOTE.has(type);
    const storage = /^\/mnt\/pve\/([^/]+)$/.exec(mount)?.[1];
    const pve = storage ? storageId(this.id, storage) : null;
    // The host can report one storage twice, as a Proxmox storage and as the filesystem it mounted.
    const leaf = /^\/(?:home|Users|run\/user)\//i.test(mount) ? type : posix.basename(mount);
    const id =
      pve && this.graph.nodes.has(pve)
        ? pve
        : this.store(
            `fs:${opaque(mount)}`,
            leaf || type || this.server.name,
            v.error ? 'unknown' : 'up',
            !remote,
          );
    this.mounts.set(mount, id);
    if (!remote || !this.live) return;
    const host = mountHost(str(v.device) ?? '');
    if (host) this.graph.remote.push({ from: id, host: address(host) ?? host.toLowerCase() });
    else this.graph.partial = true;
    // A mounted share belongs to this server. Only known users of the mount depend on it.
    if (mount === '/') this.graph.link(this.server.id, id, 'stores_on', 'mount');
    else if (!pve) this.graph.link(id, this.server.id, 'runs_on', 'mount');
  }

  /** Match a bind source against the deepest actual mount, never against a prefix such as /data2 for /data. */
  private mountOf(source: string | null) {
    if (!source?.startsWith('/') || source.startsWith('/dev/')) return;
    let path = posix.normalize(source).replace(/\/$/, '') || '/';
    for (;;) {
      const id = this.mounts.get(path);
      if (id || path === '/') return id;
      path = posix.dirname(path);
    }
  }

  private network(platform: string, name: string, status: Status = 'unknown') {
    const key = `${platform}:${name}`;
    const known = this.networks.get(key);
    if (known) return known;
    const id = `network:server:${this.id}/${opaque(key)}`;
    this.graph.add({
      id,
      kind: 'network',
      name: label(name, this.server.name),
      status: this.live ? status : 'unknown',
      observedAt: this.server.observedAt,
    });
    this.graph.link(id, this.server.id, 'runs_on', 'host');
    this.networks.set(key, id);
    return id;
  }

  attachments(detail: Raw) {
    if (!this.live) return;
    for (const item of this.graph.limited(arr(obj(detail.incus).volumes), 500)) {
      const v = obj(item);
      const name = str(v.name);
      const pool = this.pools.get(`incus:${str(v.pool) ?? ''}`);
      if (!name || !pool) continue;
      const id = this.store(
        `volume:${opaque(JSON.stringify([v.project, v.pool, name]))}`,
        name,
        'unknown',
        false,
      );
      this.graph.link(id, pool, 'stores_on', 'host');
      for (const guest of this.graph.limited(arr(v.used_by), 500)) {
        if (typeof guest === 'string')
          this.graph.link(machineThing(this.id, guest), id, 'stores_on', 'mount');
      }
    }
  }

  config(guest: HostGuest, raw: Raw) {
    if (!this.live) return;
    const from = machineThing(this.id, guest.id);
    const values = obj(raw.values);
    for (const entry of this.graph.limited(arr(raw.disks), 128)) {
      const disk = obj(entry);
      const key = str(disk.key);
      if (disk.unused || disk.media === 'cdrom' || (key && key in obj(raw.pending) && !(key in values)))
        continue;
      // libvirt's disk list uses the saved domain, which may not match the live one.
      if (
        guest.platform === 'libvirt' &&
        key &&
        (key in obj(raw.pending) || arr(raw.pending_delete).includes(key))
      ) {
        this.graph.partial = true;
        continue;
      }
      const storage = str(disk.storage);
      const pool =
        storage &&
        (guest.platform === 'pve'
          ? this.store(storage, storage, 'unknown', false)
          : this.pools.get(`${guest.platform}:${storage}`));
      const target = pool || this.mountOf(str(disk.volume));
      if (target) this.graph.link(from, target, 'stores_on', 'mount');
      else this.graph.partial = true;
    }
    const configured =
      guest.platform === 'pve' &&
      guest.state === 'running' &&
      !guest.addresses?.length &&
      raw.running !== false;
    for (const [k, v] of this.graph.limited(Object.entries(values), 512)) {
      if (typeof v !== 'string') continue;
      if (k === 'nameserver' && guest.platform === 'pve') {
        for (const s of v.split(/[\s,]+/)) {
          const ip = address(s);
          if (ip) this.graph.gateways.push({ from, ip, dns: true });
        }
      }
      if (!/^(?:net\d+|ipconfig\d+|device\..+)$/.test(k)) continue;
      if (v.length > 4096) {
        this.graph.partial = true;
        continue;
      }
      const fields = new URLSearchParams(v.replaceAll(',', '&'));
      if (k.startsWith('device.') && fields.get('type') !== 'nic') continue;
      if (fields.get('link_down') === '1' || fields.get('link') === 'down') continue;
      const nic = values[k.replace(/^ipconfig/, 'net')];
      if (k.startsWith('ipconfig') && typeof nic === 'string' && /(?:^|,)link_down=1(?:,|$)/.test(nic))
        continue;
      if (configured) for (const ip of configAddresses({ [k]: v })) this.graph.hosts.add(address(ip), from);
      const network = fields.get('network') ?? fields.get('bridge') ?? fields.get('parent');
      if (network) this.graph.link(from, this.network(guest.platform, network), 'uses_network', 'settings');
      for (const gw of ['gw', 'gw6']) {
        const ip = address(fields.get(gw) ?? '');
        if (ip) this.graph.gateways.push({ from, ip });
      }
    }
  }

  backupJobs(jobs: unknown[], guests: HostGuest[], node: string | null) {
    if (!this.live) return;
    for (const raw of this.graph.limited(jobs, 256)) {
      const j = obj(raw);
      if (j.enabled === false) continue;
      if (!str(j.storage) || (j.selection !== 'guests' && j.selection !== 'all') || j.enabled !== true) {
        this.graph.partial = true;
        continue;
      }
      const job = toHostBackupJob(j);
      const selected = new Set(job.guests);
      const excluded = new Set(job.exclude);
      for (const g of guests) {
        if (g.platform !== 'pve') continue;
        if (job.node && !(g.node ?? node)) this.graph.partial = true;
        if (job.node && job.node !== (g.node ?? node)) continue;
        if (excluded.has(g.id) || excluded.has(String(g.vmid))) continue;
        if (job.selection === 'guests' && !selected.has(g.id) && !selected.has(String(g.vmid))) continue;
        const to = this.store(job.storage, job.storage, 'unknown', false);
        this.graph.link(machineThing(this.id, g.id), to, 'backs_up_to', 'backup');
      }
    }
  }
}
