// Lightweight RFC 6762 multicast DNS (mDNS) browser built on Node's `node:dgram` (no native modules).
// Pure wire encoder/decoder helpers are exported for unit tests so no test needs live network traffic.
import { createSocket } from 'node:dgram';
import type { MdnsService } from '../integrations/integration.js';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;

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

/** Builds a standard mDNS PTR query packet for `serviceType`. */
export function encodeMdnsPtrQuery(serviceType: string): Buffer {
  const qname = encodeDnsName(normalizeMdnsServiceType(serviceType));
  const header = Buffer.alloc(12);
  // Standard query (flags = 0), QDCOUNT = 1.
  header.writeUInt16BE(1, 4);
  const trailer = Buffer.alloc(4);
  trailer.writeUInt16BE(TYPE_PTR, 0);
  // Class IN (1) with unicast-response bit cleared (0x0001).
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

/** Sends an mDNS PTR query for `serviceType` and collects responses for `waitMs`. */
export async function browseMdns(
  serviceType: string,
  waitMs: number,
  signal: AbortSignal,
): Promise<MdnsService[]> {
  if (signal.aborted) return [];
  const normalized = normalizeMdnsServiceType(serviceType);
  if (!normalized) return [];

  const packets: ParsedDnsPacket[] = [];
  const socket = createSocket({ type: 'udp4', reuseAddr: true });

  return new Promise<MdnsService[]>((resolve) => {
    let done = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      try {
        socket.close();
      } catch {
        // Ignore already-closed socket.
      }
      resolve(assembleMdnsServices(packets, normalized));
    };

    signal.addEventListener('abort', finish, { once: true });
    socket.on('error', () => finish());
    socket.on('message', (msg) => {
      packets.push(parseDnsPacket(msg));
    });

    socket.bind(0, () => {
      if (done) return;
      try {
        socket.setMulticastTTL(255);
      } catch {
        // Some sandboxes disallow setting multicast TTL; keep trying the query.
      }
      const query = encodeMdnsPtrQuery(normalized);
      socket.send(query, MDNS_PORT, MDNS_ADDR, (err) => {
        if (err) finish();
      });
      timer = setTimeout(finish, Math.max(50, waitMs));
      timer.unref?.();
    });
  });
}
