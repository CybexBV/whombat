import type {
  InfrastructureActivity,
  InfrastructureGap,
  InfrastructureGraph,
  InfrastructureNode,
  InfrastructureRisk,
} from './infrastructure.js';

// Put work that could lose a copy ahead of other interruptions, regardless of report order.
const ADVICE_ORDER = ['backup', 'transfer', 'task', 'recording', 'streaming'] as const;

/** Callers supply only fresh activity in the scope of the proposed change. */
export function infrastructureAdvice(kinds: Iterable<InfrastructureActivity['kind']>) {
  const active = new Set(kinds);
  return ADVICE_ORDER.find((kind) => active.has(kind));
}

interface Vertex {
  node: InfrastructureNode;
  uses: Vertex[];
  users: Vertex[];
  copies: Vertex[];
}

function index(graph: InfrastructureGraph) {
  const vertices = new Map<string, Vertex>();
  for (const node of graph.nodes) vertices.set(node.id, { node, uses: [], users: [], copies: [] });
  for (const edge of graph.edges) {
    const user = vertices.get(edge.from);
    const dependency = vertices.get(edge.to);
    if (!user || !dependency || user === dependency) continue;
    if (edge.kind === 'backs_up_to') dependency.copies.push(user);
    else {
      user.uses.push(dependency);
      dependency.users.push(user);
    }
  }
  return vertices;
}

function walk(vertices: Map<string, Vertex>, ids: Iterable<string>, direction: 'uses' | 'users') {
  const visited = new Set(ids);
  for (const id of visited) {
    for (const next of vertices.get(id)?.[direction] ?? []) visited.add(next.node.id);
  }
  return visited;
}

/** Everything the named items rely on, excluding the items themselves even when paths loop back. */
export function infrastructureDependencies(graph: InfrastructureGraph, ids: Iterable<string>): Set<string> {
  const roots = new Set(ids);
  const dependencies = walk(index(graph), roots, 'uses');
  for (const id of roots) dependencies.delete(id);
  return dependencies;
}

function gapsIn(
  graph: InfrastructureGraph,
  vertices: Map<string, Vertex>,
  scope: Set<string>,
): InfrastructureGap[] {
  if (!graph.gaps?.length) return graph.partial ? [{ area: 'inventory', reason: 'incomplete' }] : [];
  // A copy can be interrupted even when its activity reading is missing. Don't follow its source's users.
  const copies = new Set<string>();
  const taskHosts = new Set<string>();
  function includeGuestTasks({ kind, serverId, guestId }: InfrastructureNode) {
    // Platform-specific task gaps are on the guests themselves. Fall back to the host only for
    // guests without a platform, where we can't rule out a missing reading for this guest.
    if (serverId && (kind === 'vm' || kind === 'container') && !guestId?.includes(':'))
      taskHosts.add(serverId);
  }
  for (const id of scope) {
    const vertex = vertices.get(id);
    if (!vertex) continue;
    includeGuestTasks(vertex.node);
    for (const source of vertex.copies) {
      copies.add(source.node.id);
      includeGuestTasks(source.node);
    }
  }
  const seen = new Set<string>();
  return graph.gaps.filter(({ area, reason, nodeId }) => {
    if (nodeId && !scope.has(nodeId)) {
      const node = vertices.get(nodeId)?.node;
      const host =
        area === 'activity' && node?.kind === 'server' && node.serverId && taskHosts.has(node.serverId);
      const copy = copies.has(nodeId) && (area === 'backup' || area === 'activity');
      if (!host && !copy) return false;
    }
    const key = `${area}:${reason}:${nodeId ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Warnings for this interruption and readings that couldn't be scoped to any part of the map. */
export function infrastructureGaps(graph: InfrastructureGraph, ids: Iterable<string>): InfrastructureGap[] {
  const vertices = index(graph);
  const targets = new Set(ids);
  const gaps = gapsIn(graph, vertices, walk(vertices, targets, 'users'));
  // A confirmation may show just one warning. Keep the requested items first, in reading order.
  return gaps.sort((a, b) => Number(targets.has(b.nodeId ?? '')) - Number(targets.has(a.nodeId ?? '')));
}

interface Component {
  members: Vertex[];
  uses: Set<Component>;
  carriesLoad: boolean;
  mask: number;
  serviceCount: number;
  workloadCount: number;
}

/** Collapse cycles in two iterative passes (Kosaraju). Each group precedes all its dependencies. */
function components(vertices: Iterable<Vertex>): Component[] {
  const seen = new Set<Vertex>();
  const finished: Vertex[] = [];
  for (const start of vertices) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [{ vertex: start, next: 0 }];
    for (let frame = stack.at(-1); frame; frame = stack.at(-1)) {
      const next = frame.vertex.uses[frame.next++];
      if (!next) {
        finished.push(frame.vertex);
        stack.pop();
      } else if (!seen.has(next)) {
        seen.add(next);
        stack.push({ vertex: next, next: 0 });
      }
    }
  }
  const groups: Component[] = [];
  const assigned = new Map<Vertex, Component>();
  for (const start of finished.reverse()) {
    if (assigned.has(start)) continue;
    const group: Component = {
      members: [start],
      uses: new Set(),
      carriesLoad: false,
      mask: 0,
      serviceCount: 0,
      workloadCount: 0,
    };
    groups.push(group);
    assigned.set(start, group);
    for (const vertex of group.members) {
      for (const user of vertex.users) {
        const previous = assigned.get(user);
        if (!previous) {
          assigned.set(user, group);
          group.members.push(user);
        } else if (previous !== group) previous.uses.add(group);
      }
    }
  }
  return groups;
}

/** One bit per endpoint, reused after each batch. Multiple paths merge without counting anyone twice. */
function count(groups: Component[], sources: Component[], field: 'serviceCount' | 'workloadCount') {
  for (let i = 0; i < sources.length; i += 32) {
    for (const [bit, source] of sources.slice(i, i + 32).entries()) source.mask |= 1 << bit;
    for (const group of groups) {
      if (!group.mask) continue;
      for (const dependency of group.uses) dependency.mask |= group.mask;
      for (let bits = group.mask; bits; bits &= bits - 1) group[field]++;
      group.mask = 0;
    }
  }
}

function byName(a: InfrastructureNode, b: InfrastructureNode) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

// DNS and storage connections are services too. The individual switches and mounts have no connection of their own.
function isService(node: InfrastructureNode) {
  return (
    node.kind === 'service' ||
    ((node.kind === 'network' || node.kind === 'storage') && node.thingId?.startsWith('connection:') === true)
  );
}

function score(groups: Component[]) {
  const services: Component[] = [];
  const workloads: Component[] = [];
  const examples: InfrastructureNode[] = [];
  for (const group of groups) {
    for (const { node } of group.members) {
      if (!isService(node)) continue;
      services.push(group);
      examples.push(node);
      group.carriesLoad = true;
    }
    // A service, its guest and its host are one use. A guest without a known service still matters.
    if (!group.carriesLoad) {
      // A loop alone doesn't establish that several independent workloads rely on the same machine.
      const endpoint = group.members
        .map(({ node }) => node)
        .filter(({ kind }) => kind !== 'storage' && kind !== 'network')
        .sort(byName)[0];
      if (endpoint) {
        workloads.push(group);
        examples.push(endpoint);
        group.carriesLoad = true;
      }
    }
    if (group.carriesLoad) for (const dependency of group.uses) dependency.carriesLoad = true;
  }
  count(groups, services, 'serviceCount');
  count(groups, workloads, 'workloadCount');
  return examples.sort((a, b) => Number(isService(b)) - Number(isService(a)) || byName(a, b));
}

/** Rank known shared dependencies. Only the first twenty need the full interruption and warning details. */
export function infrastructureRisks(graph: InfrastructureGraph): InfrastructureRisk[] {
  const vertices = index(graph);
  const groups = components(vertices.values());
  const examples = score(groups);
  const ranked: { node: InfrastructureNode; serviceCount: number; workloadCount: number }[] = [];
  for (const group of groups) {
    for (const { node } of group.members) {
      const serviceCount = group.serviceCount - Number(isService(node));
      if (serviceCount + group.workloadCount < 2) continue;
      ranked.push({ node, serviceCount, workloadCount: group.workloadCount });
    }
  }
  ranked.sort(
    (a, b) => b.serviceCount - a.serviceCount || b.workloadCount - a.workloadCount || byName(a.node, b.node),
  );
  return ranked.slice(0, 20).map(({ node, serviceCount, workloadCount }) => {
    const scope = walk(vertices, [node.id], 'users');
    const gapCount = gapsIn(graph, vertices, scope).length;
    scope.delete(node.id);
    return {
      nodeId: node.id,
      affectedCount: scope.size,
      serviceCount,
      workloadCount,
      examples: examples
        .filter((item) => scope.has(item.id))
        .slice(0, 3)
        .map((item) => item.id),
      gapCount,
    };
  });
}
