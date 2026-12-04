// Shelly mDNS discovery (`_shelly._tcp` for Gen2/3/4 and `_http._tcp` named `shelly...` for Gen1)
// and `/shelly` device probing.
import type { HouseNativeFound } from '@whombat/core';
import type { IntegrationContext, MdnsService } from '../integration.js';
import { formatHostUrl } from './gen1.js';
import {
  defaultDeviceName,
  friendlyModelName,
  isShellyMdnsName,
  macFromMdnsName,
  parseShellyInfo,
} from './models.js';
import type { ShellyDeviceInfo, ShellyGeneration } from './types.js';

const MDNS_WAIT_MS = 2_500;
const PROBE_TIMEOUT_MS = 3_000;

export type ProbeResult =
  | { kind: 'ok'; info: ShellyDeviceInfo }
  | { kind: 'not_reached'; detail: string | null }
  | { kind: 'timed_out'; detail: string | null }
  | { kind: 'not_found'; detail: string | null }
  | { kind: 'unsupported_model'; detail: string | null };

function isTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return err.name === 'TimeoutError' || err.name === 'AbortError' || /timeout|timed out/i.test(err.message);
}

/** Probes `GET http://<host>:<port>/shelly` (unauthenticated on both Gen1 and Gen2/3/4). */
export async function probeShelly(ctx: IntegrationContext, host: string, port: number): Promise<ProbeResult> {
  const url = `${formatHostUrl(host, port)}/shelly`;
  let res: Response;
  try {
    res = await ctx.fetch(url, {
      method: 'GET',
      signal: ctx.signal,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 300) : null;
    if (!ctx.signal.aborted && isTimeoutError(err)) {
      return { kind: 'timed_out', detail };
    }
    return { kind: 'not_reached', detail };
  }

  const rawText = await res.text().catch(() => '');
  if (!res.ok) {
    return {
      kind: 'not_found',
      detail: rawText.trim().slice(0, 300) || (res.statusText ? res.statusText.slice(0, 300) : null),
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { kind: 'not_found', detail: null };
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const gen = (parsed as Record<string, unknown>).gen;
    if (typeof gen === 'number' && (gen < 1 || gen > 4 || !Number.isInteger(gen))) {
      return { kind: 'unsupported_model', detail: `gen ${gen}` };
    }
  }

  const info = parseShellyInfo(parsed);
  if (!info) return { kind: 'not_found', detail: null };
  return { kind: 'ok', info };
}

function pickAddress(svc: MdnsService): string | null {
  const ipv4 = svc.addresses.find((a) => /^\d{1,3}(\.\d{1,3}){3}$/.test(a));
  if (ipv4) return ipv4;
  const first = svc.addresses.find((a) => a.trim().length > 0);
  if (first) return first.trim();
  const host = svc.host.trim().replace(/\.$/, '');
  return host || null;
}

interface Candidate {
  host: string;
  port: number;
  service: MdnsService;
  fromShellyService: boolean;
}

/** Discovers Shelly Gen1 and Gen2/3/4 devices on the local network via mDNS + `GET /shelly`. */
export async function discoverShelly(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const [gen2Services, httpServices] = await Promise.all([
    ctx.mdns('_shelly._tcp', MDNS_WAIT_MS).catch(() => [] as MdnsService[]),
    ctx.mdns('_http._tcp', MDNS_WAIT_MS).catch(() => [] as MdnsService[]),
  ]);

  const byEndpoint = new Map<string, Candidate>();
  for (const svc of gen2Services) {
    const host = pickAddress(svc);
    if (!host) continue;
    const port = svc.port > 0 && svc.port <= 65535 ? svc.port : 80;
    const key = `${host}:${port}`;
    byEndpoint.set(key, { host, port, service: svc, fromShellyService: true });
  }
  for (const svc of httpServices) {
    if (!isShellyMdnsName(svc.name, svc.host)) continue;
    const host = pickAddress(svc);
    if (!host) continue;
    const port = svc.port > 0 && svc.port <= 65535 ? svc.port : 80;
    const key = `${host}:${port}`;
    if (!byEndpoint.has(key)) {
      byEndpoint.set(key, { host, port, service: svc, fromShellyService: false });
    }
  }

  const results = await Promise.all(
    [...byEndpoint.values()].map(async (cand) => ({
      cand,
      probe: await probeShelly(ctx, cand.host, cand.port),
    })),
  );

  const foundByMac = new Map<string, HouseNativeFound>();
  for (const { cand, probe } of results) {
    if (probe.kind === 'ok') {
      const { info } = probe;
      if (foundByMac.has(info.mac)) continue;
      foundByMac.set(info.mac, {
        integration: 'shelly',
        key: info.mac,
        name: (info.name ?? defaultDeviceName(info.model, info.mac, info.app)).slice(0, 120),
        model: friendlyModelName(info.model, info.app).slice(0, 120),
        host: cand.host,
        port: cand.port,
        alreadySetUp: false,
      });
      continue;
    }

    // If a `_shelly._tcp` device didn't answer `/shelly` (e.g. sleeping battery sensor), keep it when MAC is known.
    if (cand.fromShellyService) {
      const fallbackMac = macFromMdnsName(cand.service.name);
      if (!fallbackMac || foundByMac.has(fallbackMac)) continue;
      const txtApp = cand.service.txt.app?.trim() || null;
      foundByMac.set(fallbackMac, {
        integration: 'shelly',
        key: fallbackMac,
        name: cand.service.name.slice(0, 120),
        model: txtApp ? friendlyModelName(txtApp, txtApp).slice(0, 120) : null,
        host: cand.host,
        port: cand.port,
        alreadySetUp: false,
      });
    }
  }

  return [...foundByMac.values()];
}

/**
 * Re-discovers a known Shelly device's current IP/port by its normalized MAC via mDNS + `/shelly`.
 * Used when a previously configured device changes DHCP address on the home network.
 */
export async function rediscoverHostByMac(
  ctx: IntegrationContext,
  targetMac: string,
  generation: ShellyGeneration,
): Promise<{ host: string; port: number } | null> {
  const want = targetMac.toUpperCase();
  const serviceTypes = generation === 1 ? ['_http._tcp'] : ['_shelly._tcp', '_http._tcp'];
  const candidates: { host: string; port: number; macHint: boolean }[] = [];
  const seen = new Set<string>();

  for (const st of serviceTypes) {
    const services = await ctx.mdns(st, MDNS_WAIT_MS).catch(() => [] as MdnsService[]);
    for (const svc of services) {
      if (st === '_http._tcp' && !isShellyMdnsName(svc.name, svc.host)) continue;
      const host = pickAddress(svc);
      if (!host) continue;
      const port = svc.port > 0 && svc.port <= 65535 ? svc.port : 80;
      const key = `${host}:${port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ host, port, macHint: macFromMdnsName(svc.name) === want });
    }
  }

  // Probe services whose mDNS name already matches the target MAC first.
  candidates.sort((a, b) => Number(b.macHint) - Number(a.macHint));
  for (const cand of candidates) {
    if (ctx.signal.aborted) return null;
    const probe = await probeShelly(ctx, cand.host, cand.port);
    if (probe.kind === 'ok' && probe.info.mac === want) {
      return { host: cand.host, port: cand.port };
    }
  }
  return null;
}
