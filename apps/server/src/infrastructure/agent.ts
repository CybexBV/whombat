import {
  type InfrastructureNode,
  type InfrastructureView,
  infrastructureGaps,
  infrastructureImpact,
  type McpToolInput,
  type McpToolOutput,
} from '@whombat/core';
import { loadBurrowRow } from '../commit/pipeline';
import { notFound } from '../lib/errors';
import type { ToolContext } from '../mcp/tools';
import { infrastructureView } from './view';

type MapAnswer = Extract<McpToolOutput<'infrastructure_map'>, { status: 'ok' }>;
const NODE_LIMIT = 60;
const EDGE_LIMIT = 120;
const PROBLEM_LIMIT = 8;
const GAP_LIMIT = 16;
const RISK_LIMIT = 6;

/** An exact id always wins. Two machines called "media" are choices, never a guess at which one to stop. */
function matchingNodes(nodes: InfrastructureNode[], thing: string): InfrastructureNode[] {
  const id = nodes.find((n) => n.id === thing);
  if (id) return [id];
  const query = thing.toLowerCase();
  const exact = nodes.filter(
    (n) => n.name.toLowerCase() === query || (n.kind === 'server' && n.serverId === thing),
  );
  return exact.length ? exact : nodes.filter((n) => n.name.toLowerCase().includes(query));
}

/** Keep the model's answer small even on a large fleet. Include the busy users of a machine before idle ones. */
export function mapAnswer(view: InfrastructureView, thing?: string): MapAnswer {
  const { at, timeZone, changeWindow, partial } = view;
  const matches = thing ? matchingNodes(view.nodes, thing) : view.nodes;
  const target = thing && matches.length === 1 ? matches[0] : undefined;
  const allGaps = target ? infrastructureGaps(view, [target.id]) : thing ? [] : (view.gaps ?? []);
  const gaps = allGaps.slice(0, GAP_LIMIT);
  const risks = thing ? view.risks?.filter((r) => r.nodeId === target?.id) : view.risks;
  const leading = risks?.slice(0, RISK_LIMIT) ?? [];
  // Keep the names behind each example and missing reading even on a large map.
  const highlighted = new Set(leading.flatMap((risk) => [risk.nodeId, ...risk.examples]));
  for (const gap of gaps) if (gap.nodeId) highlighted.add(gap.nodeId);
  const { affected, active } = target
    ? infrastructureImpact(view, [target.id])
    : { affected: [], active: [] };
  const affectedIds = new Set(affected.map((n) => n.id));
  const related = new Set(affectedIds);
  const interrupted = new Map(active.map((n) => [n.id, n.activities]));
  if (target) {
    related.add(target.id);
    for (const gap of gaps) if (gap.nodeId) related.add(gap.nodeId);
    // Keep the entire chain up to the host, storage and network behind the requested service.
    const needs = new Map<string, string[]>();
    for (const edge of view.edges) {
      const row = needs.get(edge.from);
      if (row) row.push(edge.to);
      else needs.set(edge.from, [edge.to]);
    }
    const dependencies = new Set([target.id]);
    for (const id of dependencies) {
      for (const to of needs.get(id) ?? []) {
        dependencies.add(to);
        related.add(to);
      }
    }
    for (const node of active) related.add(node.id);
  }
  // An upstream server can have unrelated work running. Only report activity this change could interrupt.
  const candidates = target
    ? view.nodes
        .filter((n) => related.has(n.id))
        .map((n) => ({ ...n, activities: interrupted.get(n.id) ?? [] }))
    : matches;
  const nodes = candidates
    .slice()
    .sort(
      (a, b) =>
        Number(b.id === target?.id) - Number(a.id === target?.id) ||
        Number(highlighted.has(b.id)) - Number(highlighted.has(a.id)) ||
        Number(b.activities.length > 0) - Number(a.activities.length > 0) ||
        Number(affectedIds.has(b.id)) - Number(affectedIds.has(a.id)),
    )
    .slice(0, NODE_LIMIT);
  const included = new Set(nodes.map((n) => n.id));
  const edges = view.edges.filter((e) => included.has(e.from) && included.has(e.to));
  const things = new Set(nodes.map((n) => n.thingId ?? n.id));
  const problems = thing ? view.problems.filter((p) => things.has(p.thingId)) : view.problems;
  if (target) {
    // On a busy host the requested problem and its direct links must survive the limits below.
    const key = target.thingId ?? target.id;
    problems.sort((a, b) => Number(b.thingId === key) - Number(a.thingId === key));
    const direct = (edge: InfrastructureView['edges'][number]) =>
      edge.from === target.id || edge.to === target.id;
    edges.sort((a, b) => Number(direct(b)) - Number(direct(a)));
  }
  return {
    status: 'ok',
    selection: !thing ? 'overview' : target ? 'one' : matches.length ? 'ambiguous' : 'missing',
    ...(target ? { target: target.id } : {}),
    at,
    timeZone,
    changeWindow,
    partial: target ? allGaps.length > 0 : partial,
    gaps,
    risks: leading,
    truncated:
      candidates.length > nodes.length ||
      edges.length > EDGE_LIMIT ||
      problems.length > PROBLEM_LIMIT ||
      allGaps.length > GAP_LIMIT ||
      (risks?.length ?? 0) > RISK_LIMIT,
    nodes,
    edges: edges.slice(0, EDGE_LIMIT),
    affected: affected.filter((n) => included.has(n.id)).map((n) => n.id),
    affectedCount: affected.length,
    problems: problems.slice(0, PROBLEM_LIMIT).map((p) => ({
      ...p,
      occurrences: p.occurrences.slice(0, 8),
      ...(p.shared?.length
        ? {
            shared: p.shared.slice(0, 3).map((clue) => ({
              ...clue,
              peers: clue.peers.slice(0, 3),
              changes: clue.changes.slice(0, 3),
            })),
          }
        : {}),
      changes: p.changes.slice(0, 4),
      fixes: p.fixes.slice(0, 3),
    })),
  };
}

export async function infrastructureTool(
  ctx: ToolContext,
  input: McpToolInput<'infrastructure_map'>,
): Promise<McpToolOutput<'infrastructure_map'>> {
  const burrow = await loadBurrowRow(ctx.services.db, ctx.burrowId);
  if (!burrow) throw notFound('Whombat');
  return mapAnswer(await infrastructureView(ctx.services, burrow), input.thing);
}
