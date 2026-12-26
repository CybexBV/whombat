import {
  type InfrastructureGap,
  InfrastructureGraph,
  type InfrastructureNode,
  infrastructureGaps,
  infrastructureImpact,
} from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as http from '../connections/http';
import * as store from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { HostsError, type HostsRequest } from '../hosts/client';
import { type HostsService, setHostsFor } from '../hosts/service';
import { machineThing } from '../things/causes';
import jellyfin from '../things/kinds/media/fixtures/jellyfin-sessions.json';
import plex from '../things/kinds/media/fixtures/plex-sessions.json';
import { fakeServices } from '../things/kinds/storage/test-helpers';
import * as storage from '../things/kinds/storage/truenas-socket';
import { activeUses, boxActivities } from './activity';
import { failureReason } from './activity-gaps';
import { connectionActivity, hostActivity } from './activity-readings';

const at = '2026-10-25T18:00:00.000Z';
const now = Date.parse(at);
const read = (catalog: string, raw: unknown) => connectionActivity(catalog, raw, now);

describe('active work reported by a service', () => {
  it('counts playing and buffering Plex streams, excluding paused players and unknown states', () => {
    const players = ['paused', 'buffering', 'stopped', undefined].map((state) => ({ Player: { state } }));
    const Metadata = [...plex.MediaContainer.Metadata, ...players];
    expect(read('plex', { MediaContainer: { Metadata, size: Metadata.length } })).toEqual({
      uses: [{ kind: 'streaming' }, { kind: 'streaming' }],
      gaps: ['incomplete'],
    });
    expect(read('plex', { MediaContainer: { size: 0 } })).toEqual({ uses: [], gaps: [] });
    expect(read('plex', {})).toEqual({ uses: [], gaps: ['incomplete'] });
  });

  it('counts a live Jellyfin stream, excluding idle, paused and abandoned sessions', () => {
    expect(read('jellyfin', jellyfin)).toEqual({ uses: [{ kind: 'streaming' }], gaps: [] });
    expect(
      read('jellyfin', [
        { ...jellyfin[0], PlayState: { IsPaused: true } },
        { ...jellyfin[0], LastPlaybackCheckIn: '2026-10-25T17:00:00Z' },
      ]),
    ).toEqual({ uses: [], gaps: ['stale'] });
  });

  it('requires an explicit camera recording state, preserving any gap in coverage', () => {
    expect(
      read('unifi_protect', [
        { state: 'CONNECTED', isRecording: true },
        { state: 'CONNECTED', isRecording: false },
        { state: 'CONNECTED', recordingSettings: { mode: 'always' } },
        { state: 'DISCONNECTED', isRecording: true },
      ]),
    ).toEqual({ uses: [{ kind: 'recording' }], gaps: ['incomplete'] });
    expect(read('unifi_protect', [{ state: 'CONNECTED', recordingSettings: { mode: 'always' } }])).toEqual({
      uses: [],
      gaps: ['unsupported'],
    });
    expect(read('homeassistant', ['idle', 'streaming', 'recording'])).toEqual({
      uses: [{ kind: 'recording' }],
      gaps: [],
    });
  });

  it('counts distinct active PBS workers and excludes history and backup schedules', () => {
    const worker = { upid: 'UPID:one', worker_type: 'backup', starttime: 1792512000 };
    expect(
      read('proxmox_backup', {
        data: [
          worker,
          worker,
          { ...worker, upid: 'UPID:two', endtime: 1792512060, status: 'OK' },
          { ...worker, upid: 'UPID:three', worker_type: 'verificationjob' },
          { worker_type: 'backup', schedule: 'daily', enabled: true },
        ],
      }),
    ).toEqual({ uses: [{ kind: 'backup' }, { kind: 'task' }], gaps: ['incomplete'] });
    expect(boxActivities(null, at)).toEqual([]);
    expect(boxActivities({ op: 'checkpoint' }, at)).toEqual([{ kind: 'backup', count: 1, at }]);
    expect(boxActivities({ op: 'restore' }, at)).toEqual([{ kind: 'task', count: 1, at }]);
  });

  it('distinguishes running backup and transfer jobs from waiting work', () => {
    expect(
      read('synology', {
        success: true,
        data: {
          task_list: [
            { status: 'waiting' },
            { status: 'none', next_bkp_time: 'soon' },
            { status: 'backingup' },
          ],
        },
      }).uses,
    ).toEqual([{ kind: 'backup' }]);
    expect(
      read('truenas', [
        { method: 'replication.run', state: 'RUNNING' },
        { method: 'cloudsync.sync', state: 'RUNNING' },
        { method: 'cloud_backup.sync', state: 'WAITING' },
      ]).uses,
    ).toEqual([{ kind: 'backup' }, { kind: 'transfer' }]);
    expect(read('sabnzbd', { queue: { paused: true, slots: [{ status: 'Downloading' }] } }).uses).toEqual([]);
    expect(
      read('qbittorrent', [
        { dlspeed: 0, upspeed: 0 },
        { dlspeed: 50, upspeed: 10 },
      ]).uses,
    ).toEqual([{ kind: 'transfer' }]);
  });

  it('detects an unknown or truncated queue at the request limit but accepts a confirmed full page', () => {
    const slots = Array(100).fill({ status: 'Queued' });
    for (const noofslots_total of [undefined, '103'])
      expect(read('sabnzbd', { queue: { slots, noofslots_total } })).toEqual({ uses: [], gaps: ['limit'] });
    expect(read('sabnzbd', { queue: { slots, noofslots_total: '100' } })).toEqual({ uses: [], gaps: [] });
  });

  it('excludes completed host tasks and flags truncated lists', () => {
    const item = { id: 'one', type: 'vzdump', status: 'running' };
    expect(hostActivity('pve', { items: Array(50).fill({ ...item, ended: at }) })).toEqual({
      uses: [],
      gaps: ['limit'],
    });
    expect(hostActivity('libvirt', { items: [item, { ...item, id: 'two', status: 'ok' }] }).uses).toEqual([
      { kind: 'backup' },
    ]);
  });
});

const row = (catalogId: string) =>
  ({
    id: catalogId,
    catalogId,
    burrowId: 'home',
    status: 'active',
    access: 'read',
    transport: 'rest',
    signIn: 'token',
    baseUrl: 'https://example.com',
    credentialVersion: 1,
  }) as CatalogConnectionRow;
const gap = (nodeId: string, reason: InfrastructureGap['reason']): InfrastructureGap => ({
  nodeId,
  area: 'activity',
  reason,
});
const graphOf = (...nodes: InfrastructureNode[]): InfrastructureGraph => ({
  nodes,
  edges: [],
  partial: false,
  at,
});
const service = (catalogId: string): InfrastructureNode => ({
  id: `connection:${catalogId}`,
  catalogId,
  name: catalogId,
  kind: 'service',
  status: 'up',
  activities: [],
});
const answer = (raw: unknown) => ({ status: 200, headers: {}, body: Buffer.from(JSON.stringify(raw)) });

describe('activeUses', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('reads just active connections represented in this burrow and exposes only counts', async () => {
    const graph = graphOf(service('plex'), service('jellyfin'), service('unifi_protect'), service('sabnzbd'));
    vi.spyOn(store, 'visibleConnections').mockResolvedValue([
      row('plex'),
      { ...row('jellyfin'), status: 'needs_reauth' },
      { ...row('unifi_protect'), burrowId: 'other' },
      row('sabnzbd'),
      row('qbittorrent'),
    ]);
    const fetch = vi
      .spyOn(http, 'signedConnectionFetch')
      .mockResolvedValueOnce(answer(plex))
      .mockRejectedValueOnce(new Error('private data'));
    await activeUses(fakeServices(new Date(at)), 'home', graph);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.map(([, r]) => r.catalogId)).toEqual(['plex', 'sabnzbd']);
    expect(fetch.mock.calls[0]?.[2]).toMatchObject({
      method: 'GET',
      url: 'https://example.com/status/sessions',
    });
    expect(graph).toEqual({
      ...graphOf(
        { ...service('plex'), activities: [{ kind: 'streaming', count: 1, at }] },
        service('jellyfin'),
        service('unifi_protect'),
        service('sabnzbd'),
      ),
      partial: true,
      gaps: [
        gap('connection:jellyfin', 'permission'),
        gap('connection:unifi_protect', 'unavailable'),
        gap('connection:sabnzbd', 'unavailable'),
      ],
    });
  });

  it('keeps confirmed activity alongside partial readings, with no request for unsupported cameras or unrelated services', async () => {
    const graph = graphOf(
      service('frigate'),
      service('pihole'),
      service('plex'),
      service('jellyfin'),
      service('qbittorrent'),
    );
    vi.spyOn(store, 'visibleConnections').mockResolvedValue(graph.nodes.map((n) => row(n.name)));
    const fetch = vi
      .spyOn(http, 'signedConnectionFetch')
      .mockResolvedValueOnce(
        answer({ MediaContainer: { size: 4, Metadata: [...plex.MediaContainer.Metadata, {}, {}] } }),
      )
      .mockResolvedValueOnce({ ...answer({ detail: 'private value' }), status: 403 })
      .mockResolvedValueOnce(answer(Array(100).fill({ dlspeed: 0, upspeed: 1 })));
    await activeUses(fakeServices(new Date(at)), 'home', graph);
    expect(fetch.mock.calls.map(([, r]) => r.catalogId)).toEqual(['plex', 'jellyfin', 'qbittorrent']);
    expect(graph.nodes.flatMap((n) => n.activities)).toEqual([
      { kind: 'streaming', count: 1, at },
      { kind: 'transfer', count: 100, at },
    ]);
    expect(graph.gaps).toHaveLength(4);
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        gap('connection:frigate', 'unsupported'),
        gap('connection:plex', 'incomplete'),
        gap('connection:jellyfin', 'permission'),
        gap('connection:qbittorrent', 'limit'),
      ]),
    );
    expect(graph.partial).toBe(true);
    expect(InfrastructureGraph.parse(graph)).toEqual(graph);
  });

  it('uses the service error codes even when the network request succeeded', async () => {
    const graph = graphOf(service('synology'), service('truenas'));
    vi.spyOn(store, 'visibleConnections').mockResolvedValue([row('synology'), row('truenas')]);
    vi.spyOn(http, 'signedConnectionFetch').mockResolvedValue(
      answer({ success: false, error: { code: 105 } }),
    );
    const calls = vi
      .spyOn(storage, 'truenasCalls')
      .mockResolvedValue([{ ok: false, error: { message: 'private value' }, code: '-32601', output: [] }]);
    await activeUses(fakeServices(new Date(at)), 'home', graph);
    expect(calls.mock.calls[0]?.[2]).toEqual([
      { method: 'core.get_jobs', params: [[['state', '=', 'RUNNING']], { select: ['state', 'method'] }] },
    ]);
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        gap('connection:synology', 'permission'),
        gap('connection:truenas', 'unsupported'),
      ]),
    );
    expect(JSON.stringify(graph)).not.toContain('private value');
  });

  it('marks only represented activity sources when the connection list fails', async () => {
    const graph = graphOf(service('plex'), service('pihole'), service('jellyfin'));
    vi.spyOn(store, 'visibleConnections').mockRejectedValue(new Error('private details'));
    const fetch = vi.spyOn(http, 'signedConnectionFetch');
    await activeUses(fakeServices(new Date(at)), 'home', graph);
    expect(fetch).not.toHaveBeenCalled();
    expect(graph.gaps).toEqual([
      gap('connection:plex', 'unavailable'),
      gap('connection:jellyfin', 'unavailable'),
    ]);
  });

  it('assigns a live job to its guest once even if the cluster reports it too', async () => {
    const services = fakeServices(new Date(at));
    const server: InfrastructureNode = {
      id: 'server:alpha',
      serverId: 'alpha',
      name: 'Alpha',
      kind: 'server',
      status: 'up',
      activities: [],
    };
    const vm: InfrastructureNode = {
      ...server,
      id: 'server:alpha/guest/pve%3A103',
      guestId: 'pve:103',
      kind: 'vm',
      activities: [],
    };
    const graph = graphOf(server, vm, service('proxmox'));
    const task = { id: 'UPID:one', type: 'vzdump', status: 'running', guest: '103' };
    const call = vi.fn().mockResolvedValue({ items: [task, { ...task, id: 'UPID:two' }] });
    setHostsFor(services, {
      present: true,
      serves: async (id: string) => id === 'home',
      fleetRaw: async () => ({ servers: [{ id: 'alpha', detail_view: 'proxmox', agent_connected: true }] }),
      call,
    } as unknown as HostsService);
    vi.spyOn(store, 'visibleConnections').mockResolvedValue([row('proxmox')]);
    vi.spyOn(http, 'signedConnectionFetch').mockResolvedValue(
      answer({ data: [{ upid: task.id, type: 'vzdump', starttime: 1792512000 }] }),
    );
    await activeUses(services, 'home', graph);
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/api/v1/servers/alpha/tasks', query: { platform: 'pve' } }),
    );
    expect(graph.partial).toBe(false);
    expect(graph.nodes.flatMap((n) => n.activities)).toEqual([{ kind: 'backup', count: 2, at }]);
    expect(vm.activities).toHaveLength(1);
    expect(InfrastructureGraph.parse(graph)).toEqual(graph);
  });

  it('reads all platforms of a managed server without counting completed updates', async () => {
    const services = fakeServices(new Date(at));
    const graph = graphOf({
      id: 'server:alpha',
      serverId: 'alpha',
      name: 'Alpha',
      kind: 'server',
      status: 'up',
      activities: [],
    });
    const call = vi.fn(async ({ query: { platform } }: { query: { platform: string } }) => ({
      items: [
        {
          id: platform,
          status: platform === 'host' ? 'ok' : 'running',
          type: platform === 'libvirt' ? 'vzdump' : 'install',
        },
      ],
    }));
    setHostsFor(services, {
      present: true,
      serves: async () => true,
      fleetRaw: async () => ({
        servers: [
          {
            id: 'alpha',
            detail_view: 'unraid',
            os_family: 'linux',
            workloads: { qemu: { running: 1 } },
            agent_connected: true,
          },
        ],
      }),
      call,
    } as unknown as HostsService);
    await activeUses(services, 'home', graph, new Map([['alpha', true]]));
    expect(call.mock.calls.map(([r]) => r.query.platform).sort()).toEqual(['host', 'libvirt', 'unraid']);
    expect(graph.nodes[0]?.activities).toEqual(
      expect.arrayContaining([
        { kind: 'backup', count: 1, at },
        { kind: 'task', count: 1, at },
      ]),
    );
    expect(graph.partial).toBe(false);
  });

  function dockerGraph() {
    const server: InfrastructureNode = {
      id: 'server:alpha',
      serverId: 'alpha',
      name: 'Alpha',
      kind: 'server',
      status: 'up',
      activities: [],
    };
    const guest = (id: string, serverId = 'alpha'): InfrastructureNode => ({
      ...server,
      id: `server:${serverId}/guest/${encodeURIComponent(id)}`,
      guestId: id,
      serverId,
      name: 'Same label',
      kind: 'container',
      activities: [],
    });
    return graphOf(
      server,
      guest('docker:media'),
      guest('docker:db'),
      guest('incus:media'),
      guest('docker:media', 'beta'),
    );
  }

  const vm = machineThing('alpha', 'pve:103');
  const docker = machineThing('alpha', 'docker:media');
  const db = machineThing('alpha', 'docker:db');
  const incus = machineThing('alpha', 'incus:media');
  async function mixedTasks(call: (request: HostsRequest) => Promise<unknown>) {
    const graph = dockerGraph();
    const services = fakeServices(new Date(at));
    const server = { serverId: 'alpha', status: 'up' } as const;
    graph.nodes.push(
      { ...server, id: vm, guestId: 'pve:103', name: 'Files', kind: 'vm', activities: [] },
      { ...server, id: 'share', name: 'Copies', kind: 'storage', activities: [] },
      { id: 'nas', name: 'Archive', kind: 'storage', status: 'up', activities: [] },
    );
    for (const { id, guestId, serverId } of graph.nodes)
      if (guestId && serverId === 'alpha')
        graph.edges.push({ from: id, to: 'server:alpha', kind: 'runs_on', evidence: 'host' });
    graph.edges.push(
      { from: vm, to: 'share', kind: 'backs_up_to', evidence: 'backup' },
      { from: 'share', to: 'nas', kind: 'depends_on', evidence: 'mount' },
    );
    setHostsFor(services, {
      present: true,
      serves: async () => true,
      fleetRaw: async () => ({
        servers: [
          {
            id: 'alpha',
            detail_view: 'proxmox',
            os_family: 'linux',
            agent_connected: true,
            workloads: { incus: { containers_running: 1 } },
          },
        ],
      }),
      call,
    } as unknown as HostsService);
    await activeUses(services, 'home', graph, new Map([['alpha', true]]));
    return graph;
  }

  it('warns at the destination of a running Proxmox batch without counting a backup for each guest', async () => {
    const job = { id: 'UPID:batch', type: 'vzdump', status: 'running' };
    const graph = await mixedTasks(async ({ query }) => ({
      items: query?.platform === 'pve' ? [job, job] : [],
    }));
    expect(graph.nodes.filter((n) => n.activities.length)).toMatchObject([
      { id: 'server:alpha', activities: [{ kind: 'backup', count: 1, at }] },
    ]);
    expect(infrastructureImpact(graph, ['nas']).active).toEqual([]);
    expect(infrastructureGaps(graph, ['nas'])).toEqual([{ nodeId: vm, area: 'backup', reason: 'unlinked' }]);
    expect(infrastructureGaps(graph, [docker, incus])).toEqual([]);
    expect(graph.partial).toBe(true);
  });

  it('keeps a failed Linux package and app query off Proxmox guests and their backup destination', async () => {
    const graph = await mixedTasks(async ({ query }) => {
      if (query?.platform === 'host') throw new HostsError(403, 'not_allowed', 'private details');
      return { items: [] };
    });
    expect(infrastructureGaps(graph, [vm, 'nas', incus])).toEqual([]);
    expect(infrastructureGaps(graph, [docker])).toEqual([gap(docker, 'permission')]);
    expect(infrastructureGaps(graph, ['server:alpha'])[0]).toEqual(gap('server:alpha', 'permission'));
  });

  it('keeps a missing Proxmox task list on its guests and their copies, apart from other platforms', async () => {
    const graph = await mixedTasks(async ({ query }) => (query?.platform === 'pve' ? {} : { items: [] }));
    expect(infrastructureGaps(graph, [vm])).toEqual([gap(vm, 'incomplete')]);
    expect(infrastructureGaps(graph, ['nas'])).toEqual([gap(vm, 'incomplete')]);
    expect(infrastructureGaps(graph, [docker, incus])).toEqual([]);
  });

  async function updates(call: (request: HostsRequest) => Promise<unknown>) {
    const graph = dockerGraph();
    const services = fakeServices(new Date(at));
    setHostsFor(services, {
      present: true,
      serves: async () => true,
      fleetRaw: async () => ({
        servers: [{ id: 'alpha', detail_view: 'unraid', os_family: 'linux', agent_connected: true }],
      }),
      call,
    } as unknown as HostsService);
    await activeUses(services, 'home', graph, new Map([['alpha', true]]));
    return graph;
  }
  const task = { kind: 'task', count: 1, at };
  const compose = {
    id: 'app:one',
    type: 'app.update',
    status: 'running',
    started: '2026-10-25T17:59:30.000Z',
  };

  it('puts a Compose and an Unraid update only on their exact Docker guests on that server', async () => {
    const graph = await updates(async ({ query }) => {
      const job =
        query?.platform === 'host'
          ? { ...compose, guest: 'media' }
          : { id: 'unraid:two', type: 'container.update', status: 'running', guest: 'db' };
      return { items: [job, job] };
    });
    expect(graph.nodes.map((n) => n.activities)).toEqual([[], [task], [task], [], []]);
    expect(graph.partial).toBe(false);
  });

  it('keeps unmatched updates on the server and does not match by display name', async () => {
    const graph = await updates(async ({ query }) => ({
      items: query?.platform === 'host' ? [{ ...compose, guest: 'Same label' }] : [],
    }));
    expect(graph.nodes.map((n) => n.activities)).toEqual([[task], [], [], [], []]);
    expect(graph.gaps).toEqual([gap('server:alpha', 'unlinked')]);
    expect(graph.partial).toBe(true);
  });

  const member = (id: string) => ({
    id: `docker:${id}`,
    kind: 'container',
    platform: 'docker',
    app: { updating: true },
  });
  const report = (age: number) => ({
    server: { id: 'alpha', agent: { connected: true, last_sync_s_ago: age, clock_skew_s: 0 } },
    workloads: { docker: { total: 3, guests: [member('media')] } },
  });

  it('uses the live Docker flags for batch updates once per container, including beyond the first page', async () => {
    const graph = await updates(async ({ path, query }) => {
      if (path.endsWith('/tasks')) return { items: query?.platform === 'host' ? [compose] : [] };
      if (path.endsWith('/guests'))
        return {
          total: 3,
          guests: [member('media'), member('db'), { ...member('idle'), app: { updating: false } }],
        };
      return report(2);
    });
    expect(graph.nodes.map((n) => n.activities)).toEqual([[], [task], [task], [], []]);
    expect(graph.partial).toBe(false);
  });

  it('does not attach a new batch to guests reported updating before this task started', async () => {
    const graph = await updates(async ({ path, query }) =>
      path.endsWith('/tasks')
        ? { items: query?.platform === 'host' ? [{ ...compose, started: '2026-10-25T17:59:58.000Z' }] : [] }
        : report(5),
    );
    expect(graph.nodes.map((n) => n.activities)).toEqual([[task], [], [], [], []]);
    expect(graph.gaps).toEqual([gap('server:alpha', 'stale'), gap(docker, 'stale'), gap(db, 'stale')]);
    expect(graph.partial).toBe(true);
  });

  it('deduplicates the same refusal across task platforms and ignores private details', async () => {
    const graph = await updates(async () => {
      throw new HostsError(403, 'manage_disabled', 'private details');
    });
    expect(graph.gaps).toEqual([
      gap('server:alpha', 'permission'),
      gap(docker, 'permission'),
      gap(db, 'permission'),
    ]);
    expect(graph.partial).toBe(true);
  });

  it('leaves offline, missing and over-budget hosts unprobed and identifies each gap', async () => {
    const services = fakeServices(new Date(at));
    const nodes = Array.from(
      { length: 67 },
      (_, i): InfrastructureNode => ({
        id: `server:node-${i}`,
        serverId: `node-${i}`,
        name: `Server ${i}`,
        kind: 'server',
        status: 'up',
        activities: [],
      }),
    );
    const graph = graphOf(...nodes);
    const call = vi.fn().mockResolvedValue({ items: [] });
    setHostsFor(services, {
      present: true,
      serves: async () => true,
      fleetRaw: async () => ({
        servers: nodes.slice(0, -1).map(({ serverId }, i) => ({
          id: serverId,
          detail_view: 'proxmox',
          agent_connected: i !== 0,
        })),
      }),
      call,
    } as unknown as HostsService);
    await activeUses(services, 'home', graph);
    expect(call).toHaveBeenCalledTimes(64);
    expect(graph.gaps).toHaveLength(3);
    expect(graph.gaps).toEqual(
      expect.arrayContaining([
        gap('server:node-0', 'offline'),
        gap('server:node-65', 'limit'),
        gap('server:node-66', 'unavailable'),
      ]),
    );
  });

  it('respects disabled management and never reads the tasks of another burrow', async () => {
    const services = fakeServices(new Date(at));
    const graph = graphOf({
      id: 'server:alpha',
      serverId: 'alpha',
      name: 'Alpha',
      kind: 'server',
      status: 'up',
      activities: [],
    });
    const call = vi.fn();
    const fleetRaw = vi
      .fn()
      .mockResolvedValue({ servers: [{ id: 'alpha', detail_view: 'proxmox', agent_connected: true }] });
    setHostsFor(services, {
      present: true,
      serves: async (id: string) => id === 'home',
      fleetRaw,
      call,
    } as unknown as HostsService);
    await activeUses(services, 'other', graph);
    expect(fleetRaw).not.toHaveBeenCalled();
    expect(graph.gaps).toEqual([gap('server:alpha', 'permission')]);
    const disabled = graphOf(...graph.nodes);
    await activeUses(services, 'home', disabled, new Map([['alpha', false]]));
    expect(disabled.gaps).toEqual([gap('server:alpha', 'permission')]);
    expect(fleetRaw).toHaveBeenCalledTimes(1);
    expect(call).not.toHaveBeenCalled();
    expect(graph.partial).toBe(true);
  });

  it('replaces an earlier stream count with a fresh idle reading', async () => {
    const services = fakeServices(new Date(at));
    const graph = graphOf(service('plex'));
    vi.spyOn(store, 'visibleConnections').mockResolvedValue([row('plex')]);
    vi.spyOn(http, 'signedConnectionFetch')
      .mockResolvedValueOnce(answer(plex))
      .mockResolvedValueOnce(answer({ MediaContainer: { size: 0 } }));
    await activeUses(services, 'home', graph);
    expect(graph.nodes[0]?.activities).toHaveLength(1);
    await activeUses(services, 'home', graph);
    expect(graph.nodes[0]?.activities).toEqual([]);
    expect(graph.partial).toBe(false);
  });

  it('never starts a fleet read after the authorization check timed out', async () => {
    vi.useFakeTimers();
    const services = fakeServices(new Date(at));
    const graph = dockerGraph();
    const fleetRaw = vi.fn();
    let finish!: (allowed: boolean) => void;
    const served = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    setHostsFor(services, {
      present: true,
      serves: () => served,
      fleetRaw,
    } as unknown as HostsService);
    const done = activeUses(services, 'home', graph);
    await vi.advanceTimersByTimeAsync(1500);
    await done;
    finish(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(fleetRaw).not.toHaveBeenCalled();
    expect(graph.gaps).toEqual([
      gap('server:alpha', 'timeout'),
      gap(docker, 'timeout'),
      gap(db, 'timeout'),
      gap(incus, 'timeout'),
    ]);
  });

  it('keeps fast replies and ignores late replies even after the graph has returned', async () => {
    vi.useFakeTimers();
    const graph = graphOf(service('plex'), service('jellyfin'));
    vi.spyOn(store, 'visibleConnections').mockResolvedValue([row('plex'), row('jellyfin')]);
    let finish!: (value: ReturnType<typeof answer>) => void;
    const slow = new Promise<ReturnType<typeof answer>>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(http, 'signedConnectionFetch').mockReturnValueOnce(slow).mockResolvedValueOnce(answer(jellyfin));
    const done = activeUses(fakeServices(new Date(at)), 'home', graph);
    await vi.advanceTimersByTimeAsync(1500);
    await done;
    finish(answer(plex));
    await vi.advanceTimersByTimeAsync(1);
    expect(graph.partial).toBe(true);
    expect(graph.gaps).toEqual([gap('connection:plex', 'timeout')]);
    expect(graph.nodes[0]?.activities).toEqual([]);
    expect(graph.nodes[1]?.activities).toEqual([{ kind: 'streaming', count: 1, at }]);
  });
});

it('classifies connection and host failures by status or code alone', () => {
  for (const code of ['manage_disabled', 'remote_control_disabled', 'not_allowed', 'no_token'])
    expect(failureReason({ code })).toBe('permission');
  for (const error of [{ why: 'timeout' }, { code: 'timeout' }, { reason: 'timeout' }, { status: 504 }])
    expect(failureReason(error)).toBe('timeout');
  for (const error of [{ status: 413 }, { status: 429 }, { code: 'rate_limited' }])
    expect(failureReason(error)).toBe('limit');
  expect(failureReason(new Error('403 permission denied'))).toBe('unavailable');
});
