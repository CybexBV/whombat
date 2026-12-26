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
