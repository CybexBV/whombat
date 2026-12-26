import { InfrastructureGraph, infrastructureImpact } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as places from '../backup-places/store';
import * as http from '../connections/http';
import * as store from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import * as devices from '../devices/store';
import type { HostsRequest } from '../hosts/client';
import { type HostsService, setHostsFor } from '../hosts/service';
import { useBoxBackup } from '../managed/box-backup';
import * as wayOut from '../managed/way-out';
import { machineThing } from '../things/causes';
import { rowOf } from '../things/kinds/media/testing';
import { fakeServices } from '../things/kinds/storage/test-helpers';
import * as placement from '../things/runs-on';
import * as activity from './activity';
import { infrastructureGraph } from './graph';
import { equipmentId } from './graph-model';

const at = '2026-10-25T18:00:00.000Z';
const old = '2026-10-24T18:00:00.000Z';
const card = (id: string) => ({ id, status: 'online', last_seen: at, agent_connected: true });
const detail = (id: string, address: string, manage = true) => ({
  server: { id, address, remote_control: { manage } },
});
const guest = (vmid: number) => ({
  server: 'one',
  server_online: true,
  id: `pve:${vmid}`,
  kind: 'vm',
  platform: 'pve',
  name: `Guest ${vmid}`,
  state: 'running',
  node: 'alpha',
  vmid,
});

function row(catalogId: string, host: string): CatalogConnectionRow {
  const url = `https://${host}`;
  return rowOf(catalogId, {
    id: catalogId,
    burrowId: 'home',
    access: 'read',
    transport: 'rest',
    signIn: 'token',
    baseUrl: url,
    fields: { url },
    glance: { status: 'ok', facts: [] },
    glanceAt: new Date(at),
  });
}

function world(
  rows: CatalogConnectionRow[],
  servers: unknown[],
  read: (path: string, req: HostsRequest) => unknown,
) {
  const services = fakeServices(new Date(at));
  const fleetRaw = vi.fn().mockResolvedValue({ servers });
  const call = vi.fn(async (req: HostsRequest) =>
    read(decodeURIComponent(req.path).slice('/api/v1'.length), req),
  );
  setHostsFor(services, {
    present: true,
    serves: async (id: string) => id === 'home',
    fleetRaw,
    call,
  } as unknown as HostsService);
  vi.spyOn(store, 'visibleConnections').mockResolvedValue(rows);
  const skills = vi.spyOn(devices, 'skillsOn').mockResolvedValue([]);
  const active = vi.spyOn(activity, 'activeUses').mockResolvedValue(undefined);
  return {
    services,
    fleetRaw,
    call,
    skills,
    active,
    read: (id = 'home') => infrastructureGraph(services, id),
  };
}

const users = (graph: InfrastructureGraph, id: string) =>
  infrastructureImpact(graph, [id]).affected.map((n) => n.id);
const answer = (data: unknown) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(data)) });

describe('infrastructureGraph', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('links a service through a nested server and guest to its host, mount, network and scheduled backup', async () => {
    const w = world(
      [row('plex', '10.100.0.10'), row('synology', '10.100.0.20'), row('opnsense', '10.100.0.1')],
      [card('one'), card('nested')],
      (path, req) => {
        if (path === '/guests')
          return req.query?.cursor
            ? { guests: [guest(102)], total: 2 }
            : { guests: [guest(101)], total: 2, next_cursor: 'more' };
        if (path === '/servers/one')
          return {
            ...detail('one', '10.100.0.2'),
            storages: [
              { id: 'movies', type: 'nfs', shared: true, active: true },
              { id: 'copies', type: 'pbs', shared: true, active: true },
            ],
            volumes: [
              {
                kind: 'fs',
                entity: 'fs:/mnt/pve/movies',
                fs_type: 'nfs4',
                device: '10.100.0.20:/private/path',
              },
            ],
          };
        if (path === '/servers/nested') return detail('nested', '10.100.0.10');
        if (path === '/servers/one/guests/pve:101/config')
          return {
            values: {
              ipconfig0: 'ip=10.100.0.10/24,gw=10.100.0.1',
              net0: 'virtio,bridge=vmbr0',
              password: 'private-value',
            },
            disks: [
              { key: 'scsi0', storage: 'movies' },
              { key: 'unused0', storage: 'discard', unused: true },
            ],
          };
        if (path === '/servers/one/guests/pve:102/config') return { values: {} };
        if (path === '/servers/one/backup-jobs')
          return {
            items: [
              { enabled: true, selection: 'all', exclude: ['pve:102'], storage: 'copies' },
              { enabled: false, selection: 'all', storage: 'disabled' },
              {
                enabled: true,
                selection: 'guests',
                guests: ['pve:102'],
                node: 'other',
                storage: 'elsewhere',
              },
            ],
          };
        throw new Error(path);
      },
    );
    const graph = await w.read();
    const vm = machineThing('one', 'pve:101');
    expect(InfrastructureGraph.parse(graph)).toEqual(graph);
    expect(graph.partial).toBe(false);
    expect(users(graph, 'server:one')).toEqual(
      expect.arrayContaining([vm, 'server:nested', 'connection:plex']),
    );
    expect(users(graph, 'connection:synology')).toEqual([
      'storage:one/movies',
      vm,
      'server:nested',
      'connection:plex',
    ]);
    expect(users(graph, 'connection:opnsense')).toContain('connection:plex');
    expect(graph.edges.filter((e) => e.kind === 'backs_up_to')).toEqual([
      { from: vm, to: 'storage:one/copies', kind: 'backs_up_to', evidence: 'backup' },
    ]);
    expect(users(graph, 'storage:one/copies')).toEqual([]);
    expect(JSON.stringify(graph)).not.toMatch(/10\.100|private|discard|disabled|elsewhere/);
    expect(
      w.call.mock.calls.every(
        ([req]) => (req.method ?? 'GET') === 'GET' && req.timeoutMs && req.timeoutMs <= 1200,
      ),
    ).toBe(true);
    expect(w.call).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/api/v1/servers/one',
        actor: expect.objectContaining({ role: 'operator' }),
      }),
    );
    expect(w.active).toHaveBeenCalledWith(
      w.services,
      'home',
      { nodes: graph.nodes.filter((n) => n.thingId || n.guestId), partial: false },
      new Map([
        ['one', true],
        ['nested', true],
      ]),
    );
  });

  it('respects manual placement and opt-out, suppressing ambiguous automatic guesses and retained glance data', async () => {
    const ip = '10.100.0.10';
    const automatic = row('plex', ip);
    const chosen = row('jellyfin', ip);
    const none = row('synology', ip);
    chosen.runsOn = { mode: 'chosen', serverId: 'two', guestId: null };
    none.runsOn = { mode: 'none' };
    Object.assign(automatic.glance ?? {}, {
      machine: { serverId: 'one', guestId: null },
      outcome: 'offline',
    });
    const w = world([automatic, chosen, none], [card('one'), card('two')], (path) =>
      path === '/guests' ? { guests: [] } : detail(path.split('/').at(-1) ?? '', ip),
    );
    const graph = await w.read();
    expect(graph.edges).toEqual([
      { from: 'connection:jellyfin', to: 'server:two', kind: 'runs_on', evidence: 'settings' },
    ]);
    expect(graph.nodes.find((n) => n.catalogId === 'plex')?.status).toBe('down');
    expect(graph.partial).toBe(true);
  });

  it('preserves partial inventory without treating old readings or failed host checks as live', async () => {
    const stale = row('plex', '10.100.0.2');
    stale.glanceAt = new Date(old);
    const w = world([stale], [{ ...card('one'), last_seen: old }, card('two')], (path) => {
      if (path === '/servers/one')
        return { ...detail('one', '10.100.0.2'), guests: { vm: { guests: [guest(101)] } } };
      if (path === '/servers/two')
        return {
          ...detail('two', '10.100.0.3', false),
          workloads: {
            docker: {
              guests: [
                {
                  id: 'docker:media',
                  kind: 'container',
                  platform: 'docker',
                  name: 'Media',
                  state: 'running',
                },
              ],
            },
          },
        };
      throw new Error('unavailable');
    });
    const graph = await w.read();
    expect(graph.partial).toBe(true);
    expect(
      graph.nodes
        .filter((n) => n.status === 'unknown')
        .map((n) => n.id)
        .sort(),
    ).toEqual(['connection:plex', 'server:one', machineThing('one', 'pve:101')]);
    expect(users(graph, 'server:one')).toEqual([]);
    expect(users(graph, 'server:two')).toEqual([machineThing('two', 'docker:media')]);
    expect(w.call).toHaveBeenCalledTimes(3);
  });

  it('keeps only infrastructure links on a switch and its gateway, without exposing other clients or equipment identifiers', async () => {
    const w = world([row('unifi_network', '10.100.0.1'), row('plex', '10.100.0.4')], [card('one')], (path) =>
      path === '/guests' ? { guests: [] } : detail('one', '10.100.0.4'),
    );
    w.skills.mockResolvedValue([
      {
        connectionId: 'lamp',
        burrowId: 'home',
        status: 'on',
        name: 'Lamp',
        host: '10.100.0.5',
        lastReadAt: new Date(at),
      } as devices.DeviceSkillRow,
    ]);
    const fetch = vi.spyOn(http, 'signedConnectionFetch').mockImplementation(async (_svc, _row, req) => {
      if (req.url.includes('/devices?'))
        return answer({
          data: [
            {
              id: 'hardware-gw',
              state: 'ONLINE',
              features: ['gateway'],
              ipAddress: '10.100.0.1',
              name: 'Router',
            },
            {
              id: 'hardware-switch',
              state: 'ONLINE',
              ipAddress: '10.100.0.2',
              name: 'Switch',
              uplinkDeviceId: 'hardware-gw',
            },
          ],
        });
      if (req.url.includes('/clients?'))
        return answer({
          data: ['10.100.0.4', '10.100.0.5', '10.100.0.6'].map((ipAddress) => ({
            ipAddress,
            type: 'WIRED',
            name: 'private-name',
            uplinkDeviceId: 'hardware-switch',
          })),
        });
      return answer({ data: [{ id: 'first' }] });
    });
    const graph = await w.read();
    expect(graph.partial).toBe(false);
    const router = equipmentId('unifi_network', 'hardware-gw');
    expect(users(graph, router)).toEqual(
      expect.arrayContaining([
        equipmentId('unifi_network', 'hardware-switch'),
        'server:one',
        'connection:plex',
        'device:lamp',
        'connection:unifi_network',
      ]),
    );
    expect(users(graph, 'connection:unifi_network')).toEqual([]);
    expect(graph.nodes).toHaveLength(6);
    expect(JSON.stringify(graph)).not.toMatch(/10\.100|hardware-|private-name/);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(
      fetch.mock.calls.every(([, , req]) => req.method === 'GET' && !req.url.includes('10.100.0.4')),
    ).toBe(true);
  });

  it('keeps current observations when a collector is stale and management is disabled', async () => {
    const w = world([row('plex', '10.100.0.4'), row('jellyfin', '10.100.0.5')], [card('one')], (path) => {
      if (path === '/guests')
        return {
          guests: [
            guest(101),
            {
              id: 'docker:stale',
              server: 'one',
              platform: 'docker',
              kind: 'container',
              state: 'running',
              addresses: ['10.100.0.4'],
            },
          ],
        };
      const { server } = detail('one', '10.100.0.5', false);
      return {
        server: {
          ...server,
          collectors: [
            { name: 'docker', ok: false },
            { name: 'net', ok: false },
            { name: 'disks', ok: false },
          ],
        },
        network: [{ addresses: ['10.100.0.4/24'] }],
        volumes: [{ kind: 'fs', entity: 'fs:/old' }],
      };
    });
    const graph = await w.read();
    expect(graph.partial).toBe(true);
    expect(w.call).toHaveBeenCalledTimes(2);
    expect(graph.nodes.some((n) => n.kind === 'storage')).toBe(false);
    expect(graph.nodes.find((n) => n.guestId === 'docker:stale')?.status).toBe('unknown');
    expect(users(graph, 'server:one')).toEqual([machineThing('one', 'pve:101'), 'connection:jellyfin']);
  });

  it('attaches an Incus volume and the most specific bind mount only to the actual users', async () => {
    const w = world([row('truenas', '10.100.0.8')], [card('one')], (path) => {
      if (path === '/guests')
        return {
          guests: ['data', 'database'].map((name) => ({
            id: `incus:${name}`,
            server: 'one',
            name,
            kind: 'container',
            platform: 'incus',
            state: 'running',
          })),
        };
      if (path === '/servers/one')
        return {
          ...detail('one', '10.100.0.3'),
          volumes: [
            { kind: 'fs', entity: 'fs:/', fs_type: 'ext4' },
            { kind: 'fs', entity: 'fs:/mnt/data', fs_type: 'cifs', device: '//10.100.0.8/secret' },
          ],
          incus: {
            pools: [{ name: 'pool1', driver: 'zfs', status: 'Created' }],
            volumes: [{ name: 'volume1', pool: 'pool1', used_by: ['incus:data'] }],
          },
        };
      return {
        values: { 'device.eth0': 'type=nic,network=example' },
        disks: [
          { key: 'bind', volume: path.includes('database') ? '/mnt/database/files' : '/mnt/data/files' },
        ],
      };
    });
    const graph = await w.read();
    const data = machineThing('one', 'incus:data');
    expect(graph.partial).toBe(false);
    expect(users(graph, 'connection:truenas')).toContain(data);
    expect(users(graph, 'connection:truenas')).not.toContain(machineThing('one', 'incus:database'));
    expect(users(graph, 'storage:one/incus%3Apool1')).toContain(data);
    expect(JSON.stringify(graph)).not.toMatch(/secret|mnt|files/);
  });

  it('links a configured PBS target through the Proxmox storage and refuses conflicting mount evidence', async () => {
    const w = world(
      [row('proxmox', '10.100.0.2'), row('proxmox_backup', '10.100.0.9'), row('synology', '10.100.0.20')],
      [card('one')],
      (path) => {
        if (path === '/guests') return { guests: [guest(101)] };
        if (path === '/servers/one')
          return {
            ...detail('one', '10.100.0.2'),
            storages: [
              { id: 'archive', type: 'pbs', shared: true, active: true },
              { id: 'media', type: 'nfs', shared: true, active: true },
            ],
            volumes: [
              { kind: 'fs', entity: 'fs:/mnt/pve/media', fs_type: 'nfs4', device: '10.100.0.20:/secret' },
            ],
          };
        if (path.endsWith('/backup-jobs'))
          return { items: [{ enabled: true, selection: 'guests', guests: ['pve:101'], storage: 'archive' }] };
        return { values: {}, disks: [{ storage: 'media' }] };
      },
    );
    const fetch = vi.spyOn(http, 'signedConnectionFetch').mockResolvedValue(
      answer({
        data: [
          { type: 'pbs', storage: 'archive', server: '10.100.0.9', disable: '0' },
          { type: 'nfs', storage: 'media', server: '10.100.0.9' },
        ],
      }),
    );
    const graph = await w.read();
    expect(fetch.mock.calls[0]?.[2]).toMatchObject({
      method: 'GET',
      url: 'https://10.100.0.2/api2/json/storage',
    });
    expect(graph.partial).toBe(true);
    expect(users(graph, 'connection:proxmox_backup')).toEqual(['storage:one/archive']);
    expect(users(graph, 'connection:synology')).toEqual([]);
  });

  it('joins live box backup activity by repository identity and keeps it separate from service outages', async () => {
    const w = world([row('synology', '10.100.0.20'), row('opnsense', '10.100.0.1')], [], () => ({
      guests: [],
    }));
    vi.spyOn(wayOut, 'systemProbes').mockReturnValue({
      ...wayOut.systemProbes(),
      gateway: async () => '10.100.0.1',
    });
    vi.spyOn(places, 'loadPlaceRows').mockResolvedValue([
      { id: 'connection:synology', repositoryId: 'private-id' } as places.BackupPlaceRow,
    ]);
    const call = vi.fn().mockResolvedValue({
      status: 200,
      body: {
        kind: 'whombat.backup-status/1',
        state: 'pending',
        protected: false,
        destination: {
          kind: 'rest',
          configured: true,
          repositoryId: 'private-id',
          display: 'private-display',
        },
        lastSuccess: null,
        lastFailure: null,
        lastAttemptOk: null,
        coverage: [],
        recoverability: { lastDrill: null },
        kitGeneration: 1,
        running: { id: 'private-job', op: 'checkpoint', stage: 'upload', since: at },
        updatedAt: at,
      },
    });
    useBoxBackup(w.services, { port: { call }, status: () => null });
    const graph = await w.read();
    expect(call).toHaveBeenCalledWith(
      'GET',
      '/v1/status',
      undefined,
      expect.objectContaining({ deadlineMs: expect.any(Number) }),
    );
    expect(graph.partial).toBe(false);
    expect(users(graph, 'connection:opnsense')).toEqual(['whombat']);
    const { affected, active } = infrastructureImpact(graph, ['connection:synology']);
    expect(affected).toEqual([]);
    expect(active).toMatchObject([{ id: 'whombat', activities: [{ kind: 'backup', count: 1, at }] }]);
    expect(JSON.stringify(graph)).not.toContain('private');
  });

  it('follows an exact proxy route only when the service uses its address, without fetching the backend', async () => {
    const w = world(
      [
        row('nginx_proxy_manager', '10.100.0.2:81'),
        row('plex', 'video.example.com'),
        row('jellyfin', 'local.example.com'),
      ],
      [card('one'), card('proxy')],
      (path) => {
        if (path === '/guests') return { guests: [] };
        if (path === '/servers/proxy') return detail('proxy', '10.100.0.2');
        return detail('one', '10.100.0.8');
      },
    );
    vi.spyOn(placement, 'connectionAddresses').mockImplementation(async (_svc, entry) => [
      entry.catalogId === 'plex' ? '10.100.0.2' : '10.100.0.12',
    ]);
    const fetch = vi.spyOn(http, 'signedConnectionFetch').mockResolvedValue(
      answer([
        { enabled: 1, domain_names: ['video.example.com', 'local.example.com'], forward_host: '10.100.0.8' },
        { enabled: false, domain_names: ['video.example.com'], forward_host: '10.100.0.23' },
      ]),
    );
    const graph = await w.read();
    expect(users(graph, 'server:one')).toEqual(['connection:plex']);
    expect(users(graph, 'connection:nginx_proxy_manager')).toEqual(['connection:plex']);
    expect(graph.edges.some((e) => e.from === 'connection:jellyfin')).toBe(false);
    expect(graph.partial).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[2].url).toBe('https://10.100.0.2:81/api/nginx/proxy-hosts');
  });

  it('limits configuration reads fairly without dropping guests from a large inventory', async () => {
    const guests = [
      ...Array.from({ length: 100 }, (_, idx) => guest(101 + idx)),
      { ...guest(202), server: 'two' },
    ];
    const w = world([], [card('one'), card('two')], (path) => {
      if (path === '/guests') return { guests };
      if (path.endsWith('/config')) return { values: {} };
      if (path.endsWith('/backup-jobs')) return { items: [] };
      return path.endsWith('one') ? detail('one', '10.100.0.4') : detail('two', '10.100.0.5');
    });
    const graph = await w.read();
    const configs = w.call.mock.calls.filter(([req]) => req.path.endsWith('/config'));
    expect(configs).toHaveLength(80);
    expect(configs.some(([req]) => req.path.startsWith('/api/v1/servers/two/'))).toBe(true);
    expect(graph.nodes.filter((n) => n.kind === 'vm')).toHaveLength(101);
    expect(graph.partial).toBe(true);
  });

  it('shares only work in progress, bounds a failed host read and isolates other burrows', async () => {
    vi.useFakeTimers();
    const w = world([row('plex', '10.100.0.4')], [card('one')], () => ({ guests: [] }));
    let finish!: (value: unknown) => void;
    w.fleetRaw.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const pending = w.read();
    expect(w.read()).toBe(pending);
    const other = await w.read('other');
    expect(other.nodes).toEqual([]);
    expect(w.fleetRaw).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2400);
    const graph = await pending;
    finish({ servers: [card('late')] });
    await vi.advanceTimersByTimeAsync(1);
    expect(graph.partial).toBe(true);
    expect(graph.nodes.map((n) => n.id)).toEqual(['connection:plex']);
    expect((await w.read()).nodes.map((n) => n.id)).toContain('server:one');
    expect(w.fleetRaw).toHaveBeenCalledTimes(2);
  });
});
