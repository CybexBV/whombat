import { expect, it } from 'vitest';
import { type InfrastructureGraph, infrastructureImpact } from './infrastructure.js';

it('follows possible interruptions through storage and guests once, even in a cycle', () => {
  const graph: InfrastructureGraph = {
    at: '2026-10-12T10:00:00Z',
    partial: true,
    nodes: ['nas', 'drive', 'guest', 'media', 'archive', 'other'].map((id) => ({
      id,
      name: id,
      kind: 'service',
      status: 'unknown',
      activities: [],
    })),
    edges: [
      { from: 'drive', to: 'nas', kind: 'runs_on', evidence: 'host' },
      { from: 'guest', to: 'drive', kind: 'stores_on', evidence: 'mount' },
      { from: 'media', to: 'guest', kind: 'runs_on', evidence: 'connection' },
      { from: 'media', to: 'drive', kind: 'stores_on', evidence: 'mount' },
      { from: 'nas', to: 'media', kind: 'depends_on', evidence: 'settings' },
      { from: 'archive', to: 'drive', kind: 'backs_up_to', evidence: 'backup' },
      { from: 'other', to: 'archive', kind: 'runs_on', evidence: 'host' },
      { from: 'absent', to: 'nas', kind: 'runs_on', evidence: 'host' },
    ],
  };
  expect(infrastructureImpact(graph, ['nas']).affected.map((n) => n.id)).toEqual(['drive', 'guest', 'media']);
  const bulk = infrastructureImpact(graph, ['drive', 'guest', 'drive']);
  expect(bulk.roots.map((n) => n.id)).toEqual(['drive', 'guest']);
  expect(bulk.affected.map((n) => n.id)).toEqual(['media', 'nas']);
  expect(infrastructureImpact(graph, ['absent']).affected).toEqual([]);
  expect(infrastructureImpact(graph, ['archive']).affected.map((n) => n.id)).toEqual(['other']);
});
