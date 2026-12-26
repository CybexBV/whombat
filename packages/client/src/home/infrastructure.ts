import {
  type ChatSubject,
  type InfrastructureActivity,
  type InfrastructureClue,
  type InfrastructureEdge,
  type InfrastructureGap,
  type InfrastructureGraph,
  type InfrastructureNode,
  type InfrastructureRisk,
  type InfrastructureView,
  infrastructureDependencies,
  infrastructureGaps,
  infrastructureImpact,
  parseThingId,
  type RecurringProblem,
  thingHref,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { formatClock, formatDate, formatUpdated } from '@whombat/core/text';
import { serverGuestHref, serverTabHref } from '../hosts/dashboard';
import { clientTree } from '../i18n/catalog';
import { INFRASTRUCTURE_WORDS } from '../i18n/messages/infrastructure';
import type { StatusLevel } from './statusLevel';

export const INFRASTRUCTURE_PATH = '/infrastructure';

/** Keep the clock on the box's time, including the hour shared by separate incidents. */
export function infrastructureText(locale?: string | null) {
  const w = clientTree(locale, INFRASTRUCTURE_WORDS);
  const date = (at: string, timeZone: string) =>
    `${formatDate(at, timeZone, { year: 'never' }, locale)}, ${formatClock(at, timeZone)}`;
  const activity = (a: InfrastructureActivity) => w.activity[a.kind](a.count);
  const riskUses = ({ serviceCount, workloadCount }: InfrastructureRisk) =>
    [serviceCount && w.services(serviceCount), workloadCount && w.workloads(workloadCount)]
      .filter(Boolean)
      .join(' · ');
  return {
    ...w,
    date,
    activity,
    activities: (node: InfrastructureNode) => node.activities.map(activity).join(' · '),
    checked: (at: string, now: Date | number, timeZone: string) =>
      interpolate(w.checked, { when: formatUpdated(at, now, timeZone, locale) }),
    summary: ({ problems, partial, gaps }: InfrastructureView, stale = false) => {
      if (stale) return w.stale;
      // The dependency ranking describes possible impact. Only an open incident is happening now.
      const active = problems.filter((problem) => problem.active);
      const current = active.length === 1 ? active[0] : undefined;
      const report = current
        ? interpolate(w.currentProblem, { name: current.name })
        : active.length
          ? w.currentProblems(active.length)
          : problems.length
            ? w.pastProblems
            : w.noProblems;
      if (gaps?.length) return `${report} ${w.beforeChanges}`;
      if (partial) return active.length ? `${report} ${w.partial}` : w.partial;
      return report;
    },
    observed: (at: string, timeZone: string) => interpolate(w.observed, { when: date(at, timeZone) }),
    window: ({ changeWindow, timeZone }: Pick<InfrastructureView, 'changeWindow' | 'timeZone'>) =>
      `${changeWindow.start}–${changeWindow.end} · ${timeZone}`,
    affectedCount: (n: number) => interpolate(w.affectedCount, { n }),
    gapReason: ({ area, reason }: InfrastructureGap) => `${w.gapArea[area]} · ${w.gapCause[reason]}`,
    gapAction: ({ area, reason }: InfrastructureGap) => {
      if (reason === 'permission' || reason === 'offline' || reason === 'timeout') return w.gapRetry[reason];
      return w.gapCheck[area];
    },
    riskUses,
    riskSummary: (risk: InfrastructureRisk) =>
      [w.dependentItems(risk.affectedCount), riskUses(risk)].filter(Boolean).join(' · '),
    clueSummary: ({ episodes }: InfrastructureClue) => (episodes ? w.overlap(episodes) : ''),
    cluePeer: ({ name, count }: InfrastructureClue['peers'][number]) => w.peer(count, { name }),
    pattern: (problem: RecurringProblem, timeZone: string) => {
      const parts = [w.times(problem.count), interpolate(w.last, { when: date(problem.lastAt, timeZone) })];
      if (problem.hour !== undefined) {
        const hour = (n: number) => `${String(n % 24).padStart(2, '0')}:00`;
        parts.push(interpolate(w.hour, { hour: hour(problem.hour), end: hour(problem.hour + 1) }));
      }
      return parts.join(' · ');
    },
    follow: (follow: NonNullable<RecurringProblem['followUp']>, timeZone: string) => {
      const at = follow.state === 'watching' || follow.state === 'quiet' ? follow.until : follow.startedAt;
      return interpolate(w.follow[follow.state], { when: date(at, timeZone) });
    },
    question: (node: InfrastructureNode) => interpolate(w.question, { name: node.name }),
    fixQuestion: (problem: RecurringProblem) =>
      interpolate(w.fixQuestion, { name: problem.name, words: problem.words }),
  };
}

export interface InfrastructureRow {
  node: InfrastructureNode;
  kind: string;
  status: string;
  activity: string;
  level: StatusLevel;
}

const KINDS: InfrastructureNode['kind'][] = [
  'server',
  'vm',
  'container',
  'storage',
  'network',
  'service',
  'device',
];
const LEVEL: Record<InfrastructureNode['status'], StatusLevel> = {
  up: 'connected',
  down: 'notWorking',
  unknown: 'learning',
};

/** Only filter the list. A search must never hide an affected service in the selected item's details. */
export function infrastructureRows(
  view: Pick<InfrastructureGraph, 'nodes'>,
  search = '',
  locale?: string | null,
): InfrastructureRow[] {
  const t = infrastructureText(locale);
  const needle = search.trim().toLowerCase();
  const rows: InfrastructureRow[] = [];
  for (const node of view.nodes) {
    const kind = t.kind[node.kind];
    const status = t.status[node.status];
    const activity = t.activities(node);
    if (
      needle &&
      ![node.name, kind, status, activity, node.kind === 'vm' ? 'VM' : ''].some((text) =>
        text.toLowerCase().includes(needle),
      )
    )
      continue;
    rows.push({ node, kind, status, activity, level: LEVEL[node.status] });
  }
  return rows.sort((a, b) => KINDS.indexOf(a.node.kind) - KINDS.indexOf(b.node.kind));
}

const PREVIEW_SIZE = 3;

/** Search every ranked item, including services outside its three named examples. */
export function infrastructureRiskRows(
  view: InfrastructureView,
  query: string,
  locale?: string | null,
  expanded = false,
) {
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const matches = query.trim()
    ? new Set(infrastructureRows(view, query, locale).map(({ node }) => node.id))
    : null;
  const dependencies = matches && infrastructureDependencies(view, matches);
  const rows = (view.risks ?? []).flatMap((risk, index) => {
    const node = nodes.get(risk.nodeId);
    if (!node || (matches && !matches.has(node.id) && !dependencies?.has(node.id))) return [];
    return [{ node, risk, rank: index + 1 }];
  });
  const t = infrastructureText(locale);
  const note = view.gaps?.length
    ? t.gapsCount(infrastructureGapsFor(view).length)
    : view.partial
      ? t.partial
      : null;
  return {
    rows: expanded || matches ? rows : rows.slice(0, PREVIEW_SIZE),
    matches,
    firstExtraIndex: !matches && rows.length > PREVIEW_SIZE ? PREVIEW_SIZE : undefined,
    note,
  };
}

/** Show matching paths first, then fill remaining places in the order chosen by the box. */
export function infrastructureRiskSources(
  view: InfrastructureView,
  risk: InfrastructureRisk,
  matches: ReadonlySet<string> | null,
): InfrastructureNode[] {
  const { affected } = infrastructureImpact(view, [risk.nodeId]);
  const priority = ({ id }: InfrastructureNode) => (matches?.has(id) ? -1 : risk.examples.indexOf(id));
  return affected
    .filter(({ id }) => matches?.has(id) || risk.examples.includes(id))
    .sort((a, b) => priority(a) - priority(b))
    .slice(0, 3);
}

export interface InfrastructureLink {
  node: InfrastructureNode;
  edge: InfrastructureEdge;
}

/** The overview shows every gap. A change only needs the gaps that could affect its outcome. */
export function infrastructureGapsFor(view: InfrastructureGraph, nodeId?: string): InfrastructureGap[] {
  const ids = nodeId === undefined ? (view.gaps?.flatMap((gap) => gap.nodeId ?? []) ?? []) : [nodeId];
  return infrastructureGaps(view, ids);
}

/** Follow live dependencies breadth first. A backup destination only matters to the copy. */
export function infrastructurePath(
  view: InfrastructureGraph,
  fromId: string,
  toId: string,
): InfrastructureNode[] {
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const start = nodes.get(fromId);
  const end = nodes.get(toId);
  if (!start || !end) return [];
  if (start === end) return [start];

  const next = new Map<string, InfrastructureNode[]>();
  for (const edge of view.edges) {
    if (edge.kind === 'backs_up_to') continue;
    const target = nodes.get(edge.to);
    if (!target) continue;
    const links = next.get(edge.from);
    if (links) links.push(target);
    else next.set(edge.from, [target]);
  }

  // Map iteration visits new entries in order. The first path to each node is a shortest one.
  const previous = new Map<InfrastructureNode, InfrastructureNode | undefined>([[start, undefined]]);
  for (const node of previous.keys()) {
    if (node === end) {
      const path: InfrastructureNode[] = [];
      for (let step: InfrastructureNode | undefined = end; step; step = previous.get(step)) path.push(step);
      return path.reverse();
    }
    for (const target of next.get(node.id) ?? []) {
      if (!previous.has(target)) previous.set(target, node);
    }
  }
  return [];
}

export function infrastructureDetail(view: InfrastructureGraph, id: string) {
  const nodes = new Map(view.nodes.map((node) => [node.id, node]));
  const node = nodes.get(id);
  if (!node) return null;
  const dependsOn: InfrastructureLink[] = [];
  const usedBy: InfrastructureLink[] = [];
  for (const edge of view.edges) {
    if (edge.from !== id && edge.to !== id) continue;
    const outgoing = edge.from === id;
    const other = nodes.get(outgoing ? edge.to : edge.from);
    if (other && other !== node) (outgoing ? dependsOn : usedBy).push({ node: other, edge });
  }
  const { affected, active } = infrastructureImpact(view, [id]);
  return { node, dependsOn, usedBy, affected, active };
}

/** A graph id can also be a storage key or a guest path. Only a thing has a page and a Chat subject of its own. */
export function infrastructureHref(node: InfrastructureNode): string | null {
  if (node.serverId && node.guestId) return serverGuestHref(node.serverId, node.guestId);
  if (node.serverId && node.kind === 'storage') return serverTabHref(node.serverId, 'storage');
  const thing = node.thingId && parseThingId(node.thingId);
  return thing ? thingHref(thing.kind, thing.id) : null;
}

export function infrastructureAskSubject(item: InfrastructureNode | RecurringProblem): ChatSubject | null {
  const thing = item.thingId && parseThingId(item.thingId);
  if (!thing || thing.id.length > 200 || (thing.kind === 'server' && thing.id.includes('/guest/')))
    return null;
  return { ...thing, name: item.name.slice(0, 120) };
}
