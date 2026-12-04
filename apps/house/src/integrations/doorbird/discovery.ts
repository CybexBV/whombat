// Discovery for DoorBird stations via observed mDNS `_axis-video._tcp` filtered by Bird Home
// Automation's `1CCAE3` OUI (matching Home Assistant's zeroconf matching, not DoorBird's LAN API PDF).
// Ignores the announced mDNS port (DoorBird's local HTTP LAN API always runs on port 80) and
// normalizes MACs to 12-char lowercase hex matching `PRIMARY_MAC_ADDR` / `WIFI_MAC_ADDR`.
import type { HouseNativeFound } from '@whombat/core';
import type { IntegrationContext, MdnsService } from '../integration.js';
import {
  DOORBIRD_HTTP_PORT,
  DOORBIRD_MDNS_SERVICE,
  DOORBIRD_OUI,
  MDNS_DISCOVERY_WAIT_MS,
  normalizeMac,
} from './types.js';

function txtValue(txt: Record<string, string>, key: string): string | null {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(txt)) {
    if (k.toLowerCase() === lower && v.trim()) return v.trim();
  }
  return null;
}

function extractOuiMacFromName(name: string): string | null {
  // Matches 12 hex digits (with optional colons/hyphens) beginning with Bird Home Automation's OUI.
  const match = /1c[:-]?ca[:-]?e3(?:[:-]?[0-9a-f]{2}){3}/i.exec(name);
  return match ? normalizeMac(match[0]) : null;
}

function pickBestAddress(addresses: readonly string[], host: string): string | null {
  const ipv4 = addresses.filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  const nonLinkLocalIpv4 = ipv4.find((a) => !a.startsWith('169.254.'));
  if (nonLinkLocalIpv4) return nonLinkLocalIpv4;
  if (ipv4[0]) return ipv4[0];
  if (addresses[0]) return addresses[0];
  return host.trim() || null;
}

/**
 * Converts an observed `_axis-video._tcp` mDNS announcement into a found DoorBird, or null for
 * non-DoorBird Axis devices. Ignores mDNS's announced port and always reports HTTP port 80.
 */
export function parseMdnsService(svc: MdnsService): HouseNativeFound | null {
  const mac = normalizeMac(txtValue(svc.txt, 'macaddress')) ?? extractOuiMacFromName(svc.name);
  const isDoorBirdOui = Boolean(mac?.startsWith(DOORBIRD_OUI));
  const isDoorBirdName = /doorbird/i.test(svc.name);
  if (!isDoorBirdOui && !isDoorBirdName) {
    return null;
  }

  const host = pickBestAddress(svc.addresses, svc.host);
  const key = mac ?? (host || `mdns:${svc.name.toLowerCase()}`);
  const model = txtValue(svc.txt, 'model');
  const name = svc.name.trim() || (mac ? `DoorBird (${mac.toUpperCase()})` : 'DoorBird');

  return {
    integration: 'doorbird',
    key,
    name: name.slice(0, 120),
    model: model ? model.slice(0, 120) : null,
    host,
    port: DOORBIRD_HTTP_PORT,
    alreadySetUp: false,
  };
}

export interface DiscoverOptions {
  mdnsWaitMs?: number;
}

/** Finds DoorBird stations on the local network via mDNS, deduplicated by normalized MAC. */
export async function discoverDoorBirds(
  ctx: IntegrationContext,
  options: DiscoverOptions = {},
): Promise<HouseNativeFound[]> {
  const mdnsWaitMs = options.mdnsWaitMs ?? MDNS_DISCOVERY_WAIT_MS;

  const mdnsServices = await ctx.mdns(DOORBIRD_MDNS_SERVICE, mdnsWaitMs).catch((err: unknown) => {
    ctx.log.warn('doorbird: mDNS discovery failed', {
      error: err instanceof Error ? err.message : String(err),
    });
    return [] as MdnsService[];
  });

  const byKey = new Map<string, HouseNativeFound>();
  for (const svc of mdnsServices) {
    const found = parseMdnsService(svc);
    if (!found) continue;
    const existing = byKey.get(found.key);
    if (!existing) {
      byKey.set(found.key, found);
    } else if (!existing.host && found.host) {
      byKey.set(found.key, { ...existing, host: found.host });
    }
  }

  return [...byKey.values()];
}
