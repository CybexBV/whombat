import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type {
  InfrastructureEdge,
  InfrastructureGap,
  InfrastructureGraph,
  InfrastructureNode,
} from '@whombat/core';
import { within } from '../things/part-of';
import { nicAddresses } from '../things/runs-on';
import { failureReason } from './activity-gaps';

export type Status = InfrastructureNode['status'];
type Area = InfrastructureGap['area'];
type Scope = Pick<InfrastructureGap, 'area' | 'nodeId'>;

/** Hash keys from third parties and local paths. Neither belongs in a node id. */
export function opaque(key: string) {
  return createHash('sha256').update(key).digest('hex').slice(0, 24);
}

export function equipmentId(connectionId: string, deviceId: string) {
  return `network:${connectionId}/${opaque(deviceId)}`;
}

/** Keep display names. An address or a login often stands in when something has no name. */
export function label(value: string, fallback: string): string {
  const name = value.replace(/\p{Cc}/gu, ' ').trim();
  if (
    !name ||
    /@|:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b|(?:[\da-f]{2}[:-]){5}[\da-f]{2}/i.test(name) ||
    name.split(/[\s()[\]]+/).some((part) => isIP(part) === 6)
  )
    return fallback;
  return name.slice(0, 200);
}

/** Shared addresses (loopback, link-local) never identify a machine. Compare IPv6 in one spelling. */
export function address(value: string): string | null {
  const ip = nicAddresses([{ addresses: [value] }])[0];
  if (!ip || ip === '0.0.0.0' || ip === '::' || ip.startsWith('::ffff:')) return null;
  return isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip;
}

/** Preserve ambiguity instead of making whichever server answered first the owner of the address. */
export class Index {
  readonly entries = new Map<string, Set<string>>();

  add(key: string | null, id: string) {
    if (!key) return;
    const ids = this.entries.get(key) ?? new Set<string>();
    ids.add(id);
    this.entries.set(key, ids);
  }

  get(keys: readonly string[]): Set<string> {
    const ids = new Set<string>();
    for (const key of keys) for (const id of this.entries.get(key) ?? []) ids.add(id);
    return ids;
  }
}

export const INVENTORY_MS = 2400;

export class Graph {
  readonly nodes = new Map<string, InfrastructureNode>();
  readonly edges = new Map<string, InfrastructureEdge>();
  readonly hosts = new Index();
  readonly storage = new Index();
  readonly routers = new Index();
  readonly dns = new Index();
  readonly web = new Index();
  readonly clients = new Index();
  readonly remote: { from: string; host: string }[] = [];
  readonly gateways: { from: string; ip: string; dns?: boolean }[] = [];
  readonly taskHosts = new Map<string, boolean>();
  readonly nested = new Map<string, string>();
  private readonly gaps = new Map<string, InfrastructureGap>();
  readonly until = Date.now() + INVENTORY_MS;

  constructor(readonly now: Date) {}

  gap(area: Area, reason: InfrastructureGap['reason'], nodeId?: string, lastAt?: string) {
    // An omitted node (for example at the inventory limit) can't be looked up by the client.
    const id = nodeId && this.nodes.has(nodeId) ? nodeId : undefined;
    const key = JSON.stringify([id, area, reason]);
    const prior = this.gaps.get(key);
    if (prior && (!lastAt || prior.lastAt)) return;
    this.gaps.set(key, { area, reason, ...(id && { nodeId: id }), ...(lastAt && { lastAt }) });
  }

  /** Stop starting work at the common deadline. A late answer cannot mutate the published graph. */
  async read<T>(
    work: (ms: number) => Promise<T>,
    cap = 1200,
    scope: Scope = { area: 'inventory' },
  ): Promise<T | null> {
    const ms = Math.min(cap, this.until - Date.now());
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
    if (!result) this.gap(scope.area, 'timeout', scope.nodeId);
    else if ('reason' in result) this.gap(scope.area, result.reason, scope.nodeId);
    else if (result.value == null) this.gap(scope.area, 'unavailable', scope.nodeId);
    else return result.value;
    return null;
  }

  limited<T>(items: readonly T[], max: number, area: Area, nodeId?: string): readonly T[] {
    if (items.length <= max) return items;
    this.gap(area, 'limit', nodeId);
    return items.slice(0, max);
  }

  add(node: Omit<InfrastructureNode, 'activities'>, parent?: string): InfrastructureNode | undefined {
    const existing = this.nodes.get(node.id);
    if (existing) return existing;
    if (this.nodes.size >= 10000 || node.id.length > 2048 || !node.name || !node.id) {
      this.gap('inventory', !node.name || !node.id ? 'incomplete' : 'limit', parent);
      return;
    }
    const added = { ...node, activities: [] };
    this.nodes.set(node.id, added);
    return added;
  }

  link(from: string, to: string, kind: InfrastructureEdge['kind'], evidence: InfrastructureEdge['evidence']) {
    if (from === to || !this.nodes.has(from) || !this.nodes.has(to)) {
      const area =
        kind === 'backs_up_to'
          ? 'backup'
          : evidence === 'network' || kind === 'uses_network'
            ? 'network'
            : evidence === 'mount' || kind === 'stores_on'
              ? 'storage'
              : 'placement';
      this.gap(area, 'unlinked', this.nodes.has(from) ? from : to);
      return;
    }
    const key = JSON.stringify([from, to, kind]);
    if (this.edges.has(key)) return;
    if (this.edges.size >= 24000) {
      this.gap('inventory', 'limit', from);
      this.gap('inventory', 'limit', to);
      return;
    }
    this.edges.set(key, { from, to, kind, evidence });
  }

  /** Without an edge, a restart of any possible destination could silently miss this user. */
  ambiguous(area: Area, from: string, ids: Iterable<string>) {
    this.gap(area, 'ambiguous', from);
    for (const id of ids) if (this.nodes.has(id)) this.gap(area, 'ambiguous', id);
  }

  unique(ids: Set<string>, area: Area, from: string) {
    if (ids.size > 1) this.ambiguous(area, from, ids);
    else if (ids.has('')) this.gap(area, 'unlinked', from);
    else return ids.values().next().value;
  }

  /** When the guest is also an enrolled server, its server node leads to the guest and then its host. */
  machines(keys: readonly string[]) {
    const ids = this.hosts.get(keys);
    for (const id of ids) {
      const guest = this.nested.get(id);
      if (guest) ids.delete(guest);
    }
    return ids;
  }

  destinations(host: string) {
    const key = address(host) ?? host.toLowerCase();
    const stores = this.storage.get([key]);
    return stores.size ? stores : this.machines([key]);
  }

  finish(): InfrastructureGraph {
    // A changed datastore can still have the old target mounted. Do not select either one by order.
    const targets = new Index();
    for (const { from, host } of this.remote) {
      const ids = this.destinations(host);
      if (!ids.size) targets.add(from, '');
      for (const id of ids) targets.add(from, id);
    }
    for (const [from, destinations] of targets.entries) {
      const dest = this.unique(destinations, 'storage', from);
      if (dest) this.link(from, dest, 'depends_on', 'mount');
    }
    for (const { from, ip, dns } of this.gateways) {
      const target = this.unique((dns ? this.dns : this.routers).get([ip]), 'network', from);
      if (target) this.link(from, target, dns ? 'depends_on' : 'uses_network', 'network');
    }
    return {
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      partial: this.gaps.size > 0,
      gaps: [...this.gaps.values()],
      at: this.now.toISOString(),
    };
  }
}
