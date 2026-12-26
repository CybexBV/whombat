import {
  type InfrastructureClue,
  InfrastructureGap,
  type InfrastructureGraph,
  type InfrastructureNode,
  type InfrastructureRisk,
  type InfrastructureView,
  type RecurringProblem,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  infrastructureAskSubject,
  infrastructureDetail,
  infrastructureGapsFor,
  infrastructureHref,
  infrastructurePath,
  infrastructureRiskRows,
  infrastructureRiskSources,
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

  it('finds the shortest dependency path even when a longer route comes first or a backup is closer', () => {
    const disk: InfrastructureNode = {
      kind: 'storage',
      id: 'disk',
      name: 'Photos',
      status: 'up',
      activities: [],
    };
    const router: InfrastructureNode = {
      kind: 'network',
      id: 'router',
      name: 'Router',
      status: 'up',
      activities: [],
    };
    const view: InfrastructureGraph = {
      ...graph,
      nodes: [...graph.nodes, disk, router],
      edges: [
        ...graph.edges,
        { from: host.id, to: router.id, kind: 'uses_network', evidence: 'network' },
        { from: service.id, to: router.id, kind: 'backs_up_to', evidence: 'backup' },
        { from: service.id, to: disk.id, kind: 'stores_on', evidence: 'mount' },
        { from: disk.id, to: router.id, kind: 'uses_network', evidence: 'network' },
        { from: guest.id, to: service.id, kind: 'depends_on', evidence: 'settings' },
      ],
    };
    expect(infrastructurePath(view, service.id, router.id)).toEqual([service, disk, router]);
    expect(infrastructurePath(view, service.id, host.id)).toEqual([service, guest, host]);
    expect(infrastructurePath(view, router.id, service.id)).toEqual([]);
    expect(infrastructurePath(view, host.id, host.id)).toEqual([host]);
  });

  it('stops at cycles, broken links and backup destinations', () => {
    const view: InfrastructureGraph = {
      ...graph,
      edges: [
        { from: service.id, to: guest.id, kind: 'runs_on', evidence: 'connection' },
        { from: guest.id, to: service.id, kind: 'depends_on', evidence: 'settings' },
        { from: guest.id, to: host.id, kind: 'backs_up_to', evidence: 'backup' },
        { from: guest.id, to: 'missing', kind: 'uses_network', evidence: 'network' },
        { from: 'missing', to: host.id, kind: 'depends_on', evidence: 'settings' },
      ],
    };
    expect(infrastructurePath(view, service.id, host.id)).toEqual([]);
    expect(infrastructurePath(view, guest.id, 'missing')).toEqual([]);
    expect(infrastructurePath(view, 'missing', 'missing')).toEqual([]);
  });

  it('shows every gap in the overview and only relevant ones for a change', () => {
    const gaps: InfrastructureGap[] = [
      { nodeId: host.id, area: 'host', reason: 'stale', lastAt: at },
      { nodeId: service.id, area: 'activity', reason: 'timeout' },
      { area: 'network', reason: 'limit' },
    ];
    const view = { ...graph, partial: true, gaps };
    expect(infrastructureGapsFor(view)).toEqual(gaps);
    expect(infrastructureGapsFor({ ...view, gaps: [...gaps, ...gaps] })).toEqual(gaps);
    expect(infrastructureGapsFor(view, host.id)).toEqual(gaps);
    expect(infrastructureGapsFor(view, guest.id)).toEqual(gaps.slice(1));
  });

  it('keeps an older box’s partial warning even without individual readings', () => {
    const legacy = { ...graph, partial: true };
    const unknown = [{ area: 'inventory', reason: 'incomplete' }];
    expect(infrastructureGapsFor(legacy)).toEqual(unknown);
    expect(infrastructureGapsFor({ ...legacy, gaps: [] })).toEqual(unknown);
    expect(infrastructureGapsFor(legacy, service.id)).toEqual(unknown);
    expect(infrastructureGapsFor(graph)).toEqual([]);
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

describe('infrastructure risk search', () => {
  const apps: InfrastructureNode[] = ['Calendar', 'Photos', 'Mail'].map((name) => ({
    id: name,
    name,
    kind: 'service',
    status: 'up',
    activities: [],
  }));
  const risk: InfrastructureRisk = {
    nodeId: host.id,
    affectedCount: 5,
    serviceCount: 4,
    workloadCount: 0,
    examples: ['Calendar', 'Mail', 'Photos'],
    gapCount: 0,
  };
  const view: InfrastructureView = {
    ...graph,
    nodes: [
      ...graph.nodes,
      ...apps,
      { id: 'archive', name: 'Archive', kind: 'server', status: 'up', activities: [] },
    ],
    edges: [
      ...graph.edges,
      ...apps.map(({ id }) => ({ from: id, to: host.id, kind: 'runs_on', evidence: 'connection' }) as const),
      { from: 'archive', to: host.id, kind: 'backs_up_to', evidence: 'backup' },
    ],
    risks: [{ ...risk, nodeId: 'gone' }, risk],
    problems: [],
    changeWindow: { start: '00:00', end: '02:00' },
    timeZone: zone,
  };

  it('keeps the original rank when an indirect match is outside the named examples', () => {
    const { rows, matches } = infrastructureRiskRows(view, ' GARDEN ');
    expect(rows).toEqual([{ node: host, risk, rank: 2 }]);
    expect(matches).toEqual(new Set([service.id]));
    expect(infrastructureRiskSources(view, risk, matches).map((node) => node.name)).toEqual([
      service.name,
      'Calendar',
      'Mail',
    ]);
    expect(infrastructureRiskRows(view, 'virtuele', 'nl').rows).toEqual(rows);
    expect(infrastructureRiskRows(view, host.name).rows).toEqual(rows);
    expect(infrastructureRiskRows(view, 'Archive').rows).toEqual([]);
    expect(infrastructureRiskRows(view, 'nothing here')).toMatchObject({ rows: [], matches: new Set() });
  });

  it('limits paths to three distinct affected items and ignores missing or backup-only sources', () => {
    const { matches } = infrastructureRiskRows(view, ' ');
    expect(matches).toBeNull();
    expect(infrastructureRiskSources(view, risk, matches).map((node) => node.name)).toEqual(risk.examples);
    const all = new Set(view.nodes.map((node) => node.id));
    const sources = infrastructureRiskSources(view, risk, all);
    expect(new Set(sources.map((node) => node.id)).size).toBe(3);
    expect(sources).toHaveLength(3);
    const stale = { ...risk, examples: ['gone', 'archive', service.id] };
    expect(infrastructureRiskSources(view, stale, new Set([service.id, host.id]))).toEqual([service]);
    expect(infrastructureRiskRows({ ...view, risks: undefined }, '').rows).toEqual([]);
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

  it('summarises current reports separately from past incidents and missing readings', () => {
    const view: InfrastructureView = {
      ...graph,
      problems: [],
      timeZone: zone,
      changeWindow: { start: '02:00', end: '04:00' },
    };
    const active = { ...problem, active: true };
    for (const t of [infrastructureText('en'), infrastructureText('nl')]) {
      expect(t.summary(view)).toBe(t.noProblems);
      expect(t.summary({ ...view, problems: [problem] })).toBe(t.pastProblems);
      const current = { ...view, problems: [problem, active] };
      expect(t.summary(current)).toContain(host.name);
      expect(t.summary({ ...current, problems: [active, { ...active, name: 'Garden' }] })).toContain('2');
      expect(t.summary({ ...view, partial: true })).toBe(t.partial);
      expect(t.summary({ ...current, partial: true })).toContain(host.name);
      expect(t.summary({ ...view, partial: true, gaps: [{ area: 'host', reason: 'offline' }] })).toContain(
        t.beforeChanges,
      );
      expect(t.summary(current, true)).toBe(t.stale);
    }
  });

  it('explains each missing reading and suggests a check without exposing internal keys', () => {
    const en = infrastructureText('en-GB');
    const nl = infrastructureText('nl-NL');
    for (const area of InfrastructureGap.shape.area.options) {
      for (const reason of InfrastructureGap.shape.reason.options) {
        const gap = { area, reason, nodeId: guest.id, lastAt: at };
        expect(en.gapReason(gap)).not.toBe(nl.gapReason(gap));
        expect(en.gapAction(gap)).not.toBe(nl.gapAction(gap));
        for (const t of [en, nl]) {
          expect(t.gapReason(gap)).toContain(t.gapArea[area]);
          expect(t.gapReason(gap)).not.toContain(guest.id);
          expect(t.gapAction(gap)).toBeTruthy();
        }
      }
    }
    expect(en.gapAction({ area: 'activity', reason: 'unsupported' })).toContain('recordings');
    expect(nl.gapAction({ area: 'activity', reason: 'permission' })).toContain('leesrechten');
    expect(en.gapAction({ area: 'placement', reason: 'ambiguous' })).toContain('select');
    expect(nl.gapAction({ area: 'backup', reason: 'unlinked' })).toContain('back-ups');
    expect(en.gapsCount(1)).toBe('1 missing reading');
    expect(nl.gapsCount(2)).toBe('2 ontbrekende metingen');
  });

  it('distinguishes all affected items from services and other endpoints in both languages', () => {
    const risk: InfrastructureRisk = {
      nodeId: host.id,
      affectedCount: 6,
      serviceCount: 2,
      workloadCount: 1,
      examples: [service.id],
      gapCount: 0,
    };
    const en = infrastructureText();
    const nl = infrastructureText('nl');
    expect(en.riskSummary(risk)).toMatch(/6 items.*2 services.*1 machine/);
    expect(nl.riskSummary(risk)).toMatch(/6 onderdelen.*2 diensten.*1 machine/);
    expect(en.riskSummary({ ...risk, serviceCount: 1, workloadCount: 0 })).toMatch(/1 service$/);
    expect(nl.riskSummary({ ...risk, workloadCount: 2 })).toContain('machines');
    expect(en.riskUses(risk)).toMatch(/^2 services.*1 machine/);
    expect(nl.riskUses({ ...risk, serviceCount: 0 })).toBe(nl.workloads(1));
    expect(en.risksHint).toContain('take over');
    expect(nl.risksHint).toContain('overneemt');
  });

  it('keeps overlapping episodes, each peer and the dependency’s own incidents separate', () => {
    const peer = { name: service.name, thingId: service.id, count: 2 };
    const clue: InfrastructureClue = {
      nodeId: host.id,
      name: host.name,
      kind: host.kind,
      episodes: 3,
      incidents: 1,
      peers: [peer],
      changes: [],
      lastAt: at,
    };
    for (const t of [infrastructureText('en'), infrastructureText('nl')]) {
      expect(t.clueSummary(clue)).toContain('3');
      expect(t.cluePeer(peer)).toContain('Garden · 2');
      expect(t.clueIncident(clue.incidents)).toContain('1');
      expect(t.clueSummary({ ...clue, episodes: 0, peers: [] })).toBe('');
    }
    expect(infrastructureText().cluePeer(peer)).toContain('2 times');
    expect(infrastructureText('nl').cluePeer(peer)).toContain('2 keer');
  });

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
