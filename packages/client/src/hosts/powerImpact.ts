import {
  type InfrastructureNode,
  type InfrastructureView,
  infrastructureAdvice,
  infrastructureGaps,
  infrastructureImpact,
  thingId,
} from '@whombat/core/domain';
import { infrastructureText } from '../home/infrastructure';

export interface PowerTarget {
  serverId: string;
  guestId?: string;
}

export interface PowerImpactLine {
  label?: string;
  text: string;
}

interface PowerImpact {
  advice?: string;
  notice?: string;
  details: PowerImpactLine[];
  /** From the start of the check until the next reading expires. */
  validForMs?: number;
}

function machineId({ serverId, guestId }: PowerTarget) {
  const host = thingId('server', serverId);
  return guestId === undefined ? host : `${host}/guest/${encodeURIComponent(guestId)}`;
}

/** Allow a slow live check to finish, but keep a broken connection from trapping the person here. */
export const IMPACT_WAIT_MS = 8_000;
const FRESH_MS = 60_000;

// Keep the question short even for a whole server. Always show activity ahead of other dependencies.
const SHOWN = 4;
function examples(nodes: InfrastructureNode[], describe: (node: InfrastructureNode) => string) {
  return nodes.slice(0, SHOWN).map(describe).join(', ') + (nodes.length > SHOWN ? ', …' : '');
}

export function powerImpact(
  view: InfrastructureView,
  targets: readonly PowerTarget[],
  locale?: string | null,
  elapsedMs = 0,
): PowerImpact {
  const t = infrastructureText(locale);
  const checked = Date.parse(view.at);
  if (!Number.isFinite(checked) || elapsedMs < 0 || elapsedMs > FRESH_MS)
    return { notice: t.stale, details: [] };
  const ids = new Set(targets.map(machineId));
  const { roots, affected, active } = infrastructureImpact(view, ids);
  const missing = !ids.size || roots.length !== ids.size;
  const gaps = infrastructureGaps(view, ids);
  const stale = new Set(
    gaps.filter((g) => g.area === 'activity' && g.reason === 'stale').map((g) => g.nodeId),
  );
  let oldest = Infinity;
  // The box dates the map at the start of the check. Individual readings can follow a few seconds later.
  const fresh = active.flatMap((node) => {
    const activities = node.activities.filter(({ at }) => {
      const seen = Date.parse(at);
      const age = checked - seen;
      if (age >= -IMPACT_WAIT_MS && age + elapsedMs <= FRESH_MS) {
        oldest = Math.min(oldest, seen);
        return true;
      }
      if (!stale.has(node.id)) {
        stale.add(node.id);
        gaps.push({ nodeId: node.id, area: 'activity', reason: 'stale', lastAt: age > 0 ? at : undefined });
      }
      return false;
    });
    return activities.length ? [{ ...node, activities }] : [];
  });
  const kind = infrastructureAdvice(fresh.flatMap((n) => n.activities.map((a) => a.kind)));
  const gap = gaps.find((g) => g.nodeId) ?? gaps[0];
  const incomplete = !!gap || [...roots, ...affected].some((n) => n.status === 'unknown');
  const notice = missing ? t.missing : incomplete ? t.partial : kind ? undefined : t.noActivity;
  const details: PowerImpactLine[] = [];
  if (kind) {
    // Choose from the whole interruption before shortening the list of examples.
    const priority = (n: InfrastructureNode) => Number(n.activities.some((a) => a.kind === kind));
    fresh.sort((a, b) => priority(b) - priority(a));
    details.push({
      label: fresh.length > SHOWN ? `${t.inUse} · ${t.items(fresh.length)}` : t.inUse,
      text: examples(fresh, (n) => `${n.name} (${t.activities(n)})`),
    });
  }
  if (affected.length) {
    details.push({
      label: affected.length > SHOWN ? t.affectedCount(affected.length) : t.affected,
      text: examples(affected, (n) => n.name),
    });
  } else if (!missing && !incomplete && !kind) details.push({ text: t.noAffected });
  if (missing && !gap) details.push({ text: t.gapAction({ area: 'inventory', reason: 'incomplete' }) });
  if (gap) {
    const node = view.nodes.find((n) => n.id === gap.nodeId);
    details.push({
      label:
        [gaps.length > 1 && t.gapsCount(gaps.length), node?.name].filter(Boolean).join(' · ') || undefined,
      text: [`${t.gapReason(gap)} ${t.gapAction(gap)}`, gap.lastAt && t.observed(gap.lastAt, view.timeZone)]
        .filter(Boolean)
        .join(' · '),
    });
  }
  details.push({ label: t.window(view), text: t.windowHint });
  // Never date running work by a newer map reading. A quiet result still expires with the map.
  const observed = Number.isFinite(oldest) ? new Date(oldest).toISOString() : view.at;
  details.push({ text: t.observed(observed, view.timeZone) });
  const validForMs = FRESH_MS - Math.max(0, checked - oldest);
  return { advice: kind && t.advice[kind], notice, details, validForMs };
}
