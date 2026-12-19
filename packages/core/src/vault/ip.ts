/**
 * Pure IPv4/IPv6 address parsing, RFC 5952 formatting, and address-range classification (decoupled from i18n error
 * copy so network/browser guards can import IP helpers without retaining translation catalogs).
 */

export interface IpAddress {
  family: 4 | 6;
  /** 4 or 16 bytes, network order. */
  bytes: number[];
}

/** Strict dotted-quad IPv4 (`192.168.1.10`): four decimal parts 0–255, no leading zeros, nothing else. */
export function parseIpv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** IPv6 in any RFC 4291 text form (`::`, an embedded IPv4 tail); no zone id. */
export function parseIpv6(text: string): number[] | null {
  if (!/^[0-9A-Fa-f:.]+$/.test(text)) return null;
  const double = text.indexOf('::');
  if (double !== -1 && text.indexOf('::', double + 1) !== -1) return null;
  const groupsOf = (part: string): number[] | null => {
    if (part === '') return [];
    const pieces = part.split(':');
    const out: number[] = [];
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i] as string;
      if (i === pieces.length - 1 && piece.includes('.')) {
        const v4 = parseIpv4(piece);
        if (!v4) return null;
        out.push(((v4[0] as number) << 8) | (v4[1] as number), ((v4[2] as number) << 8) | (v4[3] as number));
      } else {
        if (!/^[0-9A-Fa-f]{1,4}$/.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };
  let groups: number[];
  if (double === -1) {
    const all = groupsOf(text);
    if (all?.length !== 8) return null;
    groups = all;
  } else {
    const head = groupsOf(text.slice(0, double));
    const tail = groupsOf(text.slice(double + 2));
    if (!head || !tail) return null;
    if (text.slice(0, double).includes('.')) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...new Array<number>(missing).fill(0), ...tail];
  }
  const bytes: number[] = [];
  for (const g of groups) bytes.push(g >> 8, g & 255);
  return bytes;
}

/** An IP literal, IPv4 or IPv6 (brackets allowed around IPv6), or null. */
export function parseIp(text: string): IpAddress | null {
  const bare = text.startsWith('[') && text.endsWith(']') ? text.slice(1, -1) : text;
  const v4 = parseIpv4(bare);
  if (v4) return { family: 4, bytes: v4 };
  const v6 = bare.includes(':') ? parseIpv6(bare) : null;
  return v6 ? { family: 6, bytes: v6 } : null;
}

/** The IPv4 address inside an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`), or null. */
export function ipv4MappedOf(address: IpAddress): number[] | null {
  if (address.family !== 6) return null;
  const b = address.bytes;
  for (let i = 0; i < 10; i++) if (b[i] !== 0) return null;
  if (b[10] !== 0xff || b[11] !== 0xff) return null;
  return b.slice(12);
}

export function formatIpv4(bytes: readonly number[]): string {
  return bytes.join('.');
}

/** RFC 5952 text: lowercase, no leading zeros, the longest run of two or more zero groups as `::`. */
export function formatIpv6(bytes: readonly number[]): string {
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(((bytes[i] as number) << 8) | (bytes[i + 1] as number));
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j++;
    if (j - i > bestLength) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (bestLength < 2) return hex.join(':');
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLength).join(':')}`;
}

export function formatIp(address: IpAddress): string {
  return address.family === 4 ? formatIpv4(address.bytes) : formatIpv6(address.bytes);
}

export interface IpNetwork {
  family: 4 | 6;
  /** The network address (host bits zero). */
  bytes: number[];
  prefix: number;
}

export function inNetwork(bytes: readonly number[], net: IpNetwork): boolean {
  if (bytes.length !== net.bytes.length) return false;
  let bits = net.prefix;
  for (let i = 0; i < bytes.length && bits > 0; i++) {
    const take = Math.min(8, bits);
    const mask = (0xff << (8 - take)) & 0xff;
    if (((bytes[i] as number) & mask) !== ((net.bytes[i] as number) & mask)) return false;
    bits -= take;
  }
  return true;
}

/** `a` lies wholly inside `b`. */
export function networkWithin(a: IpNetwork, b: IpNetwork): boolean {
  return a.family === b.family && a.prefix >= b.prefix && inNetwork(a.bytes, b);
}

/** `a` and `b` share at least one address. */
export function networksOverlap(a: IpNetwork, b: IpNetwork): boolean {
  return networkWithin(a, b) || networkWithin(b, a);
}

/** What an address is, for the destination rules. `private` is the only class the home network list may hold. */
export type AddressClass =
  | 'public'
  | 'private'
  | 'loopback'
  | 'link_local'
  | 'metadata'
  | 'multicast'
  | 'unspecified'
  | 'reserved'
  | 'documentation';

export const ipNetwork = (text: string, prefix: number): IpNetwork => {
  const address = parseIp(text);
  if (!address) throw new Error(`Bad range ${text}`);
  return { family: address.family, bytes: address.bytes, prefix };
};

const net = ipNetwork;

/** Cloud metadata endpoints (checked first: several sit inside private or link-local space). */
export const METADATA_NETWORKS: readonly IpNetwork[] = [
  net('169.254.169.254', 32), // AWS, GCP, Azure, OpenStack, DigitalOcean …
  net('169.254.170.2', 32), // AWS ECS task metadata
  net('100.100.100.200', 32), // Alibaba Cloud
  net('168.63.129.16', 32), // Azure wire server
  net('fd00:ec2::254', 128), // AWS over IPv6
];

/** Every non-public range, most specific first. */
const CLASSES: readonly (readonly [IpNetwork, AddressClass])[] = [
  [net('0.0.0.0', 32), 'unspecified'],
  [net('0.0.0.0', 8), 'reserved'], // “this network”
  [net('10.0.0.0', 8), 'private'],
  [net('100.64.0.0', 10), 'private'], // shared address space (carrier-grade NAT, Tailscale)
  [net('127.0.0.0', 8), 'loopback'],
  [net('169.254.0.0', 16), 'link_local'],
  [net('172.16.0.0', 12), 'private'],
  [net('192.0.0.0', 24), 'reserved'], // IETF protocol assignments
  [net('192.0.2.0', 24), 'documentation'],
  [net('192.88.99.0', 24), 'reserved'], // 6to4 relay anycast
  [net('192.168.0.0', 16), 'private'],
  [net('198.18.0.0', 15), 'reserved'], // benchmarking
  [net('198.51.100.0', 24), 'documentation'],
  [net('203.0.113.0', 24), 'documentation'],
  [net('224.0.0.0', 4), 'multicast'],
  [net('240.0.0.0', 4), 'reserved'], // incl. broadcast
  [net('::', 128), 'unspecified'],
  [net('::1', 128), 'loopback'],
  [net('::', 96), 'reserved'], // IPv4-compatible (deprecated)
  [net('64:ff9b::', 96), 'reserved'], // NAT64 reaches IPv4 inside
  [net('64:ff9b:1::', 48), 'reserved'],
  [net('100::', 64), 'reserved'], // discard
  [net('2001:db8::', 32), 'documentation'],
  [net('2001::', 23), 'reserved'], // IETF assignments, incl. Teredo (2001::/32)
  [net('2002::', 16), 'reserved'], // 6to4 embeds any IPv4
  [net('3fff::', 20), 'documentation'],
  [net('fc00::', 7), 'private'], // unique local
  [net('fe80::', 10), 'link_local'],
  [net('fec0::', 10), 'reserved'], // site-local (deprecated)
  [net('ff00::', 8), 'multicast'],
];

/** The class of an address; an IPv4-mapped IPv6 address is classed as its IPv4 address. */
export function classifyAddress(address: IpAddress): AddressClass {
  const mapped = ipv4MappedOf(address);
  if (mapped) return classifyAddress({ family: 4, bytes: mapped });
  const full: IpNetwork = { ...address, prefix: address.family === 4 ? 32 : 128 };
  if (METADATA_NETWORKS.some((m) => networkWithin(full, m))) return 'metadata';
  for (const [range, cls] of CLASSES) if (networkWithin(full, range)) return cls;
  return 'public';
}

/** True for an address on the public internet; false for anything private, local, reserved, metadata, or invalid. */
export function addressIsPublic(ip: string): boolean {
  const address = parseIp(ip);
  return address !== null && classifyAddress(address) === 'public';
}
