import {
  type InfrastructureNode,
  type InfrastructureView,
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

function machineId({ serverId, guestId }: PowerTarget) {
  const host = thingId('server', serverId);
  return guestId === undefined ? host : `${host}/guest/${encodeURIComponent(guestId)}`;
}

// Keep the question short even for a whole server. Always show activity ahead of other dependencies.
const SHOWN = 4;
function examples(nodes: InfrastructureNode[], describe: (node: InfrastructureNode) => string) {
  return nodes.slice(0, SHOWN).map(describe).join(', ') + (nodes.length > SHOWN ? ', …' : '');
}

export function powerImpact(
  view: InfrastructureView,
  targets: readonly PowerTarget[],
  locale?: string | null,
): PowerImpactLine[] {
  const t = infrastructureText(locale);
  const ids = new Set(targets.map(machineId));
  const { roots, affected, active } = infrastructureImpact(view, ids);
  const missing = !ids.size || roots.length !== ids.size;
  const gaps = infrastructureGaps(view, ids);
  const gap = gaps.find((g) => g.nodeId) ?? gaps[0];
  const incomplete = missing || !!gap;
  const lines: PowerImpactLine[] = [];
  if (active.length) {
    lines.push({
      label: active.length > SHOWN ? `${t.inUse} · ${t.items(active.length)}` : t.inUse,
      text: examples(active, (n) => `${n.name} (${t.activities(n)})`),
    });
  } else if (!incomplete) lines.push({ text: t.noActivity });
  if (affected.length) {
    lines.push({
      label: affected.length > SHOWN ? t.affectedCount(affected.length) : t.affected,
      text: examples(affected, (n) => n.name),
    });
  } else if (!incomplete && !active.length) lines.push({ text: t.noAffected });
  if (missing) {
    const retry = t.gapAction({ area: 'inventory', reason: 'incomplete' });
    lines.push({ text: gap ? t.missing : `${t.missing} ${retry}` });
  }
  if (gap) {
    const node = view.nodes.find((n) => n.id === gap.nodeId);
    lines.push({
      label:
        [gaps.length > 1 && t.gapsCount(gaps.length), node?.name].filter(Boolean).join(' · ') || undefined,
      text: `${t.gapReason(gap)} ${t.gapAction(gap)}`,
    });
  }
  lines.push({ label: t.window(view), text: t.windowHint });
  lines.push({ text: t.observed(view.at, view.timeZone) });
  return lines;
}
