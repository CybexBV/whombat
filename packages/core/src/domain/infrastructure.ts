/** An edge points from a thing to something it uses. No addresses, viewer names or raw settings travel with it. */
import { z } from 'zod';
import { ChangeWindow } from './care-plan.js';
import { Timestamp } from './common.js';

const NodeId = z.string().min(1).max(2048);
const Name = z.string().min(1).max(512);
const Fact = z.string().min(1).max(2000);

export const InfrastructureActivity = z.object({
  kind: z.enum(['streaming', 'recording', 'backup', 'transfer', 'task']),
  count: z.number().int().positive(),
  at: Timestamp,
});
export type InfrastructureActivity = z.infer<typeof InfrastructureActivity>;

export const InfrastructureNode = z.object({
  id: NodeId,
  name: Name,
  kind: z.enum(['server', 'vm', 'container', 'storage', 'network', 'service', 'device']),
  status: z.enum(['up', 'down', 'unknown']),
  thingId: NodeId.optional(),
  serverId: NodeId.optional(),
  guestId: NodeId.optional(),
  catalogId: NodeId.optional(),
  activities: z.array(InfrastructureActivity),
  observedAt: Timestamp.optional(),
});
export type InfrastructureNode = z.infer<typeof InfrastructureNode>;

export const InfrastructureEdge = z.object({
  from: NodeId,
  to: NodeId,
  kind: z.enum(['runs_on', 'stores_on', 'uses_network', 'backs_up_to', 'depends_on']),
  evidence: z.enum(['host', 'mount', 'network', 'connection', 'backup', 'settings']),
});
export type InfrastructureEdge = z.infer<typeof InfrastructureEdge>;

/** Missing nodeId means the missing information couldn't be tied to one part of the map. */
export const InfrastructureGap = z.object({
  nodeId: NodeId.optional(),
  area: z.enum([
    'host',
    'guest',
    'storage',
    'network',
    'placement',
    'connection',
    'device',
    'activity',
    'backup',
    'inventory',
  ]),
  reason: z.enum([
    'unavailable',
    'stale',
    'timeout',
    'permission',
    'ambiguous',
    'unsupported',
    'incomplete',
    'limit',
    'unlinked',
    'offline',
  ]),
  lastAt: Timestamp.optional(),
});
export type InfrastructureGap = z.infer<typeof InfrastructureGap>;

const Count = z.number().int().nonnegative();

/** Counts are for a possible interruption. The map doesn't prove whether failover works. */
export const InfrastructureRisk = z.object({
  nodeId: NodeId,
  affectedCount: Count,
  serviceCount: Count,
  workloadCount: Count,
  examples: z.array(NodeId).max(3),
  gapCount: Count,
});
export type InfrastructureRisk = z.infer<typeof InfrastructureRisk>;

export const InfrastructureGraph = z.object({
  nodes: z.array(InfrastructureNode),
  edges: z.array(InfrastructureEdge),
  /** A source was unavailable, incomplete or stale. Absence of a link or of activity isn't proof of safety. */
  partial: z.boolean(),
  gaps: z.array(InfrastructureGap).optional(),
  at: Timestamp,
});
export type InfrastructureGraph = z.infer<typeof InfrastructureGraph>;

const RelatedChange = z.object({ words: Fact, count: z.number().int().positive(), lastAt: Timestamp });

/** Counts refer to distinct episodes of the problem. A dependency today may have changed since then. */
export const InfrastructureClue = z.object({
  nodeId: NodeId,
  name: Name,
  kind: InfrastructureNode.shape.kind,
  episodes: Count,
  lastAt: Timestamp,
  peers: z.array(z.object({ thingId: NodeId, name: Name, count: z.number().int().positive() })),
  changes: z.array(RelatedChange),
  incidents: Count,
});
export type InfrastructureClue = z.infer<typeof InfrastructureClue>;

export const RecurringProblem = z.object({
  thingId: NodeId,
  name: Name,
  check: z.string().max(512).nullable(),
  subject: z.string().max(2048),
  nature: z.enum(['down', 'problem']),
  words: Fact,
  count: z.number().int().positive(),
  firstAt: Timestamp,
  lastAt: Timestamp,
  active: z.boolean(),
  occurrences: z.array(Timestamp),
  /** A repeated hour on the box's local clock. */
  hour: z.number().int().min(0).max(23).optional(),
  changes: z.array(RelatedChange),
  shared: z.array(InfrastructureClue).optional(),
  fixes: z.array(z.object({ words: Fact, at: Timestamp })),
  followUp: z
    .object({
      state: z.enum(['watching', 'returned', 'quiet', 'unknown']),
      startedAt: Timestamp,
      until: Timestamp,
      checkedAt: Timestamp.optional(),
    })
    .optional(),
  threadRootId: NodeId.optional(),
});
export type RecurringProblem = z.infer<typeof RecurringProblem>;

export const InfrastructureView = InfrastructureGraph.extend({
  problems: z.array(RecurringProblem),
  risks: z.array(InfrastructureRisk).optional(),
  changeWindow: ChangeWindow,
  timeZone: z.string().min(1).max(128),
});
export type InfrastructureView = z.infer<typeof InfrastructureView>;

/**
 * One pass for all the machines in a change. The same interruption can reach a service through a
 * host, storage and a switch together. A backup destination only affects the copy, not the source's clients.
 */
export function infrastructureImpact(graph: InfrastructureGraph, ids: Iterable<string>) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const roots: InfrastructureNode[] = [];
  const visited = new Set<string>();
  for (const id of ids) {
    const node = nodes.get(id);
    if (!node || visited.has(id)) continue;
    roots.push(node);
    visited.add(id);
  }
  const users = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind === 'backs_up_to') continue;
    const existing = users.get(edge.to);
    if (existing) existing.push(edge.from);
    else users.set(edge.to, [edge.from]);
  }
  const affected: InfrastructureNode[] = [];
  // Set iteration visits additions in insertion order, including dependants discovered along the way.
  for (const next of visited) {
    for (const from of users.get(next) ?? []) {
      if (visited.has(from)) continue;
      const node = nodes.get(from);
      if (!node) continue;
      visited.add(from);
      affected.push(node);
    }
  }
  const active = [...roots, ...affected].filter((node) => node.activities.length);
  const copies = new Set<string>();
  for (const edge of graph.edges) {
    if (
      edge.kind !== 'backs_up_to' ||
      !visited.has(edge.to) ||
      visited.has(edge.from) ||
      copies.has(edge.from)
    )
      continue;
    const source = nodes.get(edge.from);
    if (!source) continue;
    copies.add(edge.from);
    const activities = source.activities.filter((a) => a.kind === 'backup' || a.kind === 'transfer');
    if (activities.length) active.push({ ...source, activities });
  }
  return { roots, affected, active };
}
