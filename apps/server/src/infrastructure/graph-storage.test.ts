import { infrastructureGaps } from '@whombat/core';
import { expect, it } from 'vitest';
import { toHostGuest } from '../hosts/map';
import { machineThing } from '../things/causes';
import { Graph } from './graph-model';
import { HostStorage, storageId } from './graph-storage';

it('marks a pool job’s destination even when pool membership cannot be linked to guests', () => {
  const graph = new Graph(new Date('2026-10-25T18:00:00Z'));
  const server = graph.add({
    id: 'server:alpha',
    serverId: 'alpha',
    name: 'Alpha',
    kind: 'server',
    status: 'up',
  });
  if (!server) throw new Error('missing test server');
  const guest = toHostGuest({ id: 'pve:103', kind: 'vm', name: 'Files', platform: 'pve' }, 'alpha');
  graph.add({
    id: machineThing(guest.serverId, guest.id),
    serverId: guest.serverId,
    guestId: guest.id,
    name: guest.name,
    kind: guest.kind,
    status: 'up',
  });
  graph.add({ id: 'nas', name: 'Archive', kind: 'storage', status: 'up' });
  graph.storage.add('10.100.0.20', 'nas');
  const storage = new HostStorage(graph, server, {
    storages: [
      { id: 'copies', type: 'nfs' },
      { id: 'other', type: 'nfs' },
    ],
    volumes: [{ kind: 'fs', entity: 'fs:/mnt/pve/copies', fs_type: 'nfs', device: '10.100.0.20:/copies' }],
  });
  const job = { enabled: true, selection: 'pool', storage: 'copies', pool: 'office' };
  storage.backupJobs(
    [job, { ...job, storage: 'other', enabled: false }, { ...job, storage: 'other', node: 'beta' }],
    [guest],
    'alpha',
  );
  const map = graph.finish();
  expect(map.edges.some((edge) => edge.kind === 'backs_up_to')).toBe(false);
  expect(infrastructureGaps(map, [server.id])).toEqual([
    { nodeId: server.id, area: 'backup', reason: 'unlinked' },
  ]);
  expect(infrastructureGaps(map, ['nas'])).toEqual([
    { nodeId: storageId('alpha', 'copies'), area: 'backup', reason: 'unlinked' },
  ]);
  expect(infrastructureGaps(map, [storageId('alpha', 'other')])).toEqual([]);
});
