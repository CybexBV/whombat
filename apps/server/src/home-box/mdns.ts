/**
 * On-demand LAN mDNS browser for `_whombat-homebox._tcp.local` (RFC 6762 / RFC 6763).
 *
 * Keeps zero sockets or background timers open while idle (docs/decisions/home.md): only opens a
 * UDP socket during `pair.begin` (or a reconnect address lookup), sends a PTR query for
 * `_whombat-homebox._tcp.local`, collects SRV / TXT / A records for a bounded window, and closes
 * the socket before returning.
 */
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import {
  type BoxHandle,
  HOME_BOX_MDNS_SERVICE,
  type HomeApiVersion,
  HomeBoxTxt as HomeBoxTxtV1,
  parseHomeApiVersion,
} from '@whombat/home-api';
import { HOME_BOX_PORTS, HomeBoxTxt as HomeBoxTxtV2 } from '@whombat/home-api/v2';
import { z } from 'zod';

export const MDNS_ADDR = '224.0.0.251';
export const MDNS_PORT = 5353;
export const HOME_BOX_MDNS_FULL = `${HOME_BOX_MDNS_SERVICE}.local`;

const TYPE_A = 1;
const TYPE_PTR = 12;
const TYPE_TXT = 16;
const TYPE_SRV = 33;
const CLASS_IN = 1;
const CLASS_QU_IN = 0x8001;

export interface DiscoveredHomeBox {
  readonly box: BoxHandle;
  readonly state: 'waiting' | 'paired';
  readonly claimed: boolean;
  readonly api: HomeApiVersion;
  readonly address: string;
  /** Letters channel TCP port (4790 on the home network). */
  readonly port: number;
  /** Link channel TCP port (4791 on the home network); omitted on standard LAN discovery. */
  readonly linkPort?: number;
  readonly since: string;
}

export interface DiscoverHomeBoxesOptions {
  readonly timeoutMs?: number;
  readonly state?: 'waiting' | 'paired' | 'any';
  readonly now?: () => Date;
  readonly allowLoopback?: boolean;
}

export type HomeBoxDiscoverer = (options?: DiscoverHomeBoxesOptions) => Promise<DiscoveredHomeBox[]>;

const IPv4Schema = z.ipv4();

function isPrivateOrLanIpv4(ip: string, allowLoopback: boolean): boolean {
  if (!IPv4Schema.safeParse(ip).success) return false;
  const parts = ip.split('.').map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (allowLoopback && a === 127) return true;
  return false;
}

/** Encodes a DNS domain name into length-prefixed labels ending in 0x00. */
export function encodeDnsName(name: string): Buffer {
  const labels = name.replace(/\.$/, '').split('.').filter(Boolean);
  const parts: Buffer[] = [];
  for (const label of labels) {
    const buf = Buffer.from(label, 'utf8');
    if (buf.length === 0 || buf.length > 63) throw new Error(`Invalid DNS label: ${label}`);
    parts.push(Buffer.from([buf.length]), buf);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/** Builds a DNS standard query packet for one or more (name, type) questions. */
export function encodeDnsQuery(
  questions: ReadonlyArray<{ name: string; type: number; unicastResponse?: boolean }>,
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(0, 0); // mDNS queries use transaction ID 0
  header.writeUInt16BE(0, 2); // standard query flags
  header.writeUInt16BE(questions.length, 4);
  const chunks: Buffer[] = [header];
  for (const q of questions) {
    const qname = encodeDnsName(q.name);
    const meta = Buffer.alloc(4);
    meta.writeUInt16BE(q.type, 0);
    meta.writeUInt16BE(q.unicastResponse ? CLASS_QU_IN : CLASS_IN, 2);
    chunks.push(qname, meta);
  }
  return Buffer.concat(chunks);
}

/** Decodes a DNS name starting at `offset`, handling RFC 1035 compression pointers safely. */
export function decodeDnsName(packet: Buffer, offset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let pos = offset;
  let nextOffset = -1;
  let jumps = 0;

  while (pos < packet.length) {
    const len = packet[pos];
    if (len === undefined) return null;
    if (len === 0) {
      if (nextOffset === -1) nextOffset = pos + 1;
      return { name: labels.join('.').toLowerCase(), nextOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= packet.length) return null;
      const ptr = ((len & 0x3f) << 8) | (packet[pos + 1] ?? 0);
      if (ptr >= packet.length) return null;
      if (nextOffset === -1) nextOffset = pos + 2;
      pos = ptr;
      jumps += 1;
      if (jumps > 32) return null; // pointer loop guard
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

export interface ParsedDnsRecord {
  readonly name: string;
  readonly type: number;
  readonly ttl: number;
  readonly ptr?: string;
  readonly srv?: { port: number; target: string };
  readonly txt?: Record<string, string>;
  readonly a?: string;
}

/** Parses answer, authority and additional resource records from an mDNS response packet. */
export function parseDnsResponse(packet: Buffer): ParsedDnsRecord[] {
  if (packet.length < 12) return [];
  const flags = packet.readUInt16BE(2);
  // Ignore queries (QR bit 0x8000 must be 1 for responses).
  if ((flags & 0x8000) === 0) return [];

  const qdCount = packet.readUInt16BE(4);
  const anCount = packet.readUInt16BE(6);
  const nsCount = packet.readUInt16BE(8);
  const arCount = packet.readUInt16BE(10);

  let offset = 12;
  for (let i = 0; i < qdCount; i++) {
    const decoded = decodeDnsName(packet, offset);
    if (!decoded || decoded.nextOffset + 4 > packet.length) return [];
    offset = decoded.nextOffset + 4;
  }

  const totalRecords = anCount + nsCount + arCount;
  const records: ParsedDnsRecord[] = [];

  for (let i = 0; i < totalRecords && offset < packet.length; i++) {
    const decoded = decodeDnsName(packet, offset);
    if (!decoded || decoded.nextOffset + 10 > packet.length) break;
    const type = packet.readUInt16BE(decoded.nextOffset);
    const ttl = packet.readUInt32BE(decoded.nextOffset + 4);
    const rdLength = packet.readUInt16BE(decoded.nextOffset + 8);
    const rdataStart = decoded.nextOffset + 10;
    const rdataEnd = rdataStart + rdLength;
    if (rdataEnd > packet.length) break;
    offset = rdataEnd;

    if (type === TYPE_PTR) {
      const ptr = decodeDnsName(packet, rdataStart);
      if (ptr) records.push({ name: decoded.name, type, ttl, ptr: ptr.name });
    } else if (type === TYPE_SRV && rdLength >= 6) {
      const port = packet.readUInt16BE(rdataStart + 4);
      const target = decodeDnsName(packet, rdataStart + 6);
      if (target) records.push({ name: decoded.name, type, ttl, srv: { port, target: target.name } });
    } else if (type === TYPE_TXT) {
      const txt: Record<string, string> = {};
      let p = rdataStart;
      while (p < rdataEnd) {
        const len = packet[p] ?? 0;
        p += 1;
        if (p + len > rdataEnd) break;
        const entry = packet.subarray(p, p + len).toString('utf8');
        p += len;
        const eq = entry.indexOf('=');
        if (eq > 0) {
          txt[entry.slice(0, eq)] = entry.slice(eq + 1);
        }
      }
      records.push({ name: decoded.name, type, ttl, txt });
    } else if (type === TYPE_A && rdLength === 4) {
      const ip = `${packet[rdataStart]}.${packet[rdataStart + 1]}.${packet[rdataStart + 2]}.${packet[rdataStart + 3]}`;
      records.push({ name: decoded.name, type, ttl, a: ip });
    }
  }
  return records;
}

interface ServiceCollector {
  readonly instances: Set<string>;
  readonly srvByInstance: Map<string, { port: number; target: string }>;
  readonly txtByInstance: Map<string, Record<string, string>>;
  readonly ipByHost: Map<string, string>;
}

/** Collects parsed DNS records and extracts validated Home box announcements. */
export function extractHomeBoxesFromRecords(
  records: readonly ParsedDnsRecord[],
  options: {
    readonly state: 'waiting' | 'paired' | 'any';
    readonly since: string;
    readonly allowLoopback: boolean;
  },
): DiscoveredHomeBox[] {
  const collector: ServiceCollector = {
    instances: new Set(),
    srvByInstance: new Map(),
    txtByInstance: new Map(),
    ipByHost: new Map(),
  };
  const serviceName = HOME_BOX_MDNS_FULL.toLowerCase();

  for (const r of records) {
    if (r.ttl === 0) continue;
    if (r.type === TYPE_PTR && r.name === serviceName && r.ptr) {
      collector.instances.add(r.ptr);
    } else if (r.type === TYPE_SRV && r.srv) {
      if (r.name.endsWith(`.${serviceName}`)) collector.instances.add(r.name);
      collector.srvByInstance.set(r.name, r.srv);
    } else if (r.type === TYPE_TXT && r.txt) {
      if (r.name.endsWith(`.${serviceName}`)) collector.instances.add(r.name);
      collector.txtByInstance.set(r.name, r.txt);
    } else if (r.type === TYPE_A && r.a && isPrivateOrLanIpv4(r.a, options.allowLoopback)) {
      collector.ipByHost.set(r.name, r.a);
    }
  }

  const byBox = new Map<BoxHandle, DiscoveredHomeBox>();
  for (const instance of collector.instances) {
    const rawTxt = collector.txtByInstance.get(instance);
    if (!rawTxt) continue;
    const v2 = HomeBoxTxtV2.safeParse(rawTxt);
    const v1 = v2.success ? null : HomeBoxTxtV1.safeParse(rawTxt);
    const parsed = v2.success
      ? {
          box: v2.data.box,
          state: v2.data.state,
          claimed: v2.data.claimed === 'yes',
          apiText: v2.data.api,
        }
      : v1?.success
        ? {
            box: v1.data.box,
            state: v1.data.state,
            claimed: v1.data.state === 'paired',
            apiText: v1.data.api,
          }
        : null;
    if (!parsed) continue;
    if (options.state !== 'any' && parsed.state !== options.state) continue;
    const api = parseHomeApiVersion(parsed.apiText);
    if (!api) continue;
    const srv = collector.srvByInstance.get(instance);
    if (!srv) continue;
    const address = collector.ipByHost.get(srv.target);
    if (!address) continue;
    byBox.set(parsed.box, {
      box: parsed.box,
      state: parsed.state,
      claimed: parsed.claimed,
      api,
      address,
      port: srv.port || HOME_BOX_PORTS.letters,
      since: options.since,
    });
  }
  return [...byBox.values()].sort((a, b) => a.box.localeCompare(b.box)).slice(0, 8);
}

function lanIpv4Interfaces(): string[] {
  const out: string[] = [];
  const ifaces = networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal && isPrivateOrLanIpv4(entry.address, false)) {
        out.push(entry.address);
      }
    }
  }
  return out;
}

/**
 * Queries the local network over UDP mDNS for `_whombat-homebox._tcp.local` and returns matching Home boxes.
 * Always closes its UDP socket when finished.
 */
export async function discoverHomeBoxesViaMdns(
  options: DiscoverHomeBoxesOptions = {},
): Promise<DiscoveredHomeBox[]> {
  const timeoutMs = options.timeoutMs ?? 1_500;
  const state = options.state ?? 'waiting';
  const since = (options.now ?? (() => new Date()))().toISOString();
  const allowLoopback = options.allowLoopback ?? false;

  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  const records: ParsedDnsRecord[] = [];
  const queriedInstances = new Set<string>();
  const queriedHosts = new Set<string>();
  let boundPort = 0;

  const bindPort = async (port: number): Promise<boolean> =>
    new Promise((resolve) => {
      const onErr = () => {
        socket.off('listening', onListen);
        resolve(false);
      };
      const onListen = () => {
        socket.off('error', onErr);
        boundPort = socket.address().port;
        resolve(true);
      };
      socket.once('error', onErr);
      socket.once('listening', onListen);
      socket.bind(port);
    });

  // Prefer binding UDP 5353 so we receive multicast replies; fall back to an ephemeral port with QU bit set.
  const bound = (await bindPort(MDNS_PORT)) || (await bindPort(0));
  if (!bound) {
    try {
      socket.close();
    } catch {
      // ignore
    }
    return [];
  }

  const unicastResponse = boundPort !== MDNS_PORT;
  const lanIps = lanIpv4Interfaces();
  if (!unicastResponse) {
    for (const ip of lanIps) {
      try {
        socket.addMembership(MDNS_ADDR, ip);
      } catch {
        // ignore interfaces that reject multicast membership
      }
    }
  }

  const sendQuery = (questions: ReadonlyArray<{ name: string; type: number }>) => {
    const packet = encodeDnsQuery(questions.map((q) => ({ ...q, unicastResponse })));
    const targets = lanIps.length > 0 ? lanIps : [undefined];
    for (const ifaceIp of targets) {
      try {
        if (ifaceIp) socket.setMulticastInterface(ifaceIp);
        socket.send(packet, MDNS_PORT, MDNS_ADDR);
      } catch {
        // ignore transient send errors on down interfaces
      }
    }
  };

  socket.on('error', () => {
    // ignore socket errors during bounded scan
  });

  socket.on('message', (msg) => {
    const parsed = parseDnsResponse(msg);
    if (parsed.length === 0) return;
    records.push(...parsed);

    const followUp: Array<{ name: string; type: number }> = [];
    for (const r of parsed) {
      if (r.type === TYPE_PTR && r.name === HOME_BOX_MDNS_FULL && r.ptr && !queriedInstances.has(r.ptr)) {
        queriedInstances.add(r.ptr);
        followUp.push({ name: r.ptr, type: TYPE_SRV }, { name: r.ptr, type: TYPE_TXT });
      }
      if (r.type === TYPE_SRV && r.srv && !queriedHosts.has(r.srv.target)) {
        queriedHosts.add(r.srv.target);
        followUp.push({ name: r.srv.target, type: TYPE_A });
      }
    }
    if (followUp.length > 0) sendQuery(followUp);
  });

  try {
    sendQuery([{ name: HOME_BOX_MDNS_FULL, type: TYPE_PTR }]);
    const secondQueryTimer = setTimeout(
      () => {
        sendQuery([{ name: HOME_BOX_MDNS_FULL, type: TYPE_PTR }]);
      },
      Math.min(400, Math.floor(timeoutMs / 3)),
    );
    secondQueryTimer.unref?.();

    await new Promise<void>((resolve) => {
      const done = setTimeout(resolve, timeoutMs);
      done.unref?.();
    });
    clearTimeout(secondQueryTimer);
  } finally {
    try {
      socket.close();
    } catch {
      // ignore
    }
  }

  return extractHomeBoxesFromRecords(records, { state, since, allowLoopback });
}
