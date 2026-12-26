import type { InfrastructureGap, InfrastructureGraph, InfrastructureNode } from '@whombat/core';
import { SocketSignInRefused } from '../connections/socket/dialect';
import { ConnectionAuthError } from '../connections/types';
import { within } from '../things/part-of';
import { rec } from '../things/words';

export type ActivityGraph = Pick<InfrastructureGraph, 'nodes' | 'partial' | 'gaps'>;
export type Reason = InfrastructureGap['reason'];

/** Use only machine-readable signals. Error messages can contain credentials and request URLs. */
export function failureReason(error: unknown): Reason {
  const { status, code, reason, why } = rec(error);
  if (
    error instanceof ConnectionAuthError ||
    error instanceof SocketSignInRefused ||
    status === 401 ||
    status === 403 ||
    code === 'manage_disabled' ||
    code === 'remote_control_disabled' ||
    code === 'not_allowed' ||
    code === 'no_token' ||
    reason === 'no_token' ||
    reason === 'not_allowed' ||
    reason === 'rejected'
  )
    return 'permission';
  if (
    status === 408 ||
    status === 504 ||
    reason === 'timeout' ||
    why === 'timeout' ||
    code === 'timeout' ||
    code === 'ETIMEDOUT'
  )
    return 'timeout';
  if (status === 405 || status === 501 || code === 'unsupported' || reason === 'agent_too_old')
    return 'unsupported';
  if (code === 'agent_offline') return 'offline';
  if (status === 413 || status === 429 || code === 'rate_limited' || reason === 'too_large') return 'limit';
  return 'unavailable';
}

type Source = InfrastructureNode | InfrastructureNode[];

/** A server can run several independent task lists. A host or Unraid update can also restart Docker apps. */
export function taskSources(nodes: InfrastructureNode[]) {
  const guests = new Map<string, InfrastructureNode[]>();
  for (const node of nodes) {
    if (!node.serverId || (node.kind !== 'vm' && node.kind !== 'container')) continue;
    const list = guests.get(node.serverId) ?? [];
    list.push(node);
    guests.set(node.serverId, list);
  }
  return (server: InfrastructureNode, platform?: string) => {
    const all = guests.get(server.serverId ?? '') ?? [];
    if (!platform) return [server, ...all];
    const updates = platform === 'host' || platform === 'unraid';
    const prefix = updates ? 'docker:' : `${platform}:`;
    const matching = all.filter((guest) => guest.guestId?.startsWith(prefix));
    return updates || !matching.length ? [server, ...matching] : matching;
  };
}

export function activityReads(graph: ActivityGraph, until: number) {
  const seen = new Set(graph.gaps?.map((g) => `${g.area}:${g.reason}:${g.nodeId}`));
  function gap(source: Source, reason: Reason, area: 'activity' | 'backup' = 'activity') {
    for (const { id } of Array.isArray(source) ? source : [source]) {
      graph.partial = true;
      const key = `${area}:${reason}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      graph.gaps ??= [];
      graph.gaps.push({ nodeId: id, area, reason });
    }
  }

  // Commit only the winner of the race. A late rejection must not change a map that's already in use.
  async function read<T>(source: Source, work: (ms: number) => Promise<T>): Promise<T | null> {
    const ms = Math.min(1100, until - Date.now());
    const result =
      ms > 0
        ? await within(
            Promise.resolve()
              .then(() => work(ms))
              .then(
                (value) => ({ value }),
                (error: unknown) => ({ reason: failureReason(error) }),
              ),
            ms,
            null,
          )
        : null;
    if (!result) gap(source, 'timeout');
    else if ('reason' in result) gap(source, result.reason);
    else if (result.value == null) gap(source, 'unavailable');
    else return result.value;
    return null;
  }

  return { gap, read };
}
