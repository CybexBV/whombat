// Discovery for DoorBird stations: mDNS `_axis-video._tcp` filtered to Bird Home Automation's OUI
// (`1CCAE3`), combined with DoorBird's documented UDP broadcasts on ports 6524 and 35344.
import dgram from 'node:dgram';
import type { HouseNativeFound } from '@whombat/core';
import type { IntegrationContext, MdnsService } from '../integration.js';
import {
  DOORBIRD_MDNS_SERVICE,
  DOORBIRD_OUI,
  DOORBIRD_UDP_PORTS,
  MDNS_DISCOVERY_WAIT_MS,
  normalizeMac,
  UDP_DISCOVERY_WAIT_MS,
} from './types.js';

export type DoorBirdUdpPacket =
  | { kind: 'keepalive'; intercomId: string; timestamp: number; host: string }
  | { kind: 'event'; version: 1 | 2; host: string };

export interface UdpPacketInfo {
  data: Uint8Array;
  address: string;
  port: number;
}

export type UdpBroadcastCollector = (
  ctx: IntegrationContext,
  waitMs: number,
  ports: readonly number[],
) => Promise<UdpPacketInfo[]>;

function txtValue(txt: Record<string, string>, key: string): string | null {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(txt)) {
    if (k.toLowerCase() === lower && v.trim()) return v.trim();
  }
  return null;
}

function pickBestAddress(addresses: readonly string[], host: string): string | null {
  const ipv4 = addresses.filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  const nonLinkLocalIpv4 = ipv4.find((a) => !a.startsWith('169.254.'));
  if (nonLinkLocalIpv4) return nonLinkLocalIpv4;
  if (ipv4[0]) return ipv4[0];
  if (addresses[0]) return addresses[0];
  return host.trim() || null;
}

/** Converts an `_axis-video._tcp` mDNS announcement into a found DoorBird, or null if not a DoorBird. */
export function parseMdnsService(svc: MdnsService): HouseNativeFound | null {
  const mac = normalizeMac(txtValue(svc.txt, 'macaddress'));
  const isDoorBirdOui = Boolean(mac?.startsWith(DOORBIRD_OUI));
  const isDoorBirdName = /doorbird/i.test(svc.name);
  if (!isDoorBirdOui && !isDoorBirdName) {
    return null;
  }

  const host = pickBestAddress(svc.addresses, svc.host);
  const key = mac ?? (host ? `host:${host}` : `mdns:${svc.name.toLowerCase()}`);
  const model = txtValue(svc.txt, 'model');
  const name = svc.name.trim() || (mac ? `DoorBird (${mac.toUpperCase()})` : 'DoorBird');
  const port = Number.isInteger(svc.port) && svc.port >= 1 && svc.port <= 65535 ? svc.port : 80;

  return {
    integration: 'doorbird',
    key,
    name: name.slice(0, 120),
    model: model ? model.slice(0, 120) : null,
    host,
    port,
    alreadySetUp: false,
  };
}

/**
 * Parses one UDP broadcast payload received on port 6524 or 35344:
 * - Plaintext keep-alive (`:<intercomId>:<unixTs>` or `<proto>:<intercomId>:<unixTs>`)
 * - Encrypted event header (`DE AD BE 01|02`, optionally preceded by four zero bytes)
 */
export function parseUdpPacket(data: Uint8Array, remoteAddress: string): DoorBirdUdpPacket | null {
  if (data.byteLength === 0 || !remoteAddress) return null;

  // Encrypted DoorBird LAN event datagram: magic bytes 0xDE 0xAD 0xBE + version 1 or 2.
  const magicOffset =
    data.byteLength >= 16 && data[0] === 0xde && data[1] === 0xad && data[2] === 0xbe
      ? 0
      : data.byteLength >= 20 &&
          data[0] === 0x00 &&
          data[1] === 0x00 &&
          data[2] === 0x00 &&
          data[3] === 0x00 &&
          data[4] === 0xde &&
          data[5] === 0xad &&
          data[6] === 0xbe
        ? 4
        : -1;
  if (magicOffset >= 0) {
    const version = data[magicOffset + 3];
    if (version === 1 || version === 2) {
      return { kind: 'event', version, host: remoteAddress };
    }
  }

  // Plaintext ASCII keep-alive sent every ~7 seconds.
  if (data.byteLength <= 128) {
    const text = Buffer.from(data).toString('ascii').replace(/\0+$/, '').trim();
    const match = /^([0-9]*):([a-zA-Z0-9]{4,16}):(\d{9,12})$/.exec(text);
    if (match) {
      const intercomId = (match[2] ?? '').toLowerCase();
      const timestamp = Number(match[3]);
      if (intercomId && Number.isFinite(timestamp)) {
        return { kind: 'keepalive', intercomId, timestamp, host: remoteAddress };
      }
    }
  }

  return null;
}

/** Listens briefly on DoorBird's UDP broadcast ports and closes every socket on timeout or `ctx.signal`. */
export async function collectUdpBroadcasts(
  ctx: IntegrationContext,
  waitMs: number,
  ports: readonly number[] = DOORBIRD_UDP_PORTS,
): Promise<UdpPacketInfo[]> {
  if (ctx.signal.aborted || waitMs <= 0) return [];

  const packets: UdpPacketInfo[] = [];
  const sockets: dgram.Socket[] = [];

  for (const port of ports) {
    if (ctx.signal.aborted) break;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (msg, rinfo) => {
      packets.push({ data: new Uint8Array(msg), address: rinfo.address, port });
    });
    const bound = await new Promise<boolean>((resolve) => {
      const onError = (err: Error) => {
        ctx.log.warn('doorbird: unable to listen for UDP discovery broadcasts', {
          port,
          error: err.message,
        });
        try {
          sock.close();
        } catch {
          // ignore close errors on unbound socket
        }
        resolve(false);
      };
      sock.once('error', onError);
      sock.bind(port, () => {
        sock.off('error', onError);
        sock.on('error', (err) => {
          ctx.log.warn('doorbird: UDP discovery socket error', { port, error: err.message });
        });
        resolve(true);
      });
    });
    if (bound) sockets.push(sock);
  }

  if (sockets.length === 0) return [];

  const closeAll = () => {
    for (const sock of sockets) {
      try {
        sock.close();
      } catch {
        // already closed
      }
    }
  };

  if (ctx.signal.aborted) {
    closeAll();
    return [];
  }

  await new Promise<void>((resolve) => {
    let settled = false;
    let timer: { cancel(): void } | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      ctx.signal.removeEventListener('abort', onAbort);
      timer?.cancel();
      closeAll();
      resolve();
    };
    const onAbort = () => finish();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    if (ctx.signal.aborted) {
      finish();
      return;
    }
    timer = ctx.setTimeout(finish, waitMs);
  });

  return packets;
}

export interface DiscoverOptions {
  mdnsWaitMs?: number;
  udpWaitMs?: number;
  collectUdp?: UdpBroadcastCollector;
}

/** Finds DoorBird stations on the local network via mDNS and UDP broadcast, deduplicating by MAC, id and host. */
export async function discoverDoorBirds(
  ctx: IntegrationContext,
  options: DiscoverOptions = {},
): Promise<HouseNativeFound[]> {
  const mdnsWaitMs = options.mdnsWaitMs ?? MDNS_DISCOVERY_WAIT_MS;
  const udpWaitMs = options.udpWaitMs ?? UDP_DISCOVERY_WAIT_MS;
  const collectUdp = options.collectUdp ?? collectUdpBroadcasts;

  const [mdnsServices, udpPackets] = await Promise.all([
    ctx.mdns(DOORBIRD_MDNS_SERVICE, mdnsWaitMs).catch((err: unknown) => {
      ctx.log.warn('doorbird: mDNS discovery failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as MdnsService[];
    }),
    collectUdp(ctx, udpWaitMs, DOORBIRD_UDP_PORTS).catch((err: unknown) => {
      ctx.log.warn('doorbird: UDP discovery failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return [] as UdpPacketInfo[];
    }),
  ]);

  const byKey = new Map<string, HouseNativeFound>();
  const keyByHost = new Map<string, string>();

  // mDNS carries the hardware MAC address (`WIFI_MAC_ADDR`), so process it first as the preferred key.
  for (const svc of mdnsServices) {
    const found = parseMdnsService(svc);
    if (!found) continue;
    const existing = byKey.get(found.key);
    if (!existing) {
      byKey.set(found.key, found);
      if (found.host) keyByHost.set(found.host, found.key);
    } else if (!existing.host && found.host) {
      byKey.set(found.key, { ...existing, host: found.host, port: found.port });
      keyByHost.set(found.host, found.key);
    }
  }

  for (const raw of udpPackets) {
    const parsed = parseUdpPacket(raw.data, raw.address);
    if (!parsed) continue;

    // If mDNS or an earlier UDP packet already recorded this host, upgrade host-only keys to intercomId when possible.
    const existingKeyForHost = keyByHost.get(parsed.host);
    if (existingKeyForHost) {
      if (parsed.kind === 'keepalive' && existingKeyForHost.startsWith('host:')) {
        const upgradedKey = `intercom:${parsed.intercomId}`;
        const prev = byKey.get(existingKeyForHost);
        byKey.delete(existingKeyForHost);
        byKey.set(upgradedKey, {
          ...(prev ?? {
            integration: 'doorbird',
            model: null,
            port: 80,
            alreadySetUp: false,
          }),
          key: upgradedKey,
          name: `DoorBird (${parsed.intercomId.toUpperCase()})`,
          host: parsed.host,
        });
        keyByHost.set(parsed.host, upgradedKey);
      }
      continue;
    }

    const key = parsed.kind === 'keepalive' ? `intercom:${parsed.intercomId}` : `host:${parsed.host}`;
    if (byKey.has(key)) continue;

    const name =
      parsed.kind === 'keepalive'
        ? `DoorBird (${parsed.intercomId.toUpperCase()})`
        : `DoorBird (${parsed.host})`;
    byKey.set(key, {
      integration: 'doorbird',
      key,
      name,
      model: null,
      host: parsed.host,
      port: 80,
      alreadySetUp: false,
    });
    keyByHost.set(parsed.host, key);
  }

  return [...byKey.values()];
}
