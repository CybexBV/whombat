import {
  type InfrastructureEdge,
  type InfrastructureGraph,
  type InfrastructureNode,
  RecurringProblem,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { NO_QUIET, type QuietBook } from '../things/quiet/store';
import { type Observation, patternGroups } from './detection';
import type { ChangeEvidence } from './evidence';
import { sharedHistory } from './shared';

const now = new Date('2026-03-31T12:00Z');
const minute = 60_000;
const day = 24 * 60 * minute;
const starts = [3, 2, 1].map((ago) => now.getTime() - ago * day);
const target = 'connection:studio';
const photos = 'connection:photos';
const files = 'connection:files';
const storage = 'connection:archive';
const host = 'server:loft';
const router = 'connection:gateway';
const none = { changes: [], backups: [], locale: 'en' };
const watching = { available: () => true, watched: () => true };
const book: QuietBook = { of: () => NO_QUIET };

function incident(thingId: string, ms: number, patch: Partial<Observation> = {}): Observation {
  return {
    id: `${thingId}/${ms}`,
    thingId,
    burrowId: 'b_1',
    name: 'Old name',
    words: 'private',
    checkId: 'conn.answers',
    subject: '',
    nature: 'down',
    causeThing: null,
    downSince: null,
    downStretches: [],
    startedAt: new Date(ms),
    endedAt: new Date(ms + 5 * minute),
    ...patch,
  };
}

function node(id: string, kind: InfrastructureNode['kind'] = 'service'): InfrastructureNode {
  return {
    id,
    thingId: /^(connection|server):/.test(id) ? id : undefined,
    kind,
    name: id.split(':').at(-1) ?? id,
    status: 'up',
    activities: [],
  };
}

function edge(from: string, to: string, kind: InfrastructureEdge['kind'] = 'runs_on'): InfrastructureEdge {
  return { from, to, kind, evidence: 'settings' };
}

// Two services share storage through different guests. Another shares only the physical network.
const graph: InfrastructureGraph = {
  at: now.toISOString(),
  partial: true,
  nodes: [
    node(target),
    node(photos),
    node(files),
    node('vm', 'vm'),
    node('app', 'container'),
    node('pool', 'storage'),
    node(storage, 'storage'),
    node(host, 'server'),
    node('switch', 'network'),
    node(router, 'network'),
    node('connection:backup'),
    node('connection:child'),
  ],
  edges: [
    edge(target, 'app'),
    edge('app', 'vm'),
    edge('vm', host),
    edge('vm', 'pool', 'stores_on'),
    edge('pool', storage, 'depends_on'),
    edge(photos, storage, 'stores_on'),
    edge(host, 'switch', 'uses_network'),
    edge('vm', 'switch', 'uses_network'),
    edge('switch', router, 'uses_network'),
    edge(router, 'switch', 'uses_network'),
    edge(files, 'switch', 'uses_network'),
    edge('connection:child', target, 'depends_on'),
    edge('connection:backup', storage, 'backs_up_to'),
  ],
};

function investigate(
  others: Observation[],
  options: { graph?: InfrastructureGraph; subjects?: Observation[]; book?: QuietBook } = {},
) {
  const subjects = options.subjects ?? starts.map((ms) => incident(target, ms));
  const [pattern] = patternGroups(subjects, now, 'UTC');
  if (!pattern) throw new Error('Expected a pattern');
  const history = sharedHistory(
    options.graph ?? graph,
    [pattern],
    [...subjects, ...others],
    options.book ?? book,
    now,
  );
  return {
    ...history,
    read(evidence: ChangeEvidence = none, hosts: Parameters<typeof history.clues>[2] = watching) {
      const shared = history.clues(pattern, evidence, hosts);
      return RecurringProblem.parse({ ...pattern.problem, shared }).shared;
    },
  };
}

describe('possible common causes', () => {
  it('ranks the dependency with its own incidents first and explains the shared network only once', () => {
    const history = investigate(
      starts.flatMap((ms, i) => [
        incident(files, ms),
        incident('connection:backup', ms),
        incident('connection:child', ms),
        incident('connection:removed', ms),
        ...(i ? [incident(storage, ms), incident(photos, ms + minute)] : []),
      ]),
    );
    const changes = starts.flatMap((ms) => [
      { thingId: photos, kind: 'version' as const, seenAt: new Date(ms - minute) },
      { thingId: storage, kind: 'settings' as const, seenAt: new Date(ms - minute) },
      { thingId: router, kind: 'version' as const, seenAt: new Date(ms + minute) },
    ]);
    const result = history.read({ locale: 'nl', backups: [], changes });
    expect(result).toMatchObject([
      {
        nodeId: storage,
        name: 'archive',
        episodes: 2,
        incidents: 2,
        peers: [{ thingId: photos, name: 'photos', count: 2 }],
        changes: [{ words: expect.stringContaining('instellingen'), count: 3 }],
        lastAt: new Date(now.getTime() - day).toISOString(),
      },
      { nodeId: 'switch', episodes: 3, incidents: 0, peers: [{ thingId: files, count: 3 }], changes: [] },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/private|Old name/);
    expect(history.upstream.sort()).toEqual([host, storage, router].sort());
    expect(history.watch).toEqual([]);
  });

  it('attributes recorded backups and problems to the upstream server alone, even without another peer', () => {
    const history = investigate(starts.map((ms) => incident(host, ms, { checkId: null })));
    const backups = starts.flatMap((ms, i) => [
      { thingId: host, start: ms - 20 * minute, end: ms + (i ? minute : 0) },
      { thingId: 'server:other', start: ms - minute, end: ms + minute },
    ]);
    const evidence = { ...none, backups };
    expect(history.watch).toEqual([host]);
    expect(history.read(evidence)).toMatchObject([
      {
        nodeId: host,
        episodes: 0,
        peers: [],
        incidents: 3,
        changes: [{ count: 2, words: expect.stringContaining('backup') }],
      },
    ]);
    expect(history.read(evidence, { ...watching, watched: () => false })).toMatchObject([
      { nodeId: host, incidents: 0, changes: [{ count: 2 }] },
    ]);
    expect(history.read(evidence, { ...watching, available: () => false })).toEqual([]);
  });

  it('counts each episode once across paths and peers and keeps names from the current map', () => {
    const shared = {
      ...graph,
      edges: [...graph.edges, edge(files, storage, 'depends_on'), edge(photos, 'pool', 'stores_on')],
    };
    const result = investigate(
      starts.flatMap((ms, i) => [
        incident(storage, ms + minute),
        ...(i === 0 ? [] : [incident(photos, ms), incident(photos, ms + 2 * minute)]),
        ...(i === 2 ? [] : [incident(files, ms)]),
      ]),
      { graph: shared },
    ).read();
    expect(result).toMatchObject([
      {
        nodeId: storage,
        episodes: 3,
        incidents: 3,
        peers: [
          { thingId: files, count: 2 },
          { thingId: photos, count: 2 },
        ],
      },
      { nodeId: 'switch', episodes: 2, peers: [{ thingId: files, count: 2 }] },
    ]);
  });

  it('keeps an independent host and storage path even when the affected services are identical', () => {
    const separate = {
      ...graph,
      nodes: [...graph.nodes, node('vm-photos', 'vm')],
      edges: [...graph.edges, edge(photos, 'vm-photos'), edge('vm-photos', host)],
    };
    const result = investigate(
      starts.map((ms) => incident(photos, ms)),
      { graph: separate },
    ).read();
    expect(result?.map((c) => c.nodeId).sort()).toEqual([host, storage].sort());
    for (const clue of result ?? []) expect(clue.peers).toMatchObject([{ thingId: photos, count: 3 }]);
  });

  it('keeps distinct outages that overlapped a longer problem on the same host', () => {
    const disk = incident(host, now.getTime() - 4 * day, {
      checkId: 'host.disk.space_high',
      subject: 'archive',
      nature: 'problem',
      endedAt: null,
    });
    const outages = starts.map((ms) => incident(host, ms, { checkId: 'host.agent.heartbeat_missing' }));
    expect(investigate([disk, ...outages]).read()).toMatchObject([{ nodeId: host, incidents: 3 }]);
  });

  it('accepts a close onset or recent overlap, but ignores a long-running issue and time spent answering', () => {
    const matched = investigate(
      starts.flatMap((ms) => [
        incident(photos, ms - 12 * minute, { endedAt: new Date(ms + minute) }),
        incident(files, ms - 30 * minute, {
          downSince: new Date(ms + 4 * minute),
          endedAt: new Date(ms + 10 * minute),
        }),
        incident(host, ms - 12 * minute, {
          downStretches: [
            { from: new Date(ms - 12 * minute).toISOString(), to: new Date(ms - 10 * minute).toISOString() },
          ],
          endedAt: new Date(ms + 2 * minute),
        }),
        incident(router, ms - 60 * minute, { endedAt: new Date(ms + 10 * minute) }),
      ]),
    ).read();
    expect(matched?.map((c) => c.nodeId).sort()).toEqual([storage, 'switch'].sort());
  });

  it('does not recycle a peer outage during a flurry or promote isolated coincidences on a busy gateway', () => {
    const first = now.getTime() - day;
    const subjects = [0, 7, 14].map((n) => incident(target, first + n * minute));
    const long = incident(files, first, { endedAt: null });
    expect(investigate([long, long, incident(files, first + 8 * minute)], { subjects }).read()).toEqual([]);
    const others = Array.from({ length: 5 }, (_, i) => incident(target, first - i * day));
    expect(
      investigate([incident(files, first), incident(files, first - day)], { subjects: others }).read(),
    ).toEqual([]);
    const both = { ...graph, edges: [...graph.edges, edge(photos, 'switch', 'uses_network')] };
    expect(
      investigate([incident(photos, first), incident(files, first - day)], { graph: both }).read(),
    ).toEqual([]);
    const eight = Array.from({ length: 8 }, (_, i) => incident(target, first - i * day));
    const scattered = [photos, photos, files, files].map((id, i) => incident(id, first - i * day));
    expect(investigate(scattered, { subjects: eight, graph: both }).read()).toEqual([]);
    const differentDisks = starts.map((ms, index) =>
      incident(host, ms, { nature: 'problem', checkId: 'host.disk.space_high', subject: `disk-${index}` }),
    );
    expect(investigate(differentDisks).read()).toEqual([]);
  });

  it('budgets for peers of a shared proxy before unrelated servers and the subject’s own dependants', () => {
    const proxy = 'connection:proxy';
    const others = Array.from({ length: 200 }, (_, i) => node(`server:other-${i}`, 'server'));
    const users = Array.from({ length: 5 }, (_, i) => node(`connection:site-${i}`));
    const burst = {
      ...graph,
      nodes: [...graph.nodes, node(proxy), ...others, ...users],
      edges: [
        ...graph.edges,
        ...others.slice(0, 100).map((child) => edge(child.id, target, 'depends_on')),
        edge(target, proxy, 'depends_on'),
        ...users.map((u) => edge(u.id, proxy, 'depends_on')),
        edge(proxy, 'vm'),
      ],
    };
    const history = investigate(
      starts.flatMap((ms, i) => [
        ...others.map((n) => incident(n.id, ms)),
        ...(i ? users.map((n) => incident(n.id, ms)) : []),
      ]),
      { graph: burst },
    );
    expect(history.watch).toEqual([]);
    const result = history.read();
    expect(result).toMatchObject([{ nodeId: proxy, episodes: 2 }]);
    expect(result?.[0]?.peers).toHaveLength(3);
  });

  it('limits the list to the three strongest clues, checking watch switches on a bounded set of relevant hosts', () => {
    const hosts = Array.from({ length: 25 }, (_, i) => node(`server:upstream-${i}`, 'server'));
    const fleet = {
      ...graph,
      nodes: [...graph.nodes, ...hosts],
      edges: [...graph.edges, ...hosts.map((n) => edge(target, n.id, 'depends_on'))],
    };
    const history = investigate(
      starts.flatMap((ms, i) => [
        ...(i ? hosts.map((n) => incident(n.id, ms, { checkId: 'host.agent.heartbeat_missing' })) : []),
        incident(router, ms),
      ]),
      { graph: fleet },
    );
    expect(history.watch).toHaveLength(16);
    const result = history.read();
    expect(result).toHaveLength(3);
    expect(result?.[0]).toMatchObject({ nodeId: router, incidents: 3 });
  });

  it('drops known effects, held paths, stale links, and empty or missing maps', () => {
    const causes: QuietBook = {
      of: (thing) =>
        thing === storage
          ? {
              ...NO_QUIET,
              cause: {
                ownerId: 'b_1',
                thingId: thing,
                kind: 'quiet',
                causeThing: host,
                causeName: 'Loft',
                words: '',
                since: now,
                checkedAt: now,
              },
            }
          : NO_QUIET,
    };
    const rows = starts.flatMap((ms) => [
      incident(photos, ms),
      incident(storage, ms),
      incident(files, ms, { causeThing: host }),
      incident(router, ms, { nature: 'problem', checkId: null }),
    ]);
    expect(investigate(rows, { book: causes }).read()).toEqual([]);
    for (const nodes of [
      graph.nodes.filter((n) => n.id !== 'pool'),
      [],
      graph.nodes.filter((n) => n.id !== target),
    ])
      expect(investigate(rows, { graph: { ...graph, nodes } }).read()).toEqual([]);
  });
});
