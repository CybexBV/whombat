// mDNS discovery for HomeWizard Energy devices across both `_homewizard._tcp` (API v2) and `_hwenergy._tcp` (API v1).
// Devices advertising both services are merged by serial number, preferring API v2.
import type { HouseNativeFound } from '@whombat/core';
import type { IntegrationContext, MdnsService } from '../integration.js';
import { DEFAULT_V1_PORT, DEFAULT_V2_PORT } from './client.js';
import { defaultProductName, isUnsupportedProduct } from './protocol.js';
import { normalizeSerial, serialFromCertId } from './tls.js';

export const MDNS_V1_SERVICE = '_hwenergy._tcp';
export const MDNS_V2_SERVICE = '_homewizard._tcp';
export const MDNS_WAIT_MS = 3_000;

function readTxt(txt: Record<string, string>, key: string): string | null {
  const direct = txt[key];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(txt)) {
    if (k.toLowerCase() === lower && typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

function isIpv4(addr: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(addr);
}

function isLinkLocalIpv6(addr: string): boolean {
  return /^fe[89ab][0-9a-f]:/i.test(addr);
}

function pickHost(service: MdnsService): string | null {
  const cleaned = service.addresses.map((a) => a.trim()).filter(Boolean);
  const v4 = cleaned.find(isIpv4);
  if (v4) return v4;
  const globalV6 = cleaned.find((a) => a.includes(':') && !isLinkLocalIpv6(a));
  if (globalV6) return globalV6;
  if (cleaned[0]) return cleaned[0];
  const host = service.host.trim().replace(/\.$/, '');
  return host || null;
}

function extractKey(service: MdnsService): string | null {
  const txtSerial = readTxt(service.txt, 'serial');
  if (txtSerial) {
    const norm = normalizeSerial(txtSerial);
    if (norm) return norm;
  }
  const txtId = readTxt(service.txt, 'id');
  if (txtId) {
    const fromId = serialFromCertId(txtId);
    if (fromId) return fromId;
  }
  const fallback = service.name.trim().toLowerCase();
  return fallback || null;
}

function toFoundEntry(
  service: MdnsService,
  defaultPort: number,
): { key: string; entry: HouseNativeFound; prefersV2: boolean } | null {
  const key = extractKey(service);
  if (!key) return null;

  const productType = readTxt(service.txt, 'product_type');
  if (productType && isUnsupportedProduct(productType)) return null;

  const productName = readTxt(service.txt, 'product_name');
  const host = pickHost(service);
  const port =
    Number.isInteger(service.port) && service.port >= 1 && service.port <= 65535 ? service.port : defaultPort;
  const name = productType
    ? defaultProductName(productType, productName)
    : (productName || service.name || 'HomeWizard device').slice(0, 120);

  return {
    key,
    prefersV2: defaultPort === DEFAULT_V2_PORT,
    entry: {
      integration: 'homewizard',
      key,
      name,
      model: productType,
      host,
      port,
      alreadySetUp: false,
    },
  };
}

/** Discovers HomeWizard Energy devices on the local network, preferring API v2 when a device advertises both. */
export async function discoverHomeWizard(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const [v2Services, v1Services] = await Promise.all([
    ctx.mdns(MDNS_V2_SERVICE, MDNS_WAIT_MS).catch((err) => {
      ctx.log.warn('homewizard: mDNS browse for API v2 failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as MdnsService[];
    }),
    ctx.mdns(MDNS_V1_SERVICE, MDNS_WAIT_MS).catch((err) => {
      ctx.log.warn('homewizard: mDNS browse for API v1 failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as MdnsService[];
    }),
  ]);

  const byKey = new Map<string, { entry: HouseNativeFound; isV2: boolean }>();

  for (const svc of v2Services) {
    const parsed = toFoundEntry(svc, DEFAULT_V2_PORT);
    if (!parsed) continue;
    byKey.set(parsed.key, { entry: parsed.entry, isV2: true });
  }

  for (const svc of v1Services) {
    const parsed = toFoundEntry(svc, DEFAULT_V1_PORT);
    if (!parsed) continue;
    const existing = byKey.get(parsed.key);
    if (existing?.isV2) {
      // Keep API v2 port/preference; fill in host or model only if v2 lacked it.
      if (!existing.entry.host && parsed.entry.host) existing.entry.host = parsed.entry.host;
      if (!existing.entry.model && parsed.entry.model) existing.entry.model = parsed.entry.model;
      continue;
    }
    byKey.set(parsed.key, { entry: parsed.entry, isV2: false });
  }

  return [...byKey.values()].map((item) => item.entry).sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * Looks up a known HomeWizard device by serial across both `_homewizard._tcp` (v2) and `_hwenergy._tcp` (v1)
 * after connectivity failures (for example, when the device receives a new DHCP address).
 */
export async function findHomeWizardBySerial(
  ctx: IntegrationContext,
  serial: string,
  apiVersion: 'v1' | 'v2',
  fallbackPort: number,
): Promise<{ host: string; port: number } | null> {
  const targetKey = normalizeSerial(serial) ?? serial.trim().toLowerCase();
  if (!targetKey) return null;

  const [v2Services, v1Services] = await Promise.all([
    ctx.mdns(MDNS_V2_SERVICE, MDNS_WAIT_MS).catch(() => [] as MdnsService[]),
    ctx.mdns(MDNS_V1_SERVICE, MDNS_WAIT_MS).catch(() => [] as MdnsService[]),
  ]);

  const matchIn = (
    services: readonly MdnsService[],
    defaultPort: number,
    useServicePort: boolean,
  ): { host: string; port: number } | null => {
    for (const svc of services) {
      if (extractKey(svc) !== targetKey) continue;
      const host = pickHost(svc);
      if (!host) continue;
      const validPort = Number.isInteger(svc.port) && svc.port >= 1 && svc.port <= 65535 ? svc.port : null;
      const port = useServicePort ? (validPort ?? defaultPort) : fallbackPort;
      return { host, port };
    }
    return null;
  };

  if (apiVersion === 'v2') {
    return matchIn(v2Services, DEFAULT_V2_PORT, true) ?? matchIn(v1Services, DEFAULT_V2_PORT, false);
  }
  return matchIn(v1Services, DEFAULT_V1_PORT, true) ?? matchIn(v2Services, DEFAULT_V1_PORT, false);
}
