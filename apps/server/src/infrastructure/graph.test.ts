import { InfrastructureGraph, infrastructureGaps, infrastructureImpact } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as places from '../backup-places/store';
import * as http from '../connections/http';
import * as store from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import * as devices from '../devices/store';
import { HostsError, type HostsRequest } from '../hosts/client';
import { type HostsService, setHostsFor } from '../hosts/service';
import { useBoxBackup } from '../managed/box-backup';
import * as wayOut from '../managed/way-out';
import { machineThing } from '../things/causes';
import { rowOf } from '../things/kinds/media/testing';
import { fakeServices } from '../things/kinds/storage/test-helpers';
import * as placement from '../things/runs-on';
import * as activity from './activity';
import { infrastructureGraph, infrastructureTopology } from './graph';
import { equipmentId } from './graph-model';

const at = '2026-10-25T18:00:00.000Z';
const old = '2026-10-24T18:00:00.000Z';
const card = (id: string) => ({ id, status: 'online', last_seen: at, agent_connected: true });
const detail = (id: string, address: string, manage = true) => ({
  server: {
    id,
    address,
    remote_control: { manage },
    collectors: [
      { name: 'pve', ok: true },
      { name: 'incus', ok: true },
    ],
  },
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

function unifiPage(url: string, clients: string[]) {
  if (url.includes('/devices?'))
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
  if (url.includes('/clients?'))
    return answer({
      data: clients.map((ipAddress) => ({
        ipAddress,
        type: 'WIRED',
        name: 'private-name',
        uplinkDeviceId: 'hardware-switch',
      })),
    });
  return answer({ data: [{ id: 'first' }] });
}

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
    expect(graph.gaps).toEqual([]);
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
      { nodes: graph.nodes.filter((n) => n.thingId || n.guestId), partial: false, gaps: [] },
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
    expect(graph.gaps).toHaveLength(4);
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        { area: 'connection', reason: 'offline', nodeId: 'connection:plex' },
        ...['connection:plex', 'server:one', 'server:two'].map((nodeId) => ({
          area: 'placement',
          reason: 'ambiguous',
          nodeId,
        })),
      ]),
    );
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
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        { area: 'guest', reason: 'unavailable' },
        { area: 'connection', reason: 'stale', nodeId: 'connection:plex', lastAt: old },
        { area: 'host', reason: 'stale', nodeId: 'server:one', lastAt: old },
        { area: 'guest', reason: 'stale', nodeId: machineThing('one', 'pve:101'), lastAt: old },
      ]),
    );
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

  it.each(['fails', 'names a different host', 'lacks a platform report'])(
    'marks a retained container unknown when server detail %s despite a fresh heartbeat',
    async (result) => {
      const w = world([row('plex', '10.100.0.4'), row('jellyfin', '10.100.0.5')], [card('one')], (path) => {
        if (path === '/guests')
          return {
            guests: [
              {
                id: 'docker:media',
                server: 'one',
                server_online: true,
                platform: 'docker',
                kind: 'container',
                state: 'running',
                addresses: ['10.100.0.4'],
                web_ui: 'https://10.100.0.5',
              },
            ],
          };
        if (result === 'fails') throw new Error('unavailable');
        if (result === 'names a different host')
          return { server: { id: 'two', collectors: [{ name: 'docker', ok: true }] } };
        return detail('one', '10.100.0.2');
      });
      const graph = await w.read();
      const id = machineThing('one', 'docker:media');
      expect(graph.nodes.find((n) => n.id === 'server:one')?.status).toBe('up');
      const container = graph.nodes.find((n) => n.id === id);
      expect(container?.status).toBe('unknown');
      expect(container?.observedAt).toBeUndefined();
      expect(infrastructureGaps(graph, [id])).toEqual([{ area: 'guest', reason: 'unavailable', nodeId: id }]);
      expect(graph.edges).toEqual([]);
    },
  );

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
    const fetch = vi
      .spyOn(http, 'signedConnectionFetch')
      .mockImplementation(async (_svc, _row, req) =>
        unifiPage(req.url, ['10.100.0.4', '10.100.0.5', '10.100.0.6']),
      );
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

  it('traces uplinks beyond the first eight devices and keeps the client list when details hit their limit', async () => {
    const w = world([row('unifi_network', '10.100.0.1')], [card('one')], (path) =>
      path === '/guests' ? { guests: [] } : detail('one', '10.100.0.4'),
    );
    const clients = new Set<string>();
    const details: string[] = [];
    const fetch = vi.spyOn(http, 'signedConnectionFetch').mockImplementation(async (_svc, _row, req) => {
      const path = new URL(req.url).pathname;
      if (path === '/v1/sites') return answer({ data: [{ id: 'one' }, { id: 'two' }] });
      const site = path.split('/')[3];
      if (path.endsWith('/devices'))
        return answer({
          data: [
            { id: `gw-${site}`, features: ['gateway'], state: 'ONLINE' },
            ...Array.from({ length: 32 }, (_, i) => ({
              id: `sw-${site}-${i}`,
              state: 'ONLINE',
              features: [i < 2 ? 'accessPoint' : 'switching'],
            })),
          ],
        });
      if (path.endsWith('/clients')) {
        clients.add(site ?? '');
        return answer({
          data:
            site === 'two' ? [{ type: 'WIRED', ipAddress: '10.100.0.4', uplinkDeviceId: 'sw-two-31' }] : [],
        });
      }
      const id = path.split('/').at(-1) ?? '';
      details.push(id);
      return answer({ id, uplink: { deviceId: `gw-${site}` } });
    });
    const map = await w.read();
    expect(users(map, equipmentId('unifi_network', 'gw-two'))).toContain('server:one');
    expect(clients).toEqual(new Set(['one', 'two']));
    expect(details).toHaveLength(60);
    expect(details).not.toContain('sw-one-0');
    expect(fetch).toHaveBeenCalledTimes(65);
    expect(map.gaps).toHaveLength(4);
    expect(
      map.gaps?.every(({ area, reason, nodeId }) => area === 'network' && reason === 'limit' && nodeId),
    ).toBe(true);
    expect(infrastructureGaps(map, ['server:one'])).toEqual([]);
  });

  it('warns the switch and competing servers but recognises a container sharing its own host’s address', async () => {
    const shared = '10.100.0.4';
    const host = '10.100.0.5';
    const network = [{ addresses: ['10.100.0.9'] }]; // Shared too, but the switch never saw this one.
    const w = world(
      [row('unifi_network', '10.100.0.1')],
      [card('one'), card('two'), card('three')],
      (path) => {
        if (path === '/guests')
          return {
            guests: [
              {
                id: 'docker:media',
                server: 'three',
                platform: 'docker',
                kind: 'container',
                state: 'running',
                addresses: [host],
              },
            ],
          };
        if (path === '/servers/three') {
          const { server } = detail('three', host);
          return { server: { ...server, collectors: [{ name: 'docker', ok: true }] }, network };
        }
        return { ...detail(path.split('/').at(-1) ?? '', shared), network };
      },
    );
    vi.spyOn(http, 'signedConnectionFetch').mockImplementation(async (_svc, _row, req) =>
      unifiPage(req.url, [shared, host]),
    );
    const graph = await w.read();
    const target = equipmentId('unifi_network', 'hardware-switch');
    expect(graph.partial).toBe(true);
    expect(graph.gaps).toHaveLength(3);
    expect(graph.gaps).toEqual(
      expect.arrayContaining(
        [target, 'server:one', 'server:two'].map((nodeId) => ({
          area: 'network',
          reason: 'ambiguous',
          nodeId,
        })),
      ),
    );
    expect(graph.edges.filter((e) => e.to === target).map((e) => e.from)).toEqual(['server:three']);
    expect(users(graph, target)).toEqual(['server:three', machineThing('three', 'docker:media')]);
    expect(infrastructureGaps(graph, ['server:three'])).toEqual([]);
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
            ...server.collectors,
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
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        { area: 'network', reason: 'unavailable', nodeId: 'server:one' },
        { area: 'storage', reason: 'unavailable', nodeId: 'server:one' },
        { area: 'guest', reason: 'unavailable', nodeId: machineThing('one', 'docker:stale') },
        { area: 'guest', reason: 'permission', nodeId: machineThing('one', 'pve:101') },
        { area: 'backup', reason: 'permission', nodeId: 'server:one' },
      ]),
    );
    expect(graph.gaps?.every((g) => !!g.nodeId)).toBe(true);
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
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        ...['storage:one/media', 'connection:proxmox_backup', 'connection:synology'].map((nodeId) => ({
          area: 'storage',
          reason: 'ambiguous',
          nodeId,
        })),
      ]),
    );
  });

  it('joins live box backup activity by repository identity and keeps it separate from service outages', async () => {
    const w = world([row('synology', '10.100.0.20'), row('opnsense', '10.100.0.1')], [], () => ({
      guests: [],
    }));
    vi.spyOn(wayOut, 'systemProbes').mockReturnValue({
      ...wayOut.systemProbes(),
      gateway: async () => '10.100.0.1',
    });
    const saved = vi
      .spyOn(places, 'loadPlaceRows')
      .mockResolvedValue([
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

    saved.mockResolvedValue([
      { id: 'connection:synology', repositoryId: 'private-id' } as places.BackupPlaceRow,
      { id: 'found:10.100.0.24', repositoryId: 'private-id' } as places.BackupPlaceRow,
    ]);
    const uncertain = await w.read();
    expect(uncertain.edges.some((e) => e.kind === 'backs_up_to')).toBe(false);
    expect(uncertain.gaps).toEqual([
      { area: 'backup', reason: 'ambiguous', nodeId: 'whombat' },
      { area: 'backup', reason: 'ambiguous', nodeId: 'connection:synology' },
    ]);
    expect(JSON.stringify(uncertain)).not.toMatch(/10\.100|private/);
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
    expect(graph.gaps).toEqual(
      guests.slice(79, 100).map((g) => ({
        area: 'guest',
        reason: 'limit',
        nodeId: machineThing('one', g.id),
      })),
    );
  });

  it('collects independent failures without repeating reasons, disclosing errors or guessing permissions', async () => {
    const w = world(
      [row('proxmox', '10.100.0.2'), row('plex', '10.100.0.3')],
      [card('one'), card('two')],
      (path) => {
        if (path === '/guests') return { guests: [guest(101), guest(102), guest(103)] };
        if (path === '/servers/one') return detail('one', '10.100.0.2');
        if (path === '/servers/two') return detail('two', '10.100.0.3');
        if (path.endsWith('/backup-jobs')) throw new HostsError(501, 'unsupported', 'private');
        if (path.endsWith('101/config')) throw new HostsError(403, 'not_allowed', 'private');
        if (path.endsWith('102/config'))
          return { values: {}, disks: [{ volume: '/private/a' }, { volume: '/private/b' }] };
        return { values: [] };
      },
    );
    vi.spyOn(http, 'signedConnectionFetch').mockResolvedValue({ ...answer('private'), status: 401 });
    const graph = await w.read();
    expect(graph.partial).toBe(true);
    expect(graph.gaps).toHaveLength(5);
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        { area: 'storage', reason: 'permission', nodeId: 'connection:proxmox' },
        { area: 'backup', reason: 'unsupported', nodeId: 'server:one' },
        { area: 'guest', reason: 'permission', nodeId: machineThing('one', 'pve:101') },
        { area: 'storage', reason: 'unlinked', nodeId: machineThing('one', 'pve:102') },
        { area: 'guest', reason: 'incomplete', nodeId: machineThing('one', 'pve:103') },
      ]),
    );
    expect(JSON.stringify(graph)).not.toMatch(/10\.100|private/);
    expect(users(graph, 'server:two')).toEqual(['connection:plex']);
    expect(infrastructureGaps(graph, ['server:two'])).toEqual([]);
    expect(infrastructureGaps(graph, ['server:one'])).toHaveLength(5);
  });

  it('does not warn about unrelated collectors, an opted out placement or a stopped guest', async () => {
    const service = row('plex', 'video.example.com');
    service.runsOn = { mode: 'none' };
    const w = world([service], [card('one')], (path) => {
      if (path === '/guests') return { guests: [{ ...guest(101), state: 'stopped' }] };
      if (path.endsWith('/backup-jobs')) return { items: [{ enabled: false }] };
      if (path.endsWith('/config'))
        return { values: { net0: 'link_down=1,bridge=disabled' }, disks: [{ unused: true }] };
      return {
        server: {
          ...detail('one', '10.100.0.2').server,
          collectors: [
            { name: 'pve', ok: true },
            { name: 'sensors', ok: false },
            { name: 'image_updates', ok: false },
          ],
        },
      };
    });
    const lookup = vi.spyOn(placement, 'connectionAddresses');
    const graph = await w.read();
    expect(graph).toMatchObject({ partial: false, gaps: [] });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('records a stale device, a missing reading and a missing chosen guest on the right items', async () => {
    const missing = row('plex', '10.100.0.9');
    missing.glanceAt = null;
    missing.glance = null;
    const chosen = row('jellyfin', '10.100.0.3');
    chosen.runsOn = { mode: 'chosen', serverId: 'one', guestId: 'pve:404' };
    const w = world([missing, chosen], [card('one')], (path) =>
      path === '/guests' ? { guests: [] } : detail('one', '10.100.0.3'),
    );
    w.skills.mockResolvedValue([
      {
        connectionId: 'lamp',
        burrowId: 'home',
        status: 'on',
        name: 'Lamp',
        host: '10.100.0.5',
        lastReadAt: new Date(old),
      } as devices.DeviceSkillRow,
      {
        connectionId: 'sensor',
        burrowId: 'home',
        status: 'on',
        name: 'Sensor',
        host: '10.100.0.6',
        lastReadAt: new Date(old),
        lastReadError: 'private',
        updatedAt: new Date(at),
      } as devices.DeviceSkillRow,
    ]);
    const graph = await w.read();
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        { area: 'device', reason: 'stale', nodeId: 'device:lamp', lastAt: old },
        { area: 'device', reason: 'unavailable', nodeId: 'device:sensor', lastAt: old },
        { area: 'connection', reason: 'unavailable', nodeId: 'connection:plex' },
        { area: 'placement', reason: 'unlinked', nodeId: 'connection:jellyfin' },
        { area: 'placement', reason: 'unlinked', nodeId: 'server:one' },
      ]),
    );
    expect(graph.gaps?.every((g) => !!g.nodeId)).toBe(true);
    expect(graph.nodes.find((n) => n.id === 'device:sensor')?.observedAt).toBe(at);
    expect(JSON.stringify(graph)).not.toContain('private');
    expect(graph.edges).toEqual([]);
  });

  it('keeps network gaps on the affected equipment and controller when the client list is denied', async () => {
    const w = world([row('unifi_network', '10.100.0.1')], [card('one')], (path) =>
      path === '/guests' ? { guests: [] } : detail('one', '10.100.0.7'),
    );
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
          ],
        });
      if (req.url.includes('/clients?')) return { ...answer('private'), status: 403 };
      return answer({ data: [{ id: 'example' }] });
    });
    const graph = await w.read();
    expect(graph.gaps).toEqual([
      { area: 'network', reason: 'permission', nodeId: 'connection:unifi_network' },
      { area: 'network', reason: 'incomplete', nodeId: equipmentId('unifi_network', 'hardware-gw') },
    ]);
    expect(JSON.stringify(graph)).not.toMatch(/hardware-|private/);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('reserves live checks for live maps and merges their gaps once', async () => {
    const w = world([row('plex', '10.100.0.4')], [card('one')], (path) =>
      path === '/guests' ? { guests: [] } : detail('one', '10.100.0.4'),
    );
    const gap = { area: 'activity', reason: 'timeout', nodeId: 'connection:plex' } as const;
    w.active.mockImplementationOnce(async (_services, _burrow, graph) => {
      graph.partial = true;
      graph.gaps?.push(gap, gap);
    });
    const topology = await infrastructureTopology(w.services, 'home');
    expect(users(topology, 'server:one')).toEqual(['connection:plex']);
    expect(topology).toMatchObject({ partial: false, gaps: [] });
    expect(w.active).not.toHaveBeenCalled();
    const graph = await w.read();
    expect(w.active).toHaveBeenCalledTimes(1);
    expect(graph).toMatchObject({ partial: true, gaps: [gap] });
    expect(graph.edges).toEqual(topology.edges);
    expect(await w.read()).toMatchObject({ partial: false, gaps: [] });
  });

  it('reads guest configuration and backups while a slow controller consumes the inventory deadline', async () => {
    vi.useFakeTimers();
    const w = world(
      [row('unifi_network', '10.100.0.1'), row('plex', '10.100.0.4')],
      [card('one')],
      (path) => {
        if (path === '/guests') return { guests: [guest(101)] };
        if (path === '/servers/one') return detail('one', '10.100.0.2');
        if (path.endsWith('/backup-jobs'))
          return { items: [{ enabled: true, selection: 'all', storage: 'copies' }] };
        if (path.endsWith('/config')) return { values: { ipconfig0: 'ip=10.100.0.4/24' } };
        throw new Error(path);
      },
    );
    vi.spyOn(http, 'signedConnectionFetch').mockImplementation(async (_svc, _row, req) => {
      await new Promise((resolve) => setTimeout(resolve, 820));
      return unifiPage(req.url, []);
    });
    const id = machineThing('one', 'pve:101');
    w.active.mockImplementationOnce(async (_services, _burrow, graph) => {
      graph.nodes.find((n) => n.id === id)?.activities.push({ kind: 'task', count: 1, at });
    });
    const pending = w.read();
    await vi.advanceTimersByTimeAsync(2500);
    const graph = await pending;
    expect(graph.gaps?.some((gap) => gap.reason === 'timeout' && gap.area === 'network')).toBe(true);
    expect(infrastructureGaps(graph, ['server:one'])).toEqual([]);
    expect(users(graph, id)).toEqual(['connection:plex']);
    expect(graph.edges).toContainEqual({
      from: id,
      to: 'storage:one/copies',
      kind: 'backs_up_to',
      evidence: 'backup',
    });
    expect(w.active).toHaveBeenCalledTimes(1);
    expect(graph.nodes.find((n) => n.id === id)?.activities).toEqual([{ kind: 'task', count: 1, at }]);
  });

  it('starts live checks during a pending guest read and waits for its address before matching links', async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    const config = new Promise((resolve) => {
      finish = resolve;
    });
    const w = world([row('plex', '10.100.0.4')], [card('one')], (path) => {
      if (path === '/guests') return { guests: [guest(101)] };
      if (path.endsWith('/backup-jobs')) return { items: [] };
      if (path.endsWith('/config')) return config;
      return detail('one', '10.100.0.2');
    });
    const pending = w.read();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.active).toHaveBeenCalledTimes(1);
    finish({ values: { ipconfig0: 'ip=10.100.0.4/24' } });
    const graph = await pending;
    expect(users(graph, machineThing('one', 'pve:101'))).toEqual(['connection:plex']);
    expect(graph.gaps).toEqual([]);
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
    expect(graph.gaps).toEqual([{ area: 'host', reason: 'timeout' }]);
    expect(graph.nodes.map((n) => n.id)).toEqual(['connection:plex']);
    expect((await w.read()).nodes.map((n) => n.id)).toContain('server:one');
    expect(w.fleetRaw).toHaveBeenCalledTimes(2);
  });
});
