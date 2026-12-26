/** Advice for the owner's pending card. Nothing here changes the call, its key or the time a yes runs it. */
import {
  APP_UPDATE_MAX,
  type ChangeWindow,
  changeWindowText,
  formatClock,
  formatDate,
  type InfrastructureActivity,
  type InfrastructureGap,
  type InfrastructureGraph,
  type InfrastructureNode,
  infrastructureAdvice,
  infrastructureGaps,
  infrastructureImpact,
  type RunActionStep,
  thingId,
} from '@whombat/core';
import { knownServer } from '../hosts/self';
import { type ServerTranslator, serverTranslator } from '../i18n/catalog';
import { rec, str } from '../things/words';
import { equipmentId } from './graph-model';

export type ImpactTarget = { node: string } | { server: string; guests?: string[]; pinned?: boolean };

/** Read the actual call, never its title, an explanation or the (possibly cut) arguments preview. */
export function impactTarget(
  catalogId: string,
  connectionId: string,
  tool: string,
  raw: unknown,
): ImpactTarget | null {
  const args = rec(raw);
  if (catalogId === 'whombat_servers') {
    const server = str(args.server)?.trim();
    if (!server) return null;
    const action = str(args.action)?.trim();
    if (
      (tool === 'server_power' && (action === 'reboot' || action === 'shutdown')) ||
      (tool === 'server_update' && action === 'install') ||
      (tool === 'unraid_array' && action === 'stop')
    )
      return { server };
    if (
      (tool === 'guest_power' && ['reboot', 'shutdown', 'stop', 'pause'].includes(action ?? '')) ||
      (tool === 'container_update' && action === 'update')
    )
      return { server, guests: [str(args.guest)?.trim() ?? ''] };
    if (tool !== 'app_update') return null;
    // The box binds all Compose services sharing the image, including their server's immutable id.
    const apps = Array.isArray(args.apps) ? args.apps : [];
    const bound = Array.isArray(args.expect) ? str(rec(args.expect[0]).server) : null;
    return {
      server: bound ?? server,
      guests: apps.length > APP_UPDATE_MAX ? [] : apps.map((a) => str(a) ?? ''),
      pinned: !!bound,
    };
  }
  const node = thingId('connection', connectionId);
  const method = str(args.method) ?? '';
  if (
    catalogId === 'truenas' &&
    tool === 'call' &&
    /^(system\.(reboot|shutdown)|update\.(update|run|manual|file))$/.test(method)
  )
    return { node };
  if (tool !== 'request') return null;
  const query = rec(args.query);
  const path = str(args.path) ?? '';
  const body = rec(args.body);
  if (
    catalogId === 'synology' &&
    (/^(shutdown|reboot)$/.test(str(query.method) ?? '') ||
      (/^SYNO\.Core\.Upgrade\b/.test(str(query.api) ?? '') &&
        /^(install|upgrade|update)$/.test(str(query.method) ?? '')))
  )
    return { node };
  if (
    catalogId === 'qnap' &&
    [query.func, query.subfunc].some((f) => /^(power_mgmt|shutdown|restart|reboot)$/.test(str(f) ?? ''))
  )
    return { node };
  if (catalogId === 'sabnzbd' && /^(shutdown|restart|restart_repair)$/.test(str(query.mode) ?? ''))
    return { node };
  if (method !== 'POST' && method !== 'PUT') return null;
  if (catalogId === 'unifi_network' && body.action === 'RESTART') {
    const device = /^\/v1\/sites\/[^/]+\/devices\/([^/]+)\/actions\/?$/.exec(path)?.[1];
    if (device) return { node: equipmentId(connectionId, device) };
  }
  if (
    (catalogId === 'opnsense' &&
      /^\/api\/core\/(system\/(reboot|halt)|firmware\/(reboot|poweroff|update|upgrade))\/?$/.test(path)) ||
    (catalogId === 'homeassistant' && /^\/api\/services\/homeassistant\/(restart|stop)\/?$/.test(path)) ||
    (catalogId === 'plex' && /^\/updater\/apply\/?$/.test(path)) ||
    (catalogId === 'jellyfin' && /^\/System\/(Restart|Shutdown)\/?$/i.test(path)) ||
    (catalogId === 'frigate' && /^\/api\/restart\/?$/.test(path)) ||
    (catalogId === 'adguard' && path === '/control/update') ||
    (catalogId === 'qbittorrent' && /^\/api\/v2\/app\/shutdown\/?$/.test(path)) ||
    ((catalogId === 'sonarr' || catalogId === 'radarr') &&
      (/^\/api\/v3\/system\/(restart|shutdown)\/?$/.test(path) ||
        (/^\/api\/v3\/command\/?$/.test(path) && body.name === 'ApplicationUpdate')))
  )
    return { node };
  return null;
}

/** Direct automation steps are saved under ids. A new machine with the old one's name isn't that target. */
export function stepImpactTarget(
  step: Pick<RunActionStep, 'action' | 'thing' | 'target'>,
): ImpactTarget | null {
  if (!['restart', 'shut_down', 'stop'].includes(step.action)) return null;
  if (!step.thing.startsWith('server:')) return { node: step.thing };
  return {
    server: step.thing.slice('server:'.length),
    ...(step.target ? { guests: [step.target] } : {}),
    pinned: true,
  };
}

function rootsOf(graph: InfrastructureGraph, target: ImpactTarget) {
  const nodes = graph.nodes;
  if ('node' in target) return [nodes.find((n) => n.id === target.node)];
  const servers = nodes.filter((n) => n.kind === 'server');
  const want = target.server.toLowerCase();
  const byId = servers.find((n) => n.serverId?.toLowerCase() === want);
  const named = target.pinned || byId ? [] : servers.filter((n) => n.name.toLowerCase() === want);
  const server =
    byId ??
    (named.length === 1
      ? named[0]
      : !target.pinned && !named.length
        ? servers.find((n) => n.serverId && n.serverId === knownServer(target.server)?.id)
        : undefined);
  if (!server?.serverId || !target.guests) return [server];
  const guests = nodes.filter((n) => n.serverId === server.serverId && n.guestId);
  return target.guests.map((raw) => {
    const key = raw.toLowerCase();
    const id = guests.find((n) => n.guestId?.toLowerCase() === key);
    if (id || target.pinned || !key) return id;
    const matches = guests.filter((n) => n.name.toLowerCase() === key);
    return matches.length === 1 ? matches[0] : undefined;
  });
}

/** Fit whole names/counts on the 280-character lines of an approval. */
function shortList(labels: string[], max: number, tr: ServerTranslator) {
  const shown: string[] = [];
  for (const label of labels) {
    if (shown.length && [...shown, label].join(', ').length > max) break;
    shown.push(label);
  }
  const names = shown.join(', ');
  return shown.length === labels.length
    ? names
    : tr.t('impact.more', { shown: names, n: labels.length - shown.length });
}

function nameOf(node: InfrastructureNode) {
  const name = node.name.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return name.length > 36 ? `${name.slice(0, 35)}…` : name;
}

/** Keep the card short. Prefer a named reading over a general warning when both apply. */
function gapWords(graph: InfrastructureGraph, gaps: InfrastructureGap[], tr: ServerTranslator) {
  const gap = gaps.find((g) => g.nodeId) ?? gaps[0];
  if (!gap) return;
  const node = graph.nodes.find((n) => n.id === gap.nodeId);
  return [
    gaps.length > 1 && tr.tp('impact.gaps', gaps.length),
    node && nameOf(node),
    tr.t(`impact.area.${gap.area}`),
    tr.t(`impact.reason.${gap.reason}`),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function impactWords(
  graph: InfrastructureGraph | null,
  target: ImpactTarget,
  settings: { window: ChangeWindow; timeZone: string },
  now: Date,
  locale?: string,
): string[] {
  const tr = serverTranslator(locale);
  const { timeZone } = settings;
  const hours = { window: changeWindowText(settings.window), zone: timeZone };
  if (!graph) return [tr.t('impact.unknown'), tr.t('impact.quiet', hours)];
  const found = rootsOf(graph, target);
  const ids = found.flatMap((n) => (n ? [n.id] : []));
  const { affected, active } = infrastructureImpact(graph, ids);
  const gaps = [...infrastructureGaps(graph, ids)];
  const stale = new Set(
    gaps.filter((g) => g.area === 'activity' && g.reason === 'stale').map((g) => g.nodeId),
  );
  const uses: string[] = [];
  const firstUse = new Map<InfrastructureActivity['kind'], number>();
  let at = now.getTime();
  for (const node of active) {
    const counts: string[] = [];
    for (const activity of node.activities) {
      const seen = Date.parse(activity.at);
      const age = now.getTime() - seen;
      if (!(age >= 0 && age <= 60_000)) {
        if (!stale.has(node.id)) {
          stale.add(node.id);
          gaps.push({ nodeId: node.id, area: 'activity', reason: 'stale' });
        }
        continue;
      }
      at = Math.min(at, seen);
      if (!firstUse.has(activity.kind)) firstUse.set(activity.kind, uses.length);
      counts.push(tr.tp(`impact.${activity.kind}`, activity.count));
    }
    if (counts.length) uses.push(tr.t('impact.use', { name: nameOf(node), counts: counts.join(', ') }));
  }
  const lines: string[] = [];
  const advice = infrastructureAdvice(firstUse.keys());
  if (advice) {
    lines.push(tr.t(`impact.advice.${advice}`));
    // Keep the source of the advice visible even when the list is shortened.
    const index = firstUse.get(advice);
    if (index) uses.unshift(...uses.splice(index, 1));
    lines.push(
      tr.t('impact.checked', {
        date: formatDate(at, timeZone, { year: 'never' }, locale),
        time: formatClock(at, timeZone),
        uses: shortList(uses, 150, tr),
      }),
    );
  }
  const services = affected.filter((n) => n.catalogId || n.kind === 'service');
  const others = affected.filter((n) => !n.catalogId && n.kind !== 'service');
  const names = [...new Set([...services, ...others].map(nameOf))];
  if (names.length) lines.push(tr.t('impact.mayInterrupt', { names: shortList(names, 90, tr) }));
  if (!ids.length) lines.push(tr.t('impact.unknown'));
  else if (found.includes(undefined)) lines.push(tr.t('impact.partial'));
  const warning = gapWords(graph, gaps, tr);
  if (warning) lines.push(warning);
  lines.push(tr.t(advice ? 'impact.window' : 'impact.quiet', hours));
  return lines;
}
