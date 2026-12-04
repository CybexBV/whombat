// Shared RFC 6762 multicast DNS (mDNS) browser built on Node's `node:dgram` (no native modules).
//
// Runs a shared responder bound to UDP port 5353 (`MDNS_PORT`), joins `224.0.0.251` on every
// home-network IPv4 interface, and sends standard multicast-reply (QM) PTR queries so replies return
// via multicast on port 5353 rather than to an undeclared ephemeral port.
// Pure wire encoder/decoder helpers are exported for unit tests so no test needs live network traffic.
import { createSocket, type Socket } from 'node:dgram';
import type { MdnsService } from '../integrations/integration.js';
import { listHomeIpv4Addresses } from './interfaces.js';

export const MDNS_ADDR = '224.0.0.251';
export const MDNS_PORT = 5353;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_AAAA = 28;
const TYPE_SRV = 33;

export interface DnsRecord {
  name: string;
  type: number;
  ttl: number;
  rdata: Buffer;
  /** Offset of rdata inside the original DNS packet (for name compression pointers). */
  rdataOffset: number;
}

export interface ParsedDnsPacket {
  packet: Buffer;
  records: DnsRecord[];
}

/** Normalizes a service type like `_hue._tcp` to `_hue._tcp.local`. */
export function normalizeMdnsServiceType(serviceType: string): string {
  const clean = serviceType.trim().replace(/\.$/, '');
  if (!clean) return '';
  return clean.toLowerCase().endsWith('.local') ? clean : `${clean}.local`;
}

/** Encodes a DNS name as length-prefixed labels ending in a zero byte. */
export function encodeDnsName(name: string): Buffer {
  const clean = name.trim().replace(/\.$/, '');
  const labels = clean ? clean.split('.') : [];
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    if (buf.length === 0 || buf.length > 63) continue;
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/** Builds a standard mDNS PTR query packet for `serviceType` requesting multicast responses (QM). */
export function encodeMdnsPtrQuery(serviceType: string): Buffer {
  const qname = encodeDnsName(normalizeMdnsServiceType(serviceType));
  const header = Buffer.alloc(12);
  // Standard query (flags = 0), QDCOUNT = 1.
  header.writeUInt16BE(1, 4);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt16BE(TYPE_PTR, 0);
  // Class IN (1) with unicast-response bit (0x8000) cleared so responders answer via multicast on 5353.
  trailer.writeUInt16BE(1, 2);
  return Buffer.concat([header, qname, trailer]);
}

/** Decodes a DNS name starting at `offset`, following RFC 1035 compression pointers safely. */
export function decodeDnsName(packet: Buffer, offset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  const visited = new Set<number>();
  let pos = offset;
  let nextOffset = -1;
  let jumped = false;

  while (pos < packet.length) {
    if (visited.has(pos)) return null;
    visited.add(pos);
    const len = packet[pos] as number;
    if (len === 0) {
      if (!jumped) nextOffset = pos + 1;
      return { name: labels.join('.'), nextOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= packet.length) return null;
      const ptr = ((len & 0x3f) << 8) | (packet[pos + 1] as number);
      if (ptr >= packet.length) return null;
      if (!jumped) {
        nextOffset = pos + 2;
        jumped = true;
      }
      pos = ptr;
      continue;
    }
    if ((len & 0xc0) !== 0) return null;
    pos += 1;
    if (pos + len > packet.length) return null;
    labels.push(packet.subarray(pos, pos + len).toString('utf8'));
    pos += len;
  }
  return null;
}

/** Parses answer, authority, and additional resource records from a DNS wire packet. */
export function parseDnsPacket(packet: Buffer): ParsedDnsPacket {
  if (packet.length < 12) return { packet, records: [] };
  const qdCount = packet.readUInt16BE(4);
  const anCount = packet.readUInt16BE(6);
  const nsCount = packet.readUInt16BE(8);
  const arCount = packet.readUInt16BE(10);

  let pos = 12;
  for (let i = 0; i < qdCount; i += 1) {
    const q = decodeDnsName(packet, pos);
    if (!q || q.nextOffset + 4 > packet.length) return { packet, records: [] };
    pos = q.nextOffset + 4;
  }

  const totalRecords = anCount + nsCount + arCount;
  const records: DnsRecord[] = [];
  for (let i = 0; i < totalRecords; i += 1) {
    const n = decodeDnsName(packet, pos);
    if (!n || n.nextOffset + 10 > packet.length) break;
    pos = n.nextOffset;
    const type = packet.readUInt16BE(pos);
    const ttl = packet.readUInt32BE(pos + 4);
    const rdLength = packet.readUInt16BE(pos + 8);
    const rdataOffset = pos + 10;
    if (rdataOffset + rdLength > packet.length) break;
    records.push({
      name: n.name,
      type,
      ttl,
      rdata: packet.subarray(rdataOffset, rdataOffset + rdLength),
      rdataOffset,
    });
    pos = rdataOffset + rdLength;
  }
  return { packet, records };
}

function parseTxtRdata(rdata: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let pos = 0;
  while (pos < rdata.length) {
    const len = rdata[pos] as number;
    pos += 1;
    if (pos + len > rdata.length) break;
    const entry = rdata.subarray(pos, pos + len).toString('utf8');
    pos += len;
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq > 0) {
      out[entry.slice(0, eq)] = entry.slice(eq + 1);
    } else if (eq === -1) {
      out[entry] = '';
    }
  }
  return out;
}

function formatIpv6(rdata: Buffer): string {
  const parts: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    parts.push(rdata.readUInt16BE(i).toString(16));
  }
  return parts.join(':');
}

/** Assembles `MdnsService[]` matching `serviceType` from collected DNS response packets. */
export function assembleMdnsServices(
  packets: readonly ParsedDnsPacket[],
  serviceType: string,
): MdnsService[] {
  const wanted = normalizeMdnsServiceType(serviceType).toLowerCase();
  if (!wanted) return [];

  const ptrTargets = new Set<string>();
  const srvByInstance = new Map<string, { target: string; port: number; rawName: string }>();
  const txtByInstance = new Map<string, Record<string, string>>();
  const addrsByHost = new Map<string, Set<string>>();

  for (const { packet, records } of packets) {
    for (const r of records) {
      const lowerName = r.name.toLowerCase();
      if (r.type === TYPE_PTR && lowerName === wanted) {
        const target = decodeDnsName(packet, r.rdataOffset);
        if (target?.name) ptrTargets.add(target.name);
      } else if (r.type === TYPE_SRV && r.rdata.length >= 6) {
        const port = r.rdata.readUInt16BE(4);
        const target = decodeDnsName(packet, r.rdataOffset + 6);
        if (target?.name) {
          srvByInstance.set(lowerName, { target: target.name, port, rawName: r.name });
        }
      } else if (r.type === TYPE_TXT) {
        const prev = txtByInstance.get(lowerName) ?? {};
        txtByInstance.set(lowerName, { ...prev, ...parseTxtRdata(r.rdata) });
      } else if (r.type === TYPE_A && r.rdata.length === 4) {
        const ip = `${r.rdata[0]}.${r.rdata[1]}.${r.rdata[2]}.${r.rdata[3]}`;
        let set = addrsByHost.get(lowerName);
        if (!set) {
          set = new Set();
          addrsByHost.set(lowerName, set);
        }
        set.add(ip);
      } else if (r.type === TYPE_AAAA && r.rdata.length === 16) {
        const ip = formatIpv6(r.rdata);
        let set = addrsByHost.get(lowerName);
        if (!set) {
          set = new Set();
          addrsByHost.set(lowerName, set);
        }
        set.add(ip);
      }
    }
  }

  // Also include SRV records whose name ends with `.<wanted>` even if PTR arrived separately.
  for (const [lower, srv] of srvByInstance) {
    if (lower.endsWith(`.${wanted}`)) ptrTargets.add(srv.rawName);
  }

  const out: MdnsService[] = [];
  const seen = new Set<string>();
  const suffix = `.${wanted}`;

  for (const fullName of ptrTargets) {
    const key = fullName.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const srv = srvByInstance.get(key);
    const shortName = key.endsWith(suffix) ? fullName.slice(0, fullName.length - suffix.length) : fullName;
    const host = srv?.target ?? '';
    const addresses = host ? [...(addrsByHost.get(host.toLowerCase()) ?? [])] : [];
    const txt = txtByInstance.get(key) ?? {};
    out.push({
      name: shortName,
      host,
      addresses,
      port: srv?.port ?? 0,
      txt,
    });
  }

  return out;
}

/**
 * Shared mDNS responder on UDP port 5353 (`MDNS_PORT`), joining `224.0.0.251` on every home-network IPv4
 * interface and multiplexing concurrent `browse()` queries across integrations.
 */
export class MdnsResponder {
  readonly #port: number;
  readonly #listInterfaces: () => string[];
  readonly #listeners = new Set<(pkt: ParsedDnsPacket) => void>();
  #socket: Socket | null = null;
  #opening: Promise<Socket | null> | null = null;
  #joinedInterfaces = new Set<string>();
  #closed = false;

  constructor(options: { port?: number; listInterfaces?: () => string[] } = {}) {
    this.#port = options.port ?? MDNS_PORT;
    this.#listInterfaces = options.listInterfaces ?? listHomeIpv4Addresses;
  }

  /** Re-syncs multicast memberships (e.g. after a network move adds a new home-network interface). */
  refreshInterfaces(): void {
    if (!this.#socket || this.#closed) return;
    this.#joinMulticastInterfaces(this.#socket);
  }

  #joinMulticastInterfaces(socket: Socket): string[] {
    const ifaces = this.#listInterfaces();
    if (ifaces.length === 0) {
      if (!this.#joinedInterfaces.has('default')) {
        try {
          socket.addMembership(MDNS_ADDR);
          this.#joinedInterfaces.add('default');
        } catch {
          // Sandbox or host without multicast route.
        }
      }
      return [];
    }
    for (const addr of ifaces) {
      if (this.#joinedInterfaces.has(addr)) continue;
      try {
        socket.addMembership(MDNS_ADDR, addr);
        this.#joinedInterfaces.add(addr);
      } catch {
        // One interface failing membership must not block other interfaces.
      }
    }
    return ifaces;
  }

  async #ensureSocket(): Promise<Socket | null> {
    if (this.#closed) return null;
    if (this.#socket) {
      this.#joinMulticastInterfaces(this.#socket);
      return this.#socket;
    }
    if (this.#opening) return this.#opening;

    this.#opening = new Promise<Socket | null>((resolve) => {
      const socket = createSocket({ type: 'udp4', reuseAddr: true });
      let settled = false;
      const done = (result: Socket | null) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      socket.on('error', () => {
        if (this.#socket === socket) {
          this.#socket = null;
          this.#joinedInterfaces.clear();
        }
        try {
          socket.close();
        } catch {
          // Already closed.
        }
        done(null);
      });

      socket.on('message', (msg) => {
        const parsed = parseDnsPacket(msg);
        for (const fn of this.#listeners) fn(parsed);
      });

      socket.bind(this.#port, () => {
        if (this.#closed) {
          try {
            socket.close();
          } catch {
            // Already closed.
          }
          done(null);
          return;
        }
        try {
          socket.setMulticastTTL(255);
          socket.setMulticastLoopback(true);
        } catch {
          // Optional socket flags may fail in restricted sandboxes.
        }
        this.#socket = socket;
        this.#joinMulticastInterfaces(socket);
        socket.unref?.();
        done(socket);
      });
    }).finally(() => {
      this.#opening = null;
    });

    return this.#opening;
  }

  /** Sends a multicast-reply mDNS PTR query on every home-network IPv4 interface and collects responses. */
  async browse(serviceType: string, waitMs: number, signal: AbortSignal): Promise<MdnsService[]> {
    if (signal.aborted || this.#closed) return [];
    const normalized = normalizeMdnsServiceType(serviceType);
    if (!normalized) return [];

    const socket = await this.#ensureSocket();
    if (!socket || signal.aborted || this.#closed) return [];

    const packets: ParsedDnsPacket[] = [];
    const onPacket = (pkt: ParsedDnsPacket) => packets.push(pkt);
    this.#listeners.add(onPacket);

    const query = encodeMdnsPtrQuery(normalized);
    const ifaces = this.#joinMulticastInterfaces(socket);
    if (ifaces.length > 0) {
      for (const addr of ifaces) {
        try {
          socket.setMulticastInterface(addr);
          socket.send(query, MDNS_PORT, MDNS_ADDR);
        } catch {
          // Continue sending on remaining interfaces.
        }
      }
    } else {
      try {
        socket.send(query, MDNS_PORT, MDNS_ADDR);
      } catch {
        // Ignore send failure on hosts without multicast.
      }
    }

    return new Promise<MdnsService[]>((resolve) => {
      let done = false;
      let timer: NodeJS.Timeout | null = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        this.#listeners.delete(onPacket);
        resolve(assembleMdnsServices(packets, normalized));
      };
      signal.addEventListener('abort', finish, { once: true });
      timer = setTimeout(finish, Math.max(50, waitMs));
      timer.unref?.();
    });
  }

  close(): void {
    this.#closed = true;
    this.#listeners.clear();
    this.#joinedInterfaces.clear();
    const socket = this.#socket;
    this.#socket = null;
    if (socket) {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }
}
