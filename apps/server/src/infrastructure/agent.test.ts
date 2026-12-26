import { type InfrastructureNode, type InfrastructureView, MCP_TOOLS } from '@whombat/core';
import { expect, it } from 'vitest';
import { mapAnswer } from './agent';

const at = '2026-10-12T10:00:00Z';
function node(id: string, ...kinds: InfrastructureNode['activities'][number]['kind'][]): InfrastructureNode {
  return {
    id,
    name: id,
    kind: 'service',
    status: 'up',
    activities: kinds.map((kind) => ({ kind, count: 1, at })),
  };
}
const view: InfrastructureView = {
  nodes: [
    node('nas'),
    node('guest'),
    node('media', 'streaming'),
    node('archive', 'backup', 'streaming'),
    node('router', 'transfer'),
  ],
  edges: [
    { from: 'media', to: 'guest', kind: 'runs_on', evidence: 'connection' },
    { from: 'guest', to: 'nas', kind: 'stores_on', evidence: 'mount' },
    { from: 'nas', to: 'router', kind: 'uses_network', evidence: 'network' },
    { from: 'archive', to: 'nas', kind: 'backs_up_to', evidence: 'backup' },
  ],
  problems: [],
  at,
  partial: false,
  changeWindow: { start: '03:00', end: '05:00' },
  timeZone: 'Europe/Amsterdam',
};

it('gives the assistant dependencies in both directions and only the activity a restart could interrupt', () => {
  const nas = mapAnswer(view, 'NAS');
  expect(MCP_TOOLS.infrastructure_map.output.parse(nas)).toMatchObject({
    selection: 'one',
    target: 'nas',
    affected: ['guest', 'media'],
    affectedCount: 2,
    truncated: false,
  });
  expect(nas.nodes.flatMap((n) => n.activities.map((a) => [n.id, a.kind]))).toEqual([
    ['media', 'streaming'],
    ['archive', 'backup'],
  ]);
  const media = mapAnswer(view, 'media');
  expect(media.nodes.map((n) => n.id).sort()).toEqual(['guest', 'media', 'nas', 'router']);
  expect(media.affectedCount).toBe(0);
  expect(media.edges).toHaveLength(3);
});

it('keeps duplicate names ambiguous and counts dependants beyond the answer limit', () => {
  const guests = Array.from({ length: 65 }, (_, i) => ({ ...node(`machine-${i}`), name: 'Media' }));
  const large: InfrastructureView = {
    ...view,
    nodes: [node('host'), ...guests],
    edges: guests.map((g) => ({ from: g.id, to: 'host', kind: 'runs_on', evidence: 'host' })),
  };
  expect(mapAnswer(large, 'missing')).toMatchObject({ selection: 'missing', nodes: [] });
  expect(mapAnswer(large, 'media')).toMatchObject({ selection: 'ambiguous', affected: [], truncated: true });
  expect(mapAnswer(large, 'machine-4')).toMatchObject({ target: 'machine-4', selection: 'one' });
  const answer = mapAnswer(large, 'host');
  expect(answer).toMatchObject({ target: 'host', affectedCount: 65, truncated: true });
  expect(answer.nodes).toHaveLength(60);
  expect(answer.edges).toHaveLength(59);
});

it('keeps the names behind leading risks and gaps, and scopes advice to one interruption', () => {
  const risk = {
    nodeId: 'nas',
    affectedCount: 2,
    serviceCount: 2,
    workloadCount: 0,
    examples: ['media', 'guest'],
    gapCount: 1,
  };
  const gap = { nodeId: 'archive', area: 'backup', reason: 'permission' } as const;
  const large: InfrastructureView = {
    ...view,
    nodes: [...Array.from({ length: 70 }, (_, i) => node(`spare-${i}`)), ...view.nodes],
    risks: [risk],
    partial: true,
    gaps: [gap],
  };
  const overview = MCP_TOOLS.infrastructure_map.output.parse(mapAnswer(large));
  expect(overview).toMatchObject({ risks: [risk], gaps: [gap], truncated: true });
  if (overview.status !== 'ok') throw new Error('Expected the overview');
  expect(overview.nodes.map((n) => n.id)).toEqual(
    expect.arrayContaining(['nas', 'media', 'guest', 'archive']),
  );
  expect(mapAnswer(large, 'nas')).toMatchObject({ risks: [risk], gaps: [gap], partial: true });
  expect(mapAnswer(large, 'media')).toMatchObject({ risks: [], gaps: [], partial: false });
  expect(mapAnswer({ ...large, gaps: undefined }, 'media')).toMatchObject({ partial: true });
});

it('keeps the requested machine’s own missing readings and recurring problem ahead of its dependants', () => {
  const guests = Array.from({ length: 18 }, (_, i) => node(`guest-${i}`));
  const host = { ...node('host'), thingId: 'server:host' };
  const gap = { nodeId: host.id, area: 'host', reason: 'permission' } as const;
  const large: InfrastructureView = {
    ...view,
    nodes: [...guests, host],
    edges: guests.map((g) => ({ from: g.id, to: host.id, kind: 'runs_on', evidence: 'host' })),
    partial: true,
    gaps: [...guests.map((g) => ({ nodeId: g.id, area: 'activity', reason: 'timeout' }) as const), gap],
    problems: [...guests.map((g) => g.id), host.thingId].map((thingId) => ({
      thingId,
      name: thingId,
      check: null,
      subject: '',
      nature: 'down',
      count: 3,
      words: 'Not answering',
      firstAt: at,
      lastAt: at,
      active: false,
      changes: [],
      occurrences: [at],
      fixes: [],
    })),
  };
  const answer = mapAnswer(large, host.id);
  expect(answer.truncated).toBe(true);
  expect(answer.gaps?.[0]).toEqual(gap);
  expect(answer.problems[0]?.thingId).toBe(host.thingId);
  expect(large.problems[0]?.thingId).toBe('guest-0');
});
