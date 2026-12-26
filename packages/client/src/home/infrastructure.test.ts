import type { InfrastructureGraph, InfrastructureNode, RecurringProblem } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  infrastructureAskSubject,
  infrastructureDetail,
  infrastructureHref,
  infrastructureRows,
  infrastructureText,
} from './infrastructure';

const at = '2026-03-13T23:15:00Z';
const zone = 'Europe/Amsterdam';
const host: InfrastructureNode = {
  id: 'server:rack',
  name: 'Rack',
  status: 'up',
  kind: 'server',
  thingId: 'server:rack',
  activities: [],
};
const guest: InfrastructureNode = {
  id: 'server:rack/guest/pve%3A1',
  name: 'Media',
  status: 'unknown',
  kind: 'vm',
  serverId: 'rack',
  guestId: 'pve:1',
  activities: [],
};
const service: InfrastructureNode = {
  id: 'connection:con_cam',
  name: 'Garden',
  status: 'up',
  kind: 'service',
  thingId: 'connection:con_cam',
  activities: [
    { kind: 'recording', count: 2, at },
    { kind: 'backup', count: 1, at },
  ],
};
const graph: InfrastructureGraph = {
  at,
  partial: false,
  nodes: [service, guest, host],
  edges: [
    { from: service.id, to: guest.id, kind: 'runs_on', evidence: 'connection' },
    { from: guest.id, to: host.id, kind: 'runs_on', evidence: 'host' },
    { from: guest.id, to: 'missing', kind: 'uses_network', evidence: 'network' },
  ],
};

describe('infrastructure map', () => {
  it('searches names, localized kinds and activity without changing graph order', () => {
    expect(infrastructureRows(graph).map((r) => r.node)).toEqual([host, guest, service]);
    expect(infrastructureRows(graph, ' rack  ')[0]?.node).toBe(host);
    expect(infrastructureRows(graph, 'VM')[0]).toMatchObject({ node: guest, level: 'learning' });
    expect(infrastructureRows(graph, 'virtuele', 'nl')[0]?.node).toBe(guest);
    expect(infrastructureRows(graph, 'nemen op', 'nl')[0]?.activity).toBe('2 camera’s nemen op · 1 back-up');
    expect(graph.nodes[0]).toBe(service);
  });

  it('shows direct links in both directions, keeps indirect impact, and skips missing nodes', () => {
    const detail = infrastructureDetail(graph, guest.id);
    expect(detail?.dependsOn).toEqual([{ node: host, edge: graph.edges[1] }]);
    expect(detail?.usedBy).toEqual([{ node: service, edge: graph.edges[0] }]);
    expect(infrastructureDetail(graph, host.id)?.affected).toEqual([guest, service]);
    expect(infrastructureDetail(graph, 'missing')).toBeNull();
  });

  it('shows only the backup activity of a source when changing its destination', () => {
    const view: InfrastructureGraph = {
      ...graph,
      edges: [{ from: service.id, to: host.id, kind: 'backs_up_to', evidence: 'backup' }],
    };
    const detail = infrastructureDetail(view, host.id);
    expect(detail?.active).toEqual([{ ...service, activities: [service.activities[1]] }]);
    expect(detail?.affected).toEqual([]);
    expect(infrastructureDetail(view, service.id)?.active).toEqual([service]);
  });

  it('links to real pages and scopes a chat only to a thing of its own', () => {
    expect(infrastructureHref(guest)).toBe('/things/server%3Arack?guest=pve%3A1');
    expect(infrastructureHref({ ...guest, kind: 'storage', guestId: undefined })).toBe(
      '/things/server%3Arack?tab=storage',
    );
    expect(infrastructureHref(service)).toBe('/things/connection%3Acon_cam');
    expect(infrastructureAskSubject(service)).toEqual({ kind: 'connection', id: 'con_cam', name: 'Garden' });
    expect(infrastructureAskSubject({ ...guest, thingId: guest.id })).toBeNull();
    expect(infrastructureHref({ ...service, thingId: undefined })).toBeNull();
  });
});

describe('infrastructure words', () => {
  const problem: RecurringProblem = {
    thingId: host.id,
    name: host.name,
    check: null,
    subject: '',
    nature: 'down',
    words: 'Offline',
    count: 3,
    firstAt: '2026-03-01T23:15:00Z',
    lastAt: at,
    occurrences: [at, '2026-03-06T23:15:00Z', '2026-03-01T23:15:00Z'],
    hour: 0,
    active: false,
    changes: [],
    fixes: [],
  };

  it('uses the box’s time for dates and preserves a midnight pattern without inventing a missing one', () => {
    const t = infrastructureText('en');
    expect(t.date(at, zone)).toBe('14 Mar, 00:15');
    expect(t.pattern(problem, zone)).toContain('00:00–01:00');
    expect(t.pattern({ ...problem, hour: 23 }, zone)).toContain('23:00–00:00');
    expect(t.pattern({ ...problem, hour: undefined }, zone)).not.toContain('00:00');
    expect(t.window({ changeWindow: { start: '23:00', end: '01:00' }, timeZone: zone })).toBe(
      '23:00–01:00 · Europe/Amsterdam',
    );
    expect(infrastructureText('nl').pattern(problem, zone)).toContain('14 mrt');
    expect(t.fixQuestion(problem)).toContain('Rack');
    expect(t.fixQuestion(problem)).toContain('Offline');
    expect(t.question(service)).toContain('Garden');
  });

  it('dates the watch by its end and the uncertainty or repeat by the original fix', () => {
    const t = infrastructureText('nl-NL');
    const watch = { startedAt: at, until: '2026-03-20T23:15:00Z' };
    for (const state of ['watching', 'quiet'] as const)
      expect(t.follow({ ...watch, state }, zone)).toContain('21 mrt');
    for (const state of ['unknown', 'returned'] as const)
      expect(t.follow({ ...watch, state }, zone)).toContain('14 mrt');
  });
});
