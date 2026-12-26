/** Today's dependency paths help choose what to investigate. They can't establish yesterday's cause. */
import {
  type InfrastructureClue,
  type InfrastructureGraph,
  type InfrastructureNode,
  infrastructureDependencies,
  infrastructureImpact,
  thingId,
} from '@whombat/core';
import type { QuietBook } from '../things/quiet/store';
import { holdOf, windowHolds } from '../things/quiet/windows';
import { displayWords, type Observation, type Pattern } from './detection';
import { type ChangeEvidence, nearbyChanges } from './evidence';
import type { serverEvidence } from './servers';
import { independentIncidents, type Match, matchesFor } from './shared-episodes';

type Hosts = Pick<Awaited<ReturnType<typeof serverEvidence>>, 'available' | 'watched'>;
type Peer = InfrastructureClue['peers'][number];

const PEER_LIMIT = 64;
const EXTRA_HOST_LIMIT = 16;
const EXAMPLES = 3;

interface Source {
  node: InfrastructureNode;
  matches: Match[];
  dependencies: Set<string>;
}

interface Inquiry {
  dependencies: Set<string>;
  incidents: Map<string, Match[]>;
  peers: Source[];
}

function visible(node: InfrastructureNode, book: QuietBook, now: Date) {
  if (node.thingId && holdOf(book.of(node.thingId), now)) return false;
  if (!node.serverId || !node.guestId) return true;
  const host = book.of(thingId('server', node.serverId));
  return !holdOf(host, now) && !host.windows?.some((w) => w.guestId === node.guestId && windowHolds(w, now));
}

/** Reuse the same path for all checks of a thing. Only walk peers whose incident times actually match. */
export function sharedHistory(
  graph: InfrastructureGraph,
  patterns: readonly Pattern[],
  rows: readonly Observation[],
  book: QuietBook,
  now: Date,
) {
  const map = { ...graph, nodes: graph.nodes.filter((node) => visible(node, book, now)) };
  const nodes = new Map(map.nodes.map((node) => [node.id, node]));
  const things = new Map(map.nodes.flatMap((node) => (node.thingId ? [[node.thingId, node] as const] : [])));
  const history = independentIncidents(
    rows.filter((row) => things.has(row.thingId)),
    now,
  );
  const paths = new Map<string, Set<string>>();
  function path(node: InfrastructureNode) {
    let found = paths.get(node.id);
    if (!found) {
      found = infrastructureDependencies(map, [node.id]);
      paths.set(node.id, found);
    }
    return found;
  }
  const inquiries = new Map<Pattern, Inquiry>();
  const upstream = new Set<string>();
  const watch = new Set<string>();
  const peerThings = new Set<string>();
  for (const pattern of patterns) {
    const subject = things.get(pattern.problem.thingId);
    if (!subject) continue;
    const dependencies = path(subject);
    if (!dependencies.size) continue;
    const incidents = matchesFor(pattern, history);
    for (const id of dependencies) {
      const thing = nodes.get(id)?.thingId;
      if (!thing) continue;
      upstream.add(thing);
      if (incidents.has(thing)) watch.add(thing);
    }
    // Restrict the budget to other users of these dependencies, even during a fleet-wide burst.
    let users: Set<string> | undefined;
    const peers: Source[] = [];
    for (const [thing, matches] of [...incidents].sort((a, b) => b[1].length - a[1].length)) {
      const node = things.get(thing);
      if (!node || dependencies.has(node.id)) continue;
      if (!peerThings.has(thing) && peerThings.size >= PEER_LIMIT) continue;
      if (!users) {
        users = new Set(infrastructureImpact(map, dependencies).affected.map((user) => user.id));
        // The subject's own dependants are not independent peers.
        for (const child of infrastructureImpact(map, [subject.id]).affected) users.delete(child.id);
      }
      if (!users.has(node.id)) continue;
      peerThings.add(thing);
      peers.push({ node, matches, dependencies: path(node) });
    }
    inquiries.set(pattern, { dependencies, incidents, peers });
  }
  return {
    upstream: [...upstream],
    watch: [...new Set([...watch, ...peerThings])]
      .filter((thing) => thing.startsWith('server:'))
      .slice(0, EXTRA_HOST_LIMIT),
    clues(pattern: Pattern, evidence: ChangeEvidence, hosts: Hosts) {
      const inquiry = inquiries.get(pattern);
      return inquiry ? ranked(pattern, inquiry, map, nodes, evidence, hosts) : [];
    },
  };
}

/** Two different warnings on the same host don't establish a repeated problem. */
function matchedEpisodes(matches: readonly Match[], hosts: Hosts) {
  const starts = new Set<number>();
  const lines = new Map<string, Set<number>>();
  for (const { row, line, episode } of matches) {
    if (!hosts.watched({ thingId: row.thingId, check: row.checkId, subject: row.subject })) continue;
    starts.add(episode);
    const seen = lines.get(line) ?? new Set<number>();
    seen.add(episode);
    lines.set(line, seen);
  }
  return { starts, strongest: Math.max(0, ...[...lines.values()].map((times) => times.size)) };
}

function byThing<T extends { thingId: string }>(items: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(item.thingId) ?? [];
    group.push(item);
    groups.set(item.thingId, group);
  }
  return groups;
}

function ranked(
  pattern: Pattern,
  inquiry: Inquiry,
  graph: InfrastructureGraph,
  nodes: ReadonlyMap<string, InfrastructureNode>,
  evidence: ChangeEvidence,
  hosts: Hosts,
) {
  const changes = byThing(evidence.changes);
  const backups = byThing(evidence.backups);
  const others = inquiry.peers
    .flatMap(({ node, matches, dependencies }) => {
      const { starts, strongest } = matchedEpisodes(matches, hosts);
      const name = displayWords(node.name);
      if (!node.thingId || !name || !starts.size) return [];
      const peer: Peer = { thingId: node.thingId, name, count: starts.size };
      return [{ peer, starts, strongest, dependencies }];
    })
    .sort(
      (a, b) =>
        b.strongest - a.strongest ||
        b.peer.count - a.peer.count ||
        a.peer.thingId.localeCompare(b.peer.thingId),
    );
  const candidates: { clue: InfrastructureClue; direct: boolean }[] = [];
  // Require coverage of at least half the episodes by repeated observations. A one-off can add context.
  const minimum = Math.max(2, Math.ceil(pattern.episodes.length / 2));
  for (const id of inquiry.dependencies) {
    const node = nodes.get(id);
    if (!node || (node.thingId && !hosts.available(node.thingId))) continue;
    const own = node.thingId ? matchedEpisodes(inquiry.incidents.get(node.thingId) ?? [], hosts) : undefined;
    const nearby = node.thingId
      ? nearbyChanges(pattern, {
          locale: evidence.locale,
          changes: changes.get(node.thingId) ?? [],
          backups: backups.get(node.thingId) ?? [],
        })
      : undefined;
    const related = others.filter((peer) => peer.dependencies.has(id));
    const direct = (own?.strongest ?? 0) >= minimum || (nearby?.changes[0]?.count ?? 0) >= minimum;
    if (!direct && (related[0]?.strongest ?? 0) < minimum) continue;
    const name = displayWords(node.name);
    if (!name) continue;
    const episodes = new Set(related.flatMap(({ starts }) => [...starts]));
    const clue: InfrastructureClue = {
      nodeId: id,
      kind: node.kind,
      name,
      episodes: episodes.size,
      lastAt: new Date(Math.max(...episodes, ...(own?.starts ?? []), nearby?.lastEpisode ?? 0)).toISOString(),
      incidents: own?.starts.size ?? 0,
      changes: nearby?.changes ?? [],
      peers: related.slice(0, EXAMPLES).map(({ peer }) => peer),
    };
    candidates.push({ clue, direct });
  }
  // Prefer evidence on the dependency itself. For the same peers on a whole chain, keep the strongest
  // lead, or the nearest shared item when the evidence is identical (paths are in breadth-first order).
  candidates.sort(
    ({ clue: a, direct: left }, { clue: b, direct: right }) =>
      Number(right) - Number(left) ||
      b.incidents - a.incidents ||
      (b.changes[0]?.count ?? 0) - (a.changes[0]?.count ?? 0) ||
      b.episodes - a.episodes ||
      b.peers.length - a.peers.length ||
      b.lastAt.localeCompare(a.lastAt),
  );
  const result: InfrastructureClue[] = [];
  const covered: { path: Set<string>; peers: Set<string> }[] = [];
  for (const { clue, direct } of candidates) {
    if (
      !direct &&
      covered.some(
        ({ path, peers }) => path.has(clue.nodeId) && clue.peers.every((p) => peers.has(p.thingId)),
      )
    )
      continue;
    result.push(clue);
    if (result.length === EXAMPLES) break;
    // Shared storage and a shared host can be separate leads even with the very same peers.
    if (!clue.peers.length || candidates.length === 1) continue;
    const path = infrastructureDependencies(graph, [clue.nodeId]);
    for (const child of infrastructureImpact(graph, [clue.nodeId]).affected) path.add(child.id);
    covered.push({ path, peers: new Set(clue.peers.map((peer) => peer.thingId)) });
  }
  return result;
}
