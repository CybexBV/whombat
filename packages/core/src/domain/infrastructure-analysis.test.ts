import { expect, it } from 'vitest';
import {
  type InfrastructureEdge,
  type InfrastructureGap,
  type InfrastructureGraph,
  type InfrastructureNode,
  infrastructureImpact,
} from './infrastructure.js';
import {
  infrastructureAdvice,
  infrastructureDependencies,
  infrastructureGaps,
  infrastructureRisks,
} from './infrastructure-analysis.js';

it('gives one recommendation for concurrent work, prioritising copies over sessions', () => {
  expect(infrastructureAdvice([])).toBeUndefined();
  expect(infrastructureAdvice(['streaming', 'task', 'recording', 'backup', 'transfer'])).toBe('backup');
  expect(infrastructureAdvice(['task', 'transfer', 'recording'])).toBe('transfer');
  expect(infrastructureAdvice(['streaming', 'recording'])).toBe('recording');
});

const at = '2026-10-12T10:00:00Z';

function node(id: string, kind: InfrastructureNode['kind'], name = id): InfrastructureNode {
  return { id, kind, name, status: 'up', activities: [] };
}

function edge(from: string, to: string, kind: InfrastructureEdge['kind'] = 'depends_on'): InfrastructureEdge {
  return { from, to, kind, evidence: kind === 'backs_up_to' ? 'backup' : 'settings' };
}

function graph(
  nodes: InfrastructureNode[],
  edges: InfrastructureEdge[],
  gaps: InfrastructureGap[] = [],
): InfrastructureGraph {
  return { nodes, edges, at, partial: !!gaps.length, gaps };
}

it('follows all known dependencies of several roots through cycles, excluding backup and missing links', () => {
  const map = graph(
    [
      node('music', 'service'),
      node('photos', 'service'),
      node('guest', 'vm'),
      node('nas', 'storage'),
      node('switch', 'network'),
      node('archive', 'storage'),
      node('other', 'server'),
    ],
    [
      edge('music', 'guest'),
      edge('guest', 'music'),
      edge('guest', 'nas'),
      edge('nas', 'switch'),
      edge('photos', 'music'),
      edge('photos', 'nas', 'backs_up_to'),
      edge('guest', 'archive', 'backs_up_to'),
      edge('archive', 'other'),
      edge('switch', 'missing'),
      edge('missing', 'other'),
      edge('other', 'guest'),
    ],
  );
  const roots = ['photos', 'music', 'music', 'missing'].values();
  expect(infrastructureDependencies(map, roots)).toEqual(new Set(['guest', 'nas', 'switch']));
  expect(infrastructureDependencies(map, ['missing'])).toEqual(new Set());
});

it('keeps global and relevant readings once and falls back conservatively for older maps', () => {
  const root: InfrastructureGap = { nodeId: 'host', area: 'host', reason: 'stale', lastAt: at };
  const service: InfrastructureGap = { nodeId: 'music', area: 'activity', reason: 'permission' };
  const global: InfrastructureGap = { area: 'inventory', reason: 'limit' };
  const map = graph(
    [node('host', 'server'), node('guest', 'vm'), node('music', 'service'), node('other', 'device')],
    [edge('guest', 'host'), edge('music', 'guest'), edge('music', 'host'), edge('host', 'guest')],
    [
      root,
      service,
      { ...service, lastAt: at },
      { nodeId: 'other', area: 'device', reason: 'offline' },
      global,
    ],
  );
  expect(infrastructureGaps(map, ['guest', 'host', 'host'])).toEqual([root, service, global]);
  expect(infrastructureGaps(map, ['music'])).toEqual([service, global]);
  expect(infrastructureGaps({ ...map, gaps: [root] }, ['other'])).toEqual([]);
  expect(infrastructureGaps({ ...map, gaps: undefined }, ['other'])).toEqual([
    { area: 'inventory', reason: 'incomplete' },
  ]);
  expect(infrastructureGaps({ ...map, gaps: undefined, partial: false }, ['other'])).toEqual([]);
});

it('warns about interrupted copy readings and guest tasks without treating the source as offline', () => {
  const backup: InfrastructureGap = { nodeId: 'guest', area: 'backup', reason: 'incomplete' };
  const activity: InfrastructureGap = { nodeId: 'guest', area: 'activity', reason: 'timeout' };
  const tasks: InfrastructureGap = { nodeId: 'host', area: 'activity', reason: 'permission' };
  const placement: InfrastructureGap = { nodeId: 'guest', area: 'placement', reason: 'unlinked' };
  const client: InfrastructureGap = { nodeId: 'photos', area: 'activity', reason: 'stale' };
  const map = graph(
    [
      node('nas', 'server'),
      node('share', 'storage'),
      node('photos', 'service'),
      { ...node('host', 'server'), serverId: 'one' },
      {
        ...node('guest', 'vm'),
        serverId: 'one',
        guestId: 'a',
        activities: [
          { kind: 'backup', count: 1, at },
          { kind: 'task', count: 2, at },
        ],
      },
      node('other', 'server'),
    ],
    [
      edge('share', 'nas'),
      edge('guest', 'share', 'backs_up_to'),
      edge('guest', 'nas', 'backs_up_to'),
      edge('guest', 'host'),
      edge('photos', 'guest'),
      edge('other', 'guest', 'backs_up_to'),
    ],
    [
      backup,
      activity,
      tasks,
      placement,
      client,
      { nodeId: 'host', area: 'storage', reason: 'limit' },
      { nodeId: 'other', area: 'activity', reason: 'timeout' },
    ],
  );
  expect(infrastructureGaps(map, ['nas'])).toEqual([backup, activity, tasks]);
  expect(infrastructureGaps(map, ['photos'])).toEqual([client]);
  expect(infrastructureGaps(map, ['guest', 'nas'])).toEqual([
    backup,
    activity,
    placement,
    tasks,
    client,
    { nodeId: 'other', area: 'activity', reason: 'timeout' },
  ]);
  expect(infrastructureImpact(map, ['nas']).active).toMatchObject([
    { id: 'guest', activities: [{ kind: 'backup', count: 1 }] },
  ]);
  expect(infrastructureRisks(map)).toEqual([]);
});

it('ranks distinct services before other loads, counting a guest and the service it runs only once', () => {
  const map = graph(
    [
      node('host', 'server'),
      node('pool', 'storage'),
      node('guest', 'vm'),
      node('photos', 'service'),
      node('music', 'service'),
      node('archive', 'service'),
      node('app', 'container'),
      node('switch', 'network'),
      node('camera', 'device'),
      node('desktop', 'server'),
    ],
    [
      edge('guest', 'host'),
      edge('guest', 'pool'),
      edge('pool', 'host'),
      edge('photos', 'guest'),
      edge('photos', 'pool'),
      edge('music', 'pool'),
      edge('music', 'pool'),
      edge('app', 'host'),
      edge('archive', 'pool', 'backs_up_to'),
      edge('camera', 'switch'),
      edge('desktop', 'switch'),
      edge('app', 'switch'),
      edge('photos', 'switch'),
    ],
    [
      { nodeId: 'archive', area: 'activity', reason: 'timeout' },
      { nodeId: 'app', area: 'guest', reason: 'stale' },
      { nodeId: 'pool', area: 'storage', reason: 'limit' },
    ],
  );
  const risks = infrastructureRisks(map);
  expect(risks).toEqual([
    {
      nodeId: 'host',
      affectedCount: 5,
      serviceCount: 2,
      workloadCount: 1,
      examples: ['music', 'photos', 'app'],
      gapCount: 3,
    },
    {
      nodeId: 'pool',
      affectedCount: 3,
      serviceCount: 2,
      workloadCount: 0,
      examples: ['music', 'photos'],
      gapCount: 2,
    },
    {
      nodeId: 'switch',
      affectedCount: 4,
      serviceCount: 1,
      workloadCount: 3,
      examples: ['photos', 'app', 'camera'],
      gapCount: 1,
    },
  ]);
  expect(
    infrastructureRisks({ ...map, nodes: map.nodes.toReversed(), edges: map.edges.toReversed() }),
  ).toEqual(risks);
});

it('counts DNS and storage connections as services without counting their equipment and mounts', () => {
  const map = graph(
    [
      node('host', 'server'),
      { ...node('filter', 'network'), thingId: 'connection:filter', catalogId: 'pihole' },
      { ...node('resolver', 'network'), thingId: 'connection:resolver', catalogId: 'adguard' },
      { ...node('files', 'storage'), thingId: 'connection:files', catalogId: 'synology' },
      { ...node('switch', 'network'), catalogId: 'unifi_network' },
      node('mount', 'storage'),
    ],
    [
      edge('filter', 'host'),
      edge('resolver', 'host'),
      edge('host', 'files'),
      edge('mount', 'files'),
      edge('files', 'switch'),
    ],
  );
  expect(
    infrastructureRisks(map).map(({ nodeId, serviceCount, examples }) => [nodeId, serviceCount, examples]),
  ).toEqual([
    ['switch', 3, ['files', 'filter', 'resolver']],
    ['files', 2, ['filter', 'resolver']],
    ['host', 2, ['filter', 'resolver']],
  ]);
});

it('finds shared hosts from guests alone and leaves out empty mounts and single chains', () => {
  const map = graph(
    [
      node('host', 'server'),
      node('vm', 'vm'),
      node('app', 'container'),
      node('nested', 'server'),
      node('other', 'vm'),
      node('network', 'network'),
      node('empty', 'storage'),
      node('unused', 'storage'),
    ],
    [
      edge('vm', 'host'),
      edge('nested', 'vm'),
      edge('app', 'nested'),
      edge('other', 'host'),
      edge('empty', 'network'),
      edge('unused', 'network'),
      edge('empty', 'unused'),
    ],
  );
  expect(infrastructureRisks(map)).toEqual([
    {
      nodeId: 'host',
      affectedCount: 4,
      serviceCount: 0,
      workloadCount: 2,
      examples: ['app', 'other'],
      gapCount: 0,
    },
  ]);
});

it('counts services inside a loop once per dependency, excluding the selected service itself', () => {
  const map = graph(
    [node('a', 'service', 'Media'), node('b', 'service', 'Media'), node('c', 'service'), node('d', 'server')],
    [edge('a', 'b'), edge('b', 'a'), edge('a', 'd'), edge('b', 'd'), edge('c', 'b'), edge('b', 'b')],
  );
  const risks = infrastructureRisks(map);
  expect(risks.map((r) => [r.nodeId, r.serviceCount, r.examples])).toEqual([
    ['d', 3, ['a', 'b', 'c']],
    ['a', 2, ['b', 'c']],
    ['b', 2, ['a', 'c']],
  ]);
});

it('does not turn a loop of machines into independent users of the same switch', () => {
  const map = graph(
    [node('vm', 'vm'), node('nested', 'server'), node('switch', 'network')],
    [edge('vm', 'nested'), edge('nested', 'vm'), edge('vm', 'switch'), edge('nested', 'switch')],
  );
  expect(infrastructureRisks(map)).toEqual([]);
  map.nodes.push(node('camera', 'device'));
  map.edges.push(edge('camera', 'switch'));
  expect(infrastructureRisks(map)).toMatchObject([
    { nodeId: 'switch', affectedCount: 3, workloadCount: 2, examples: ['camera', 'nested'] },
  ]);
});

it('bounds the result for a deep inventory and keeps all loads across batch boundaries', () => {
  const services = Array.from({ length: 65 }, (_, i) => node(`app-${i}`, 'service'));
  const links = Array.from({ length: 9935 }, (_, i) => node(`link-${i}`, 'network'));
  const map = graph(
    [...services, ...links],
    [
      ...services.flatMap(({ id }) => [edge(id, 'link-0'), edge(id, 'link-2')]),
      ...links.slice(1).map(({ id }, i) => edge(`link-${i}`, id)),
    ],
  );
  const risks = infrastructureRisks(map);
  expect(risks).toHaveLength(20);
  expect(risks.every((r) => r.serviceCount === 65 && r.workloadCount === 0)).toBe(true);
  expect(infrastructureDependencies(map, ['app-0']).size).toBe(links.length);
});
