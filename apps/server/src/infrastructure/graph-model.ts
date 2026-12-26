import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { InfrastructureEdge, InfrastructureGraph, InfrastructureNode } from '@whombat/core';
import { within } from '../things/part-of';
import { nicAddresses } from '../things/runs-on';

export type Status = InfrastructureNode['status'];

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
  partial = false;
  readonly until = Date.now() + INVENTORY_MS;

  constructor(readonly now: Date) {}

  /** Stop starting work at the common deadline. A late answer cannot mutate the published graph. */
  async read<T>(work: (ms: number) => Promise<T>, cap = 1200): Promise<T | null> {
    const ms = Math.min(cap, this.until - Date.now());
    const value =
      ms > 0
        ? await within(
            Promise.resolve().then(() => work(ms)),
            ms,
            null,
          )
        : null;
    if (value == null) this.partial = true;
    return value;
  }

  limited<T>(items: readonly T[], max: number): readonly T[] {
    if (items.length <= max) return items;
    this.partial = true;
    return items.slice(0, max);
  }

  add(node: Omit<InfrastructureNode, 'activities'>): InfrastructureNode | undefined {
    if (this.nodes.size >= 10000 || node.id.length > 2048 || !node.name) {
      this.partial = true;
      return;
    }
    const existing = this.nodes.get(node.id);
    if (existing) return existing;
    const added = { ...node, activities: [] };
    this.nodes.set(node.id, added);
    return added;
  }

  link(from: string, to: string, kind: InfrastructureEdge['kind'], evidence: InfrastructureEdge['evidence']) {
    if (from === to || !this.nodes.has(from) || !this.nodes.has(to) || this.edges.size >= 24000) {
      this.partial = true;
      return;
    }
    const key = JSON.stringify([from, to, kind]);
    if (!this.edges.has(key)) this.edges.set(key, { from, to, kind, evidence });
  }

  unique(ids: Set<string>) {
    if (ids.size > 1) this.partial = true;
    return ids.size === 1 ? ids.values().next().value : undefined;
  }

  /** When the guest is also an enrolled server, its server node leads to the guest and then its host. */
  machine(keys: readonly string[]) {
    const ids = this.hosts.get(keys);
    for (const id of ids) {
      const guest = this.nested.get(id);
      if (guest) ids.delete(guest);
    }
    return this.unique(ids);
  }

  destination(host: string) {
    const key = address(host) ?? host.toLowerCase();
    const stores = this.storage.get([key]);
    return stores.size ? this.unique(stores) : this.machine([key]);
  }

  finish(): InfrastructureGraph {
    // A changed datastore can still have the old target mounted. Do not select either one by order.
    const targets = new Index();
    for (const { from, host } of this.remote) {
      targets.add(from, this.destination(host) ?? '');
    }
    for (const [from, destinations] of targets.entries) {
      const dest = this.unique(destinations);
      if (dest) this.link(from, dest, 'depends_on', 'mount');
      else this.partial = true;
    }
    for (const { from, ip, dns } of this.gateways) {
      const target = this.unique((dns ? this.dns : this.routers).get([ip]));
      if (target) this.link(from, target, dns ? 'depends_on' : 'uses_network', 'network');
    }
    return {
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      partial: this.partial,
      at: this.now.toISOString(),
    };
  }
}
