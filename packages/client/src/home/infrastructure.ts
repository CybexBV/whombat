import {
  type ChatSubject,
  type InfrastructureActivity,
  type InfrastructureEdge,
  type InfrastructureGraph,
  type InfrastructureNode,
  type InfrastructureView,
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
  return {
    ...w,
    date,
    activity,
    activities: (node: InfrastructureNode) => node.activities.map(activity).join(' · '),
    checked: (at: string, now: Date | number, timeZone: string) =>
      interpolate(w.checked, { when: formatUpdated(at, now, timeZone, locale) }),
    observed: (at: string, timeZone: string) => interpolate(w.observed, { when: date(at, timeZone) }),
    window: ({ changeWindow, timeZone }: Pick<InfrastructureView, 'changeWindow' | 'timeZone'>) =>
      `${changeWindow.start}–${changeWindow.end} · ${timeZone}`,
    affectedCount: (n: number) => interpolate(w.affectedCount, { n }),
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

export interface InfrastructureLink {
  node: InfrastructureNode;
  edge: InfrastructureEdge;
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
