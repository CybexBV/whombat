// Home-network IPv4 interface enumeration for mDNS/SSDP multicast membership and callback URLs.
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os';

const IGNORED_IFACE_PREFIXES = ['lo', 'docker', 'podman', 'br-', 'veth', 'cni', 'virbr', 'tailscale', 'wg'];

function isIgnoredInterface(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower === 'lo') return true;
  return IGNORED_IFACE_PREFIXES.some((prefix) => prefix !== 'lo' && lower.startsWith(prefix));
}

/** True for RFC 1918 private LAN IPv4 addresses (`10/8`, `172.16/12`, `192.168/16`). */
export function isPrivateLanIpv4(addr: string): boolean {
  if (addr.startsWith('10.') || addr.startsWith('192.168.')) return true;
  return /^172\.(1[6-9]|2\d|3[01])\./.test(addr);
}

/** True for IPv4 addresses that should never be treated as a home LAN interface (loopback, link-local, CGNAT/Tailscale). */
function isExcludedIpv4(addr: string): boolean {
  if (addr.startsWith('127.') || addr.startsWith('169.254.')) return true;
  // 100.64.0.0/10 (CGNAT / Tailscale)
  return /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(addr);
}

/**
 * Returns every home-network IPv4 address on this host (private RFC 1918 interfaces first, deduplicated).
 * Accepts an injectable interface table for unit tests.
 */
export function listHomeIpv4Addresses(
  table: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  const privateAddrs: string[] = [];
  const otherAddrs: string[] = [];
  const seen = new Set<string>();

  for (const name of Object.keys(table).sort()) {
    if (isIgnoredInterface(name)) continue;
    const entries = table[name];
    if (!entries) continue;
    for (const info of entries) {
      if (info.family !== 'IPv4' || info.internal) continue;
      const addr = info.address;
      if (seen.has(addr) || isExcludedIpv4(addr)) continue;
      seen.add(addr);
      if (isPrivateLanIpv4(addr)) privateAddrs.push(addr);
      else otherAddrs.push(addr);
    }
  }

  return privateAddrs.length > 0 ? privateAddrs : otherAddrs;
}

/** Picks the primary home-network IPv4 address for callback URLs when none was pushed by the server. */
export function detectLocalIpv4(
  table: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string | null {
  return listHomeIpv4Addresses(table)[0] ?? null;
}
